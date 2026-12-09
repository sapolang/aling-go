export interface LibraryFile {
  path: string
  name: string
  type: string
  folderId?: string
  addedAt?: string
  lastPosition?: number
}

export interface ReadBlock {
  kind: string
  text: string
  page?: number
}

export interface ReadResult {
  ok: boolean
  kind: 'pdf' | 'web'
  title: string
  sourceUrl?: string
  blocks: ReadBlock[]
  error?: string
}

export interface SubtitleItem {
  startTime: number
  endTime: number
  text: string
}

export interface Word {
  id: number
  word: string
  definition: string
  phonetic?: string
  example?: string
  tags?: string
  level: number
  next_review?: string
  created_at?: string
  updated_at?: string
  repetitions?: number
  efactor?: number
  interval?: number
}

export interface TTSResult {
  audioBase64: string
  mimeType: string
  engine: string
  voice: string
  error: string
}

export interface Feed {
  id: number
  url: string
  title: string
  description: string
  image: string
  siteUrl: string
  lastFetchedAt: string
  lastError: string
  episodeCount: number
}

export interface FeedEpisode {
  id: number
  feedId: number
  title: string
  description: string
  audioUrl: string
  mediaUrl: string
  publishedAt: string
  duration: number
  localPath: string
  image: string
  link: string
  biliCid?: number
}

export interface BiliVideoInfo {
  ok: boolean
  cid: number
  parts: { cid: number; page: number; title: string; duration: number }[]
  title?: string
  cover?: string
  error?: string
}

export interface HistoryEntry {
  mediaKey: string
  kind: string
  mediaKind?: string
  preferProxy?: boolean
  sourceUrl?: string
  episodeId?: number
  cover?: string
  title: string
  position: number
  duration: number
}

// PlaybackInput 是手机端开始播放时上报的窄字段，与后端 HistoryUpsertInput 对应。
// position/duration 由播放器在记录进度时补充。
export interface PlaybackInput {
  mediaKey: string
  kind: string
  mediaKind?: string
  preferProxy?: boolean
  title?: string
  cover?: string
  sourceUrl?: string
  episodeId?: number
  position?: number
  duration?: number
}

const AUTH_KEY = 'aling.mobile.authCode'
const CODE_PARAM = 'code'

// 401 统一处理：任何请求发现 Cookie 失效（例如桌面端重新生成访问码）时，
// 由 App 注册的回调清理本地状态并回到访问码输入页，避免各视图各自判断。
let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler
}

export function getStoredCode(): string {
  try {
    return localStorage.getItem(AUTH_KEY) ?? ''
  } catch {
    return ''
  }
}

export function storeCode(code: string): void {
  try {
    localStorage.setItem(AUTH_KEY, code)
  } catch {
    // 隐私模式下 localStorage 不可用时忽略
  }
}

export function clearStoredCode(): void {
  try {
    localStorage.removeItem(AUTH_KEY)
  } catch {
    // 忽略
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const resp = await fetch(path, {
    credentials: 'include',
    ...options,
  })
  if (resp.status === 401) {
    unauthorizedHandler?.()
    throw new Error('需要访问码')
  }
  if (!resp.ok) {
    // 后端 http.Error 返回纯文本，取流失败等返回 JSON {error}，都尽量带出可读信息
    let detail = ''
    try {
      const body = (await resp.json()) as { error?: string }
      if (body.error) detail = body.error
    } catch {
      // 非 JSON 响应忽略
    }
    throw new Error(detail || `请求失败 (${resp.status})`)
  }
  return (await resp.json()) as T
}

export async function authenticate(code: string): Promise<void> {
  const body = JSON.stringify({ [CODE_PARAM]: code })
  await fetch('/api/auth', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body,
  }).then((resp) => {
    if (!resp.ok) throw new Error('访问码错误')
  })
  storeCode(code)
}

// logout 清除服务端 HttpOnly Cookie；即使 token 已过期也允许调用。
// 网络失败由调用方忽略，本地状态仍要清除。
export async function logout(): Promise<void> {
  try {
    await fetch('/api/logout', { method: 'POST', credentials: 'include' })
  } catch {
    // 忽略网络错误
  }
}

