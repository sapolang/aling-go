import { type Feed, type FeedEpisode, api, feedImageURL } from '../api'
import { Play, Rss } from 'lucide-react'
import { errorMessage, hideImageOnError } from '../helpers'
import { formatDuration } from '../lib/format'
import { useCallback, useEffect, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'
import { PlatformBadge } from '../components/PlatformBadge'

export function EpisodeList({
  feed,
  onPlay,
}: {
  feed: Feed
  onPlay: (episode: FeedEpisode) => void
}) {
  const [episodes, setEpisodes] = useState<FeedEpisode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)

  const load = useCallback(
    async (offset: number, isActive: () => boolean = () => true) => {
      setLoading(true)
      try {
        const data = await api.feedEpisodes(feed.id, 30, offset)
        if (!isActive()) return
        setEpisodes((prev) => (offset === 0 ? data.episodes : [...prev, ...data.episodes]))
        setHasMore(data.hasMore)
      } catch (err) {
        if (!isActive()) return
        setError(errorMessage(err, '加载失败'))
      } finally {
        if (isActive()) setLoading(false)
      }
    },
    [feed.id],
  )

  useEffect(() => {
    let cancelled = false
    void load(0, () => !cancelled)
    return () => {
      cancelled = true
    }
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
                  onError={hideImageOnError}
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
