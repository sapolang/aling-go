import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './mobile.css'

// 当前走内网 HTTP 直连，PWA 暂不启用：非安全上下文下 Service Worker 不可用，
// 且旧的 SW 会 stale-while-revalidate 缓存住旧版页面。这里主动注销并清理，
// 保证每次打开都拿到最新前端。
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        for (const registration of registrations) void registration.unregister()
      })
      .catch(() => {})
    if ('caches' in window) {
      void caches
        .keys()
        .then((keys) => {
          for (const key of keys) void caches.delete(key)
        })
        .catch(() => {})
    }
  })
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