export function mediaURL(path: string): string {
  return `${location.origin}/media/${encodeURIComponent(path)}`
}

export function thumbnailURL(path: string): string {
  return `${location.origin}/thumb?path=${encodeURIComponent(path)}`
}

// 封面由桌面端代拉：浏览器直连图床会带局域网 Referer，B站图床返回 403。
export function feedImageURL(url: string): string {
  return `${location.origin}/api/feed-image?url=${encodeURIComponent(url)}`
}

// podcastStreamURL 走桌面端代理播放订阅节目，避免手机直连上游的跨域/混合内容问题；
// 只接受数据库内的节目 ID，不能传任意 URL。
export function podcastStreamURL(episodeID: number): string {
  return `${location.origin}/podcast-stream?id=${episodeID}`
}

// YouTube 走桌面同源的 /yt-embed 中转页；controls=1 让播放器显示原生控件。
// 中转页只接受 11 位 videoId，手机仍需要能访问 youtube.com 才能加载播放器。
export function youtubeEmbedURL(videoId: string): string {
  return `${location.origin}/yt-embed?v=${encodeURIComponent(videoId)}&controls=1`
}

// B站也用官方 iframe 播放器：视频由 B站 CDN 直接送到手机，不经过桌面代理或 tunnel。
// cid 由 /api/bili-info 解析（或来自历史记录的分 P），没有时 player.html 会按 page=1 播放。
export function bilibiliEmbedURL(bvid: string, cid = 0): string {
  const params = new URLSearchParams({
    bvid,
    page: '1',
    high_quality: '1',
    danmaku: '0',
  })
  if (cid > 0) params.set('cid', String(cid))
  return `https://player.bilibili.com/player.html?${params.toString()}`
}

export const api = {
  library: () => request<{ files: LibraryFile[]; folders: unknown[] }>('/api/library'),
  subtitles: (path: string) =>
    request<SubtitleItem[]>(`/api/subtitles?path=${encodeURIComponent(path)}`),
  transcribe: (path: string) =>
    request<{ accepted: boolean; alreadyRunning?: boolean }>(
      `/api/transcribe?path=${encodeURIComponent(path)}`,
      { method: 'POST' },
    ),
  transcribeStatus: (path: string) =>
    request<{ status: 'idle' | 'running' | 'done' | 'failed'; error?: string; count?: number }>(
      `/api/transcribe/status?path=${encodeURIComponent(path)}`,
    ),
  read: (path: string) => request<ReadResult>(`/api/read?path=${encodeURIComponent(path)}`),
  words: () => request<Word[]>('/api/words'),
  review: () => request<Word[]>('/api/review'),
  tts: (text: string) => request<TTSResult>(`/api/tts?text=${encodeURIComponent(text)}`),
  history: (limit = 50) => request<HistoryEntry[]>(`/api/history?limit=${limit}`),
  historyEntry: (key: string) => request<HistoryEntry>(`/api/history/${encodeURIComponent(key)}`),
  recordPlayback: (input: PlaybackInput) =>
    request<{ ok: boolean }>('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  favorites: () => request<unknown[]>('/api/favorites'),
  feeds: () => request<{ feeds: Feed[] }>('/api/feeds'),
  feedEpisodes: (feedId: number, limit = 30, offset = 0) =>
    request<{ episodes: FeedEpisode[]; hasMore: boolean }>(
      `/api/feed/episodes?feedId=${feedId}&limit=${limit}&offset=${offset}`,
    ),
  biliInfo: (bvid: string) =>
    request<BiliVideoInfo>(`/api/bili-info?bvid=${encodeURIComponent(bvid)}`),
  submitReview: (id: number, quality: number) =>
    request<{ ok: boolean }>(`/api/review/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quality }),
    }),
  submitProgress: (key: string, position: number, duration: number) =>
    request<{ ok: boolean }>(`/api/history/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position, duration }),
    }),
}
