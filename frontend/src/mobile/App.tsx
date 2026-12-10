import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent,
} from 'react'
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Film,
  FolderOpen,
  Globe2,
  History,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Rss,
  Search,
  X,
} from 'lucide-react'
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from 'pdfjs-dist'
import { CJK_RE, patchCjkText, type CjkTextItem } from './pdfCjk'
import {
  api,
  articleAudioURL,
  authenticate,
  bilibiliEmbedURL,
  clearStoredCode,
  feedImageURL,
  getStoredCode,
  logout,
  mediaURL,
  podcastStreamURL,
  setUnauthorizedHandler,
  thumbnailURL,
  youtubeEmbedURL,
  type ArticleCategory,
  type ArticleDetail,
  type ArticleItem,
  type BiliPart,
  type DictBook,
  type DictEntry,
  type Feed,
  type FeedEpisode,
  type HistoryEntry,
  type LibraryFile,
  type PlaybackInput,
  type ReadResult,
  type SubtitleItem,
  type Word,
} from './api'
import { usePlaybackProgress } from './usePlaybackProgress'
import { getSpeakingKey, speak, stopSpeaking } from './tts'

type Tab = 'library' | 'words' | 'history' | 'feeds'

// 推入层用判别联合表示，返回行为由 kind 决定：媒体层最小化续播，其余层直接关闭。
type Layer =
  | { kind: 'player'; file: LibraryFile; title: string }
  | { kind: 'read'; file: LibraryFile; title: string }
  | { kind: 'episode'; episode: FeedEpisode; title: string }
  | { kind: 'episodeList'; feed: Feed; title: string }
  | { kind: 'dictBooks'; title: string }
  | { kind: 'dictRecite'; book: DictBook; title: string }
  | { kind: 'articleList'; title: string }
  | { kind: 'articleRead'; article: ArticleItem; title: string }

const pageMeta: Record<Tab, { title: string; subtitle: string }> = {
  library: { title: '素材', subtitle: '随手听，随时学' },
  words: { title: '生词', subtitle: '积累每一个新词' },
  history: { title: '记录', subtitle: '最近的学习轨迹' },
  feeds: { title: '订阅', subtitle: '你关注的节目' },
}

const tabItems = [
  { key: 'library' as Tab, label: '素材', icon: FolderOpen },
  { key: 'words' as Tab, label: '生词', icon: BookOpen },
  { key: 'history' as Tab, label: '记录', icon: History },
  { key: 'feeds' as Tab, label: '订阅', icon: Rss },
]

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

// ---------- 长按查词：文章正文与字幕共用底部查词卡片 ----------
type LookupHandler = (word: string, sentence: string, onSaved?: (word: string) => void) => void
const WordLookupContext = createContext<LookupHandler>(() => {})
function useWordLookup() {
  return useContext(WordLookupContext)
}

// ECDICT 标签码 → 中文考试标签，与桌面端 WordHoverCard 保持一致。
const WORD_TAG_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: '四级',
  cet6: '六级',
  ky: '考研',
  toefl: '托福',
  ielts: '雅思',
}
function wordTagLabels(tag: string) {
  return tag
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((t) => WORD_TAG_LABELS[t.toLowerCase()] || t)
}
// 把 "n. 苹果" 拆成词性 + 释义。
function splitWordPos(line: string) {
  const m = line.match(/^([a-z]+\.)\s*(.*)$/i)
  return m ? { pos: m[1], text: m[2] } : { pos: '', text: line }
}

// 单词查词状态按 DOM 节点存，避免字幕随播放刷新时定时器丢失。
const LOOKUP_LONG_PRESS_MS = 420
const LOOKUP_MOVE_TOLERANCE = 14
const wordLookupState = new WeakMap<
  Element,
  {
    timer: number | null
    x: number
    y: number
    scrollX: number
    scrollY: number
    startAt: number
    fired: boolean
    moved: boolean
  }
>()
// 生成单词查词事件：长按 420ms 或点击都能打开查词卡片。
// 移动端长按单词时浏览器会发 pointercancel / contextmenu，不能据此取消计时器，
// 只靠位移判断是否在滚动；fired 标记避免长按后紧接着的 click 重复打开。
function lookupWordProps(onLookup: () => void) {
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const el = e.currentTarget
      wordLookupState.set(el, {
        timer: null,
        x: e.clientX,
        y: e.clientY,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        startAt: Date.now(),
        fired: false,
        moved: false,
      })
      const st = wordLookupState.get(el)!
      st.timer = window.setTimeout(() => {
        if (st.moved) return
        st.fired = true
        st.timer = null
        onLookup()
      }, LOOKUP_LONG_PRESS_MS)
    },
    onPointerMove: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      // 明显滑动视为滚动，取消长按；14px 容忍手指轻微抖动。
      // moved 必须一直保留到 click，避免滚动结束时浏览器补发的 click 打开查词。
      if (
        st &&
        !st.moved &&
        (Math.abs(e.clientX - st.x) > LOOKUP_MOVE_TOLERANCE ||
          Math.abs(e.clientY - st.y) > LOOKUP_MOVE_TOLERANCE)
      ) {
        st.moved = true
        if (st.timer !== null) {
          window.clearTimeout(st.timer)
          st.timer = null
        }
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      if (st && st.timer !== null) {
        window.clearTimeout(st.timer)
        st.timer = null
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      if (!st) return
      // 滚动会触发 pointercancel，并可能伴随页面滚动；这种要取消长按并抑制后续 click。
      // 若只是系统选词菜单抢走长按，位移和滚动都没变，保留定时器让查词照常弹出。
      const scrolled = window.scrollX !== st.scrollX || window.scrollY !== st.scrollY
      const earlyCancel = Date.now() - st.startAt < 120
      if (st.moved || scrolled || earlyCancel) {
        st.moved = true
        if (st.timer !== null) {
          window.clearTimeout(st.timer)
          st.timer = null
        }
      }
    },
    // 阻止系统长按弹出的选词菜单，否则手势会被系统接管。
    onContextMenu: (e: ReactMouseEvent<HTMLSpanElement>) => e.preventDefault(),
    // 点击兜底：长按没被系统识别时点一下也能查词；滑动和长按后的 click 不再重复。
    onClick: (e: ReactMouseEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      e.stopPropagation()
      if (!st || st.moved || st.fired) {
        if (st) {
          st.moved = false
          st.fired = false
        }
        return
      }
      onLookup()
    },
  }
}

