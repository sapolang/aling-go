// 订阅源本身没有平台字段，按 URL 区分 B站 / YouTube / 普通 RSS。
export type FeedPlatform = 'bilibili' | 'youtube' | 'podcast'
export const FEED_PLATFORM_LABELS: Record<FeedPlatform, string> = {
  bilibili: 'B站',
  youtube: 'YouTube',
  podcast: '播客',
}
export function feedPlatform(url: string): FeedPlatform {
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

export const DICT_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: 'CET-4',
  cet6: 'CET-6',
  ky: '考研',
  toefl: 'TOEFL',
  ielts: 'IELTS',
  gre: 'GRE',
}

export const dictLabel = (tag: string) => DICT_LABELS[tag] || tag.toUpperCase()
