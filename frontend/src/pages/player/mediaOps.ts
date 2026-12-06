import { usePlayerStore } from '@/stores/playerStore'
import type { LibraryFile } from '@/stores/libraryStore'
import type {
  PlatformSubtitleCue,
  PlatformSubtitleResult,
  SubtitleItem,
  WhisperProgress,
  WhisperSegmentsEvent,
} from '@/types/api'
import { showToast } from '@/components/feedback'
import { cancelSubtitleTranslation } from './subtitleTranslation'

/** 媒体库同文件夹内按名称自然排序，取当前文件的下一个（自动下一集） */
export async function findNextEpisode(current: string): Promise<string | null> {
  try {
    const lib = await window.api.libraryList()
    const files = ((lib?.files || []) as LibraryFile[]).filter((f) => f.type !== 'pdf')
    const cur = files.find((f) => f.path === current)
    if (!cur) return null
    const siblings = files
      .filter((f) => f.folderId === cur.folderId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    const idx = siblings.findIndex((f) => f.path === current)
    return idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1].path : null
  } catch {
    return null
  }
}

interface TranscriptionCallbacks {
  /** 更新进度文案，如「下载音频」「转录中」 */
  setLabel: (label: string) => void
  /** 显式重新转录：忽略窗口缓存，重新识别全部区间 */
  retranscribe?: boolean
  /** 快进重启时指定的播放头位置；缺省用 store 的 played */
  seekPosition?: number
  /** 快进重启时保持暂停：暂停期间拖进度不应让新任务自动开跑 */
  paused?: boolean
}

// 当前正在运行的转录 key。切换媒体或关闭文件时用它取消后端任务，
// 避免旧任务的 whisper 子进程继续占用 CPU、并把迟到事件混进新字幕。
let activeTranscriptionKey = ''
let transcriptionRunId = 0
// 快进后重启转录的防抖定时器：拖动进度条时只在停止后触发一次
let seekRestartTimer: ReturnType<typeof setTimeout> | null = null
// 快进目标位置：seekTo 会被播放器消费置 -1，这里留一份给重启后的 playPosition
let pendingSeekPosition = -1

usePlayerStore.subscribe((state, prev) => {
  if (state.playSession !== prev.playSession || state.filePath !== prev.filePath) {
    if (seekRestartTimer) {
      clearTimeout(seekRestartTimer)
      seekRestartTimer = null
    }
    if (activeTranscriptionKey) {
      void window.api?.cancelTranscription?.(activeTranscriptionKey)
      activeTranscriptionKey = ''
    }
    return
  }
  // 转录中快进：以新播放头位置重启，后端优先识别附近窗口（已缓存窗口会命中）。
  // seekTo 是一次性指令，消费后会置 -1；这里只关心从 -1/旧值变为有效位置。
  if (
    state.seekTo !== prev.seekTo &&
    state.seekTo !== null &&
    state.seekTo >= 0 &&
    state.transcribing
  ) {
    pendingSeekPosition = state.seekTo
    if (seekRestartTimer) clearTimeout(seekRestartTimer)
    seekRestartTimer = setTimeout(() => {
      seekRestartTimer = null
      const cur = usePlayerStore.getState()
      const key = activeTranscriptionKey
      if (!key || !cur.filePath || !cur.transcribing) return
      void startTranscription(cur.filePath, {
        setLabel: cur.setTranscriptionLabel,
        seekPosition: pendingSeekPosition,
        paused: cur.transcriptionPaused,
      })
      pendingSeekPosition = -1
    }, 600)
  }
})

/** 关闭文件时由界面调用，立即终止后端转录 */
export function cancelActiveTranscription(): void {
  if (activeTranscriptionKey) {
    void window.api?.cancelTranscription?.(activeTranscriptionKey)
    activeTranscriptionKey = ''
  }
}

/**
 * 启动字幕转录（用户手动点击触发）：
 * - YouTube/B站 走平台转录接口（官方字幕优先，没有才下载音轨跑本地 Whisper）；
 * - 已订阅播客按 episodeID 转录；
 * - 本地文件直接调 Whisper。
 */
