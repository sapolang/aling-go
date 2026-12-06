import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { usePlayerStore } from '@/stores/playerStore'
import { useWordStore } from '@/stores/wordStore'
import type { ShortcutActionId } from '@/stores/shortcutStore'
import type { SubtitleCue, SubtitleListHandle } from '@/components/SubtitleList'
import type { PlatformSubtitleCue, PlatformSubtitleResult, RecentEntry } from '@/types/api'
import { showToast } from '@/components/feedback'
import WordHoverCard from '@/components/WordHoverCard'
import WordLookupModal from '@/components/WordLookupModal'
import { basename } from '@/utils/path'
import { extOf } from '@/lib/mediaFormats'
import { loadSrtFile, openLocalMedia } from '@/lib/openMedia'
import { formatClockTime } from '@/lib/subtitles'
import { useYouTubeEngine } from '@/hooks/useYouTubeEngine'
import {
  ArrowLeft,
  AudioLines,
  Captions,
  Check,
  ExternalLink,
  FileAudio,
  FileVideo,
  Keyboard,
  Subtitles,
} from 'lucide-react'
import VideoStage from './player/VideoStage'
import AudioStage from './player/AudioStage'
import TranscriptPanel from './player/TranscriptPanel'
import AISentencePanel from './player/AISentencePanel'
import ShortcutHelpDialog from './player/ShortcutHelpDialog'
import FavoriteDialog from './player/FavoriteDialog'
import BiliPartPicker from './player/BiliPartPicker'
import type { BiliPartItem } from '@/stores/playerStore'
import { useMediaElement } from './player/useMediaElement'
import { useWordHover } from './player/useWordHover'
import { usePlaybackHistory } from './player/usePlaybackHistory'
import { usePlaybackShortcuts } from './player/usePlaybackShortcuts'
import { useAIPanel } from './player/useAIPanel'
import { useFavoriteDialog } from './player/useFavoriteDialog'
import { exportSubtitles, findNextEpisode, startTranscription } from './player/mediaOps'
import {
  ROUTE_LABELS,
  SUBTITLE_MODE_LABELS,
  SUBTITLE_MODES,
  filterSubtitleText,
  resolveIsAudio,
} from './player/constants'
import { runPlayerAction, type PlayerActionContext, type PlayerActionUI } from './player/actions'
import './Player.css'

