import { FileText, Film, Globe2, Music2, Play } from 'lucide-react'

// 素材与记录共用的类型视觉，避免两个页面各写一套映射。
export function MediaIcon({ kind }: { kind: string }) {
  if (kind === 'video' || kind === 'youtube' || kind === 'bilibili') return <Film size={22} />
  if (kind === 'audio' || kind === 'podcast') return <Music2 size={22} />
  if (kind === 'web') return <Globe2 size={22} />
  if (kind === 'pdf') return <FileText size={22} />
  return <Play size={22} />
}
