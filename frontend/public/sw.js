// 手机 PWA Service Worker：只缓存应用外壳与元数据，媒体流不拦截。
const CACHE = 'aling-mobile-v2'
const SHELL = [
  '/',
  '/mobile.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return

  // 媒体流与认证不拦截：避免破坏 Range 请求，也不缓存登录态
  if (
    url.pathname.startsWith('/media/') ||
    url.pathname === '/thumb' ||
    url.pathname === '/podcast-stream' ||
    url.pathname === '/yt-embed' ||
    url.pathname === '/bili-stream' ||
    url.pathname === '/api/auth'
  ) {
    return
  }

  // 写操作不缓存
  if (event.request.method !== 'GET') return

  // API 元数据：network-first，失败时回退缓存
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone()
            caches.open(CACHE).then((cache) => cache.put(event.request, copy))
          }
          return resp
        })
        .catch(async () => (await caches.match(event.request)) || Response.error()),
    )
    return
  }

  // 应用外壳与静态资源：network-first，失败才回退缓存。
  // 不能 stale-while-revalidate，否则更新后用户会先看到旧版 JS/CSS。
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        if (resp.ok) {
          const copy = resp.clone()
          caches.open(CACHE).then((cache) => cache.put(event.request, copy))
        }
        return resp
      })
      .catch(async () => (await caches.match(event.request)) || Response.error()),
  )
})
