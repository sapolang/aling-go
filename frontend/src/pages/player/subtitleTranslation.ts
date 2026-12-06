import { usePlayerStore, type SubtitleDisplayMode } from '@/stores/playerStore'
import type { SubtitleItem } from '@/types/api'
import { showToast } from '@/components/feedback'
import {
  SUBTITLE_TRANSLATE_BEHIND_CHUNK,
  SUBTITLE_TRANSLATE_LOOKAHEAD,
  SUBTITLE_TRANSLATE_WINDOW,
  filterSubtitleText,
} from './constants'
import { findCueIndexAt } from '@/lib/subtitles'

export type SubtitleTranslationStart = 'started' | 'busy' | 'no-key' | 'done'

// 每次启动翻译递增；切换媒体后旧请求返回时据此丢弃结果，
// 同时避免旧请求收尾把新请求的「翻译中」状态清掉。
let translationRun = 0

// 边播边翻的滚动哨兵：已请求过的窗口末端（秒）。播放头接近该位置才请求下一个窗口，
// 避免每个 timeupdate 都重复扫描；切换媒体、回退跳转或重新进入中文模式时复位。
let autoTranslatedUntil = -1
let autoRun = 0

// 低优先级补翻：跳转到中间播放时，播放头之前的字幕从未进过 30s 窗口，
// 从 0 起按 60s 一块静默补齐。补翻与窗口翻译共用 subtitleTranslating 互斥锁，
// behindActive 标识锁由补翻占用，窗口翻译可抢占它（++behindRun 让在途结果失效）。
// 切媒体/回退时复位游标并释放补翻持有的锁。
let behindCursor = 0
let behindRun = 0
let behindScheduled = false
let behindActive = false

function stopBehind(): void {
  behindRun += 1
  behindCursor = 0
  behindScheduled = false
  if (behindActive) {
    behindActive = false
    if (usePlayerStore.getState().subtitleTranslating) {
      usePlayerStore.getState().setSubtitleTranslating(false)
    }
  }
}

/** 需要翻译的句数：有英文内容但还没有中文字幕行 */
export function countMissingChinese(subs: SubtitleItem[]): number {
  let count = 0
  for (const sub of subs) {
    if (
      filterSubtitleText(sub.text, 'en').length > 0 &&
      filterSubtitleText(sub.text, 'zh').length === 0
    ) {
      count += 1
    }
  }
  return count
}

/**
 * 启动整份字幕翻译。配置检查完成后立即返回，实际翻译在后台继续，
 * 调用方无需等待整份字幕翻完才切换显示模式。
 */
export async function startSubtitleTranslation(): Promise<SubtitleTranslationStart> {
  const st = usePlayerStore.getState()
  if (st.subtitleTranslating) return 'busy'
  if (st.transcribing) {
    showToast('正在转录字幕，请完成后再翻译', 'info')
    return 'busy'
  }
  const missingBefore = countMissingChinese(st.subtitles)
  if (st.subtitles.length === 0 || missingBefore === 0) return 'done'

  // 同步置位，挡住连续点击与快捷键在配置请求期间重复触发
  st.setSubtitleTranslating(true)
  const run = ++translationRun
  const session = st.playSession
  const subtitlePath = st.subtitlePath
  const isCurrent = () =>
    translationRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath
  const finish = () => {
    if (translationRun === run) usePlayerStore.getState().setSubtitleTranslating(false)
  }

  let cfg: Awaited<ReturnType<typeof window.api.aiGetConfig>>
  try {
    cfg = await window.api.aiGetConfig()
  } catch {
    finish()
    if (isCurrent()) showToast('读取 AI 配置失败，请稍后重试', 'error')
    return 'done'
  }
  if (!isCurrent()) {
    finish()
    return 'done'
  }
  if (!cfg.hasKey) {
    finish()
    showToast('请先在「设置 → 语音与 AI」中填写 API Key', 'warning')
    return 'no-key'
  }

  showToast('正在翻译全部字幕，请稍候...', 'info')
  void runSubtitleTranslation(run, session, subtitlePath, missingBefore)
  return 'started'
}

/** 取消当前翻译：切到转录或用户主动替换字幕时调用，迟到结果会被丢弃 */
export function cancelSubtitleTranslation(): void {
  translationRun += 1
  autoRun += 1
  autoTranslatedUntil = -1
  stopBehind()
  if (usePlayerStore.getState().subtitleTranslating) {
    usePlayerStore.getState().setSubtitleTranslating(false)
  }
}

/** 回退跳转后复位滚动哨兵与补翻游标，使新位置附近的窗口可以重新翻译 */
export function resetRollingTranslation(): void {
  autoTranslatedUntil = -1
  stopBehind()
}

