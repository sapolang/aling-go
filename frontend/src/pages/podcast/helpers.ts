// 推荐订阅源：播客走公开 RSS，B站链接由后端解析 mid 后调官方接口（不依赖 RSSHub），
// YouTube 频道使用官方 videos.xml（Atom）。均为公开源，不依赖私有接口。
// YouTube 源在国内直连通常不通，需在播客页配置代理后订阅；B站匿名访问偶发风控，可扫码登录后再试。
export const recommendedFeeds = [
  // 英语学习播客（RSS）
  { name: 'Culips English Podcast', url: 'https://esl.culips.com/feed/podcast/' },
  { name: 'All Ears English', url: 'https://allearsenglish.libsyn.com/rss' },
  {
    name: 'English Learning for Curious Minds',
    url: 'https://feeds.transistor.fm/leonardo-english-english-language-learning-for-curious-minds',
  },
  { name: 'Espresso English', url: 'https://espressoenglish.libsyn.com/rss' },
  { name: 'NPR News Now', url: 'https://feeds.npr.org/500005/podcast.xml' },
  // B站 UP主（使用空间链接，后端直接调 B站官方接口）
  { name: 'B站·英语兔', url: 'https://space.bilibili.com/483162496' },
  { name: 'B站·瑞秋英语', url: 'https://space.bilibili.com/631186842' },
  { name: 'B站·Real麦克老师', url: 'https://space.bilibili.com/19859602' },
  { name: 'B站·马思瑞', url: 'https://space.bilibili.com/24801003' },
  // YouTube 频道（Atom feed，需代理）
  {
    name: 'YT·Rachel’s English',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCvn_XCl_mgQmt3sD753zdJA',
  },
  {
    name: 'YT·English with Lucy',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCz4tgANd4yy8Oe0iXCdSWfA',
  },
]

export function formatDate(value: string): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

// siteHost 提取链接域名用于提示文案，解析失败时回退为原始文本
export function siteHost(link: string): string {
  try {
    return new URL(link).host
  } catch {
    return link
  }
}

export function formatDuration(seconds: number): string {
  if (!seconds) return ''
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`
}
