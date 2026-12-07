import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Captions,
  Download,
  FileDown,
  Loader2,
  MoreHorizontal,
  Play,
  RotateCcw,
  X as XIcon,
} from 'lucide-react'
import { usePlayerStore } from '@/stores/playerStore'
import { useShortcutHints } from '@/stores/shortcutStore'
import type { SubtitleCue, SubtitleListHandle } from '@/components/SubtitleList'
import SubtitleList from '@/components/SubtitleList'
import { showPlayerHud } from '@/components/PlayerHud'
import { VocabExtractPanel } from '@/components/VocabExtractPanel'
import { filterSubtitleText } from './constants'

interface TranscriptPanelProps {
  listRef: RefObject<SubtitleListHandle>
  /** 与悬停查词共享：拖选期间不弹释义 */
  dragStateRef: MutableRefObject<{ active: boolean; anchor: number; current: number }>
  onSeek: (time: number) => void
  onReplay: (cue: SubtitleCue) => void
  onFavorite: (cue: SubtitleCue) => void
  onCancelHover: () => void
  onImportSrt: () => void
  onTranscribe: () => void
  onTranslateAll: () => void
  translating: boolean
  onExport: () => void
  onRetranscribe: () => void
  onTogglePause: () => void
  transcribing: boolean
  transcribingLabel: string
  transcriptionProgress: number
  transcriptionMetrics: {
    stage: string
    firstSegmentDelay: number
    realtimeRate: number
    lagSeconds: number
    recognizedUntil: number
    cacheHits: number
    cacheMisses: number
  } | null
  transcriptionPaused: boolean
  renderWords: (text: string, sentence: string, keyPrefix: string) => ReactNode
}

/** 把后端阶段映射成用户可读文案 */
const STAGE_LABEL: Record<string, string> = {
  loading: '准备音频',
  first: '识别首段',
  streaming: '持续识别',
}

