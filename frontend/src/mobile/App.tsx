import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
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

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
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

function Player({ file, onClose }: { file: LibraryFile; onClose: () => void }) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const [subtitles, setSubtitles] = useState<SubtitleItem[]>([])
  const [currentTime, setCurrentTime] = useState(0)
  const [error, setError] = useState('')
  const isVideo = file.type === 'video'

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

  useEffect(() => {
    let cancelled = false
    api
      .subtitles(file.path)
      .then((subs) => {
        if (!cancelled) setSubtitles(subs || [])
      })
      .catch(() => {
        if (!cancelled) setSubtitles([])
      })
    return () => {
      cancelled = true
    }
  }, [file.path])

  const activeIndex = useMemo(() => {
    for (let i = 0; i < subtitles.length; i++) {
      const item = subtitles[i]
      if (currentTime >= item.start && currentTime <= item.end) return i
    }
    return -1
  }, [subtitles, currentTime])

  const active = activeIndex >= 0 ? subtitles[activeIndex] : null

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

  const source = mediaURL(file.path)
  return (
    <div>
      <div className="m-row" style={{ marginBottom: 12 }}>
        <div className="m-name">{file.name}</div>
        <button className="m-button" onClick={onClose}>
          关闭
        </button>
      </div>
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
        <audio
          ref={mediaRef as React.RefObject<HTMLAudioElement>}
          src={source}
          controls
          onTimeUpdate={onTimeUpdate}
          onError={() => setError('媒体加载失败，请确认桌面服务正在运行')}
        />
      )}
      <div className="m-subtitle">
        {active ? (
          <>
            <div className="m-subtitle-original">{active.text}</div>
          </>
        ) : (
          <span className="m-meta">{subtitles.length ? '等待字幕…' : '该材料暂无字幕'}</span>
        )}
      </div>
      {error && <p className="m-error">{error}</p>}
      {subtitles.length > 0 && (
        <div className="m-subtitle-list" style={{ marginTop: 12 }}>
          {subtitles.map((item, index) => (
            <div
              key={`${item.start}-${index}`}
              className="m-subtitle-line"
              data-active={index === activeIndex}
              onClick={() => seekTo(item.start)}
            >
              <span style={{ color: '#6b7280', marginRight: 8 }}>{formatTime(item.start)}</span>
              {item.text}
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

  if (loading) return <p className="m-hint">加载中…</p>
  if (error) return <p className="m-error">{error}</p>
  if (files.length === 0) return <p className="m-hint">媒体库为空，请先在桌面端导入材料。</p>

  return (
    <div>
      {files.map((file) => (
        <div className="m-card" key={file.path}>
          <div className="m-row">
            <div style={{ minWidth: 0 }}>
              <div className="m-name" style={{ whiteSpace: 'normal' }}>
                {file.name}
              </div>
              <div className="m-meta">
                {FILE_TYPE_LABELS[file.type] || file.type || '未知类型'}
                {file.lastPosition ? ` · 上次 ${formatTime(file.lastPosition)}` : ''}
              </div>
            </div>
            {file.type === 'pdf' || file.type === 'web' ? (
              <button className="m-button m-button-primary" onClick={() => onRead(file)}>
                阅读
              </button>
            ) : (
              <button className="m-button m-button-primary" onClick={() => onPlay(file)}>
                播放
              </button>
            )}
          </div>
          {file.type === 'video' && (
            <img
              src={thumbnailURL(file.path)}
              alt=""
              style={{ width: '100%', borderRadius: 8, marginTop: 10 }}
            />
          )}
        </div>
      ))}
    </div>
  )
}

function ReadView({ file, onClose }: { file: LibraryFile; onClose: () => void }) {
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
      <div className="m-row" style={{ marginBottom: 12 }}>
        <button className="m-button" onClick={onClose}>
          ← 返回
        </button>
        <div className="m-name" style={{ minWidth: 0, textAlign: 'right' }}>
          {result?.kind === 'pdf' ? 'PDF 阅读' : '网页阅读'}
        </div>
      </div>
      {error && <p className="m-error">{error}</p>}
      {!result && !error ? (
        <p className="m-hint">正在加载正文…</p>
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

function WordsView() {
  const [allWords, setAllWords] = useState<Word[]>([])
  const [reviewWords, setReviewWords] = useState<Word[]>([])
  const [mode, setMode] = useState<'all' | 'review'>('all')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState<number | null>(null)
  const [, forceSpeakUpdate] = useState(0)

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

  if (loading) return <p className="m-hint">加载中…</p>
  if (error) return <p className="m-error">{error}</p>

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
    <div>
      <div className="m-words-toolbar">
        <input
          className="m-input"
          placeholder="搜索单词、释义或标签"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="m-segment">
          <button data-active={mode === 'all'} onClick={() => setMode('all')}>
            全部 {allWords.length}
          </button>
          <button data-active={mode === 'review'} onClick={() => setMode('review')}>
            待复习 {reviewWords.length}
          </button>
        </div>
      </div>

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
            <div className="m-card" key={word.id}>
              <div className="m-word-head">
                <button
                  className="m-speak"
                  data-active={getSpeakingKey() === `word-${word.id}`}
                  title="朗读"
                  onClick={() =>
                    void speak(word.word, `word-${word.id}`, () => forceSpeakUpdate((n) => n + 1))
                  }
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                </button>
                <span className="m-word">{word.word}</span>
                {word.phonetic && <span className="m-phonetic">{word.phonetic}</span>}
                <span className="m-level" data-level={word.level}>
                  {LEVEL_LABELS[word.level] ?? '待学习'}
                </span>
              </div>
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
      {items.map((item) => (
        <div className="m-card" key={item.mediaKey}>
          <div className="m-row">
            <div style={{ minWidth: 0 }}>
              <div className="m-name" style={{ whiteSpace: 'normal' }}>
                {item.title || item.mediaKey}
              </div>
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
                {item.position > 0 ? ` · 上次 ${formatTime(item.position)}` : ''}
              </div>
            </div>
            {item.kind !== 'web' && (
              <button className="m-button m-button-primary" onClick={() => onPlay(item)}>
                播放
              </button>
            )}
          </div>
        </div>
      ))}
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
function EpisodePlayer({ episode, onClose }: { episode: FeedEpisode; onClose: () => void }) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const biliBVID = episode.link?.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)?.[1] ?? ''
  // B站节目先解析 cid 再写历史，保证 key 与桌面端 bili:<bvid>:<cid> 一致，
  // 否则多 P 视频会静默播 P1，且两端续播进度无法互通。
  const [biliCid, setBiliCid] = useState(episode.biliCid ?? 0)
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
        if (cid <= 0) {
          try {
            const info = await api.biliInfo(biliBVID)
            if (info.ok && info.cid > 0) cid = info.cid
          } catch {
            // 分 P 信息拿不到时仍可播放默认 P1；历史 key 会退化为 bili:<bvid>。
          }
        }
        if (!cancelled) {
          setBiliCid(cid)
          setCidReady(true)
        }
        return { kind: 'iframe' as const, url: bilibiliEmbedURL(biliBVID, cid) }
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

  return (
    <div>
      <div className="m-row" style={{ marginBottom: 12 }}>
        <div className="m-name" style={{ minWidth: 0, whiteSpace: 'normal' }}>
          {episode.title || '未命名节目'}
        </div>
        <button className="m-button" onClick={onClose}>
          关闭
        </button>
      </div>
      {loading && <p className="m-hint">正在获取播放地址…</p>}
      {error && <p className="m-error">{error}</p>}
      {source?.kind === 'iframe' ? (
        <iframe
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
        <audio
          ref={mediaRef as React.RefObject<HTMLAudioElement>}
          className="m-audio"
          src={source.url}
          controls
          autoPlay
          onError={playError}
        />
      ) : null}
      {episode.description && <p className="m-feed-desc">{episode.description}</p>}
    </div>
  )
}

function EpisodeList({
  feed,
  onBack,
  onPlay,
}: {
  feed: Feed
  onBack: () => void
  onPlay: (episode: FeedEpisode) => void
}) {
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
      <div className="m-row" style={{ marginBottom: 12 }}>
        <button className="m-button" onClick={onBack}>
          ← 返回
        </button>
        <div className="m-name" style={{ minWidth: 0, textAlign: 'right' }}>
          {feed.title}
        </div>
      </div>
      {error && <p className="m-error">{error}</p>}
      {loading && episodes.length === 0 ? (
        <p className="m-hint">加载中…</p>
      ) : episodes.length === 0 ? (
        <p className="m-hint">该订阅源暂无节目。</p>
      ) : (
        <>
          {episodes.map((ep) => (
            <div className="m-card" key={ep.id}>
              {(ep.image || feed.image) && (
                <img
                  className="m-feed-cover"
                  src={feedImageURL(ep.image || feed.image)}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                  }}
                />
              )}
              <div className="m-name" style={{ whiteSpace: 'normal' }}>
                {ep.title || '未命名节目'}
              </div>
              <div className="m-meta">
                {ep.publishedAt?.slice(0, 10) || '日期未知'}
                {formatDuration(ep.duration) ? ` · ${formatDuration(ep.duration)}` : ''}
                {ep.audioUrl ? ' · 音频' : ''}
                {ep.mediaUrl ? ' · 视频' : ''}
                {ep.localPath ? ' · 已下载' : ''}
              </div>
              {ep.description && <p className="m-feed-desc">{ep.description}</p>}
              <div className="m-feed-actions">
                <button className="m-button m-button-primary" onClick={() => onPlay(ep)}>
                  播放
                </button>
              </div>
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

function FeedsView({ onPlay }: { onPlay: (episode: FeedEpisode) => void }) {
  const [feeds, setFeeds] = useState<Feed[]>([])
  const [selected, setSelected] = useState<Feed | null>(null)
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

  if (selected) {
    return <EpisodeList feed={selected} onBack={() => setSelected(null)} onPlay={onPlay} />
  }
  if (loading) return <p className="m-hint">加载中…</p>
  if (error) return <p className="m-error">{error}</p>
  if (feeds.length === 0) return <p className="m-hint">暂无订阅源，请先在桌面端「播客」页订阅。</p>

  return (
    <div>
      <p className="m-hint" style={{ marginTop: 0 }}>
        订阅源 {feeds.length} 个
      </p>
      {feeds.map((feed) => (
        <div className="m-card" key={feed.id}>
          <div className="m-feed-row">
            {feed.image && (
              <img
                className="m-feed-avatar"
                src={feedImageURL(feed.image)}
                alt=""
                loading="lazy"
                onError={(e) => {
                  ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                }}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <div className="m-name" style={{ whiteSpace: 'normal' }}>
                {feed.title || feed.url}
              </div>
              <div className="m-meta">
                {feed.episodeCount} 期{feed.lastError ? ` · 上次更新失败` : ''}
              </div>
            </div>
          </div>
          {feed.description && <p className="m-feed-desc">{feed.description}</p>}
          <button
            className="m-button m-button-primary"
            style={{ marginTop: 10, width: '100%' }}
            onClick={() => setSelected(feed)}
          >
            查看节目
          </button>
        </div>
      ))}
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
  const [playing, setPlaying] = useState<LibraryFile | null>(null)
  const [reading, setReading] = useState<LibraryFile | null>(null)
  const [playingEpisode, setPlayingEpisode] = useState<FeedEpisode | null>(null)

  const playFromHistory = (entry: HistoryEntry) => {
    const { file, episode } = playHistoryEntry(entry)
    if (file) setPlaying(file)
    else if (episode) setPlayingEpisode(episode)
  }

  // 播放/阅读视图会替换当前 tab 内容，切 tab 前先退出这些视图，
  // 否则 tab 状态虽然变了，页面上仍然显示播放器。
  const switchTab = (value: Tab) => {
    setReading(null)
    setPlaying(null)
    setPlayingEpisode(null)
    setTab(value)
  }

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

  return (
    <div className="m-app">
      <div className="m-header">
        <div>
          <h1 className="m-title">语练</h1>
          <p className="m-subtitle">随手听，随时学</p>
        </div>
        <button
          className="m-button"
          onClick={() => {
            void logout()
            clearStoredCode()
            setAuthorized(false)
          }}
        >
          退出
        </button>
      </div>

      <div className="m-tabs">
        {(
          [
            ['library', '素材'],
            ['words', '生词'],
            ['history', '记录'],
            ['feeds', '订阅'],
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            className="m-tab"
            data-active={tab === value}
            onClick={() => switchTab(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {reading ? (
        <ReadView key={reading.path} file={reading} onClose={() => setReading(null)} />
      ) : playing ? (
        <Player key={playing.path} file={playing} onClose={() => setPlaying(null)} />
      ) : playingEpisode ? (
        <EpisodePlayer
          key={`${playingEpisode.id}:${playingEpisode.biliCid ?? 0}`}
          episode={playingEpisode}
          onClose={() => setPlayingEpisode(null)}
        />
      ) : tab === 'library' ? (
        <LibraryView onPlay={setPlaying} onRead={setReading} />
      ) : tab === 'words' ? (
        <WordsView />
      ) : tab === 'history' ? (
        <HistoryView onPlay={playFromHistory} />
      ) : (
        <FeedsView onPlay={setPlayingEpisode} />
      )}
    </div>
  )
}
