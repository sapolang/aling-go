import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './mobile.css'

// 注册 Service Worker 以启用 PWA。仅在安全上下文（HTTPS）下生效；
// 内网 HTTP 访问时浏览器会忽略注册，不影响正常使用。
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
