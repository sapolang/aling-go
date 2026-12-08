import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Suspense, lazy, useEffect } from 'react'
import { Window } from '@wailsio/runtime'
import { Layout } from '@/components/Layout'
import { FeedbackHost } from '@/components/feedback'
import { useThemeStore } from '@/stores/themeStore'

const Home = lazy(() => import('@/pages/Home'))
const Player = lazy(() => import('@/pages/Player'))
const PdfListenPlayer = lazy(() => import('@/pages/PdfListenPlayer'))
const WebArticleReader = lazy(() => import('@/pages/WebArticleReader'))
const WordList = lazy(() => import('@/pages/WordList'))
const WordCard = lazy(() => import('@/pages/WordCard'))
const Settings = lazy(() => import('@/pages/Settings'))
const SettingsGeneral = lazy(() => import('@/pages/settings/General'))
const SettingsShortcuts = lazy(() => import('@/pages/settings/Shortcuts'))
const SettingsCapability = lazy(() => import('@/pages/settings/Capability'))
const SettingsData = lazy(() => import('@/pages/settings/Data'))
const SettingsLAN = lazy(() => import('@/pages/settings/LAN'))
const Dict = lazy(() => import('@/pages/DictPage'))
const Review = lazy(() => import('@/pages/ReviewPage'))
const ArticleList = lazy(() => import('@/pages/ArticleList'))
const ArticleTyping = lazy(() => import('@/pages/ArticleTyping'))
const Stats = lazy(() => import('@/pages/StatsPage'))
const Favorites = lazy(() => import('@/pages/Favorites'))
const Podcast = lazy(() => import('@/pages/Podcast'))
const History = lazy(() => import('@/pages/History'))

function Loading() {
  return (
    <div className="flex items-center justify-center h-64 text-muted-foreground">加载中...</div>
  )
}

function AppContent() {
  const location = useLocation()
  const dark = useThemeStore((s) => s.dark)
  const isPlayer = location.pathname === '/player'
  // 只有文件库首页（/ 和 /home）保持启动默认尺寸（Go 端 Maximised 状态）；
  // 其他所有页面精确铺满屏幕 WorkArea。回到文件库也不缩回——大屏一旦进入就保持到
  // 应用退出，避免路由切换反复 resize 抖动。
  const isSmallRoute = location.pathname === '/' || location.pathname === '/home'

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  useEffect(() => {
    let cancelled = false
    if (!isSmallRoute) {
      ;(async () => {
        try {
          const [size, screen] = await Promise.all([
            Window.Size(),
            // Window.GetScreen 绑定在具体窗口实例上，比 Screens.GetCurrent() 更稳
            Window.GetScreen(),
          ])
          if (cancelled) return
          const wa = screen?.WorkArea
          if (wa) {
            // 已经在 WorkArea 尺寸附近就跳过，避免路由切换重复 resize
            const closeEnough =
              Math.abs(size.width - wa.Width) < 20 && Math.abs(size.height - wa.Height) < 20
            if (!closeEnough) {
              await Window.SetSize(wa.Width, wa.Height)
              if (cancelled) return
              await Window.SetPosition(wa.X, wa.Y)
            }
          }
        } catch {
          // 取屏或设置失败时不影响页面展示
        }
      })()
    }
    return () => {
      cancelled = true
    }
  }, [isSmallRoute])

  return (
    <Layout isPlayerRoute={isPlayer}>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/home" element={<Home />} />
          <Route path="/pdf-listen" element={<PdfListenPlayer />} />
          <Route path="/web-article" element={<WebArticleReader />} />
          <Route path="/podcast" element={<Podcast />} />
          <Route path="/history" element={<History />} />
          {/* 旧在线播放页已并入 /player，保留路径做重定向 */}
          <Route path="/player-online" element={<Navigate to="/player" replace />} />
          {/* Player 始终挂载在 Routes 之外（见下方），这里不需要再渲染 */}
          <Route path="/player" element={null} />
          <Route path="/words" element={<WordList />} />
          <Route path="/dict" element={<Dict />} />
          <Route path="/dict/:tag" element={<Review />} />
          <Route path="/card" element={<WordCard />} />
          <Route path="/articles" element={<ArticleList />} />
          <Route path="/articles/:id" element={<ArticleTyping />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/favorites" element={<Favorites />} />
          <Route path="/settings" element={<Settings />}>
            <Route index element={<Navigate to="general" replace />} />
            <Route path="general" element={<SettingsGeneral />} />
            <Route path="shortcuts" element={<SettingsShortcuts />} />
            <Route path="capability" element={<SettingsCapability />} />
            <Route path="data" element={<SettingsData />} />
            <Route path="lan" element={<SettingsLAN />} />
          </Route>
        </Routes>
      </Suspense>

      {/* Player 始终挂载，仅在 /player 可见 */}
      <Suspense fallback={null}>
        <Player />
      </Suspense>
    </Layout>
  )
}

export default function App() {
  return (
    <HashRouter>
      <AppContent />
      <FeedbackHost />
    </HashRouter>
  )
}
