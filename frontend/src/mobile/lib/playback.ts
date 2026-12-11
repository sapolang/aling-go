import type { FeedEpisode, HistoryEntry, LibraryFile, PlaybackInput } from '../api'

// historyInputOf 按桌面端的 historyKey 约定生成历史标识，保证手机与桌面共用同一进度。
export function historyInputOf(episode: FeedEpisode): PlaybackInput {
  const base = {
    title: episode.title || '未命名节目',
    cover: episode.image || '',
    sourceUrl: episode.link || '',
    episodeId: episode.id,
  }
  if (episode.localPath) {
    const isVideo = /\.(mp4|m4v|mov|webm|mkv)$/i.test(episode.localPath)
    return {
      ...base,
      mediaKey: episode.localPath,
      kind: 'podcast',
      mediaKind: isVideo ? 'video' : 'audio',
    }
  }
  if (episode.mediaUrl) {
    return {
      ...base,
      mediaKey: episode.mediaUrl,
      kind: 'podcast',
      mediaKind: 'video',
      preferProxy: true,
    }
  }
  if (episode.audioUrl) {
    return { ...base, mediaKey: episode.audioUrl, kind: 'podcast', mediaKind: 'audio' }
  }
  const yt = episode.link?.match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
  if (yt) {
    return { ...base, mediaKey: `yt:${yt[1]}`, kind: 'youtube', mediaKind: 'video' }
  }
  const bv = episode.link?.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)
  if (bv) {
    const cid = episode.biliCid ? `:${episode.biliCid}` : ''
    return { ...base, mediaKey: `bili:${bv[1]}${cid}`, kind: 'bilibili', mediaKind: 'video' }
  }
  return { ...base, mediaKey: '', kind: 'local', mediaKind: 'video' }
}

// 历史记录恢复播放：本地素材交给素材播放器，订阅来源构造最小节目对象交给订阅播放器。
export function playHistoryEntry(entry: HistoryEntry): {
  file?: LibraryFile
  episode?: FeedEpisode
} {
  if (entry.kind === 'local') {
    return {
      file: {
        path: entry.mediaKey,
        name: entry.title || entry.mediaKey.split('/').pop() || '素材',
        type: entry.mediaKind === 'video' ? 'video' : 'audio',
      },
    }
  }
  const base: FeedEpisode = {
    id: entry.episodeId || 0,
    feedId: 0,
    title: entry.title,
    description: '',
    audioUrl: '',
    mediaUrl: '',
    publishedAt: '',
    duration: entry.duration,
    localPath: '',
    image: entry.cover || '',
    link: entry.sourceUrl || '',
  }
  if (entry.kind === 'podcast') {
    // 已下载节目用本地路径播放；在线节目用 episodeId 走 /podcast-stream 由桌面代理。
    if (!/^https?:\/\//i.test(entry.mediaKey)) {
      return { episode: { ...base, localPath: entry.mediaKey } }
    }
    if (entry.mediaKind === 'video') {
      return { episode: { ...base, mediaUrl: entry.mediaKey } }
    }
    return { episode: { ...base, audioUrl: entry.mediaKey } }
  }
  if (entry.kind === 'youtube') {
    const id = entry.mediaKey.replace(/^yt:/, '')
    return { episode: { ...base, link: `https://www.youtube.com/watch?v=${id}` } }
  }
  if (entry.kind === 'bilibili') {
    const [bvid, cid] = entry.mediaKey.replace(/^bili:/, '').split(':')
    return {
      episode: {
        ...base,
        link: `https://www.bilibili.com/video/${bvid}`,
        biliCid: Number(cid) || 0,
      },
    }
  }
  return {}
}