/** 找出当前播放位置对应的字幕，返回其起始时间作为翻译窗口起点 */
function findWindowStart(subs: SubtitleItem[], played: number): number {
  const idx = findCueIndexAt(subs, played)
  return idx >= 0 ? subs[idx].startTime : played
}

/**
 * 低优先级补翻播放头之前的字幕。跳转到中间播放时 [0, played) 从未进过 30s 窗口，
 * 这里从 behindCursor 起按 60s 一块翻，翻完让出事件循环再排下一块，
 * 保证高优先级的当前窗口能随时插入。静默执行，不弹 toast。
 */
function scheduleBehindTranslation(): void {
  if (behindScheduled || behindActive) return
  const st = usePlayerStore.getState()
  if (st.subtitleTranslating || st.transcribing || st.subtitles.length === 0) return
  if (countMissingChinese(st.subtitles) === 0) {
    behindCursor = Math.max(behindCursor, st.subtitles[st.subtitles.length - 1].endTime)
    return
  }

  // 找当前游标之后、播放头之前，第一块还有未翻字幕的区间
  const played = st.played
  let start = behindCursor
  let block = -1
  while (start < played) {
    const hasMissing = st.subtitles.some(
      (s) =>
        s.startTime >= start &&
        s.startTime < start + SUBTITLE_TRANSLATE_BEHIND_CHUNK &&
        filterSubtitleText(s.text, 'en').length > 0 &&
        filterSubtitleText(s.text, 'zh').length === 0,
    )
    if (hasMissing) {
      block = start
      break
    }
    start += SUBTITLE_TRANSLATE_BEHIND_CHUNK
  }
  if (block < 0) {
    behindCursor = Math.max(behindCursor, played)
    return
  }

  const run = ++behindRun
  behindCursor = block + SUBTITLE_TRANSLATE_BEHIND_CHUNK
  behindScheduled = true
  behindActive = true
  // 占用互斥锁：当前窗口翻译会抢占（见 translateAhead），恢复播放不会并发覆盖
  st.setSubtitleTranslating(true)
  const session = st.playSession
  const subtitlePath = st.subtitlePath
  const isCurrent = () =>
    behindRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath

  void (async () => {
    try {
      const cfg = await window.api.aiGetConfig()
      if (!isCurrent() || !cfg.hasKey) return
      const cur = usePlayerStore.getState()
      const sourceKind = cur.subtitlePath ? 'html5' : cur.sourceKind
      const sourceKey = cur.subtitlePath ? cur.filePath || '' : cur.historyKey || cur.filePath || ''
      const res = await window.api.translateSubtitlesRange(
        sourceKind,
        sourceKey,
        cur.subtitles,
        block,
        SUBTITLE_TRANSLATE_BEHIND_CHUNK,
      )
      if (!isCurrent()) return
      const items = res.items || []
      if (items.length > 0) usePlayerStore.getState().setSubtitles(items)
    } catch {
      // 低优先级补翻失败静默跳过，游标已前移，不阻塞后续块
    } finally {
      behindScheduled = false
      if (isCurrent()) {
        // 正常结束：释放锁，让出事件循环后补下一块
        behindActive = false
        if (usePlayerStore.getState().subtitleTranslating) {
          usePlayerStore.getState().setSubtitleTranslating(false)
        }
        setTimeout(() => scheduleBehindTranslation(), 0)
      }
      // 被抢占时 behindRun 已变：锁由抢占方接管，这里不释放也不续排
    }
  })()
}

/**
 * 边播边翻：只翻译播放头所在位置起 30s 窗口内尚无中文的字幕。
 * 与当前显示模式无关——「全部」模式下译文会随播放逐段出现；「仅英文」模式
 * 仍可后台补译文，切到中文时立即有内容。
 * 静默执行（不弹 toast），由 store 的翻译中状态提供反馈；播放继续，不等待结果。
 * translatedUntil 表示已请求过的窗口末端，回退跳转时需外部复位。
 */