/** 右侧字幕面板：头部菜单、自动跟随、拖选成段循环与字幕列表 */
export default function TranscriptPanel({
  listRef,
  dragStateRef,
  onSeek,
  onReplay,
  onFavorite,
  onCancelHover,
  onImportSrt,
  onTranscribe,
  onTranslateAll,
  translating,
  onExport,
  onRetranscribe,
  onTogglePause,
  transcribing,
  transcribingLabel,
  transcriptionProgress,
  transcriptionMetrics,
  transcriptionPaused,
  renderWords,
}: TranscriptPanelProps) {
  const subtitles = usePlayerStore((s) => s.subtitles)
  const played = usePlayerStore((s) => s.played)
  // 后端的 lagSeconds 只按转录启动时的播放头计算，正常播放时不随进度增长。
  // 这里用当前播放位置和已识别截止点实时重算，才能反映真实滞后。
  const liveLag =
    transcriptionMetrics && played > transcriptionMetrics.recognizedUntil
      ? played - transcriptionMetrics.recognizedUntil
      : 0
  const subtitleOffset = usePlayerStore((s) => s.subtitleOffset)
  const fontScale = usePlayerStore((s) => s.subtitleFontScale)
  const displayMode = usePlayerStore((s) => s.subtitleDisplayMode)
  const hoverPause = usePlayerStore((s) => s.hoverPause)
  const shortcutHint = useShortcutHints()
  const loopStart = usePlayerStore((s) => s.loopStart)
  const loopEnd = usePlayerStore((s) => s.loopEnd)
  const mediaPath = usePlayerStore((s) => s.filePath)
  const historyKey = usePlayerStore((s) => s.historyKey)
  const subtitlePath = usePlayerStore((s) => s.subtitlePath)
  // 字幕源标识：切文件或导入新字幕时才变，流式追加不会变
  const subtitleSourceKey = `${mediaPath ?? ''}|${subtitlePath ?? ''}`

  const [showSubMenu, setShowSubMenu] = useState(false)
  const [autoFollow, setAutoFollow] = useState(true)
  const [dragRange, setDragRange] = useState<{ start: number; end: number } | null>(null)

  // 按显示模式派生字幕：过滤中/英文行，过滤后无内容的条目在列表中隐藏
  const displaySubtitles = useMemo(
    () =>
      subtitles
        .map((s) => ({ ...s, displayText: filterSubtitleText(s.text, displayMode) }))
        .filter((s) => s.displayText.length > 0),
    [subtitles, displayMode],
  )

  // 还没有中文行的句数：部分缺译时也应该提示并允许补翻
  const missingChinese = useMemo(
    () =>
      subtitles.filter(
        (s) =>
          filterSubtitleText(s.text, 'en').length > 0 &&
          filterSubtitleText(s.text, 'zh').length === 0,
      ).length,
    [subtitles],
  )

  // 「全部」模式下仍有缺译句时提示，避免误以为翻译功能失灵
  const noTranslation = displayMode === 'all' && missingChinese > 0

  // 当前循环区间覆盖的字幕行，用于在列表中持续高亮
  const loopRange = useMemo(() => {
    if (loopStart === null || loopEnd === null) return null
    let start = -1
    let end = -1
    displaySubtitles.forEach((s, i) => {
      if (s.endTime + subtitleOffset > loopStart && s.startTime + subtitleOffset < loopEnd) {
        if (start === -1) start = i
        end = i
      }
    })
    return start === -1 ? null : { start, end }
  }, [loopStart, loopEnd, subtitleOffset, displaySubtitles])

  // 拖选结束：选多行成段循环，单行保持原来的跳转行为
  const finalizeRef = useRef<() => void>(() => {})
  useEffect(() => {
    finalizeRef.current = () => {
      const drag = dragStateRef.current
      if (!drag.active) return
      dragStateRef.current = { active: false, anchor: -1, current: -1 }
      const start = Math.min(drag.anchor, drag.current)
      const end = Math.max(drag.anchor, drag.current)
      setDragRange(null)
      onCancelHover()
      const a = displaySubtitles[start]
      const b = displaySubtitles[end]
      if (!a || !b) return
      const st = usePlayerStore.getState()
      const off = st.subtitleOffset
      if (end > start) {
        st.setLoop(a.startTime + off, b.endTime + off)
        st.requestSeek(a.startTime + off)
        st.setPlaying(true)
        showPlayerHud(`已循环第 ${start + 1}–${end + 1} 句`)
      } else {
        st.requestSeek(a.startTime + off)
      }
    }
  })

  useEffect(() => {
    const onUp = () => finalizeRef.current()
    window.addEventListener('mouseup', onUp)
    return () => window.removeEventListener('mouseup', onUp)
  }, [])

  // 切换文件或字幕源时重新开启自动跟随；流式转录追加时不打断用户浏览
  useEffect(() => {
    setAutoFollow(true)
  }, [subtitleSourceKey])

  useEffect(() => {
    if (!showSubMenu) return
    const close = () => setShowSubMenu(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSubMenu(false)
    }
    document.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [showSubMenu])

  const resumeFollow = () => {
    setAutoFollow(true)
    listRef.current?.scrollToCurrent()
  }

  // 与 renderWords 一起保持稳定引用，配合 SubtitleList 的行级 memo 减少重渲染
  const renderText = useCallback(
    (cue: SubtitleCue) => renderWords(cue.displayText, cue.text, `cue-${cue.id}`),
    [renderWords],
  )

  const handleCueDragStart = useCallback(
    (idx: number) => {
      dragStateRef.current = { active: true, anchor: idx, current: idx }
      setDragRange({ start: idx, end: idx })
      onCancelHover()
    },
    [dragStateRef, onCancelHover],
  )

  const handleCueDragHover = useCallback(
    (idx: number) => {
      if (!dragStateRef.current.active) return
      dragStateRef.current.current = idx
      const anchor = dragStateRef.current.anchor
      setDragRange({ start: Math.min(anchor, idx), end: Math.max(anchor, idx) })
    },
    [dragStateRef],
  )

  return (
    <aside className="pp-transcript">
      <div className="pp-transcript-head">
        <div className="pp-transcript-heading">
          <Captions />
          <span className="pp-transcript-title">字幕</span>
          {displaySubtitles.length > 0 && (
            <span className="pp-transcript-count">{displaySubtitles.length}</span>
          )}
          {transcribing && (
            <span
              className="pp-transcribing-chip"
              role="status"
              title={
                transcriptionMetrics
                  ? `实时倍率 ${transcriptionMetrics.realtimeRate.toFixed(1)}x · 缓存命中 ${transcriptionMetrics.cacheHits} 窗`
                  : undefined
              }
            >
              <Loader2 className={`h-3 w-3 ${transcriptionPaused ? '' : 'animate-spin'}`} />
              <span className="pp-transcribing-text">
                Whisper{' '}
                {transcriptionMetrics?.stage
                  ? STAGE_LABEL[transcriptionMetrics.stage] || transcribingLabel
                  : transcribingLabel}
                {transcriptionProgress >= 0 ? ` ${transcriptionProgress}%` : ''}
                {liveLag >= 10 ? ` · 滞后 ${Math.round(liveLag)}s` : ''}
              </span>
              {transcriptionMetrics && (
                <button
                  type="button"
                  className="pp-transcript-pause-btn"
                  onClick={onTogglePause}
                  title={transcriptionPaused ? '继续识别排队窗口' : '暂停排队窗口'}
                  aria-label={transcriptionPaused ? '继续转录' : '暂停转录'}
                >
                  {transcriptionPaused ? '继续' : '暂停'}
                </button>
              )}
            </span>
          )}
          {translating && (
            <span className="pp-transcribing-chip" role="status">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span className="pp-transcribing-text">翻译字幕中</span>
            </span>
          )}
        </div>
        <div className="pp-transcript-tools">
          {subtitles.length > 0 && (
            <div className="pp-vocab-entry">
              <VocabExtractPanel
                sentences={subtitles.map((s) => s.text)}
                sourceKey={historyKey || mediaPath || ''}
                title="整理生词"
              />
            </div>
          )}
          {!autoFollow && (
            <button className="pp-text-btn" onClick={resumeFollow}>
              回到当前句
            </button>
          )}
          <div className="relative">
            <button
              className="pp-icon-btn"
              onClick={(e) => {
                e.stopPropagation()
                setShowSubMenu(!showSubMenu)
              }}
              title="字幕操作"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {showSubMenu && (
              <div className="pp-menu" onClick={(e) => e.stopPropagation()}>
                <button
                  className="pp-menu-item"
                  onClick={() => {
                    setShowSubMenu(false)
                    onExport()
                  }}
                >
                  <Download className="h-3.5 w-3.5" /> 导出 SRT
                </button>
                <button
                  className="pp-menu-item"
                  onClick={() => {
                    setShowSubMenu(false)
                    onImportSrt()
                  }}
                >
                  <FileDown className="h-3.5 w-3.5" /> 导入 SRT
                </button>
                <div className="pp-menu-section">
                  <button
                    className="pp-menu-item"
                    style={{ justifyContent: 'space-between' }}
                    title={`悬停查词时暂停${shortcutHint('hoverPause')}`}
                    onClick={() => usePlayerStore.getState().setHoverPause(!hoverPause)}
                  >
                    <span>悬停查词时暂停</span>
                    <span style={{ color: hoverPause ? 'var(--pp-accent)' : 'var(--pp-dim)' }}>
                      {hoverPause ? '开' : '关'}
                    </span>
                  </button>
                </div>
                <div className="pp-menu-section">
                  <div className="pp-menu-label">
                    <span>字幕偏移</span>
                    <span>{subtitleOffset.toFixed(1)}s</span>
                  </div>
                  <div className="pp-menu-row">
                    <button
                      title="字幕提前 0.1s（快捷键 ,）"
                      onClick={() => usePlayerStore.getState().adjustSubtitleOffset(-0.1)}
                    >
                      -0.1s
                    </button>
                    <button
                      onClick={() =>
                        usePlayerStore.getState().adjustSubtitleOffset(-subtitleOffset)
                      }
                    >
                      重置
                    </button>
                    <button
                      title="字幕延后 0.1s（快捷键 .）"
                      onClick={() => usePlayerStore.getState().adjustSubtitleOffset(0.1)}
                    >
                      +0.1s
                    </button>
                  </div>
                </div>
                {subtitles.length > 0 && (
                  <div className="pp-menu-section">
                    <button
                      className="pp-menu-item"
                      disabled={translating || transcribing}
                      onClick={() => {
                        setShowSubMenu(false)
                        onTranslateAll()
                      }}
                      title={
                        transcribing
                          ? '正在转录字幕，请完成后再翻译'
                          : '用 AI 把整份字幕翻译成中文，点「中」即可查看'
                      }
                    >
                      {translating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Captions className="h-3.5 w-3.5" />
                      )}
                      {translating ? '翻译中...' : '翻译全部字幕'}
                    </button>
                    <button
                      className="pp-menu-item"
                      onClick={() => {
                        setShowSubMenu(false)
                        onTranscribe()
                      }}
                    >
                      <Play className="h-3.5 w-3.5" /> 继续转录
                    </button>
                    <button
                      className="pp-menu-item"
                      onClick={() => {
                        setShowSubMenu(false)
                        onRetranscribe()
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> 重新转录
                    </button>
                    <button
                      className="pp-menu-item is-danger"
                      onClick={() => {
                        setShowSubMenu(false)
                        usePlayerStore.getState().setSubtitles([])
                      }}
                    >
                      <XIcon className="h-3.5 w-3.5" /> 关闭字幕
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {noTranslation || (displayMode === 'zh' && missingChinese > 0) ? (
        <div className="pp-transcript-notice" role="status">
          {translating
            ? '正在翻译字幕，完成后会自动显示中文。'
            : displayMode === 'zh'
              ? `当前还有 ${missingChinese} 句没有中文，可在字幕操作菜单点「翻译全部字幕」。`
              : `当前字幕还有 ${missingChinese} 句没有中文，可点「翻译全部字幕」补全。`}
        </div>
      ) : null}
      <SubtitleList
        ref={listRef}
        subtitles={subtitles}
        sourceKey={subtitleSourceKey}
        cues={displaySubtitles}
        played={played}
        offset={subtitleOffset}
        fontScale={fontScale}
        autoFollow={autoFollow}
        range={dragRange ?? loopRange}
        onAutoFollowChange={setAutoFollow}
        onSeek={onSeek}
        onReplay={onReplay}
        onFavorite={onFavorite}
        onDragStart={handleCueDragStart}
        onDragHover={handleCueDragHover}
        onImportSrt={onImportSrt}
        onTranscribe={onTranscribe}
        transcribing={transcribing}
        transcribingLabel={transcribingLabel}
        transcriptionProgress={transcriptionProgress}
        translating={translating}
        transcriptionDetail={
          transcriptionMetrics
            ? [
                transcriptionMetrics.firstSegmentDelay > 0
                  ? `首段 ${(transcriptionMetrics.firstSegmentDelay / 1000).toFixed(1)}s`
                  : '',
                transcriptionMetrics.realtimeRate > 0
                  ? `实时 ${transcriptionMetrics.realtimeRate.toFixed(1)}x`
                  : '',
                transcriptionMetrics.cacheHits > 0
                  ? `缓存命中 ${transcriptionMetrics.cacheHits} 窗`
                  : '',
                liveLag >= 10 ? `已滞后 ${Math.round(liveLag)}s，可暂停排队窗口` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        onShowAllSubtitles={() => usePlayerStore.getState().setSubtitleDisplayMode('all')}
        renderText={renderText}
      />
    </aside>
  )
}