export async function startTranscription(
  filePath: string,
  { setLabel, retranscribe = false, seekPosition, paused = false }: TranscriptionCallbacks,
): Promise<void> {
  const st = usePlayerStore.getState()
  // 转录会清空并重建字幕，翻译必须让路，避免迟到结果覆盖新字幕
  cancelSubtitleTranslation()
  // 播放头位置随分段转录传给后端：优先识别附近窗口，并用于计算滞后
  const playPosition = seekPosition ?? st.played ?? 0
  // 在线视频走平台接口：已订阅节目按 episodeID 取，粘贴链接播放的按平台视频 ID 取
  const platformVideo = st.sourceKind === 'youtube' || st.sourceKind === 'bilibili'
  const isPodcast = !platformVideo && st.mediaEpisodeID > 0 && /^https?:\/\//i.test(filePath)
  const force = st.subtitles.length > 0
  const status = await window.api.whisperStatus()
  if (!status.loaded) {
    st.setTranscribing(true)
    st.setTranscriptionProgress(0)
    setLabel('下载模型')
    const dlCleanup = window.api.onDownloadProgress((pct: number) =>
      st.setTranscriptionProgress(pct),
    )
    try {
      await window.api.downloadWhisperModel('tiny')
      await window.api.setWhisperModel('tiny')
    } catch (err: any) {
      dlCleanup()
      st.setTranscribing(false)
      setLabel('')
      showToast('模型下载失败: ' + (err?.message || String(err)), 'error')
      return
    }
    dlCleanup()
  }
  st.setTranscribing(true)
  st.setTranscriptionProgress(0)
  setLabel(isPodcast || platformVideo ? '下载音频' : '转录中')

  // 增量字幕：后端 Whisper stdout 逐段吐出来，边转边显示。
  // 平台视频用 historyKey（yt:<id> / bili:<bvid>），播客用 episodeID，本地文件用播放路径，
  // 分别对应后端的 platformSubtitleEventKey / podcastSubtitleEventKey / 文件路径。
  const eventKey = platformVideo
    ? st.historyKey || filePath
    : isPodcast
      ? `podcast:${st.mediaEpisodeID}`
      : filePath
  // 同一 key 的旧任务（如重新转录）先取消，避免两个 whisper 进程同时写事件
  if (activeTranscriptionKey) {
    void window.api.cancelTranscription(activeTranscriptionKey)
  }
  activeTranscriptionKey = eventKey
  // 暂停中快进重启时，新后端任务默认是运行态。等它真正注册并发出首个进度事件后
  // 再补一次暂停，避免 RPC 早于 beginTask 到达而落空。最多放行当前窗口跑完。
  let pausePending = paused
  // 每次启动递增序号：旧任务收尾时不得覆盖新任务的 transcribing 状态
  const runId = ++transcriptionRunId
  const ownsRun = () => runId === transcriptionRunId
  const session = st.playSession
  const previousSubtitles = st.subtitles
  const isCurrent = () => {
    const cur = usePlayerStore.getState()
    return cur.playSession === session && cur.filePath === filePath
  }
  // 重新转录时先清空旧字幕，避免流式结果和旧字幕混排；失败时在 catch 里恢复
  if (previousSubtitles.length > 0) st.setSubtitles([])

  const cleanup = window.api.onWhisperProgress((d: WhisperProgress) => {
    // 后端新版本会带 key；空 key 来自老调用方（在线音轨下载），不过滤。
    if (!ownsRun() || (d.key && d.key !== eventKey)) return
    if (pausePending) {
      pausePending = false
      void window.api.setTranscriptionPaused(eventKey, true)
    }
    st.setTranscriptionProgress(d.progress)
    if (d.metrics) st.setTranscriptionMetrics(d.metrics)
    if (d.status === 'downloading') setLabel('下载音频')
    if (d.status === 'transcribing') setLabel('转录中')
  })
  // 收尾后忽略迟到的增量/重置事件，避免 reset 覆盖刚写入的最终结果
  let finished = false
  const incCleanup = window.api.onWhisperSegments((d: WhisperSegmentsEvent) => {
    if (finished || !ownsRun() || d.key !== eventKey || !isCurrent()) return
    if (d.reset) {
      usePlayerStore.getState().setSubtitles([])
      return
    }
    if (d.items.length === 0) return
    usePlayerStore.getState().appendSubtitles(d.items)
  })
  try {
    let subs: SubtitleItem[]
    if (platformVideo) {
      // 手动转录：官方字幕优先，没有时后端才下载音轨跑本地 Whisper。
      // 订阅视频同样有稳定的 historyKey，和粘贴链接走同一条链路。
      const sourceKey = (st.historyKey || st.filePath || '').replace(/^(yt:|bili:)/, '')
      const result = (await window.api.platformTranscribeBySource(
        st.sourceKind,
        sourceKey,
        force,
      )) as PlatformSubtitleResult
      if (!result.ok) throw new Error(result.error || '转录失败')
      subs = (result.cues || []).map((c: PlatformSubtitleCue, i: number) => ({
        id: i,
        startTime: c.start,
        endTime: c.end,
        text: c.text,
      }))
    } else if (isPodcast) {
      const result = await window.api.platformTranscribePodcast(st.mediaEpisodeID, force)
      if (!result.ok) throw new Error(result.error || '转录失败')
      subs = result.subtitles || []
    } else {
      // 本地媒体：默认补全未缓存区间；显式重新转录时忽略窗口缓存。
      subs = retranscribe
        ? await window.api.whisperRetranscribe(filePath, playPosition)
        : await window.api.whisperTranscribeAt(filePath, playPosition)
      window.api.cacheSubtitles(filePath, subs)
    }
    finished = true
    // 用户已切到别的文件或启动了新任务时丢弃旧任务的结果
    if (!isCurrent() || !ownsRun()) return
    if (subs.length === 0) {
      showToast('转录完成，但未识别到语音。请在设置页检查模型和语言设置是否正确', 'warning')
    }
    st.setSubtitles(subs)
  } catch (err: any) {
    finished = true
    if (!isCurrent() || !ownsRun()) return
    const msg = err?.message || String(err)
    // 主动取消（切媒体/重新转录）不是失败，不恢复旧字幕也不弹错误
    if (msg.includes('context canceled')) return
    st.setSubtitles(previousSubtitles)
    st.setTranscriptionProgress(-1)
    if (msg.includes('fetch'))
      showToast('模型下载失败，请检查网络或代理后在设置页重新下载模型', 'error')
    else showToast(`转录失败: ${msg}`, 'error')
  } finally {
    cleanup()
    incCleanup()
    // 只有当前 run 才能注销 key：快进重启时新旧 run 共用同一个 eventKey，
    // 旧 run 收尾若清空 key，会让新 run 之后的快进重启与关闭取消失效。
    if (ownsRun() && activeTranscriptionKey === eventKey) activeTranscriptionKey = ''
    if (ownsRun()) {
      void window.api.setTranscriptionPaused(eventKey, false)
      st.setTranscribing(false)
      st.setTranscriptionPaused(false)
      setLabel('')
    }
  }
}

/** 导出当前字幕为 SRT 文件 */
export async function exportSubtitles(): Promise<void> {
  const subs = usePlayerStore.getState().subtitles
  if (subs.length === 0) return
  const toSrtTime = (s: number) => {
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    const ms = Math.round((sec % 1) * 1000)
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${Math.floor(sec).toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`
  }
  const srt = subs
    .map((s, i) => `${i + 1}\n${toSrtTime(s.startTime)} --> ${toSrtTime(s.endTime)}\n${s.text}\n`)
    .join('\n')
  const filePath = await window.api.saveFile('subtitle.srt')
  if (filePath) await window.api.writeTextFile(filePath, srt)
}