export default function PlayerPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const isActive = location.pathname === '/player'
  // 返回目标：进入播放页时记录的来源页面，直接打开播放页时退回文件库
  const fromPath = (location.state as { from?: string } | null)?.from
  const backTarget = fromPath && fromPath !== '/player' ? fromPath : '/'
  const backLabel =
    ROUTE_LABELS[backTarget] ||
    ROUTE_LABELS[backTarget.split('/').slice(0, 2).join('/')] ||
    '上一页'

  // 播放源元信息：变化频率低，统一用字段 selector 订阅，避免播放进度触发整页重渲染
  const filePath = usePlayerStore((s) => s.filePath)
  const sourceKind = usePlayerStore((s) => s.sourceKind)
  const mediaKind = usePlayerStore((s) => s.mediaKind)
  const mediaTitle = usePlayerStore((s) => s.mediaTitle)
  const mediaEpisodeID = usePlayerStore((s) => s.mediaEpisodeID)
  const historyKeyState = usePlayerStore((s) => s.historyKey)
  const historySourceUrl = usePlayerStore((s) => s.historySourceUrl)
  const historyCover = usePlayerStore((s) => s.historyCover)
  const biliParts = usePlayerStore((s) => s.biliParts)
  const biliCID = usePlayerStore((s) => s.biliCID)
  const preferProxy = usePlayerStore((s) => s.preferProxy)
  const playSession = usePlayerStore((s) => s.playSession)
  const playing = usePlayerStore((s) => s.playing)
  const duration = usePlayerStore((s) => s.duration)
  const subtitleOffset = usePlayerStore((s) => s.subtitleOffset)
  const focusMode = usePlayerStore((s) => s.focusMode)
  const subtitles = usePlayerStore((s) => s.subtitles)
  const subtitleDisplayMode = usePlayerStore((s) => s.subtitleDisplayMode)
  const transcribing = usePlayerStore((s) => s.transcribing)
  const transcriptionProgress = usePlayerStore((s) => s.transcriptionProgress)
  const transcriptionMetrics = usePlayerStore((s) => s.transcriptionMetrics)
  const transcriptionPaused = usePlayerStore((s) => s.transcriptionPaused)
  const transcribingLabel = usePlayerStore((s) => s.transcriptionLabel)

  const [showShortcutHelp, setShowShortcutHelp] = useState(false)
  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState(false)
  const [partLoading, setPartLoading] = useState(false)
  const [translating, setTranslating] = useState(false)
  // 右栏字幕面板默认收起，让舞台铺满；
  // 用户手动切换后以手动选择为准，切换素材时自动失效、回到默认规则
  const [transcriptChoice, setTranscriptChoice] = useState<{
    path: string | null
    open: boolean
  } | null>(null)
  const [mediaPort, setMediaPort] = useState(0)
  const [recentEntries, setRecentEntries] = useState<RecentEntry[]>([])
  const subtitleListRef = useRef<SubtitleListHandle>(null)
  const dragStateRef = useRef({ active: false, anchor: -1, current: -1 })
  const autoSubtitleRef = useRef<string | null>(null)

  // 字幕显示菜单：点击外部或按 Esc 收起
  useEffect(() => {
    if (!subtitleMenuOpen) return
    const close = () => setSubtitleMenuOpen(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSubtitleMenuOpen(false)
    }
    document.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [subtitleMenuOpen])

  // 在线视频自动加载的只有平台现成字幕；没有字幕就保持空，由用户点「转录字幕」再跑 Whisper。
  // 历史、订阅、粘贴链接等入口最终都停留在播放页，集中处理避免重复加载官方字幕。
  useEffect(() => {
    if (!filePath) return
    if (sourceKind !== 'youtube' && sourceKind !== 'bilibili') return
    const sourceKey = historyKeyState || filePath
    const requestKey = `${playSession}:${sourceKey}`
    if (autoSubtitleRef.current === requestKey) return
    autoSubtitleRef.current = requestKey

    const session = playSession
    let cancelled = false
    const st = usePlayerStore.getState()

    const bareId = sourceKey.replace(/^(yt:|bili:)/, '')

    st.setTranscribing(true)
    st.setTranscriptionProgress(-1)
    st.setTranscriptionLabel('加载字幕')

    window.api
      .platformGetSubtitlesBySource(sourceKind, bareId)
      .then((r: PlatformSubtitleResult) => {
        if (cancelled || !r.ok || !r.cues || r.cues.length === 0) return
        const cur = usePlayerStore.getState()
        if (cur.playSession !== session || (cur.historyKey || cur.filePath) !== sourceKey) return
        cur.setSubtitles(
          r.cues.map((c: PlatformSubtitleCue, i: number) => ({
            id: i,
            startTime: c.start,
            endTime: c.end,
            text: c.text,
          })),
        )
      })
      .catch(() => {
        // 自动加载失败时保持空状态，用户仍可手动转录
      })
      .finally(() => {
        if (cancelled) return
        const cur = usePlayerStore.getState()
        if (cur.playSession !== session) return
        cur.setTranscribing(false)
        cur.setTranscriptionLabel('')
      })

    return () => {
      cancelled = true
      // 切到其他媒体后，本次自动加载的转录状态需要由这里收尾
      const cur = usePlayerStore.getState()
      if (cur.playSession !== session) {
        cur.setTranscribing(false)
        cur.setTranscriptionLabel('')
      }
    }
  }, [filePath, sourceKind, historyKeyState, playSession])

  // 空播放器不再是无路可走的死胡同：拉取最近播放，点一下即可继续
  useEffect(() => {
    if (filePath) return
    let cancelled = false
    window.api
      .recentList()
      .then((rows) => {
        if (!cancelled) setRecentEntries(rows.slice(0, 5))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [filePath])

  const isAudio = resolveIsAudio(filePath, mediaKind)
  const ext = extOf(filePath || '')
  const title = mediaTitle || (filePath ? basename(filePath) : '')
  const historyKey = historyKeyState || filePath || ''

  // 在线视频的原页面地址：入口已保存 sourceUrl 时直接用，缺失时用平台 ID 兜底构造。
  // 本地文件/播客没有可打开的网页，返回空串由调用方隐藏按钮。
  const onlineSourceUrl = useMemo(() => {
    if (sourceKind !== 'youtube' && sourceKind !== 'bilibili') return ''
    // sourceUrl 来自订阅/历史，只接受网页链接；异常 scheme 时用 ID 兜底构造
    if (/^https?:\/\//i.test(historySourceUrl)) return historySourceUrl
    const id = historyKey.replace(/^(yt:|bili:)/, '')
    if (!id) return ''
    return sourceKind === 'youtube'
      ? `https://www.youtube.com/watch?v=${id}`
      : `https://www.bilibili.com/video/${id}`
  }, [sourceKind, historySourceUrl, historyKey])

  // YouTube 源：iframe 通过 /yt-embed 中转页播放，时间轴由 postMessage 回写 store
  const youtubeId = sourceKind === 'youtube' ? (filePath || '').replace(/^yt:/, '') : ''
  const isYouTube = sourceKind === 'youtube' && !!youtubeId
  const { iframeRef: ytIframeRef, embedUrl: ytEmbedUrl } = useYouTubeEngine(
    isYouTube,
    youtubeId,
    mediaPort,
    isActive,
  )

  const handleEnded = () => {
    const st = usePlayerStore.getState()
    const endedPath = st.filePath
    if (!st.autoNextEpisode || !endedPath) return
    void findNextEpisode(endedPath).then((next) => {
      // 等待期间用户可能已手动切换文件
      if (next && usePlayerStore.getState().filePath === endedPath) void openLocalMedia(next)
    })
  }

  const {
    mediaRef,
    playError,
    converting,
    fallbackPath,
    activeMediaPath,
    stalled,
    clearPlayError,
    retryPlayback,
    transcodeNow,
  } = useMediaElement({ filePath, onEnded: handleEnded })

  // 生词库词表：已收藏的词在字幕中高亮显示
  const savedWordList = useWordStore((s) => s.words)
  const loadWords = useWordStore((s) => s.loadWords)
  const savedWords = useMemo(
    () => new Set(savedWordList.map((w) => w.word.toLowerCase())),
    [savedWordList],
  )
  useEffect(() => {
    void loadWords()
  }, [loadWords])

  // 生词高亮判定：词形大小写与所有格统一归一化后再比较
  const isSavedWord = useCallback(
    (part: string) => {
      let clean = part.toLowerCase().replace(/[^a-z0-9\-']/g, '')
      if (clean.endsWith("'s")) clean = clean.slice(0, -2)
      return clean.length > 1 && savedWords.has(clean)
    },
    [savedWords],
  )

  const hover = useWordHover({
    mediaRef,
    isSavedWord,
    dragState: dragStateRef,
  })

  // 离开播放页时暂停媒体：播放器在路由切换后仍保留在 DOM 中，
  // 只靠 setPlaying 会被 timeupdate 再次改回播放态，必须同时停掉原生元素。
  // 同时清除悬停暂停标记，避免下次进入时鼠标移开单词又自动恢复播放。
  useEffect(() => {
    if (isActive) return
    const media = mediaRef.current
    if (media && !media.paused) media.pause()
    hover.resetHoverPause()
    hover.cancelHover()
    usePlayerStore.getState().setPlaying(false)
    // resetHoverPause/cancelHover 均为稳定回调
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, mediaRef])

  const ai = useAIPanel()
  const favorite = useFavoriteDialog()
  usePlaybackHistory(historyKey, playSession, playing)

  // 悬停词通过 ref 读取，保持回调引用稳定，配合字幕行的 memo
  const hoverRef = useRef(hover.hover)
  useEffect(() => {
    hoverRef.current = hover.hover
  })
  const requestSeek = useCallback((time: number) => {
    usePlayerStore.getState().requestSeek(time)
  }, [])
  // 字幕行播放按钮：与控制条一致，跳到句首用视频原声连续播放
  const replayCue = useCallback(
    (cue: SubtitleCue) => {
      const st = usePlayerStore.getState()
      const off = st.subtitleOffset
      const time = cue.startTime + off
      const el = mediaRef.current
      if (el) el.currentTime = time
      else st.requestSeek(time)
      hover.resetHoverPause()
      st.setPlayed(time)
      st.setPlaying(true)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mediaRef],
  )
  const openFavoriteCue = useCallback(
    (cue: SubtitleCue) => {
      const h = hoverRef.current
      favorite.open(cue, h?.sentence === cue.text ? h.word : '')
    },
    [favorite.open],
  )

  useEffect(() => {
    window.api.getMediaPort().then(setMediaPort)
  }, [])

  // 显示用字幕条数：按当前显示模式过滤后统计，与字幕面板保持一致
  const displayCount = useMemo(
    () =>
      subtitles.reduce(
        (n, s) => n + (filterSubtitleText(s.text, subtitleDisplayMode).length > 0 ? 1 : 0),
        0,
      ),
    [subtitles, subtitleDisplayMode],
  )

  const mediaUrl = !filePath
    ? ''
    : sourceKind === 'youtube'
      ? ''
      : sourceKind === 'bilibili'
        ? filePath
        : /^https?:\/\//i.test(filePath)
          ? // 订阅源视频直链始终走本地代理（复用播客页代理配置）；
            // 音频只在 http 时走代理，https 由系统网络直接流式播放
            !mediaEpisodeID || !mediaPort || (!preferProxy && filePath.startsWith('https://'))
            ? filePath
            : `http://127.0.0.1:${mediaPort}/podcast-stream?id=${mediaEpisodeID}`
          : mediaPort
            ? `http://127.0.0.1:${mediaPort}/media/${encodeURIComponent(fallbackPath || filePath)}`
            : ''

  // 动作表依赖的上下文与 UI 回调通过 ref 同步，保持 runAction 引用稳定
  const actionCtxRef = useRef<PlayerActionContext>({
    getTime: () => 0,
    getDuration: () => 0,
    seekTo: () => {},
    resetHoverPause: () => {},
    hasAIExplainOpen: () => false,
  })
  const actionUIRef = useRef<PlayerActionUI>({
    openFavorite: () => {},
    openShortcutHelp: () => {},
    explainForSubtitle: async () => {},
    closeAIExplain: () => {},
  })
  useEffect(() => {
    actionCtxRef.current = {
      getTime: () => {
        const el = mediaRef.current
        return el ? el.currentTime : usePlayerStore.getState().played
      },
      getDuration: () => {
        const el = mediaRef.current
        return el?.duration || usePlayerStore.getState().duration || 0
      },
      seekTo: (time) => {
        const st = usePlayerStore.getState()
        const el = mediaRef.current
        if (el) el.currentTime = time
        else st.requestSeek(time)
        st.setPlayed(time)
      },
      resetHoverPause: hover.resetHoverPause,
      hasAIExplainOpen: () =>
        !!ai.aiExplain && (ai.aiExplain.loading || !!ai.aiExplain.data || !!ai.aiExplain.error),
    }
    actionUIRef.current = {
      openFavorite: (sub) => favorite.open(sub),
      openShortcutHelp: () => setShowShortcutHelp(true),
      explainForSubtitle: (sub) => ai.explainForSubtitle(sub),
      closeAIExplain: () => ai.dismissExplain(),
    }
  })

  const runAction = useMemo(
    () => (action: ShortcutActionId) => {
      runPlayerAction(action, actionCtxRef.current, actionUIRef.current)
    },
    [],
  )

  usePlaybackShortcuts({
    active: isActive,
    isBlocked: () =>
      !!(
        showShortcutHelp ||
        hover.showLookup ||
        ai.aiTarget ||
        ai.aiTranslate ||
        ai.aiExplain ||
        favorite.target
      ),
    closeTopLayer: () => {
      if (showShortcutHelp) {
        setShowShortcutHelp(false)
        return true
      }
      if (hover.showLookup) {
        hover.closeLookup()
        return true
      }
      if (ai.aiExplain) {
        ai.dismissExplain()
        return true
      }
      if (ai.aiTranslate) {
        ai.dismissTranslate()
        return true
      }
      if (favorite.target) {
        favorite.close()
        return true
      }
      if (ai.aiTarget) {
        ai.closeTarget()
        return true
      }
      return false
    },
    run: runAction,
    openHelp: () => setShowShortcutHelp(true),
  })

  const openMediaFile = async (path: string) => {
    clearPlayError()
    await openLocalMedia(path)
  }

  const handleOpenFile = async () => {
    const picked = await window.api.openFile()
    if (picked) void openMediaFile(picked)
  }

  const handleLoadSrt = async () => {
    const path = await window.api.openSubtitle()
    if (path) await loadSrtFile(path)
  }

  const handleOpenInBrowser = () => {
    if (!onlineSourceUrl) return
    void window.api.openExternal(onlineSourceUrl)
  }

  // 切换 B站分 P：重新取流并替换播放源。带 cid 的 historyKey 让字幕/音轨缓存按 P 隔离。
  const handleSelectPart = async (part: BiliPartItem) => {
    if (partLoading) return
    const bvid = (historyKeyState || '').replace(/^bili:/, '').split(':')[0]
    if (!bvid) return
    setPartLoading(true)
    try {
      const res = await window.api.getBilibiliStream(bvid, part.cid)
      if (!res.ok || !res.url) {
        showToast(res.error || '切换分 P 失败', 'error')
        return
      }
      clearPlayError()
      usePlayerStore.getState().setFilePath(res.url, mediaTitle || res.title, mediaEpisodeID, {
        sourceKind: 'bilibili',
        mediaKind: 'video',
        historyKey: `bili:${bvid}:${part.cid}`,
        cover: historyCover,
        sourceUrl: `https://www.bilibili.com/video/${bvid}`,
        biliParts,
        biliCID: part.cid,
      })
      if (res.duration > 0) usePlayerStore.getState().setDuration(res.duration)
    } catch {
      showToast('切换分 P 失败', 'error')
    } finally {
      setPartLoading(false)
    }
  }

  const transcribe = (retranscribe = false) => {
    if (!filePath) return
    if (transcribing) {
      showToast('正在转录中，请稍候', 'info')
      return
    }
    void startTranscription(filePath, {
      setLabel: usePlayerStore.getState().setTranscriptionLabel,
      retranscribe,
    })
  }

  // 整份字幕翻译成中文：结果里带回双语字幕，直接 setSubtitles 刷新显示。
  const translateAll = async () => {
    const cacheKey = historyKeyState || filePath
    if (!cacheKey || subtitles.length === 0) return
    if (translating) return
    const cfg = await window.api.aiGetConfig()
    if (!cfg.hasKey) {
      showToast('请先在「设置 → 语音与 AI」中填写 API Key', 'warning')
      navigate('/settings/capability')
      return
    }
    setTranslating(true)
    showToast('正在翻译全部字幕，请稍候...', 'info')
    try {
      const res = await window.api.translateSubtitles(cacheKey)
      if (!res.ok && res.error) showToast(res.error, 'error')
      else if (res.items?.length) {
        usePlayerStore.getState().setSubtitles(res.items)
        showToast(`字幕翻译完成（${res.count - res.skipped} 句）`, 'success')
      }
    } catch {
      showToast('字幕翻译失败，请检查 AI 配置后重试', 'error')
    } finally {
      setTranslating(false)
    }
  }

  const toggleTranscriptionPause = () => {
    const paused = usePlayerStore.getState().transcriptionPaused
    const key = filePath || ''
    void window.api.setTranscriptionPaused(key, !paused)
    usePlayerStore.getState().setTranscriptionPaused(!paused)
  }

  const togglePlay = () => runAction('playPause')

  const showDeck = isAudio || focusMode
  const showTranscript = transcriptChoice?.path === filePath ? transcriptChoice.open : false
  const setTranscriptOpen = (open: boolean) => setTranscriptChoice({ path: filePath, open })
  const deckPlaying = playing && (isYouTube || (!!filePath && activeMediaPath === filePath))

  return (
    <div className={isActive ? 'pp-root' : 'hidden'}>
      <div className="pp-shell">
        <header className="pp-topbar">
          <div className="pp-topbar-left">
            <button
              type="button"
              className="pp-back"
              onClick={() => navigate(backTarget)}
              title={`返回${backLabel}`}
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="pp-heading">
              <span className="pp-eyebrow">
                {filePath ? `正在播放 · ${isAudio ? '音频' : '视频'}` : '播放器'}
              </span>
              <h1 className="pp-title" title={filePath ? title : undefined}>
                {filePath ? title : '选择一段素材开始'}
              </h1>
              {filePath && (
                <div className="pp-meta">
                  <span>{isAudio ? '音频' : '视频'}</span>
                  {duration > 0 && (
                    <>
                      <span className="pp-meta-dot">·</span>
                      <span>{formatClockTime(duration)}</span>
                    </>
                  )}
                  {displayCount > 0 && (
                    <>
                      <span className="pp-meta-dot">·</span>
                      <span>{displayCount} 条字幕</span>
                    </>
                  )}
                  {subtitleOffset !== 0 && (
                    <>
                      <span className="pp-meta-dot">·</span>
                      <span>偏移 {subtitleOffset.toFixed(1)}s</span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="pp-top-actions">
            {sourceKind === 'bilibili' && biliParts.length > 1 && (
              <BiliPartPicker
                parts={biliParts}
                currentCID={biliCID}
                loading={partLoading}
                onSelect={(part) => void handleSelectPart(part)}
              />
            )}
            {onlineSourceUrl && (
              <button
                type="button"
                className="pp-ghost-btn"
                onClick={handleOpenInBrowser}
                title="在系统浏览器中打开原视频"
              >
                <ExternalLink />
                <span>浏览器打开</span>
              </button>
            )}
            {filePath && (
              <div className="relative">
                <button
                  type="button"
                  className="pp-ghost-btn"
                  title="字幕显示"
                  aria-haspopup="menu"
                  aria-expanded={subtitleMenuOpen}
                  onClick={(e) => {
                    e.stopPropagation()
                    setSubtitleMenuOpen((open) => !open)
                  }}
                >
                  <Captions />
                  <span>
                    {subtitleDisplayMode === 'off'
                      ? '字幕已隐藏'
                      : `字幕 · ${SUBTITLE_MODE_LABELS[subtitleDisplayMode]}`}
                  </span>
                </button>
                {subtitleMenuOpen && (
                  <div
                    className="pp-menu"
                    role="menu"
                    aria-label="字幕显示"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {SUBTITLE_MODES.map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={subtitleDisplayMode === mode}
                        className="pp-menu-item"
                        onClick={() => {
                          usePlayerStore.getState().setSubtitleDisplayMode(mode)
                          setSubtitleMenuOpen(false)
                          // 选「中」但字幕还没有中文时，自动触发整份翻译；翻译中或有中文则不重复触发
                          const hasChinese = subtitles.some(
                            (s) => filterSubtitleText(s.text, 'zh').length > 0,
                          )
                          if (
                            mode === 'zh' &&
                            subtitles.length > 0 &&
                            !hasChinese &&
                            !translating
                          ) {
                            void translateAll()
                          }
                        }}
                      >
                        <span className="flex w-4 justify-center">
                          {subtitleDisplayMode === mode && <Check className="h-3.5 w-3.5" />}
                        </span>
                        <span>{SUBTITLE_MODE_LABELS[mode]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {filePath && (
              <button
                type="button"
                className="pp-ghost-btn"
                onClick={handleLoadSrt}
                title="加载 SRT 字幕"
              >
                <Subtitles />
                <span>导入字幕</span>
              </button>
            )}
            <button
              type="button"
              className="pp-ghost-btn"
              onClick={() => setShowShortcutHelp(true)}
              title="快捷键帮助"
            >
              <Keyboard />
              <span>快捷键</span>
            </button>
          </div>
        </header>

        {filePath ? (
          <div className={`pp-main ${showTranscript ? '' : 'pp-main--solo'}`}>
            <section className="pp-left">
              <VideoStage
                hidden={showDeck}
                filePath={filePath}
                title={title}
                mediaRef={mediaRef}
                mediaUrl={mediaUrl}
                isYouTube={isYouTube}
                ytIframeRef={ytIframeRef}
                ytEmbedUrl={ytEmbedUrl}
                converting={converting}
                playError={playError}
                stalled={stalled}
                onRetryPlayback={retryPlayback}
                onTranscode={transcodeNow}
                onTogglePlay={togglePlay}
                onAction={runAction}
                onHelp={() => setShowShortcutHelp(true)}
                aiActive={!!ai.aiTarget}
                renderWords={hover.renderWords}
              />

              {showDeck && (
                <AudioStage
                  isAudio={isAudio}
                  ext={ext}
                  title={title}
                  filePath={filePath}
                  converting={converting}
                  playError={playError}
                  deckPlaying={deckPlaying}
                  onTogglePlay={togglePlay}
                  onAction={runAction}
                  onHelp={() => setShowShortcutHelp(true)}
                  aiActive={!!ai.aiTarget}
                  renderWords={hover.renderWords}
                />
              )}

              {/* 舞台右侧的字幕面板开关：文字直接说明动作，不混入字幕显示状态 */}
              <button
                type="button"
                className="pp-transcript-fab"
                title={showTranscript ? '收起字幕面板' : '展开字幕面板'}
                aria-label={showTranscript ? '收起字幕面板' : '展开字幕面板'}
                aria-expanded={showTranscript}
                onClick={() => setTranscriptOpen(!showTranscript)}
              >
                <Captions className="h-4 w-4" />
                <span className="pp-transcript-fab-label">
                  {Array.from(showTranscript ? '收起' : '展开').map((ch, i) => (
                    <span key={i}>{ch}</span>
                  ))}
                </span>
              </button>
            </section>

            {showTranscript && (
              <TranscriptPanel
                listRef={subtitleListRef}
                dragStateRef={dragStateRef}
                onSeek={requestSeek}
                onReplay={replayCue}
                onFavorite={openFavoriteCue}
                onCancelHover={() => {
                  hover.resetHoverPause()
                  hover.cancelHover()
                }}
                onImportSrt={() => void handleLoadSrt()}
                onTranscribe={transcribe}
                onTranslateAll={() => void translateAll()}
                translating={translating}
                onExport={() => void exportSubtitles()}
                onRetranscribe={() => transcribe(true)}
                onTogglePause={toggleTranscriptionPause}
                transcribing={transcribing}
                transcribingLabel={transcribingLabel}
                transcriptionProgress={transcriptionProgress}
                transcriptionMetrics={transcriptionMetrics}
                transcriptionPaused={transcriptionPaused}
                renderWords={hover.renderWords}
              />
            )}
          </div>
        ) : (
          <div className="pp-empty">
            <div className="pp-empty-card">
              <div className="pp-empty-icon">
                <AudioLines className="h-7 w-7" />
              </div>
              <h2 className="pp-empty-title">播放器空闲</h2>
              <p className="pp-empty-text">
                打开本地视频或音频，或从文件库选择一条素材，开始精听。
              </p>
              <div className="pp-empty-actions">
                <button type="button" className="pp-primary-btn" onClick={handleOpenFile}>
                  选择文件
                </button>
                <button type="button" className="pp-ghost-btn" onClick={() => navigate(backTarget)}>
                  返回{backLabel}
                </button>
              </div>
              {recentEntries.length > 0 && (
                <div className="pp-empty-recent">
                  <div className="pp-empty-recent-title">从最近播放继续</div>
                  <ul className="pp-empty-recent-list">
                    {recentEntries.map((item) => (
                      <li key={item.path}>
                        <button
                          type="button"
                          className="pp-empty-recent-item"
                          onClick={() => void openLocalMedia(item.path)}
                          title={item.path}
                        >
                          <span className="pp-empty-recent-icon">
                            {item.type === 'audio' ? (
                              <FileAudio className="h-4 w-4" />
                            ) : (
                              <FileVideo className="h-4 w-4" />
                            )}
                          </span>
                          <span className="pp-empty-recent-name">{item.name}</span>
                          {!!item.lastPosition && item.lastPosition > 0 && (
                            <span className="pp-empty-recent-meta">
                              {formatClockTime(item.lastPosition)}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {hover.hover && (
          <WordHoverCard
            word={hover.hover.word}
            sentence={hover.hover.sentence}
            anchor={hover.hover.anchor}
            onMouseEnter={hover.keepHover}
            onMouseLeave={hover.scheduleHideHover}
            onAdded={loadWords}
          />
        )}

        {hover.showLookup && hover.selectedWord && (
          <WordLookupModal
            word={hover.selectedWord}
            sentence={hover.currentSentence}
            onClose={() => {
              hover.closeLookup()
              void loadWords()
            }}
          />
        )}

        <AISentencePanel
          aiTarget={ai.aiTarget}
          aiTranslate={ai.aiTranslate}
          aiExplain={ai.aiExplain}
          onTranslate={() => void ai.translate()}
          onExplain={() => void ai.explain()}
          onCloseTarget={ai.closeTarget}
          onDismissExplain={ai.dismissExplain}
        />

        <ShortcutHelpDialog open={showShortcutHelp} onClose={() => setShowShortcutHelp(false)} />

        <FavoriteDialog dialog={favorite} filePath={filePath} />
      </div>
    </div>
  )
}
