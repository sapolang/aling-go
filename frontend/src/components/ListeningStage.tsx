import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Captions,
  CaptionsOff,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Repeat1,
  RotateCcw,
  X,
} from 'lucide-react'
import CenterRings from './CenterRings'
import TranscriptRow from './TranscriptRow'
import { usePlayerStore } from '@/stores/playerStore'
import '../pages/Player.css'

const RATES = [0.8, 1, 1.2, 1.5]

interface ListeningStageProps {
  title: string
  /** 当前句在全文中属于第几段（用于提示进度） */
  paragraphLabel?: string
  total: number
  index: number
  sentence: string
  /** 全文逐句文本，用于右侧字幕栏 */
  sentences: string[]
  /** 逐句中文译文（与 sentences 等长，未翻的为空串），由听力翻译 hook 提供 */
  translations?: string[]
  playing: boolean
  loading: boolean
  rate: number
  /** 单句循环 */
  loop: boolean
  engineLabel?: string
  onToggle: () => void
  onPrev: () => void
  onNext: () => void
  onReplay: () => void
  onRateChange: (rate: number) => void
  onSeek: (index: number) => void
  /** 点击字幕栏中的句子时跳转 */
  onSelect: (index: number) => void
  onToggleLoop: () => void
}

/**
 * 盲听阶段：复用播放页的舞台、控制条和字幕面板视觉，
 * 底层仍是逐句 TTS，默认隐藏原文，可逐句回听与揭示。
 */
