import { useCallback, useEffect, useRef, useState, type TouchEvent } from 'react'
import { BookOpen, ChevronLeft, FolderOpen, History, Pause, Play, Rss, X } from 'lucide-react'
import {
  api,
  clearStoredCode,
  fetchAuthRequired,
  getStoredCode,
  logout,
  setUnauthorizedHandler,
  type ArticleItem,
  type DictBook,
  type Feed,
  type FeedEpisode,
  type HistoryEntry,
  type LibraryFile,
} from './api'
import { AuthGate } from './components/AuthGate'
import { LibraryView } from './views/LibraryView'
import { WordsView } from './views/WordsView'
import { HistoryView } from './views/HistoryView'
import { FeedsView } from './views/FeedsView'
import { Player } from './views/Player'
import { ReadView } from './components/ReadView'
import { EpisodePlayer } from './views/EpisodePlayer'
import { DictBooksView } from './views/DictBooksView'
import { DictReciteView } from './views/DictReciteView'
import { ArticleListView } from './views/ArticleListView'
import { ArticleStudyView } from './views/ArticleStudyView'
import { EpisodeList } from './views/EpisodeList'
import { WordLookupSheet } from './components/WordLookupSheet'
import {
  BACK_GESTURE_DISTANCE_PX,
  BACK_GESTURE_EDGE_PX,
  BACK_GESTURE_TOLERANCE_PX,
} from './constants'
import { dictLabel } from './lib/feed'
import { playHistoryEntry } from './lib/playback'
import { type LookupHandler, WordLookupContext } from './lib/wordLookup'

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

export default function App() {
  // 挂载时先探测服务端是否需要访问码，避免免认证时闪现访问码输入页。
  const [checkingAuth, setCheckingAuth] = useState(true)
  const [authorized, setAuthorized] = useState(false)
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
    if (touch.clientX < BACK_GESTURE_EDGE_PX)
      touchStart.current = { x: touch.clientX, y: touch.clientY }
  }

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current
    touchStart.current = null
    if (!start) return
    // 划词时手指会横向拖动，有选中内容就不当作返回手势。
    if (window.getSelection()?.toString()) return
    const touch = e.changedTouches[0]
    if (
      touch.clientX - start.x > BACK_GESTURE_DISTANCE_PX &&
      Math.abs(touch.clientY - start.y) < BACK_GESTURE_TOLERANCE_PX
    ) {
      handleBack()
    }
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

  // 启动探测：服务端访问码留空时直接进入；需要访问码时，本地有缓存码则
  // 沿用已登录 Cookie（有效性由下面的 library 校验与 401 处理器兜底），
  // 否则显示访问码输入页。探测失败按「需要访问码」保守处理。
  useEffect(() => {
    let cancelled = false
    void fetchAuthRequired()
      .then((required) => {
        if (cancelled) return
        setAuthorized(!required || Boolean(getStoredCode()))
      })
      .catch(() => {
        if (!cancelled) setAuthorized(Boolean(getStoredCode()))
      })
      .finally(() => {
        if (!cancelled) setCheckingAuth(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 首次进入时用已存访问码验证 Cookie 是否仍有效；401 由上面的全局处理器统一退出。
  useEffect(() => {
    if (!authorized) return
    void api.library().catch(() => {})
  }, [authorized])

  if (checkingAuth) {
    return (
      <div className="m-center">
        <p className="m-subtitle">正在连接…</p>
      </div>
    )
  }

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
