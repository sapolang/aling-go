import { type HistoryEntry, api, feedImageURL } from '../api'
import { Play } from 'lucide-react'
import { errorMessage, hideImageOnError } from '../helpers'
import { formatTime } from '../lib/format'
import { useEffect, useState } from 'react'
import { MediaIcon } from '../components/MediaIcon'

export function HistoryView({ onPlay }: { onPlay: (entry: HistoryEntry) => void }) {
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
        if (!cancelled) setError(errorMessage(err, '加载失败'))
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
                onError={hideImageOnError}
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
