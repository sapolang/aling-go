import { FEED_PLATFORM_LABELS, feedPlatform } from '../lib/feed'

export function PlatformBadge({ url }: { url: string }) {
  const platform = feedPlatform(url)
  return (
    <span className="m-platform" data-platform={platform}>
      {FEED_PLATFORM_LABELS[platform]}
    </span>
  )
}
