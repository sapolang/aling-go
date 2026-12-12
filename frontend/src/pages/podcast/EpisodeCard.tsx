import { Check, Loader2, Play, PlayCircle } from 'lucide-react'
import type { FeedEpisode } from '@/stores/feedStore'
import { formatDate, formatDuration } from './helpers'

interface EpisodeCardProps {
  ep: FeedEpisode
  pct?: number
  fallbackImage: string
  biliLoading: boolean
  onClick: () => void
}

export function EpisodeCard({ ep, pct, fallbackImage, biliLoading, onClick }: EpisodeCardProps) {
  const downloading = pct !== undefined
  const isOnlineOnly = !ep.audioUrl && !!ep.link
  const isVideo = !!ep.mediaUrl || isOnlineOnly
  const thumb = ep.image || fallbackImage
  const meta = [formatDate(ep.publishedAt), formatDuration(ep.duration)].filter(Boolean).join(' · ')
  return (
    <div
      onClick={() => !downloading && onClick()}
      className={`group rounded-lg border bg-card overflow-hidden transition-colors ${
        downloading ? 'opacity-80' : 'cursor-pointer hover:border-primary/50'
      }`}
    >
      {/* 缩略图 */}
      <div className="relative aspect-video bg-muted overflow-hidden">
        {thumb ? (
          <img
            src={thumb}
            alt={ep.title}
            className="w-full h-full object-cover"
            loading="lazy"
            onError={(e) => {
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-muted-foreground/40">
            <PlayCircle className="h-10 w-10" />
          </div>
        )}
        {/* 悬浮播放图标 */}
        {!downloading && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/30 transition-colors">
            <div className="opacity-0 group-hover:opacity-100 transition-opacity">
              <div className="w-12 h-12 rounded-full bg-white/90 flex items-center justify-center">
                <Play className="h-6 w-6 text-black ml-0.5" />
              </div>
            </div>
          </div>
        )}
        {isVideo && (
          <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-xs font-medium bg-black/60 text-white flex items-center gap-1">
            <PlayCircle className="h-3 w-3" />
            视频
          </span>
        )}
        {ep.localPath && (
          <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded text-xs font-medium bg-primary/80 text-primary-foreground flex items-center gap-1">
            <Check className="h-3 w-3" />
            已下载
          </span>
        )}
        {downloading && (
          <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
            <div className="text-center text-white">
              <Loader2 className="h-6 w-6 animate-spin mx-auto" />
              <span className="text-sm">{pct}%</span>
            </div>
          </div>
        )}
        {biliLoading && (
          <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2 text-white">
            <Loader2 className="h-6 w-6 animate-spin" />
            <span className="text-xs">获取播放地址…</span>
          </div>
        )}
      </div>
      {/* 内容 */}
      <div className="p-3 space-y-1.5">
        <p className="text-sm font-medium line-clamp-2 leading-snug min-h-[2.5rem]">
          {ep.title || '未命名节目'}
        </p>
        {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
        {ep.description && (
          <p className="text-xs text-muted-foreground line-clamp-2">{ep.description}</p>
        )}
      </div>
    </div>
  )
}