export function translateAhead(): void {
  const st = usePlayerStore.getState()
  if (st.transcribing) return
  if (st.subtitles.length === 0 || countMissingChinese(st.subtitles) === 0) return

  const fromTime = findWindowStart(st.subtitles, st.played)
  const windowEnd = fromTime + SUBTITLE_TRANSLATE_WINDOW
  // 已请求过覆盖当前播放头 + 预看距离的窗口，避免重复请求同一段
  if (autoTranslatedUntil >= windowEnd - SUBTITLE_TRANSLATE_LOOKAHEAD) {
    // 当前窗口已翻过，利用空隙推进低优先级补翻
    scheduleBehindTranslation()
    return
  }
  // 当前窗口优先：若补翻正占用互斥锁，抢占它，让在途补翻结果失效
  if (st.subtitleTranslating) {
    if (behindActive) {
      behindRun += 1
      behindActive = false
    } else {
      return
    }
  }

  const session = st.playSession
  const subtitlePath = st.subtitlePath
  const run = ++autoRun
  autoTranslatedUntil = windowEnd
  st.setSubtitleTranslating(true)

  const isCurrent = () =>
    autoRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath
  const finish = () => {
    if (autoRun === run) usePlayerStore.getState().setSubtitleTranslating(false)
  }

  void (async () => {
    try {
      const cfg = await window.api.aiGetConfig()
      if (!isCurrent()) return
      if (!cfg.hasKey) {
        finish()
        return
      }
      const cur = usePlayerStore.getState()
      const sourceKind = cur.subtitlePath ? 'html5' : cur.sourceKind
      const sourceKey = cur.subtitlePath ? cur.filePath || '' : cur.historyKey || cur.filePath || ''
      const res = await window.api.translateSubtitlesRange(
        sourceKind,
        sourceKey,
        cur.subtitles,
        fromTime,
        SUBTITLE_TRANSLATE_WINDOW,
      )
      if (!isCurrent()) return
      const items = res.items || []
      if (items.length > 0) usePlayerStore.getState().setSubtitles(items)
      if (!res.ok && res.error) showToast(`字幕翻译失败：${res.error}`, 'error')
    } catch (err) {
      if (isCurrent()) {
        // 失败时回退哨兵，播放推进后可重试这一段
        autoTranslatedUntil = fromTime
        showToast(`字幕翻译失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      }
    } finally {
      finish()
      // 当前窗口翻完（或被取消），若有空隙则推进低优先级补翻
      setTimeout(() => scheduleBehindTranslation(), 0)
    }
  })()
}

async function runSubtitleTranslation(
  run: number,
  session: number,
  subtitlePath: string | null,
  missingBefore: number,
): Promise<void> {
  const isCurrent = () =>
    translationRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath
  try {
    const cur = usePlayerStore.getState()
    // 导入 SRT 时按播放路径写回文件缓存，避免覆盖平台官方字幕缓存。
    const sourceKind = cur.subtitlePath ? 'html5' : cur.sourceKind
    const sourceKey = cur.subtitlePath ? cur.filePath || '' : cur.historyKey || cur.filePath || ''
    const res = await window.api.translateSubtitles(sourceKind, sourceKey, cur.subtitles)
    if (!isCurrent()) return

    // 失败时后端也会带上已翻译的批次，先应用再做提示，避免已完成的部分白翻。
    const items = res.items || []
    if (items.length > 0) usePlayerStore.getState().setSubtitles(items)
    const remaining = countMissingChinese(
      items.length > 0 ? items : usePlayerStore.getState().subtitles,
    )
    const translated = Math.max(0, missingBefore - remaining)

    if (!res.ok && res.error) {
      showToast(
        translated > 0 ? `已翻译 ${translated} 句，后续失败：${res.error}` : res.error,
        'error',
      )
    } else if (translated > 0) {
      showToast(`字幕翻译完成（${translated} 句）`, 'success')
    }
  } catch (err) {
    if (isCurrent()) {
      showToast(`字幕翻译失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  } finally {
    if (translationRun === run) usePlayerStore.getState().setSubtitleTranslating(false)
  }
}

/**
 * 切换字幕显示模式；切到「仅中文」且还有未翻译句时检查 AI 配置：
 * 未配置 Key 时不切模式，由调用方决定是否跳转设置页，避免留下空白面板。
 * 实际翻译交给边播边翻：播放头所在 30s 窗口先翻，后续随播放滚动。
 */
export async function switchSubtitleMode(mode: SubtitleDisplayMode): Promise<'ok' | 'no-key'> {
  const st = usePlayerStore.getState()
  if (mode === 'zh' && countMissingChinese(st.subtitles) > 0 && !st.subtitleTranslating) {
    try {
      const cfg = await window.api.aiGetConfig()
      if (!cfg.hasKey) {
        showToast('请先在「设置 → 语音与 AI」中填写 API Key', 'warning')
        return 'no-key'
      }
    } catch {
      showToast('读取 AI 配置失败，请稍后重试', 'error')
      return 'ok'
    }
  }
  st.setSubtitleDisplayMode(mode)
  // 切到中文时立刻补一次当前窗口；平时由播放订阅触发，与显示模式无关
  if (mode === 'zh') translateAhead()
  return 'ok'
}
