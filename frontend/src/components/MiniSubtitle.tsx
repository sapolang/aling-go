import { findCueIndexAt } from '@/lib/subtitles'
import { filterSubtitleText } from '@/pages/player/constants'
import { usePlayerStore } from '@/stores/playerStore'

/**
 * mini 播放条上的当前字幕：与播放页舞台用同一套时间偏移和显示模式，
 * 单独成组件以免播放进度更新时让整个 Layout 重渲染。
 */
export function MiniSubtitle() {
  const subtitles = usePlayerStore((s) => s.subtitles)
  const played = usePlayerStore((s) => s.played)
  const subtitleOffset = usePlayerStore((s) => s.subtitleOffset)
  const displayMode = usePlayerStore((s) => s.subtitleDisplayMode)

  // 隐藏字幕（off）时 filterSubtitleText 返回空文本，mini 条也不显示当前句
  if (subtitles.length === 0) return null
  const idx = findCueIndexAt(subtitles, played - subtitleOffset)
  if (idx < 0) return null
  const text = filterSubtitleText(subtitles[idx].text, displayMode).replace(/\n/g, ' ')
  if (!text) return null

  // key 随字幕变化触发重新挂载，重放淡入动画
  return (
    <span
      key={text}
      className="min-w-0 shrink truncate text-xs text-muted-foreground animate-in fade-in-0 duration-300"
      title={text}
    >
      {text}
    </span>
  )
}