// 手机端查词卡片：底部抽屉，展示词典详情并支持朗读与收藏。
function WordLookupSheet({
  word,
  sentence,
  onSaved,
  onClose,
}: {
  word: string
  sentence: string
  onSaved?: (word: string) => void
  onClose: () => void
}) {
  const [entry, setEntry] = useState<DictEntry | null>(null)
  const [loading, setLoading] = useState(true)
  const [exists, setExists] = useState(false)
  const [added, setAdded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    Promise.all([api.dictLookup(word), api.words()])
      .then(([e, words]) => {
        if (cancelled) return
        setEntry(e)
        const key = (e?.word || word).toLowerCase()
        setExists(words.some((w) => w.word.toLowerCase() === key))
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '查询失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [word])

  const handleSave = async () => {
    if (!entry || exists || added || saving) return
    const today = new Date().toISOString().split('T')[0]
    setSaving(true)
    try {
      await api.addWords([
        {
          word: entry.word,
          definition: entry.translation + (entry.definition ? '\n' + entry.definition : ''),
          phonetic: entry.phonetic,
          example: sentence,
          tags: entry.tag,
          level: 1,
          next_review: today,
          repetitions: 0,
          efactor: 2.5,
          interval: 0,
        },
      ])
      setAdded(true)
      onSaved?.(entry.word)
    } catch (err) {
      setError(err instanceof Error ? err.message : '收藏失败')
    } finally {
      setSaving(false)
    }
  }

  const marked = added || exists
  const tags = entry ? wordTagLabels(entry.tag || '') : []
  const lines = (entry?.translation || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  return (
    <div
      className="m-word-sheet"
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div className="m-word-sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="m-word-sheet-head">
          <span>查词</span>
          <button type="button" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {loading ? (
          <p className="m-hint">查询中…</p>
        ) : error ? (
          <p className="m-error">{error}</p>
        ) : entry ? (
          <>
            <div className="m-word-sheet-word">
              <strong>{entry.word}</strong>
              {entry.phonetic && <span className="m-phonetic">/{entry.phonetic}/</span>}
              <button
                type="button"
                className="m-speak"
                aria-label="朗读单词"
                data-active={getSpeakingKey() === `lookup-${entry.word}`}
                onClick={() => void speak(entry.word, `lookup-${entry.word}`)}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
                </svg>
              </button>
              <button
                type="button"
                className="m-word-sheet-star"
                aria-label={marked ? '已在生词本' : '收藏到生词本'}
                disabled={marked || saving}
                onClick={() => void handleSave()}
              >
                {marked ? '★ 已收藏' : saving ? '收藏中…' : '☆ 收藏'}
              </button>
            </div>
            {(tags.length > 0 || entry.pos) && (
              <div className="m-word-sheet-tags">
                {entry.pos && <span className="m-word-sheet-pos">{entry.pos}</span>}
                {tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            )}
            {lines.length > 0 && (
              <div className="m-word-sheet-lines">
                {lines.map((line, i) => {
                  const { pos, text } = splitWordPos(line)
                  return (
                    <p key={i}>
                      {pos && <span className="m-word-sheet-pos">{pos}</span>}
                      {text}
                    </p>
                  )
                })}
              </div>
            )}
            {entry.definition && <p className="m-word-sheet-def">{entry.definition}</p>}
          </>
        ) : (
          <p className="m-hint">词典未收录该词</p>
        )}
      </div>
    </div>
  )
}

// 字幕文本按换行拆成原文与译文：翻译过的字幕是 "原文\n译文"，
// 前半句用正常字重，译文用弱化样式独占一行，避免整段挤在一起。
function SubtitleText({ text, focus = false }: { text: string; focus?: boolean }) {
  const openLookup = useWordLookup()
  const [original, ...rest] = text.split('\n')
  const translation = rest.join('\n').trim()
  return (
    <span className={focus ? 'm-subtitle-text m-subtitle-text-focus' : 'm-subtitle-text'}>
      <span className="m-subtitle-original">
        {original.split(/(\s+)/).map((part, i) => {
          const clean = part.replace(/[^a-zA-Z\-']/g, '')
          if (clean.length < 2) return <span key={i}>{part}</span>
          return (
            <span
              key={i}
              className="m-lookup-word"
              {...lookupWordProps(() => openLookup(clean, original))}
            >
              {part}
            </span>
          )
        })}
      </span>
      {translation && <span className="m-subtitle-translation">{translation}</span>}
    </span>
  )
}

// 自建播放控件，替换浏览器原生 controls。进度、状态全部从媒体元素同步，
// 与迷你条共用同一个 ref，因此最小化后仍可控制同一段播放。
function MediaControls({ mediaRef }: { mediaRef: RefObject<HTMLMediaElement> }) {
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    const el = mediaRef.current
    if (!el) return
    const sync = () => {
      setCurrent(el.currentTime)
      setDuration(Number.isFinite(el.duration) ? el.duration : 0)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    el.addEventListener('timeupdate', sync)
    el.addEventListener('loadedmetadata', sync)
    el.addEventListener('durationchange', sync)
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    sync()
    return () => {
      el.removeEventListener('timeupdate', sync)
      el.removeEventListener('loadedmetadata', sync)
      el.removeEventListener('durationchange', sync)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
    }
  }, [mediaRef])

  const toggle = () => {
    const el = mediaRef.current
    if (!el) return
    if (el.paused) void el.play().catch(() => {})
    else el.pause()
  }

  const skip = (delta: number) => {
    const el = mediaRef.current
    if (!el) return
    el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + delta))
    setCurrent(el.currentTime)
  }

  const onSeek = (e: ChangeEvent<HTMLInputElement>) => {
    const el = mediaRef.current
    if (!el || !duration) return
    el.currentTime = (Number(e.target.value) / 100) * duration
    setCurrent(el.currentTime)
  }

  const progress = duration > 0 ? (current / duration) * 100 : 0

  return (
    <div className="m-controls">
      <input
        className="m-scrub"
        type="range"
        min={0}
        max={100}
        step={0.5}
        value={progress}
        onChange={onSeek}
        aria-label="播放进度"
      />
      <div className="m-control-times">
        <span>{formatTime(current)}</span>
        <span>{formatTime(duration)}</span>
      </div>
      <div className="m-control-row">
        <button className="m-skip" onClick={() => skip(-15)} aria-label="后退 15 秒">
          <RotateCcw size={22} />
          <span>15</span>
        </button>
        <button className="m-play" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
          {playing ? (
            <Pause size={26} fill="currentColor" />
          ) : (
            <Play size={26} fill="currentColor" />
          )}
        </button>
        <button className="m-skip" onClick={() => skip(15)} aria-label="前进 15 秒">
          <RotateCw size={22} />
          <span>15</span>
        </button>
      </div>
    </div>
  )
}

function LoadingCards({ count = 3 }: { count?: number }) {
  return (
    <div className="m-skeletons" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="m-card m-skeleton-card" key={i}>
          <div className="m-skeleton-bar m-skeleton-title" />
          <div className="m-skeleton-bar m-skeleton-meta" />
        </div>
      ))}
    </div>
  )
}

function AuthGate({ onSuccess }: { onSuccess: () => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!code.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await authenticate(code.trim())
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="m-center">
      <div style={{ width: '100%', maxWidth: 360 }}>
        <h1 className="m-title">语练 · 手机</h1>
        <p className="m-subtitle" style={{ marginBottom: 24 }}>
          请输入桌面端「设置 → 手机访问」里显示的访问码
        </p>
        <input
          className="m-input"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="访问码"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
        />
        {error && <p className="m-error">{error}</p>}
        <button
          className="m-button m-button-primary"
          style={{ width: '100%', marginTop: 12 }}
          disabled={busy || !code.trim()}
          onClick={() => void submit()}
        >
          {busy ? '验证中…' : '进入'}
        </button>
        <p className="m-hint">需先在桌面应用「设置 → 手机访问」里开启服务。</p>
      </div>
    </div>
  )
}

function Player({
  file,
  onMediaRef,
}: {
  file: LibraryFile
  onMediaRef: (el: HTMLMediaElement | null) => void
}) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const subtitleListRef = useRef<HTMLDivElement>(null)
  const [subtitles, setSubtitles] = useState<SubtitleItem[]>([])
  const [currentTime, setCurrentTime] = useState(0)
  const [error, setError] = useState('')
  const [transcribeState, setTranscribeState] = useState<'idle' | 'running' | 'done' | 'failed'>(
    'idle',
  )
  const [transcribeError, setTranscribeError] = useState('')
  const transcribePollRef = useRef<number | null>(null)
  const transcribeActiveRef = useRef(true)
  const isVideo = file.type === 'video'

  // 拉取字幕；transcribe 完成后用它刷新，让新字幕立即显示。
  const refreshSubtitles = useCallback(async () => {
    try {
      const subs = await api.subtitles(file.path)
      setSubtitles(subs || [])
    } catch {
      setSubtitles([])
    }
  }, [file.path])

  usePlaybackProgress(
    mediaRef,
    {
      mediaKey: file.path,
      kind: 'local',
      mediaKind: isVideo ? 'video' : 'audio',
      title: file.name,
    },
    true,
  )

  // 停止轮询，组件卸载或切换素材时调用，避免状态写到已卸载组件。
  const stopPolling = useCallback(() => {
    if (transcribePollRef.current !== null) {
      window.clearTimeout(transcribePollRef.current)
      transcribePollRef.current = null
    }
  }, [])

  // 轮询转录状态：running 时隔 1.5s 再查；done 时重新拉字幕；failed 显示原因。
  const pollTranscribeStatus = useCallback(() => {
    const check = async () => {
      if (!transcribeActiveRef.current) return
      try {
        const status = await api.transcribeStatus(file.path)
        if (!transcribeActiveRef.current) return
        if (status.status === 'running') {
          transcribePollRef.current = window.setTimeout(() => void check(), 1500)
          return
        }
        setTranscribeState(status.status)
        if (status.status === 'done') {
          setTranscribeError('')
          await refreshSubtitles()
        } else if (status.status === 'failed') {
          setTranscribeError(status.error || '转录失败，请重试')
        }
      } catch {
        if (transcribeActiveRef.current) {
          setTranscribeState('failed')
          setTranscribeError('无法获取转录状态，请确认桌面服务在运行')
        }
      }
    }
    void check()
  }, [file.path, refreshSubtitles])

  const startTranscribe = async () => {
    setTranscribeState('running')
    setTranscribeError('')
    try {
      await api.transcribe(file.path)
      await pollTranscribeStatus()
    } catch {
      setTranscribeState('failed')
      setTranscribeError('触发转录失败，请确认桌面服务在运行')
    }
  }

  useEffect(() => {
    let cancelled = false
    transcribeActiveRef.current = true
    void api
      .subtitles(file.path)
      .then((subs) => {
        if (!cancelled) setSubtitles(subs || [])
      })
      .catch(() => {
        if (!cancelled) setSubtitles([])
      })
    // 已有转录任务在跑时（如重开页面），接续轮询。
    void api
      .transcribeStatus(file.path)
      .then((status) => {
        if (cancelled || status.status !== 'running') return
        setTranscribeState('running')
        void pollTranscribeStatus()
      })
      .catch(() => {})
    return () => {
      cancelled = true
      transcribeActiveRef.current = false
      stopPolling()
    }
  }, [file.path, pollTranscribeStatus, stopPolling])

  const activeIndex = useMemo(() => {
    for (let i = 0; i < subtitles.length; i++) {
      const item = subtitles[i]
      if (currentTime >= item.startTime && currentTime <= item.endTime) return i
    }
    return -1
  }, [subtitles, currentTime])

  const active = activeIndex >= 0 ? subtitles[activeIndex] : null

  // 字幕跟读：当前句滚进可视区即可，不每次都滚，避免逐句跳动。
  useEffect(() => {
    if (activeIndex < 0) return
    const list = subtitleListRef.current
    const line = list?.querySelector<HTMLElement>(`[data-index='${activeIndex}']`)
    if (!list || !line) return
    const top = line.offsetTop - list.offsetTop
    const bottom = top + line.offsetHeight
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) {
      line.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeIndex])

  const onTimeUpdate = () => {
    const media = mediaRef.current
    if (!media) return
    setCurrentTime(media.currentTime)
  }

  const seekTo = (time: number) => {
    const media = mediaRef.current
    if (!media) return
    media.currentTime = time
    media.play().catch(() => {})
    setCurrentTime(time)
  }

  useEffect(() => {
    onMediaRef(mediaRef.current)
    return () => onMediaRef(null)
  }, [onMediaRef])

  const source = mediaURL(file.path)
  return (
    <div>
      {isVideo ? (
        <video
          ref={mediaRef as React.RefObject<HTMLVideoElement>}
          className="m-media"
          src={source}
          controls
          playsInline
          onTimeUpdate={onTimeUpdate}
          onError={() => setError('媒体加载失败，请确认桌面服务正在运行')}
        />
      ) : (
        <>
          <audio
            ref={mediaRef as React.RefObject<HTMLAudioElement>}
            src={source}
            onTimeUpdate={onTimeUpdate}
            onError={() => setError('媒体加载失败，请确认桌面服务正在运行')}
          />
          <MediaControls mediaRef={mediaRef} />
        </>
      )}
      <div className="m-subtitle">
        {active ? (
          <div className="m-subtitle-focus">
            <div className="m-subtitle-focus-head">
              <span className="m-subtitle-focus-dot" />
              <span>正在跟读 · {formatTime(active.startTime)}</span>
              <span className="m-subtitle-focus-index">
                {activeIndex + 1}/{subtitles.length}
              </span>
            </div>
            <SubtitleText text={active.text} focus />
          </div>
        ) : (
          <span className="m-meta">{subtitles.length ? '等待字幕…' : '该材料暂无字幕'}</span>
        )}
        <div className="m-transcribe-bar">
          <button
            className="m-button"
            disabled={transcribeState === 'running'}
            onClick={() => void startTranscribe()}
          >
            {transcribeState === 'running' ? (
              <>
                <RotateCw className="m-spin" size={14} /> 转录中…
              </>
            ) : (
              <>
                <RotateCw size={14} /> {subtitles.length ? '重新转录' : '转录字幕'}
              </>
            )}
          </button>
          {transcribeState === 'running' && (
            <span className="m-meta">转录在桌面端进行，完成后自动更新</span>
          )}
          {transcribeState === 'failed' && <span className="m-error">{transcribeError}</span>}
        </div>
      </div>
      {error && <p className="m-error">{error}</p>}
      {subtitles.length > 0 && (
        <div className="m-subtitle-list" ref={subtitleListRef}>
          {subtitles.map((item, index) => (
            <div
              key={`${item.startTime}-${index}`}
              className="m-subtitle-line"
              data-index={index}
              data-active={index === activeIndex}
              onClick={() => seekTo(item.startTime)}
            >
              <span className="m-subtitle-time">{formatTime(item.startTime)}</span>
              <SubtitleText text={item.text} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const FILE_TYPE_LABELS: Record<string, string> = {
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  web: '网页',
}

// 素材与记录共用的类型视觉，避免两个页面各写一套映射。
function MediaIcon({ kind }: { kind: string }) {
  if (kind === 'video' || kind === 'youtube' || kind === 'bilibili') return <Film size={22} />
  if (kind === 'audio' || kind === 'podcast') return <Music2 size={22} />
  if (kind === 'web') return <Globe2 size={22} />
  if (kind === 'pdf') return <FileText size={22} />
  return <Play size={22} />
}

function LibraryView({
  onPlay,
  onRead,
}: {
  onPlay: (file: LibraryFile) => void
  onRead: (file: LibraryFile) => void
}) {
  const [files, setFiles] = useState<LibraryFile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .library()
      .then((data) => {
        if (!cancelled) setFiles(data.files || [])
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (loading) return <LoadingCards />
  if (error) return <p className="m-error">{error}</p>
  if (files.length === 0) return <p className="m-hint">媒体库为空，请先在桌面端导入材料。</p>

  return (
    <div>
      {files.map((file) => {
        const reading = file.type === 'pdf' || file.type === 'web'
        return (
          <div className="m-card m-media-item" key={file.path}>
            {file.type === 'video' ? (
              <img className="m-media-thumb" src={thumbnailURL(file.path)} alt="" loading="lazy" />
            ) : (
              <span className="m-media-icon" data-type={file.type}>
                <MediaIcon kind={file.type} />
              </span>
            )}
            <div className="m-media-info">
              <div className="m-media-title">{file.name}</div>
              <div className="m-meta">
                {FILE_TYPE_LABELS[file.type] || file.type || '未知类型'}
                {file.lastPosition ? ` · 上次 ${formatTime(file.lastPosition)}` : ''}
              </div>
            </div>
            <button
              className="m-media-action"
              aria-label={reading ? '阅读' : '播放'}
              onClick={() => (reading ? onRead(file) : onPlay(file))}
            >
              {reading ? <BookOpen size={20} /> : <Play size={20} fill="currentColor" />}
            </button>
          </div>
        )
      })}
    </div>
  )
}

function ReadView({ file }: { file: LibraryFile }) {
  // PDF 用 pdf.js 画原版页面：手机浏览器（尤其 Android）没有内联 PDF 阅读器，
  // 后端抽取的纯文本又会丢版式、图片和表格。网页文章继续用抽取后的正文。
  if (file.type === 'pdf') return <PdfReadView file={file} />
  return <ArticleReadView file={file} />
}

function ArticleReadView({ file }: { file: LibraryFile }) {
  const [result, setResult] = useState<ReadResult | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .read(file.path)
      .then((data) => {
        if (cancelled) return
        if (!data.ok) {
          setError(data.error || '读取失败')
          return
        }
        setResult(data)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '读取失败')
      })
    return () => {
      cancelled = true
    }
  }, [file.path])

  return (
    <div>
      {error && <p className="m-error">{error}</p>}
      {!result && !error ? (
        <LoadingCards count={4} />
      ) : result ? (
        <>
          {result.title && <h2 className="m-read-title">{result.title}</h2>}
          {result.kind === 'web' && result.sourceUrl && (
            <a
              className="m-read-source"
              href={result.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              打开原网页 ↗
            </a>
          )}
          {result.blocks.length === 0 ? (
            <p className="m-hint">该材料没有可阅读的正文。</p>
          ) : (
            <div className="m-read-body">
              {result.blocks.map((block, i) => {
                if (block.kind.startsWith('h')) {
                  return (
                    <h3 key={i} className="m-read-heading">
                      {block.text}
                    </h3>
                  )
                }
                if (block.kind === 'blockquote') {
                  return (
                    <blockquote key={i} className="m-read-quote">
                      {block.text}
                    </blockquote>
                  )
                }
                return (
                  <p key={i} className="m-read-para">
                    {block.page ? <span className="m-read-page">第 {block.page} 页</span> : null}
                    {block.text}
                  </p>
                )
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}

// pdf.js 处理中文还依赖两包旁路数据（都不在模块图里，按需 fetch）：
// cmaps/ 是预定义 CMap，未内嵌中文字体的 PDF（Word、WPS 导出常见）缺了它会画成英文乱码；
// standard_fonts/ 是 14 种标准字体，PDF 只写字体名不嵌字形时靠它还原字形。
// 开发态由 Vite 直接提供 node_modules 下的文件，生产构建由 vite.config.ts 拷到 dist/pdfjs。
const PDFJS_DATA_BASE = import.meta.env.DEV ? '/node_modules/pdfjs-dist' : '/pdfjs'

// 单页画布的像素上限，用来在「按物理像素渲染」和「别把手机内存撑爆」之间取平衡。
// 12MP 的 RGBA 位图约 48MB，超过这个量级中低端机会 alloc 失败或整页重排卡顿。
const MAX_CANVAS_PIXELS = 12_000_000

// 判断某个 PDF 字体该用衬线还是黑体来替代，拿不到确切字体名时返回 undefined，
// 交给 patchCjkText 按字号推断。
// pdf.js 的 fallbackName 只看字体描述符里的 Serif 标志位，很多中文字体（比如
// STSongti）根本没设这一位，会被报成 sans-serif，所以这里只认字体名字符串。
function readFontStyle(page: PDFPageProxy, fontName: string): { serif?: boolean; bold: boolean } {
  let hint = ''
  let bold = false
  try {
    const font = page.commonObjs.get(fontName) as {
      bold?: boolean
      black?: boolean
      systemFontInfo?: { baseFontName?: string; css?: string } | null
    } | null
    bold = Boolean(font?.bold || font?.black)
    hint = [font?.systemFontInfo?.baseFontName, font?.systemFontInfo?.css]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
  } catch {
    // 字体还没进 commonObjs 就交给字号推断，不影响正确性。
  }
  // 先判无衬线：'sans-serif' 里也含 'serif'，顺序反了会误判。
  if (/hei|gothic|yahei|pingfang|sans|黑/.test(hint)) return { serif: false, bold }
  if (/song|sung|ming|serif|songti|宋|仿宋|楷|kai/.test(hint)) return { serif: true, bold }
  return { serif: undefined, bold }
}

// 素材库里的显示名可能带目录或文件系统不接受的字符，落盘前清理一遍。
function downloadFileName(file: LibraryFile): string {
  const raw = file.name || file.path.split('/').pop() || 'document.pdf'
  const cleaned = raw.replace(/[\\/:*?"<>|]/g, '_').trim()
  return cleaned || 'document.pdf'
}

const DOWNLOAD_LABELS = {
  idle: '下载 PDF',
  busy: '正在下载',
  done: '已开始下载',
  failed: '下载失败，点按重试',
} as const

// PdfReadView 把素材库里的 PDF 原样画到 canvas 上，代价是字体、版式、图片都跟原件一致。
// pdf.js 体积不小，所以按需动态引入，只有真正打开 PDF 时才下载对应的 chunk。
function PdfReadView({ file }: { file: LibraryFile }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageNumber, setPageNumber] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [stageWidth, setStageWidth] = useState(0)
  const [rendering, setRendering] = useState(true)
  const [error, setError] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  // pdfjs 是动态 import 的，渲染页和文本层都要用，加载完存一份引用。
  const pdfjsRef = useRef<typeof import('pdfjs-dist') | null>(null)
  // 自己取字节再落地，而不是把 /media 地址交给浏览器：PWA 里直接跳转会被
  // 内联阅读器或外部应用接管，阅读进度就断了；这样还能给出下载结果反馈。
  const [downloadState, setDownloadState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')

  useEffect(() => {
    let cancelled = false
    let loading: PDFDocumentLoadingTask | undefined
    void (async () => {
      try {
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ])
        if (cancelled) return
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        pdfjsRef.current = pdfjs
        // 同源请求会带上登录 Cookie，路径白名单与媒体播放一致。
        loading = pdfjs.getDocument({
          url: mediaURL(file.path),
          cMapUrl: `${PDFJS_DATA_BASE}/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${PDFJS_DATA_BASE}/standard_fonts/`,
        })
        const loaded = await loading.promise
        if (cancelled) {
          // 文档已解析但组件已卸载，交由 loadingTask 释放 worker 与页面资源。
          void loading.destroy()
          return
        }
        setDoc(loaded)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'PDF 加载失败')
      }
    })()
    return () => {
      cancelled = true
      void loading?.destroy()
    }
  }, [file.path])

  // 画布宽度跟随可视区域，横竖屏切换后重新排版。
  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      setStageWidth(Math.floor(entries[0]?.contentRect.width ?? 0))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!doc || !canvas || stageWidth === 0) return
    let cancelled = false
    let task: RenderTask | undefined
    let textTask: TextLayer | undefined
    setRendering(true)
    void (async () => {
      try {
        const page = await doc.getPage(pageNumber)
        if (cancelled) return
        // 舞台左右各留 8px 内边距，再乘用户缩放倍数。
        const base = page.getViewport({ scale: 1 })
        const scale = Math.max(0.1, ((stageWidth - 16) / base.width) * zoom)
        const viewport = page.getViewport({ scale })
        // 画布按物理像素渲染。原来固定卡在 2 倍，3 倍屏上等于整页被放大 1.5 倍显示，
        // 笔画边缘多一圈灰阶、小字发虚；现在跟随设备像素比，只用像素总量兜内存
        // （12MP ≈ 48MB RGBA），放大到 3 倍时自动退到能容纳的倍数。
        const budgetDpr = Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
        const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, budgetDpr))
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const context = canvas.getContext('2d')
        if (!context) return
        task = page.render({
          canvas,
          viewport,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        })
        await task.promise
        if (cancelled) return
        // 文本层和中文重绘共用同一份文本内容，只取一次。
        const content = await page.getTextContent().catch((err: unknown) => {
          console.error('PDF 文本内容获取失败', err)
          return null
        })
        if (cancelled) return
        // 页面已经画好，中文重绘失败不该影响阅读，所以单独兜住异常。
        try {
          if (content) {
            const cjkItems: CjkTextItem[] = []
            for (const item of content.items) {
              if ('str' in item && typeof item.str === 'string' && CJK_RE.test(item.str)) {
                const style = readFontStyle(page, item.fontName)
                cjkItems.push({
                  str: item.str,
                  transform: item.transform,
                  width: item.width ?? 0,
                  serif: style.serif,
                  bold: style.bold,
                })
              }
            }
            patchCjkText(context, cjkItems, viewport, dpr)
          }
        } catch (err) {
          console.error('PDF 中文重绘失败', err)
        }
        // 文本层：canvas 只有像素，长按选不中文字；叠一层透明文本让系统能选中、复制。
        // 和画布共用同一个 viewport，位置才对得上（页宽按 --total-scale-factor 换算）。
        const layer = textLayerRef.current
        const pdfjsApi = pdfjsRef.current
        if (content && layer && pdfjsApi) {
          try {
            layer.textContent = ''
            layer.style.setProperty('--total-scale-factor', String(viewport.scale))
            layer.style.width = `${Math.floor(viewport.width)}px`
            layer.style.height = `${Math.floor(viewport.height)}px`
            textTask = new pdfjsApi.TextLayer({
              textContentSource: content,
              container: layer,
              viewport,
            })
            await textTask.render()
          } catch (err) {
            console.error('PDF 文本层渲染失败', err)
          }
        }
        if (!cancelled) setRendering(false)
      } catch (err) {
        if (cancelled) return
        // 快速翻页/缩放会取消上一次渲染，属于正常流程，不该当错误展示。
        if (err instanceof Error && err.name === 'RenderingCancelledException') return
        setError(err instanceof Error ? err.message : 'PDF 渲染失败')
        setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
      textTask?.cancel()
    }
  }, [doc, pageNumber, zoom, stageWidth])

  // 换页或缩放后回到左上角，否则会停在上一页的滚动位置。
  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0, left: 0 })
  }, [pageNumber, zoom])

  // 结果只在按钮上短暂反馈，避免用户以为还能再点一次。
  useEffect(() => {
    if (downloadState !== 'done' && downloadState !== 'failed') return
    const timer = window.setTimeout(() => setDownloadState('idle'), 2000)
    return () => window.clearTimeout(timer)
  }, [downloadState])

  const handleDownload = async () => {
    if (downloadState === 'busy') return
    setDownloadState('busy')
    try {
      // 同源请求会带上登录 Cookie，和媒体播放走同一条鉴权链路。
      const response = await fetch(mediaURL(file.path))
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = downloadFileName(file)
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      // 立刻 revoke 会让部分浏览器中断保存，推迟释放；对象 URL 只是个引用，留一会儿无妨。
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setDownloadState('done')
    } catch (err) {
      console.error('PDF 下载失败', err)
      setDownloadState('failed')
    }
  }

  if (error) return <p className="m-error m-pdf-message">{error}</p>

  const pageCount = doc?.numPages ?? 0

  return (
    <div className="m-pdf">
      <div className="m-pdf-stage" ref={stageRef}>
        {doc ? (
          <div className="m-pdf-page">
            <canvas
              className="m-pdf-canvas"
              ref={canvasRef}
              role="img"
              data-rendering={rendering ? 'true' : 'false'}
              aria-label={`第 ${pageNumber} 页，共 ${pageCount} 页`}
            />
            {/* 透明文字层：canvas 里没有文本节点，长按选不中，这层让系统能识别成可选文字。 */}
            <div className="m-pdf-text" ref={textLayerRef} />
          </div>
        ) : (
          <p className="m-hint m-pdf-message">正在加载 PDF…</p>
        )}
      </div>

      {doc && (
        <div className="m-pdf-bar">
          <button
            aria-label="上一页"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((n) => Math.max(1, n - 1))}
          >
            <ChevronLeft size={20} strokeWidth={2} />
          </button>
          <span className="m-pdf-page">
            {pageNumber} / {pageCount}
          </span>
          <button
            aria-label="下一页"
            disabled={pageNumber >= pageCount}
            onClick={() => setPageNumber((n) => Math.min(pageCount, n + 1))}
          >
            <ChevronRight size={20} strokeWidth={2} />
          </button>
          <button
            aria-label="缩小"
            disabled={zoom <= 1}
            onClick={() => setZoom(Math.max(1, zoom - 0.5))}
          >
            <Minus size={18} strokeWidth={2} />
          </button>
          <button
            aria-label="放大"
            disabled={zoom >= 3}
            onClick={() => setZoom(Math.min(3, zoom + 0.5))}
          >
            <Plus size={18} strokeWidth={2} />
          </button>
          <button
            type="button"
            data-kind="download"
            data-state={downloadState}
            aria-label={DOWNLOAD_LABELS[downloadState]}
            title={DOWNLOAD_LABELS[downloadState]}
            disabled={downloadState === 'busy'}
            onClick={() => void handleDownload()}
          >
            {downloadState === 'busy' ? (
              <RotateCw className="m-spin" size={18} strokeWidth={2} />
            ) : downloadState === 'done' ? (
              <Check size={18} strokeWidth={2} />
            ) : (
              <Download size={18} strokeWidth={2} />
            )}
          </button>
        </div>
      )}
    </div>
  )
}

const LEVEL_LABELS = ['待学习', '遗忘', '模糊', '熟悉']
const MAX_WORDS = 200

// 与桌面端 frontend/src/lib/srs.ts 的 gradeOptions 保持一致：
// 忘记=1、困难=3、良好=4、简单=5，后端据此应用 SM-2 排期。
const GRADE_OPTIONS = [
  { grade: 1, label: '忘记' },
  { grade: 3, label: '困难' },
  { grade: 4, label: '良好' },
  { grade: 5, label: '简单' },
] as const

function WordsView({
  onOpenDict,
  onOpenArticles,
}: {
  onOpenDict: () => void
  onOpenArticles: () => void
}) {
  const [allWords, setAllWords] = useState<Word[]>([])
  const [reviewWords, setReviewWords] = useState<Word[]>([])
  const [mode, setMode] = useState<'all' | 'review'>('all')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState<number | null>(null)
  const [, forceSpeakUpdate] = useState(0)
  // 极简背诵：翻卡 + 四档评分 + 自动下一个，队列是进入时的待复习快照，
  // 打分后同步移除，不引入每日上限和进度统计。
  const [reciting, setReciting] = useState(false)
  const [reciteQueue, setReciteQueue] = useState<Word[]>([])
  const [reciteIndex, setReciteIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [grading, setGrading] = useState(false)

  useEffect(() => () => stopSpeaking(), [])

  useEffect(() => {
    let cancelled = false
    Promise.all([api.words(), api.review()])
      .then(([all, review]) => {
        if (cancelled) return
        setAllWords(all || [])
        setReviewWords(review || [])
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const grade = async (id: number, quality: number) => {
    setSubmitted(id)
    try {
      await api.submitReview(id, quality)
      setReviewWords((prev) => prev.filter((w) => w.id !== id))
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败')
    }
  }

  const startRecite = () => {
    setReciteQueue(reviewWords)
    setReciteIndex(0)
    setFlipped(false)
    setReciting(true)
  }

  // 背诵模式打分：复用提交接口，成功后同时从待复习列表移除，翻回正面进入下一个。
  const reciteGrade = async (quality: number) => {
    const current = reciteQueue[reciteIndex]
    if (!current || grading) return
    setGrading(true)
    try {
      await api.submitReview(current.id, quality)
      setReviewWords((prev) => prev.filter((w) => w.id !== current.id))
      setFlipped(false)
      setReciteIndex((i) => i + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败')
    } finally {
      setGrading(false)
    }
  }

  // 生词页使用“工具栏固定 + 列表滚动”的布局，加载态和错误态也放进可滚动区域，
  // 避免内容超出固定高度后被裁掉。
  if (loading)
    return (
      <div className="m-words-list">
        <LoadingCards />
      </div>
    )
  if (error)
    return (
      <div className="m-words-list">
        <p className="m-error">{error}</p>
      </div>
    )

  if (reciting) {
    const current = reciteQueue[reciteIndex]
    const finished = reciteIndex >= reciteQueue.length
    return (
      <div className="m-recite">
        <div className="m-recite-head">
          <button className="m-recite-exit" onClick={() => setReciting(false)}>
            <ChevronLeft size={18} />
            退出
          </button>
          <span className="m-recite-progress">
            {finished ? '已完成' : `${reciteIndex + 1} / ${reciteQueue.length}`}
          </span>
        </div>
        {finished ? (
          <div className="m-recite-done">
            <p className="m-recite-done-title">背诵完成</p>
            <p className="m-hint">本次复习了 {reciteQueue.length} 个词</p>
            <button className="m-recite-again" onClick={() => setReciting(false)}>
              返回生词
            </button>
          </div>
        ) : (
          <>
            <div
              className={`m-recite-card${flipped ? ' m-recite-card--flipped' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={flipped ? '翻回正面' : '翻面看释义'}
              onClick={() => setFlipped((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setFlipped((v) => !v)
                }
              }}
            >
              <div className="m-recite-word-row">
                <span className="m-recite-word">{current.word}</span>
                <button
                  type="button"
                  className="m-speak"
                  data-active={getSpeakingKey() === `word-${current.id}`}
                  aria-label={`朗读 ${current.word}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    void speak(current.word, `word-${current.id}`, () =>
                      forceSpeakUpdate((n) => n + 1),
                    )
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                </button>
              </div>
              {current.phonetic && <span className="m-phonetic">/{current.phonetic}/</span>}
              {flipped && (
                <>
                  {current.definition && <span className="m-definition">{current.definition}</span>}
                  {current.example && <span className="m-example">{current.example}</span>}
                </>
              )}
              <span className="m-recite-hint">
                {flipped ? '点击翻回正面' : '点击卡片翻面看释义'}
              </span>
            </div>
            <div className="m-grade m-recite-grade">
              {flipped ? (
                GRADE_OPTIONS.map((option) => (
                  <button
                    key={option.grade}
                    data-grade={option.grade}
                    disabled={grading}
                    onClick={() => void reciteGrade(option.grade)}
                  >
                    {option.label}
                  </button>
                ))
              ) : (
                <span className="m-recite-grade-hint">先翻面再评分</span>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  const source = mode === 'all' ? allWords : reviewWords
  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? source.filter((word) =>
        [word.word, word.definition, word.phonetic, word.example, word.tags].some((field) =>
          field?.toLowerCase().includes(keyword),
        ),
      )
    : source
  const visible = filtered.slice(0, MAX_WORDS)

  return (
    <div className="m-words">
      <div className="m-words-toolbar">
        <label className="m-search">
          <Search size={18} />
          <input
            type="search"
            placeholder="搜索单词、释义或标签"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="m-segment">
          <button data-active={mode === 'all'} onClick={() => setMode('all')}>
            全部 {allWords.length}
          </button>
          <button data-active={mode === 'review'} onClick={() => setMode('review')}>
            待复习 {reviewWords.length}
          </button>
        </div>
        {mode === 'review' && reviewWords.length > 0 && (
          <button className="m-recite-start" onClick={startRecite}>
            开始背诵
          </button>
        )}
        <button className="m-dict-entry" onClick={onOpenDict}>
          <BookOpen size={17} />
          分级词书
          <ChevronRight size={16} />
        </button>
        <button className="m-dict-entry" onClick={onOpenArticles}>
          <BookOpen size={17} />
          新概念文章
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="m-words-list">
        {filtered.length === 0 ? (
          <p className="m-hint">
            {keyword
              ? '没有匹配的生词'
              : mode === 'review'
                ? '暂无待复习生词。'
                : '暂无生词，可在桌面端添加。'}
          </p>
        ) : (
          <>
            {visible.map((word) => (
              <div className="m-card m-word-card" key={word.id}>
                <div className="m-word-top">
                  <div className="m-word-main">
                    <span className="m-word">{word.word}</span>
                    <button
                      className="m-speak"
                      data-active={getSpeakingKey() === `word-${word.id}`}
                      title="朗读"
                      aria-label={`朗读 ${word.word}`}
                      onClick={() =>
                        void speak(word.word, `word-${word.id}`, () =>
                          forceSpeakUpdate((n) => n + 1),
                        )
                      }
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                        <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                      </svg>
                    </button>
                  </div>
                  <span className="m-level" data-level={word.level}>
                    {LEVEL_LABELS[word.level] ?? '待学习'}
                  </span>
                </div>
                {word.phonetic && <div className="m-phonetic">{word.phonetic}</div>}
                {word.definition && <div className="m-definition">{word.definition}</div>}
                {word.example && <div className="m-example">{word.example}</div>}
                <div className="m-word-foot">
                  <span className="m-tags">
                    {word.tags
                      ?.split(',')
                      .map((tag) => tag.trim())
                      .filter(Boolean)
                      .map((tag) => `#${tag}`)
                      .join('  ') ?? ''}
                  </span>
                  {word.repetitions ? (
                    <span className="m-meta">复习 {word.repetitions} 次</span>
                  ) : null}
                </div>
                {mode === 'review' && (
                  <div className="m-grade">
                    {GRADE_OPTIONS.map((option) => (
                      <button
                        key={option.grade}
                        data-grade={option.grade}
                        disabled={submitted === word.id}
                        onClick={() => void grade(word.id, option.grade)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {filtered.length > visible.length && (
              <p className="m-hint">仅显示前 {MAX_WORDS} 个，用搜索缩小范围。</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function HistoryView({ onPlay }: { onPlay: (entry: HistoryEntry) => void }) {
  const [items, setItems] = useState<HistoryEntry[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .history()
      .then((data) => {
        if (!cancelled) setItems(data || [])
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) return <p className="m-error">{error}</p>
  if (items.length === 0) return <p className="m-hint">暂无播放记录。</p>

  return (
    <div>
      {items.map((item) => {
        const progress =
          item.duration > 0 ? Math.min(100, (item.position / item.duration) * 100) : 0
        return (
          <div className="m-card m-media-item" key={item.mediaKey}>
            {item.cover ? (
              <img
                className="m-media-thumb"
                src={feedImageURL(item.cover)}
                alt=""
                loading="lazy"
                onError={(e) => {
                  ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
                }}
              />
            ) : (
              <span className="m-media-icon" data-type={item.kind}>
                <MediaIcon kind={item.kind} />
              </span>
            )}
            <div className="m-media-info">
              <div className="m-media-title">{item.title || item.mediaKey}</div>
              <div className="m-meta">
                {item.kind === 'web'
                  ? '网页文章'
                  : item.kind === 'youtube'
                    ? 'YouTube'
                    : item.kind === 'bilibili'
                      ? 'B站视频'
                      : item.kind === 'podcast'
                        ? '播客'
                        : '本地素材'}
                {item.duration > 0 ? ` · ${formatTime(item.duration)}` : ''}
              </div>
              {progress > 0 && (
                <div
                  className="m-progress"
                  role="img"
                  aria-label={`已播放 ${Math.round(progress)}%`}
                >
                  <span style={{ width: `${progress}%` }} />
                </div>
              )}
            </div>
            {item.kind !== 'web' && (
              <button className="m-media-action" aria-label="继续播放" onClick={() => onPlay(item)}>
                <Play size={20} fill="currentColor" />
              </button>
            )}
          </div>
        )
      })}
      {items.some((item) => item.kind === 'web') && (
        <p className="m-hint">网页文章请在桌面端打开。</p>
      )}
    </div>
  )
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  return formatTime(seconds)
}

// 订阅源本身没有平台字段，按 URL 区分 B站 / YouTube / 普通 RSS。
type FeedPlatform = 'bilibili' | 'youtube' | 'podcast'
const FEED_PLATFORM_LABELS: Record<FeedPlatform, string> = {
  bilibili: 'B站',
  youtube: 'YouTube',
  podcast: '播客',
}
function feedPlatform(url: string): FeedPlatform {
  // 解析成 URL 后按 hostname/pathname 精确匹配，避免子串误判（如 evil.com/?x=bilibili.com）。
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    try {
      parsed = new URL('https://' + url)
    } catch {
      return 'podcast'
    }
  }
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.toLowerCase()
  if (
    host === 'bilibili.com' ||
    host === 'b23.tv' ||
    host.endsWith('.bilibili.com') ||
    host.endsWith('.b23.tv') ||
    path.startsWith('/bilibili/')
  )
    return 'bilibili'
  if (
    host === 'youtube.com' ||
    host === 'youtu.be' ||
    host.endsWith('.youtube.com') ||
    path.startsWith('/youtube/')
  )
    return 'youtube'
  return 'podcast'
}
function PlatformBadge({ url }: { url: string }) {
  const platform = feedPlatform(url)
  return (
    <span className="m-platform" data-platform={platform}>
      {FEED_PLATFORM_LABELS[platform]}
    </span>
  )
}

const DICT_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: 'CET-4',
  cet6: 'CET-6',
  ky: '考研',
  toefl: 'TOEFL',
  ielts: 'IELTS',
  gre: 'GRE',
}

const dictLabel = (tag: string) => DICT_LABELS[tag] || tag.toUpperCase()

// DictBooksView 列出桌面端词典的各分级词书，显示本机学习进度，点击进入背诵。
function DictBooksView({ onOpen }: { onOpen: (book: DictBook) => void }) {
  const [books, setBooks] = useState<DictBook[]>([])
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .dictBooks()
      .then((data) => {
        if (cancelled) return
        setBooks(data || [])
        return Promise.all(
          (data || []).map(async (book) => {
            try {
              const p = await api.dictProgress(book.tag)
              return [book.tag, p.index] as const
            } catch {
              return [book.tag, 0] as const
            }
          }),
        ).then((entries) => {
          if (!cancelled) setProgress(Object.fromEntries(entries))
        })
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (loading)
    return (
      <div className="m-dict-grid">
        <LoadingCards />
      </div>
    )
  if (error) return <p className="m-error">{error}</p>
  if (books.length === 0) return <p className="m-hint">暂无分级词书。</p>

  return (
    <div className="m-dict-grid">
      {books.map((book) => {
        const learned = progress[book.tag] || 0
        const pct = book.count > 0 ? Math.min(100, (learned / book.count) * 100) : 0
        return (
          <button key={book.tag} className="m-dict-book" onClick={() => onOpen(book)}>
            <BookOpen size={26} />
            <span className="m-dict-book-name">{dictLabel(book.tag)}</span>
            <span className="m-dict-book-meta">
              {learned > 0
                ? `学到 ${Math.min(learned, book.count)} / ${book.count}`
                : `${book.count} 词`}
            </span>
            {learned > 0 && (
              <span className="m-dict-book-bar">
                <span style={{ width: `${pct}%` }} />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

// DictReciteView 分级背诵：翻卡看释义，认识/不认识自动推进，进度保存到桌面端共享的词书进度。
// 结束时可把标记为"不认识"的词批量加入生词本。
function DictReciteView({ book }: { book: DictBook }) {
  const [words, setWords] = useState<DictEntry[]>([])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [unknown, setUnknown] = useState<DictEntry[]>([])
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([api.dictWords(book.tag), api.dictProgress(book.tag)])
      .then(([data, progress]) => {
        if (cancelled) return
        setWords(data || [])
        // 上次背到的位置继续；越界时从头开始。
        setIndex(progress.index > 0 && progress.index < (data || []).length ? progress.index : 0)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载词书失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [book.tag])

  const current = words[index]
  const finished = !loading && !error && index >= words.length

  const advance = (known: boolean) => {
    if (!current) return
    const next = index + 1
    if (!known) setUnknown((prev) => [...prev, current])
    setFlipped(false)
    setIndex(next)
    // 进度按词条索引保存，与桌面端共用；每次推进都落盘，退出也不丢。
    void api.dictSaveProgress(book.tag, next).catch(() => {})
  }

  const addUnknown = async () => {
    if (unknown.length === 0 || saving || added) return
    setSaving(true)
    try {
      await api.dictAdd(unknown)
      setAdded(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入生词本失败')
    } finally {
      setSaving(false)
    }
  }

  if (loading)
    return (
      <div className="m-recite">
        <p className="m-hint">正在加载词书…</p>
      </div>
    )
  if (error)
    return (
      <div className="m-recite">
        <p className="m-error">{error}</p>
      </div>
    )

  if (finished) {
    return (
      <div className="m-recite">
        <div className="m-recite-head">
          <span className="m-recite-progress">已完成</span>
        </div>
        <div className="m-recite-done">
          <p className="m-recite-done-title">背诵完成</p>
          <p className="m-hint">
            本词书共 {words.length} 词，本次不认识 {unknown.length} 词
          </p>
          {unknown.length > 0 && (
            <button
              className="m-recite-again"
              disabled={saving || added}
              onClick={() => void addUnknown()}
            >
              {added ? '已加入生词本' : saving ? '正在加入…' : `加入生词本 (${unknown.length})`}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="m-recite">
      <div className="m-recite-head">
        <span className="m-dict-recite-label">{dictLabel(book.tag)}</span>
        <span className="m-recite-progress">
          {index + 1} / {words.length}
        </span>
      </div>
      <div
        className={`m-recite-card${flipped ? ' m-recite-card--flipped' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={flipped ? '翻回正面' : '翻面看释义'}
        onClick={() => setFlipped((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setFlipped((v) => !v)
          }
        }}
      >
        <div className="m-recite-word-row">
          <span className="m-recite-word">{current.word}</span>
          <button
            type="button"
            className="m-speak"
            aria-label={`朗读 ${current.word}`}
            onClick={(e) => {
              e.stopPropagation()
              void speak(current.word, `dict-${current.word}`)
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
            </svg>
          </button>
        </div>
        {current.phonetic && <span className="m-phonetic">/{current.phonetic}/</span>}
        {flipped && (
          <>
            {current.translation && <span className="m-definition">{current.translation}</span>}
            {current.pos && <span className="m-dict-pos">{current.pos}</span>}
          </>
        )}
        <span className="m-recite-hint">{flipped ? '点击翻回正面' : '点击卡片翻面看释义'}</span>
      </div>
      <div className="m-grade m-recite-grade">
        {flipped ? (
          <>
            <button data-grade="1" onClick={() => advance(false)}>
              不认识
            </button>
            <button data-grade="5" onClick={() => advance(true)}>
              认识
            </button>
          </>
        ) : (
          <span className="m-recite-grade-hint">翻面后选择认识或不认识</span>
        )}
      </div>
    </div>
  )
}

// 新概念文章列表：按分类（新概念一～四册）展示，显示每册篇数。
function ArticleListView({ onOpen }: { onOpen: (item: ArticleItem, title: string) => void }) {
  const [categories, setCategories] = useState<ArticleCategory[]>([])
  const [active, setActive] = useState<ArticleCategory | null>(null)
  const [articles, setArticles] = useState<ArticleItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .articleCategories()
      .then((cats) => {
        if (!cancelled) setCategories(cats || [])
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const openCategory = (cat: ArticleCategory) => {
    setActive(cat)
    setLoading(true)
    api
      .articleList(cat.enName)
      .then((items) => {
        setArticles(items || [])
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        setLoading(false)
      })
  }

  if (loading && !active) return <p className="m-hint">正在加载文章…</p>
  if (error) return <p className="m-error">{error}</p>

  if (!active) {
    return (
      <div className="m-article-books">
        {categories.length === 0 && <p className="m-hint">暂无文章分类</p>}
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            className="m-article-book"
            onClick={() => openCategory(cat)}
          >
            <span className="m-article-book-name">{cat.name}</span>
            <span className="m-article-book-count">{cat.length} 篇</span>
          </button>
        ))}
      </div>
    )
  }

  return (
    <div className="m-article-list">
      <button
        type="button"
        className="m-article-back"
        onClick={() => {
          setActive(null)
          setArticles([])
          setError('')
        }}
      >
        ← 全部册
      </button>
      <p className="m-article-desc">{active.description}</p>
      {loading && <p className="m-hint">正在加载文章…</p>}
      {!loading && articles.length === 0 && <p className="m-hint">该册暂无文章</p>}
      {articles.map((item, i) => (
        <button
          key={item.id}
          type="button"
          className="m-article-row"
          onClick={() => onOpen(item, item.title)}
        >
          <span className="m-article-index">{i + 1}</span>
          <span className="m-article-titles">
            <span className="m-article-title">{item.title}</span>
            {item.titleTranslate && (
              <span className="m-article-title-tr">{item.titleTranslate}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  )
}

// 把原文/译文按行拆开，译文行与原文行一一对应（保留空行占位）。
function articleLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim())
}

// 新概念文章阅读页：原文/译文对照、整篇音频、逐句朗读、点词加入生词本、阅读进度。
function ArticleStudyView({ article }: { article: ArticleItem }) {
  const openLookup = useWordLookup()
  const [detail, setDetail] = useState<ArticleDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [addedWords, setAddedWords] = useState<Set<string>>(new Set())
  const [completed, setCompleted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [audioPlaying, setAudioPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const audioURL = detail ? articleAudioURL(detail.audioSrc) : ''

  useEffect(() => {
    let cancelled = false
    Promise.all([api.articleDetail(article.id), api.articleProgress(article.id)])
      .then(([d, progress]) => {
        if (!cancelled) {
          setDetail(d)
          setCompleted(progress?.completed ?? false)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      stopSpeaking()
    }
  }, [article.id])

  useEffect(() => {
    const el = audioRef.current
    return () => el?.pause()
  }, [audioURL])

  // 阅读进度：离开或点击"标记读完"时保存位置（此处以是否读完为主）。
  const markDone = async () => {
    if (saving) return
    setSaving(true)
    try {
      await api.articleSaveProgress(article.id, 0, true)
      setCompleted(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <p className="m-hint">正在加载文章…</p>
  if (error) return <p className="m-error">{error}</p>
  if (!detail) return <p className="m-error">文章加载失败</p>

  const originals = articleLines(detail.text)
  const translations = articleLines(detail.textTranslate)

  return (
    <div className="m-article-read">
      <div className="m-article-read-head">
        <div className="m-article-read-titles">
          <h2 className="m-article-read-title">{detail.title}</h2>
          {detail.titleTranslate && (
            <p className="m-article-read-title-tr">{detail.titleTranslate}</p>
          )}
        </div>
        {audioURL && (
          <button
            type="button"
            className="m-speak"
            data-active={audioPlaying}
            aria-label={audioPlaying ? '暂停课文音频' : '播放课文音频'}
            onClick={() => {
              const el = audioRef.current
              if (!el) return
              if (el.paused) void el.play().catch(() => setAudioPlaying(false))
              else el.pause()
            }}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              {audioPlaying ? (
                <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
              ) : (
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
              )}
            </svg>
          </button>
        )}
      </div>
      {audioURL && (
        <audio
          ref={audioRef}
          src={audioURL}
          preload="none"
          onPlay={() => setAudioPlaying(true)}
          onPause={() => setAudioPlaying(false)}
          onEnded={() => setAudioPlaying(false)}
        />
      )}

      <div className="m-article-lines">
        {originals.map((line, i) => {
          if (!line) return null
          const translation = translations[i] || ''
          const words = line.split(/(\s+)/)
          return (
            <div key={i} className="m-article-line">
              <div className="m-article-line-en">
                {words.map((w, j) => {
                  if (!w.trim()) return <span key={j}>{w}</span>
                  const clean = w.replace(/[^a-zA-Z\-']/g, '')
                  if (clean.length < 2) return <span key={j}>{w}</span>
                  const onSaved = (saved: string) =>
                    setAddedWords((prev) => new Set(prev).add(saved.toLowerCase()))
                  return (
                    <span
                      key={j}
                      className={`m-article-word${
                        addedWords.has(clean.toLowerCase()) ? ' m-article-word--added' : ''
                      }`}
                      {...lookupWordProps(() => openLookup(clean, line, onSaved))}
                    >
                      {w}
                    </span>
                  )
                })}
                <button
                  type="button"
                  className="m-speak m-article-line-speak"
                  aria-label="朗读本句"
                  onClick={() => void speak(line, `article-${article.id}-line-${i}`)}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
                  </svg>
                </button>
              </div>
              {translation && <div className="m-article-line-zh">{translation}</div>}
            </div>
          )
        })}
      </div>

      <p className="m-hint m-article-lookup-hint">长按或点击单词查词、收藏</p>

      <button
        type="button"
        className="m-article-done"
        disabled={saving || completed}
        onClick={() => void markDone()}
      >
        {saving ? '保存中…' : completed ? '✓ 已读完' : '标记读完'}
      </button>
    </div>
  )
}

// historyInputOf 按桌面端的 historyKey 约定生成历史标识，保证手机与桌面共用同一进度。
function historyInputOf(episode: FeedEpisode): PlaybackInput {
  const base = {
    title: episode.title || '未命名节目',
    cover: episode.image || '',
    sourceUrl: episode.link || '',
    episodeId: episode.id,
  }
  if (episode.localPath) {
    const isVideo = /\.(mp4|m4v|mov|webm|mkv)$/i.test(episode.localPath)
    return {
      ...base,
      mediaKey: episode.localPath,
      kind: 'podcast',
      mediaKind: isVideo ? 'video' : 'audio',
    }
  }
  if (episode.mediaUrl) {
    return {
      ...base,
      mediaKey: episode.mediaUrl,
      kind: 'podcast',
      mediaKind: 'video',
      preferProxy: true,
    }
  }
  if (episode.audioUrl) {
    return { ...base, mediaKey: episode.audioUrl, kind: 'podcast', mediaKind: 'audio' }
  }
  const yt = episode.link?.match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
  if (yt) {
    return { ...base, mediaKey: `yt:${yt[1]}`, kind: 'youtube', mediaKind: 'video' }
  }
  const bv = episode.link?.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)
  if (bv) {
    const cid = episode.biliCid ? `:${episode.biliCid}` : ''
    return { ...base, mediaKey: `bili:${bv[1]}${cid}`, kind: 'bilibili', mediaKind: 'video' }
  }
  return { ...base, mediaKey: '', kind: 'local', mediaKind: 'video' }
}

// EpisodePlayer 播放订阅节目：已下载文件走 /media，音频/直链视频走 /podcast-stream，
// YouTube/B站走各自官方 iframe，视频由平台 CDN 直接送到手机，不经过桌面代理或 tunnel。
function EpisodePlayer({
  episode,
  onMediaRef,
}: {
  episode: FeedEpisode
  onMediaRef: (el: HTMLMediaElement | null) => void
}) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const biliBVID = episode.link?.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)?.[1] ?? ''
  // B站节目先解析 cid 再写历史，保证 key 与桌面端 bili:<bvid>:<cid> 一致，
  // 否则多 P 视频会静默播 P1，且两端续播进度无法互通。
  const [biliCid, setBiliCid] = useState(episode.biliCid ?? 0)
  const [biliParts, setBiliParts] = useState<BiliPart[]>([])
  const [partsOpen, setPartsOpen] = useState(false)
  const [cidReady, setCidReady] = useState(!biliBVID || (episode.biliCid ?? 0) > 0)
  const [source, setSource] = useState<{
    kind: 'audio' | 'video' | 'iframe'
    url: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const effectiveEpisode = useMemo(
    () => (biliCid > 0 ? { ...episode, biliCid } : episode),
    [episode, biliCid],
  )
  const historyInput = useMemo(() => {
    const input = historyInputOf(effectiveEpisode)
    // cid 解析完成前不写历史，避免先落一条 bili:<bvid> 的错误 key。
    return cidReady ? input : { ...input, mediaKey: '' }
  }, [effectiveEpisode, cidReady])

  // 平台 iframe 无法读取进度，只在开始播放时记录一条历史。
  usePlaybackProgress(mediaRef, historyInput, source?.kind === 'audio' || source?.kind === 'video')

  useEffect(() => {
    // iframe 来源没有可控制的媒体元素，迷你条此时只做展开入口。
    onMediaRef(source?.kind === 'iframe' ? null : mediaRef.current)
    return () => onMediaRef(null)
  }, [onMediaRef, source?.kind])

  useEffect(() => {
    let cancelled = false
    const resolve = async () => {
      if (episode.localPath) {
        const isVideo = /\.(mp4|m4v|mov|webm|mkv)$/i.test(episode.localPath)
        return {
          kind: (isVideo ? 'video' : 'audio') as 'audio' | 'video',
          url: mediaURL(episode.localPath),
        }
      }
      if (episode.audioUrl || episode.mediaUrl) {
        return {
          kind: (episode.mediaUrl ? 'video' : 'audio') as 'audio' | 'video',
          url: podcastStreamURL(episode.id),
        }
      }
      const yt = episode.link?.match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
      if (yt) {
        return { kind: 'iframe' as const, url: youtubeEmbedURL(yt[1]) }
      }
      if (biliBVID) {
        let cid = episode.biliCid ?? 0
        let parts: BiliPart[] = []
        try {
          const info = await api.biliInfo(biliBVID)
          parts = info.ok ? info.parts || [] : []
          if (!cancelled) setBiliParts(parts)
          // 历史里已记录分 P 时沿用该 cid，否则用接口返回的默认 P。
          if (cid <= 0 && info.ok && info.cid > 0) cid = info.cid
        } catch {
          // 分 P 信息拿不到时仍可播放默认 P1；历史 key 会退化为 bili:<bvid>。
        }
        const page = parts.find((p) => p.cid === cid)?.page ?? 1
        if (!cancelled) {
          setBiliCid(cid)
          setCidReady(true)
        }
        return { kind: 'iframe' as const, url: bilibiliEmbedURL(biliBVID, cid, page) }
      }
      throw new Error('该节目没有可播放的媒体地址')
    }
    resolve()
      .then((src) => {
        if (!cancelled) setSource(src)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [episode, biliBVID])

  const playError = () => setError('媒体加载失败，请确认桌面服务正在运行且节目源有效')

  // 切换分 P：换 iframe 的 cid+page 重载播放器，biliCid 变化后 historyInput
  // 会生成新的 bili:<bvid>:<cid> key，进度按 P 隔离，与桌面端一致。
  const selectBiliPart = (part: BiliPart) => {
    setPartsOpen(false)
    if (!biliBVID || part.cid === biliCid) return
    setBiliCid(part.cid)
    setSource({
      kind: 'iframe',
      url: bilibiliEmbedURL(biliBVID, part.cid, part.page),
    })
  }

  return (
    <div>
      {loading && <p className="m-hint">正在获取播放地址…</p>}
      {error && <p className="m-error">{error}</p>}
      {source?.kind === 'iframe' ? (
        <iframe
          key={source.url}
          className="m-video-frame"
          src={source.url}
          title={episode.title || '视频播放器'}
          allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
        />
      ) : source?.kind === 'video' ? (
        <video
          ref={mediaRef as React.RefObject<HTMLVideoElement>}
          className="m-media"
          src={source.url}
          controls
          playsInline
          autoPlay
          onError={playError}
        />
      ) : source ? (
        <>
          <audio
            ref={mediaRef as React.RefObject<HTMLAudioElement>}
            className="m-audio"
            src={source.url}
            autoPlay
            onError={playError}
          />
          <MediaControls mediaRef={mediaRef} />
        </>
      ) : null}
      {biliBVID && biliParts.length > 1 && (
        <>
          <button type="button" className="m-bili-parts-trigger" onClick={() => setPartsOpen(true)}>
            <span>
              选集 · P{biliParts.find((p) => p.cid === biliCid)?.page ?? 1}/{biliParts.length}
            </span>
            <ChevronRight size={16} />
          </button>
          {partsOpen && (
            <div
              className="m-bili-sheet"
              onClick={() => setPartsOpen(false)}
              onTouchStart={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
            >
              <div className="m-bili-sheet-panel" onClick={(e) => e.stopPropagation()}>
                <div className="m-bili-sheet-head">
                  <span>选集（共 {biliParts.length} P）</span>
                  <button type="button" onClick={() => setPartsOpen(false)}>
                    关闭
                  </button>
                </div>
                <div className="m-bili-sheet-grid">
                  {biliParts.map((part) => (
                    <button
                      key={part.cid}
                      type="button"
                      className={`m-bili-sheet-part${
                        part.cid === biliCid ? ' m-bili-sheet-part--active' : ''
                      }`}
                      aria-pressed={part.cid === biliCid}
                      onClick={() => selectBiliPart(part)}
                    >
                      <span className="m-bili-sheet-part-index">P{part.page}</span>
                      <span className="m-bili-sheet-part-name">
                        {part.title || `P${part.page}`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {episode.description && <p className="m-feed-desc">{episode.description}</p>}
    </div>
  )
}

function EpisodeList({ feed, onPlay }: { feed: Feed; onPlay: (episode: FeedEpisode) => void }) {
  const [episodes, setEpisodes] = useState<FeedEpisode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)

  const load = useCallback(
    (offset: number) => {
      setLoading(true)
      api
        .feedEpisodes(feed.id, 30, offset)
        .then((data) => {
          setEpisodes((prev) => (offset === 0 ? data.episodes : [...prev, ...data.episodes]))
          setHasMore(data.hasMore)
        })
        .catch((err) => setError(err instanceof Error ? err.message : '加载失败'))
        .finally(() => setLoading(false))
    },
    [feed.id],
  )

  useEffect(() => {
    load(0)
  }, [load])

  return (
    <div>
      {error && <p className="m-error">{error}</p>}
      {loading && episodes.length === 0 ? (
        <LoadingCards />
      ) : episodes.length === 0 ? (
        <p className="m-hint">该订阅源暂无节目。</p>
      ) : (
        <>
          {episodes.map((ep) => (
            <div className="m-card m-media-item" key={ep.id}>
              {ep.image || feed.image ? (
                <img
                  className="m-media-thumb"
                  src={feedImageURL(ep.image || feed.image)}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
                  }}
                />
              ) : (
                <span className="m-media-icon" data-type="podcast">
                  <Rss size={22} />
                </span>
              )}
              <div className="m-media-info">
                <div className="m-media-title">{ep.title || '未命名节目'}</div>
                <div className="m-meta">
                  <PlatformBadge url={ep.link || feed.url} />
                  {ep.publishedAt?.slice(0, 10) || '日期未知'}
                  {formatDuration(ep.duration) ? ` · ${formatDuration(ep.duration)}` : ''}
                  {ep.audioUrl ? ' · 音频' : ''}
                  {ep.mediaUrl ? ' · 视频' : ''}
                  {ep.localPath ? ' · 已下载' : ''}
                </div>
                {ep.description && <div className="m-feed-desc">{ep.description}</div>}
              </div>
              <button className="m-media-action" aria-label="播放" onClick={() => onPlay(ep)}>
                <Play size={20} fill="currentColor" />
              </button>
            </div>
          ))}
          {hasMore && (
            <button
              className="m-button"
              style={{ width: '100%' }}
              onClick={() => load(episodes.length)}
            >
              {loading ? '加载中…' : '加载更多'}
            </button>
          )}
        </>
      )}
    </div>
  )
}

function FeedsView({ onSelectFeed }: { onSelectFeed: (feed: Feed) => void }) {
  const [feeds, setFeeds] = useState<Feed[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .feeds()
      .then((data) => {
        if (!cancelled) setFeeds(data.feeds || [])
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const groups = useMemo(() => {
    const result: Record<FeedPlatform, Feed[]> = {
      bilibili: [],
      youtube: [],
      podcast: [],
    }
    for (const feed of feeds) result[feedPlatform(feed.url)].push(feed)
    return result
  }, [feeds])

  if (loading) return <LoadingCards />
  if (error) return <p className="m-error">{error}</p>
  if (feeds.length === 0) return <p className="m-hint">暂无订阅源，请先在桌面端「播客」页订阅。</p>

  const renderFeed = (feed: Feed) => (
    <button className="m-card m-feed-item" key={feed.id} onClick={() => onSelectFeed(feed)}>
      {feed.image ? (
        <img
          className="m-feed-avatar"
          src={feedImageURL(feed.image)}
          alt=""
          loading="lazy"
          onError={(e) => {
            ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
          }}
        />
      ) : (
        <span className="m-media-icon">
          <Rss size={22} />
        </span>
      )}
      <span className="m-media-info">
        <span className="m-media-title">{feed.title || feed.url}</span>
        <span className="m-meta">
          <PlatformBadge url={feed.url} />
          {feed.episodeCount} 期{feed.lastError ? ' · 上次更新失败' : ''}
        </span>
        {feed.description && <span className="m-feed-desc">{feed.description}</span>}
      </span>
      <ChevronRight className="m-chevron" size={20} />
    </button>
  )

  return (
    <div>
      <p className="m-section-label">订阅源 {feeds.length} 个</p>
      {(
        [
          ['bilibili', 'B站'],
          ['youtube', 'YouTube'],
          ['podcast', '播客 / RSS'],
        ] as const
      ).map(([key, label]) =>
        groups[key].length ? (
          <div key={key}>
            <p className="m-section-label m-section-label--group">
              {label} · {groups[key].length}
            </p>
            {groups[key].map(renderFeed)}
          </div>
        ) : null,
      )}
    </div>
  )
}

// 历史记录恢复播放：本地素材交给素材播放器，订阅来源构造最小节目对象交给订阅播放器。
function playHistoryEntry(entry: HistoryEntry): {
  file?: LibraryFile
  episode?: FeedEpisode
} {
  if (entry.kind === 'local') {
    return {
      file: {
        path: entry.mediaKey,
        name: entry.title || entry.mediaKey.split('/').pop() || '素材',
        type: entry.mediaKind === 'video' ? 'video' : 'audio',
      },
    }
  }
  const base: FeedEpisode = {
    id: entry.episodeId || 0,
    feedId: 0,
    title: entry.title,
    description: '',
    audioUrl: '',
    mediaUrl: '',
    publishedAt: '',
    duration: entry.duration,
    localPath: '',
    image: entry.cover || '',
    link: entry.sourceUrl || '',
  }
  if (entry.kind === 'podcast') {
    // 已下载节目用本地路径播放；在线节目用 episodeId 走 /podcast-stream 由桌面代理。
    if (!/^https?:\/\//i.test(entry.mediaKey)) {
      return { episode: { ...base, localPath: entry.mediaKey } }
    }
    if (entry.mediaKind === 'video') {
      return { episode: { ...base, mediaUrl: entry.mediaKey } }
    }
    return { episode: { ...base, audioUrl: entry.mediaKey } }
  }
  if (entry.kind === 'youtube') {
    const id = entry.mediaKey.replace(/^yt:/, '')
    return { episode: { ...base, link: `https://www.youtube.com/watch?v=${id}` } }
  }
  if (entry.kind === 'bilibili') {
    const [bvid, cid] = entry.mediaKey.replace(/^bili:/, '').split(':')
    return {
      episode: {
        ...base,
        link: `https://www.bilibili.com/video/${bvid}`,
        biliCid: Number(cid) || 0,
      },
    }
  }
  return {}
}

export default function App() {
  const [authorized, setAuthorized] = useState(() => Boolean(getStoredCode()))
  const [tab, setTab] = useState<Tab>('library')
  const [layer, setLayer] = useState<Layer | null>(null)
  const [minimized, setMinimized] = useState(false)
  const [mediaPlaying, setMediaPlaying] = useState(false)
  const [lookup, setLookup] = useState<{
    word: string
    sentence: string
    onSaved?: (word: string) => void
  } | null>(null)
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const touchStart = useRef<{ x: number; y: number } | null>(null)

  const openLookup = useCallback<LookupHandler>((word, sentence, onSaved) => {
    setLookup({ word, sentence, onSaved })
  }, [])

  const onMediaRef = useCallback((el: HTMLMediaElement | null) => {
    mediaRef.current = el
  }, [])

  const openLayer = (next: Layer) => {
    setLayer(next)
    setMinimized(false)
  }

  const playFromHistory = (entry: HistoryEntry) => {
    const { file, episode } = playHistoryEntry(entry)
    if (file) openLayer({ kind: 'player', file, title: file.name })
    else if (episode) openLayer({ kind: 'episode', episode, title: episode.title || '正在播放' })
  }

  // 媒体层返回时只收起界面、不卸载组件，播放得以继续；其余层直接关闭。
  const handleBack = useCallback(() => {
    if (!layer) return
    if (layer.kind === 'player' || layer.kind === 'episode') {
      setMinimized(true)
      return
    }
    // 背诵页返回词书列表；列表再返回生词页。
    if (layer.kind === 'dictRecite') {
      setLayer({ kind: 'dictBooks', title: '分级词书' })
      return
    }
    // 文章阅读页返回文章列表；列表再返回生词页。
    if (layer.kind === 'articleRead') {
      setLayer({ kind: 'articleList', title: '新概念文章' })
      return
    }
    setLayer(null)
    setMinimized(false)
  }, [layer])

  const closeLayer = () => {
    setLayer(null)
    setMinimized(false)
  }

  const togglePlay = () => {
    const el = mediaRef.current
    if (!el) {
      setMinimized(false)
      return
    }
    if (el.paused) void el.play().catch(() => {})
    else el.pause()
  }

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0]
    // 只认屏幕左缘起手，避免滚动列表时误触发返回。
    if (touch.clientX < 60) touchStart.current = { x: touch.clientX, y: touch.clientY }
  }

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current
    touchStart.current = null
    if (!start) return
    // 划词时手指会横向拖动，有选中内容就不当作返回手势。
    if (window.getSelection()?.toString()) return
    const touch = e.changedTouches[0]
    if (touch.clientX - start.x > 80 && Math.abs(touch.clientY - start.y) < 60) handleBack()
  }

  // 同步媒体播放状态给迷你条；媒体元素由推入层异步挂载，依赖 layer 重新绑定。
  useEffect(() => {
    const el = mediaRef.current
    if (!el) {
      setMediaPlaying(false)
      return
    }
    const onPlay = () => setMediaPlaying(true)
    const onPause = () => setMediaPlaying(false)
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    setMediaPlaying(!el.paused)
    return () => {
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
    }
  }, [layer, minimized])

  // 401 统一处理：访问码轮换或 Cookie 过期后，任意请求都会让活跃会话回到登录页。
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearStoredCode()
      setAuthorized(false)
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  // 首次进入时用已存访问码验证 Cookie 是否仍有效；401 由上面的全局处理器统一退出。
  useEffect(() => {
    if (!authorized) return
    void api.library().catch(() => {})
  }, [authorized])

  if (!authorized) {
    return <AuthGate onSuccess={() => setAuthorized(true)} />
  }

  const logoutUser = () => {
    void logout()
    clearStoredCode()
    setAuthorized(false)
  }

  const isMediaLayer = layer?.kind === 'player' || layer?.kind === 'episode'
  const page = pageMeta[tab]

  return (
    <WordLookupContext.Provider value={openLookup}>
      <div
        className="m-app"
        data-push={layer ? 'true' : 'false'}
        data-minimized={minimized ? 'true' : 'false'}
      >
        <div className="m-pages">
          <div className="m-page">
            <div className="m-page-head">
              <div>
                <h1 className="m-page-title">{page.title}</h1>
                <p className="m-page-sub">{page.subtitle}</p>
              </div>
              <button className="m-page-action" onClick={logoutUser}>
                退出
              </button>
            </div>

            {/* 生词页需要固定工具栏、只让列表滚动，其余页面沿用整页滚动 */}
            <div className="m-page-body" data-split={tab === 'words' ? 'true' : undefined}>
              {tab === 'library' ? (
                <LibraryView
                  onPlay={(file) => openLayer({ kind: 'player', file, title: file.name })}
                  onRead={(file) => openLayer({ kind: 'read', file, title: '阅读' })}
                />
              ) : tab === 'words' ? (
                <WordsView
                  onOpenDict={() => openLayer({ kind: 'dictBooks', title: '分级词书' })}
                  onOpenArticles={() => openLayer({ kind: 'articleList', title: '新概念文章' })}
                />
              ) : tab === 'history' ? (
                <HistoryView onPlay={playFromHistory} />
              ) : (
                <FeedsView
                  onSelectFeed={(feed) =>
                    openLayer({ kind: 'episodeList', feed, title: feed.title || '节目列表' })
                  }
                />
              )}
            </div>
          </div>

          {layer && (
            <div
              className="m-push"
              data-minimized={minimized ? 'true' : 'false'}
              onTouchStart={onTouchStart}
              onTouchEnd={onTouchEnd}
            >
              <div className="m-navbar">
                <button className="m-navbar-back" onClick={handleBack}>
                  <ChevronLeft size={20} strokeWidth={2} />
                  返回
                </button>
                <span className="m-navbar-title">{layer.title}</span>
                <span className="m-navbar-action" />
              </div>

              <div
                className="m-push-body"
                data-fill={layer.kind === 'read' && layer.file.type === 'pdf' ? 'true' : undefined}
              >
                {layer.kind === 'player' ? (
                  <Player key={layer.file.path} file={layer.file} onMediaRef={onMediaRef} />
                ) : layer.kind === 'read' ? (
                  <ReadView key={layer.file.path} file={layer.file} />
                ) : layer.kind === 'episode' ? (
                  <EpisodePlayer
                    key={`${layer.episode.id}:${layer.episode.biliCid ?? 0}`}
                    episode={layer.episode}
                    onMediaRef={onMediaRef}
                  />
                ) : layer.kind === 'dictBooks' ? (
                  <DictBooksView
                    onOpen={(book) =>
                      openLayer({ kind: 'dictRecite', book, title: dictLabel(book.tag) })
                    }
                  />
                ) : layer.kind === 'dictRecite' ? (
                  <DictReciteView key={layer.book.tag} book={layer.book} />
                ) : layer.kind === 'articleList' ? (
                  <ArticleListView
                    onOpen={(item, title) =>
                      openLayer({ kind: 'articleRead', article: item, title })
                    }
                  />
                ) : layer.kind === 'articleRead' ? (
                  <ArticleStudyView key={layer.article.id} article={layer.article} />
                ) : (
                  <EpisodeList
                    key={layer.feed.id}
                    feed={layer.feed}
                    onPlay={(episode) =>
                      openLayer({ kind: 'episode', episode, title: episode.title || '正在播放' })
                    }
                  />
                )}
              </div>

              {isMediaLayer && (
                <div
                  className="m-mini"
                  role="button"
                  tabIndex={0}
                  aria-label="展开播放器"
                  onClick={() => setMinimized(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setMinimized(false)
                    }
                  }}
                >
                  <button
                    className="m-mini-play"
                    aria-label={mediaPlaying ? '暂停' : '播放'}
                    onClick={(e) => {
                      e.stopPropagation()
                      togglePlay()
                    }}
                  >
                    {mediaPlaying ? (
                      <Pause size={18} fill="currentColor" />
                    ) : (
                      <Play size={18} fill="currentColor" />
                    )}
                  </button>
                  <div className="m-mini-info">
                    <p className="m-mini-title">{layer.title}</p>
                    <p className="m-mini-meta">点按展开播放器</p>
                  </div>
                  <button
                    className="m-mini-close"
                    aria-label="关闭播放器"
                    onClick={(e) => {
                      e.stopPropagation()
                      closeLayer()
                    }}
                  >
                    <X size={18} />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <nav className="m-tabbar">
          {tabItems.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              className="m-tabbar-item"
              data-active={tab === key}
              onClick={() => {
                setLayer(null)
                setMinimized(false)
                setTab(key)
              }}
            >
              <span className="m-tabbar-icon">
                <Icon size={22} strokeWidth={tab === key ? 2.2 : 1.8} />
              </span>
              {label}
            </button>
          ))}
        </nav>
      </div>
      {lookup && (
        <WordLookupSheet
          key={`${lookup.word}:${lookup.sentence}`}
          word={lookup.word}
          sentence={lookup.sentence}
          onSaved={lookup.onSaved}
          onClose={() => setLookup(null)}
        />
      )}
    </WordLookupContext.Provider>
  )
}
