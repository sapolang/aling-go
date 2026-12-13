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

// 词典词条：与桌面端 WordHoverCard / DictEntry 一致，长按查词卡片用。
export interface DictEntry {
  word: string
  phonetic: string
  translation: string
  definition: string
  pos: string
  tag: string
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

// 分级词书：与桌面端 dict.DictTag/DictWord 字段一致。
export interface DictBook {
  tag: string
  count: number
}

// 新概念文章：分类（新概念一～四册）与文章列表/详情。
export interface ArticleCategory {
  id: number
  enName: string
  name: string
  description: string
  cover: string
  length: number
}

export interface ArticleItem {
  id: number
  title: string
  titleTranslate: string
  audioSrc: string
  indexOrder: number
}

export interface ArticleDetail extends ArticleItem {
  categoryEnName: string
  text: string
  textTranslate: string
  lrcPosition: string
  questionJson: string
}

export interface ArticleReadProgress {
  articleId: number
  mode: string
  position: number
  completed: boolean
  bestAccuracy: number
  bestWpm: number
  updatedAt: string
}

export interface BiliPart {
  cid: number
  page: number
  title: string
  duration: number
}

export interface BiliVideoInfo {
  ok: boolean
  cid: number
  parts: BiliPart[]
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

// 非 request() 路径（如 EmbedPDF 自带的 fetch）遇到 401 时，也走同一套清理与回登录处理。
export function notifyUnauthorized(): void {
  unauthorizedHandler?.()
  void clearAppCache()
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

// 访问码失效或退出时清掉旧版 SW 落盘的私有接口缓存，
// 避免下一个用户在同一设备上读到上一个人的数据。只删 /api/ 条目，
// 保留外壳缓存，登出后离线仍能打开页面。
export async function clearAppCache(): Promise<void> {
  if (!('caches' in window)) return
  try {
    const keys = await caches.keys()
    await Promise.all(
      keys
        .filter((key) => key.startsWith('aling-mobile-'))
        .map(async (key) => {
          const cache = await caches.open(key)
          const requests = await cache.keys()
          await Promise.all(
            requests
              .filter((req) => new URL(req.url).pathname.startsWith('/api/'))
              .map((req) => cache.delete(req)),
          )
        }),
    )
  } catch {
    // 隐私模式或不支持 Cache Storage 时忽略
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const resp = await fetch(path, {
    credentials: 'include',
    ...options,
  })
  if (resp.status === 401) {
    notifyUnauthorized()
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

// fetchAuthRequired 探测服务端是否需要访问码。访问码留空时为 false，
// 手机端据此直接进入，无需弹出访问码输入页。该请求不经过 request()，
// 避免无 Cookie 时的 401 触发全局未授权处理器。
export async function fetchAuthRequired(): Promise<boolean> {
  const resp = await fetch('/api/auth/status', { credentials: 'include' })
  if (!resp.ok) throw new Error('无法获取认证状态')
  const body = (await resp.json()) as { authRequired?: boolean }
  return body.authRequired !== false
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

// logout 清除服务端 HttpOnly Cookie 与应用缓存；即使 token 已过期也允许调用。
// 网络失败由调用方忽略，本地状态仍要清除。
export async function logout(): Promise<void> {
  try {
    await fetch('/api/logout', { method: 'POST', credentials: 'include' })
  } catch {
    // 忽略网络错误
  }
  await clearAppCache()
}

export function mediaURL(path: string): string {
  return `${location.origin}/media/${encodeURIComponent(path)}`
}

export function thumbnailURL(path: string): string {
  return `${location.origin}/thumb?path=${encodeURIComponent(path)}`
}

// 新概念文章音频在公网 CDN 上，手机可直接播放，不经过桌面端代理。
const ARTICLE_CDN_BASE = 'https://files.typewords.cc'
export function articleAudioURL(audioSrc: string): string {
  if (!audioSrc) return ''
  // 音频文件名含中文、空格和 &（如 001&002－Excuse_Me.mp3），逐段编码但保留路径斜杠。
  const path = audioSrc
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return `${ARTICLE_CDN_BASE}${path}`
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
// page 与 cid 一起传，切换分 P 时 iframe 才能定位到正确的分 P。
export function bilibiliEmbedURL(bvid: string, cid = 0, page = 1): string {
  const params = new URLSearchParams({
    bvid,
    page: String(page > 0 ? page : 1),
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
  articleCategories: () => request<ArticleCategory[]>('/api/articles/categories'),
  articleList: (category: string) =>
    request<ArticleItem[]>(`/api/articles?category=${encodeURIComponent(category)}`),
  articleDetail: (id: number) => request<ArticleDetail>(`/api/article?id=${id}`),
  articleProgress: (id: number) => request<ArticleReadProgress>(`/api/article/progress?id=${id}`),
  articleSaveProgress: (id: number, position: number, completed: boolean) =>
    request<{ ok: boolean }>(`/api/article/progress?id=${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position, completed }),
    }),
  addWords: (
    words: {
      word: string
      definition: string
      phonetic?: string
      example?: string
      tags?: string
      level?: number
      next_review?: string
      repetitions?: number
      efactor?: number
      interval?: number
    }[],
  ) =>
    request<{ added: number }>('/api/words/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ words }),
    }),
  deleteWord: (id: number) =>
    request<{ ok: boolean }>('/api/words/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }),
  dictLookup: (word: string) =>
    request<DictEntry | null>(`/api/dict/lookup?word=${encodeURIComponent(word)}`),
  dictBooks: () => request<DictBook[]>('/api/dict/tags'),
  dictWords: (tag: string) =>
    request<DictEntry[]>(`/api/dict/words?tag=${encodeURIComponent(tag)}`),
  dictProgress: (tag: string) =>
    request<{ index: number }>(`/api/dict/progress?tag=${encodeURIComponent(tag)}`),
  dictSaveProgress: (tag: string, index: number) =>
    request<{ ok: boolean }>('/api/dict/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag, index }),
    }),
  dictAdd: (words: DictEntry[]) =>
    request<{ added: number; skipped: number }>('/api/dict/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ words }),
    }),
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
