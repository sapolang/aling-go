// 手机 PWA Service Worker：缓存应用外壳与接口数据，媒体流与认证不拦截。
const CACHE = 'aling-mobile-v6'
const NETWORK_TIMEOUT = 2000
const SHELL = [
  '/',
  '/mobile.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
]

// 带 hash 的构建产物内容不变，缓存命中直接返回，弱网下秒开。
function cacheFirst(request) {
  return caches.match(request).then((cached) => {
    if (cached) return cached
    return fetch(request).then(async (resp) => {
      if (resp.ok) {
        const cache = await caches.open(CACHE)
        await cache.put(request, resp.clone())
      }
      return resp
    })
  })
}

// HTML 外壳 network-first 加超时竞速：网络快时拿最新，慢或卡住时到点就用缓存，避免白屏干等。
// 后台 fetch 仍会继续，成功时顺手更新缓存，下次打开就是新版。
function networkFirst(request, timeout = NETWORK_TIMEOUT) {
  const cached = caches.match(request)
  const network = fetch(request)
    .then(async (resp) => {
      if (resp.ok) {
        const cache = await caches.open(CACHE)
        await cache.put(request, resp.clone())
      }
      return resp
    })
    .catch(() => undefined)

  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(async () => {
      if (settled) return
      settled = true
      resolve((await cached) || Response.error())
    }, timeout)
    network.then((resp) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(resp || cached || Response.error())
    })
  })
}

// GET 接口：有缓存立刻返回，页面不用等接口；后台再刷新缓存给下次用。
// 注意用 event.waitUntil 保活，否则 respondWith 提前 resolve 后后台 fetch 可能被中断。
function staleWhileRevalidate(event) {
  const cached = caches.match(event.request)
  const update = fetch(event.request)
    .then(async (resp) => {
      if (resp.ok) {
        const cache = await caches.open(CACHE)
        await cache.put(event.request, resp.clone())
      }
      return resp
    })
    .catch(() => undefined)
  event.waitUntil(update)
  return cached.then((resp) => resp || update.then((fresh) => fresh || Response.error()))
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      // 入口 HTML 引用的 hash 资源一并预缓存，保证离线/弱网打开的是自洽的一套文件。
      const assets = []
      try {
        const resp = await fetch('/mobile.html')
        const html = await resp.text()
        for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
          assets.push(match[1])
        }
      } catch {
        // 拉取失败不影响外壳缓存，资源会在首次访问时按需缓存。
      }
      await cache.addAll([...SHELL, ...assets])
      await self.skipWaiting()
    })(),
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

  if (event.request.method !== 'GET') return

  // 带 hash 的 JS/CSS/fonts：缓存优先，命中即返回，不等网络。
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(event.request))
    return
  }

  // GET 接口：缓存优先 + 后台刷新，页面用缓存数据立刻渲染。
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(staleWhileRevalidate(event))
    return
  }

  // HTML 外壳：network-first，但最多等 2 秒，超时回退缓存。
  event.respondWith(networkFirst(event.request))
})