export default function ListeningStage({
  title,
  paragraphLabel,
  total,
  index,
  sentence,
  sentences,
  translations,
  playing,
  loading,
  rate,
  loop,
  engineLabel,
  onToggle,
  onPrev,
  onNext,
  onReplay,
  onRateChange,
  onSeek,
  onSelect,
  onToggleLoop,
}: ListeningStageProps) {
  // 与播放器共用字幕缩放设置，保持两个界面字幕字号一致
  const fontScale = usePlayerStore((s) => s.subtitleFontScale)
  const [revealed, setRevealed] = useState(false)
  const [showTranscript, setShowTranscript] = useState(false)
  const [showMore, setShowMore] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!showMore) return
    const onPointerDown = (e: MouseEvent) => {
      if (moreRef.current?.contains(e.target as Node)) return
      setShowMore(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMore(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [showMore])

  // 字幕栏打开时，让当前句始终可见
  useEffect(() => {
    if (!showTranscript) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-sentence-index="${index}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [index, showTranscript])

  const progress = total > 0 ? ((index + 1) / total) * 100 : 0
  const currentTranslation = translations?.[index]?.trim() ?? ''

  return (
    <div className="pp-root flex min-h-0 flex-1 flex-col">
      <div className="pp-shell">
        <div className={`pp-main ${showTranscript ? '' : 'pp-main--solo'}`}>
          <section className="pp-left">
            <div
              className={`pp-stage pp-stage--audio ${playing ? 'is-playing' : ''}`}
              onClick={onToggle}
            >
              <div className="pp-deck-body pp-audio-body">
                <div className="pp-deck-top">
                  <span className="pp-eyebrow">盲听精听</span>
                  <span className="pp-badge">{loop ? 'LOOP' : 'TTS'}</span>
                </div>
                <h2 className="pp-deck-title">
                  {title}
                  {paragraphLabel ? ` · ${paragraphLabel}` : ''}
                </h2>
                <div className="pp-deck-center">
                  <CenterRings playing={playing} inline />
                  <div
                    className="pp-deck-sentence"
                    style={{ visibility: revealed ? 'hidden' : 'visible' }}
                  >
                    <button
                      type="button"
                      className="pp-deck-idle"
                      onClick={(e) => {
                        e.stopPropagation()
                        setRevealed(true)
                      }}
                    >
                      听不清？点击显示底部字幕
                    </button>
                  </div>
                </div>
              </div>

              {revealed && (
                <div className="pp-listen-caption" aria-live="polite">
                  {sentence || '当前没有可播放的句子'}
                  {currentTranslation && (
                    <span className="pp-listen-caption-zh">{currentTranslation}</span>
                  )}
                </div>
              )}

              <div
                className="pp-video-controls"
                style={{ opacity: 1, pointerEvents: 'auto' }}
                title={engineLabel || 'TTS'}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="pp-time-row pp-time-row--stage">
                  <span>{total > 0 ? index + 1 : 0}</span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, total - 1)}
                    value={total > 0 ? index : 0}
                    onChange={(e) => onSeek(Number(e.target.value))}
                    disabled={total === 0}
                    className="pp-range"
                    style={{ '--pp-progress': `${progress}%` } as CSSProperties}
                    aria-label="听力进度"
                  />
                  <span>{total}</span>
                </div>

                <div className="pp-transport pp-transport--video">
                  <button
                    type="button"
                    className="pp-icon-btn"
                    title="上一句（← / A）"
                    aria-label="上一句"
                    onClick={onPrev}
                    disabled={total === 0}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="pp-play pp-play--sm"
                    title={playing ? '暂停（空格）' : '播放（空格）'}
                    aria-label={playing ? '暂停' : '播放'}
                    onClick={onToggle}
                    disabled={total === 0}
                  >
                    {loading ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : playing ? (
                      <Pause className="h-5 w-5" />
                    ) : (
                      <Play className="ml-0.5 h-5 w-5" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="pp-icon-btn"
                    title="下一句（→ / D）"
                    aria-label="下一句"
                    onClick={onNext}
                    disabled={total === 0}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>

                  <div className="pp-more-wrap" ref={moreRef}>
                    <button
                      type="button"
                      className={`pp-icon-btn ${showMore ? 'is-active' : ''}`}
                      title="更多控制"
                      aria-label="更多控制"
                      aria-expanded={showMore}
                      onClick={() => setShowMore((v) => !v)}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {showMore && (
                      <div className="pp-more-panel" role="group" aria-label="听力播放控制">
                        <div className="pp-more-grid">
                          <button
                            type="button"
                            className={`pp-tool ${loop ? 'is-active' : ''}`}
                            onClick={onToggleLoop}
                          >
                            <Repeat1 className="h-3.5 w-3.5" />
                            循环当前句
                          </button>
                          <button
                            type="button"
                            className="pp-tool"
                            onClick={() => {
                              onReplay()
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            重播当前句
                          </button>
                          {RATES.map((value) => (
                            <button
                              type="button"
                              key={value}
                              className={`pp-tool ${
                                Math.abs(rate - value) < 0.001 ? 'is-active' : ''
                              }`}
                              onClick={() => onRateChange(value)}
                            >
                              <Gauge className="h-3.5 w-3.5" />
                              倍速 {value}x
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="pp-pin pp-caption-toggle pp-caption-toggle--solo"
                  title={revealed ? '隐藏底部字幕' : '显示底部字幕'}
                  aria-label={revealed ? '隐藏底部字幕' : '显示底部字幕'}
                  aria-pressed={revealed}
                  disabled={total === 0}
                  onClick={(e) => {
                    e.stopPropagation()
                    setRevealed((v) => !v)
                  }}
                >
                  {revealed ? (
                    <Captions className="h-4 w-4" />
                  ) : (
                    <CaptionsOff className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
            {/* 舞台右缘：完整字幕列表 */}
            <button
              type="button"
              className="pp-transcript-fab"
              title={showTranscript ? '收起字幕列表' : '展开字幕列表'}
              aria-label={showTranscript ? '收起字幕列表' : '展开字幕列表'}
              aria-expanded={showTranscript}
              onClick={() => setShowTranscript((v) => !v)}
            >
              <Captions className="h-4 w-4" />
              <span className="pp-transcript-fab-label">
                {Array.from(showTranscript ? '收起' : '列表').map((ch, i) => (
                  <span key={i}>{ch}</span>
                ))}
              </span>
            </button>
          </section>

          {showTranscript && (
            <aside className="pp-transcript">
              <header className="pp-transcript-head">
                <div className="pp-transcript-heading">
                  <Captions />
                  <span className="pp-transcript-title">听力字幕</span>
                  <span className="pp-transcript-count">{total}</span>
                </div>
                <button
                  type="button"
                  className="pp-icon-btn"
                  title="关闭字幕栏"
                  aria-label="关闭字幕栏"
                  onClick={() => setShowTranscript(false)}
                >
                  <X className="h-4 w-4" />
                </button>
              </header>
              <div className="pp-transcript-hint">点击任意句跳转，播放时自动跟随</div>
              <div className="pp-transcript-viewport">
                <div className="pp-transcript-body" ref={listRef}>
                  {sentences.length === 0 ? (
                    <p className="px-3 py-4 text-xs" style={{ color: 'var(--pp-dim)' }}>
                      暂无字幕内容
                    </p>
                  ) : (
                    sentences.map((text, i) => {
                      const zh = translations?.[i]?.trim() ?? ''
                      return (
                        <TranscriptRow
                          key={i}
                          label={String(i + 1)}
                          isActive={i === index}
                          isPast={i < index}
                          fontScale={fontScale}
                          dataSentenceIndex={i}
                          onClick={() => onSelect(i)}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return
                            e.preventDefault()
                            onSelect(i)
                          }}
                        >
                          <>
                            {text}
                            {zh && <span className="pp-cue-zh">{zh}</span>}
                          </>
                        </TranscriptRow>
                      )
                    })
                  )}
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  )
}
