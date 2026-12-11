import { ChevronRight, Rss } from 'lucide-react'
import { type Feed, api, feedImageURL } from '../api'
import { type FeedPlatform, feedPlatform } from '../lib/feed'
import { errorMessage, hideImageOnError } from '../helpers'
import { useEffect, useMemo, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'
import { PlatformBadge } from '../components/PlatformBadge'

export function FeedsView({ onSelectFeed }: { onSelectFeed: (feed: Feed) => void }) {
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
        if (!cancelled) setError(errorMessage(err, '加载失败'))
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
          onError={hideImageOnError}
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
