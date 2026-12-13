import { ReactNode, useState, useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/ThemeToggle'
import { confirmDialog, showToast } from '@/components/feedback'
import { basename } from '@/utils/path'
import { looksLikeMediaLink, openResolvedMedia, extractFirstURL } from '@/utils/mediaLink'
import { cancelActiveTranscription } from '@/pages/player/mediaOps'
import { MiniSubtitle } from '@/components/MiniSubtitle'
import { usePlayerStore } from '@/stores/playerStore'
import { findActionForEvent, useShortcutStore } from '@/stores/shortcutStore'
import { useWordStore } from '@/stores/wordStore'
import { useUpdateStore } from '@/stores/updateStore'
import { useTtsInstallStore } from '@/stores/ttsInstallStore'
import { useReaderStageStore } from '@/stores/readerStageStore'
import {
  Home,
  Play,
  BookOpen,
  FlipVertical,
  Settings,
  Pause,
  Loader2,
  X,
  Library,
  PanelLeftClose,
  PanelLeft,
  Type,
  BarChart3,
  Star,
  Rss,
  History,
} from 'lucide-react'

// 这些页面自身用空格做交互（打字输入 / 翻卡 / 切换片段），mini 条不接管空格
const SPACE_RESERVED_PREFIXES = ['/favorites', '/card', '/dict/', '/articles/']
const isSpaceReservedRoute = (pathname: string): boolean =>
  SPACE_RESERVED_PREFIXES.some((prefix) => pathname.startsWith(prefix))

const navItems = [
  { path: '/', label: '文件库', icon: Home },
  { path: '/podcast', label: '播客订阅', icon: Rss },
  { path: '/history', label: '学习历史', icon: History },
  { path: '/favorites', label: '收藏片段', icon: Star },
  { path: '/words', label: '生词库', icon: BookOpen },
  { path: '/dict', label: '词库浏览', icon: Library },
  { path: '/card', label: '今日复习', icon: FlipVertical },
  { path: '/stats', label: '学习统计', icon: BarChart3 },
  { path: '/articles', label: '文章打字', icon: Type },
  { path: '/settings', label: '设置', icon: Settings },
]

export function Layout({
  children,
  isPlayerRoute,
}: {
  children: ReactNode
  isPlayerRoute: boolean
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const filePath = usePlayerStore((s) => s.filePath)
  const mediaTitle = usePlayerStore((s) => s.mediaTitle)
  const playing = usePlayerStore((s) => s.playing)
  const transcribing = usePlayerStore((s) => s.transcribing)
  const progress = usePlayerStore((s) => s.transcriptionProgress)
  const setPlaying = usePlayerStore((s) => s.setPlaying)
  const closeFile = usePlayerStore((s) => s.closeFile)
  const reviewCount = useWordStore((s) => s.reviewTotal)
  const reviewCompleted = useWordStore((s) => s.reviewCompleted)
  const loadReviewCount = useWordStore((s) => s.loadReviewCount)
  const [collapsed, setCollapsed] = useState(false)
  const [appVersion, setAppVersion] = useState('dev')
  const hasUpdate = useUpdateStore((s) => s.hasUpdate)
  const latestVersion = useUpdateStore((s) => s.latestVersion)
  const readerListening = useReaderStageStore((s) => s.listening)
  // 粘贴解析期间避免重复触发
  const linkBusyRef = useRef(false)

  // 跟随窗口宽度自动展开/收起侧栏：窄窗口收起给内容留空间，拉宽后恢复
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)')
    setCollapsed(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setCollapsed(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    loadReviewCount()
  }, [location.pathname, loadReviewCount])

  // 全局 Ctrl/Cmd+V：视频地址直接播放，频道链接引导订阅，其他网页链接进入应用内精读
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      // 输入框内的粘贴交给输入框自己处理
      if (
        target &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return
      }
      const text = e.clipboardData?.getData('text') || ''
      if (!text) return
      const isMedia = looksLikeMediaLink(text)
      const webURL = isMedia ? null : extractFirstURL(text)
      if (!isMedia && !webURL) return
      e.preventDefault()
      if (linkBusyRef.current) return
      linkBusyRef.current = true
      try {
        if (webURL) {
          const saved = await window.api.webArticleSave(webURL)
          if (!saved.ok) {
            showToast(saved.error || '保存网页失败', 'error')
            return
          }
          navigate('/web-article', {
            state: { path: saved.path, title: saved.title, url: saved.sourceUrl },
          })
          return
        }
        const res = await window.api.resolveMediaURL(text)
        if (res.needSubscribe) {
          const ok = await confirmDialog({
            title: '这是一个频道链接',
            description: '频道链接不能直接播放。是否前往播客页订阅该频道？',
            confirmText: '去订阅',
            cancelText: '取消',
          })
          if (!ok) return
          navigate('/podcast', { state: { feedUrl: res.feedUrl, platformUrl: text.trim() } })
          return
        }
        if (!res.ok || !openResolvedMedia(res, navigate, location.pathname)) {
          showToast(res.error || '暂不支持该链接', 'error')
        }
      } catch {
        showToast('解析链接失败，请检查网络后重试', 'error')
      } finally {
        linkBusyRef.current = false
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [navigate, location.pathname])

  useEffect(() => {
    let startupTimer: number | undefined
    let intervalTimer: number | undefined
    let isRelease = false

    // 后台检查复用全局 store：启动 / 窗口重新聚焦 / 定时各触发一次，
    // check 内部有状态保护，下载中或已就绪时重复调用不会重新请求。
    const backgroundCheck = async () => {
      if (!isRelease) return
      await useUpdateStore.getState().check(true)
      const after = useUpdateStore.getState()
      if (after.step !== 'available' || !after.latestVersion) return
      // 同一版本只提示一次；用非模态 toast，不打断当前操作，侧栏红点持续提醒
      if (after.latestVersion === after.promptedVersion) return
      const version = after.latestVersion
      useUpdateStore.getState().markPrompted(version)
      showToast(`发现新版本 v${version}`, 'info', {
        label: '前往更新',
        onClick: () => navigate('/settings'),
      })
    }

    const onFocus = () => void backgroundCheck()
    window.addEventListener('focus', onFocus)

    window.api.getVersion().then((v: string) => {
      setAppVersion(v)
      // 开发构建不做后台检查，避免把正式版本误标为新版本
      if (!v || !/^\d+\.\d+\.\d+/.test(v)) return
      isRelease = true
      startupTimer = window.setTimeout(() => void backgroundCheck(), 8000)
      intervalTimer = window.setInterval(() => void backgroundCheck(), 30 * 60 * 1000)
    })

    return () => {
      if (startupTimer) clearTimeout(startupTimer)
      if (intervalTimer) clearInterval(intervalTimer)
      window.removeEventListener('focus', onFocus)
    }
  }, [navigate])

  // 下载进度订阅只建立一次，设置页卸载后仍能持续更新进度
  useEffect(() => useUpdateStore.getState().init(), [])

  // 离线语音下载进度同样全局订阅：对话框关闭或页面切换不中断下载
  useEffect(() => useTtsInstallStore.getState().init(), [])

  const handleCloseFile = async () => {
    if (playing || transcribing) {
      const ok = await confirmDialog({
        title: '关闭当前文件？',
        description: transcribing
          ? '正在转录，关闭后会中断转录任务。'
          : '播放进度会保留，下次打开可继续。',
        confirmText: '关闭',
        cancelText: '继续播放',
        destructive: true,
      })
      if (!ok) return
    }
    cancelActiveTranscription()
    closeFile()
  }

  // mini 条显示时响应「播放 / 暂停」快捷键（默认空格），与播放页共用同一套绑定。
  // 只在 bubble 阶段处理：快捷键录制页在 capture 阶段 stopPropagation，天然隔离。
  const miniBarVisible =
    !!filePath &&
    !isPlayerRoute &&
    !(
      readerListening &&
      (location.pathname === '/pdf-listen' || location.pathname === '/web-article')
    )
  useEffect(() => {
    if (!miniBarVisible || isSpaceReservedRoute(location.pathname)) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.isComposing) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (findActionForEvent(useShortcutStore.getState().bindings, e) !== 'playPause') return
      if (e.repeat) {
        e.preventDefault()
        return
      }
      // 焦点在按钮/链接上时，空格交给原生 click，避免重复触发（如点着 mini 条的播放按钮）
      if (target?.tagName === 'BUTTON' || target?.tagName === 'A') return
      e.preventDefault()
      const st = usePlayerStore.getState()
      st.setPlaying(!st.playing)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [miniBarVisible, location.pathname])

  return (
    <div className="flex h-screen overflow-hidden">
      <aside
        className={`border-r bg-muted/30 flex flex-col shrink-0 transition-all duration-200 ${
          isPlayerRoute ? 'hidden' : collapsed ? 'w-14' : 'w-56'
        }`}
      >
        <div className="px-4 pb-4 pt-10 border-b flex items-center justify-between">
          {collapsed ? (
            <h1 className="text-sm font-bold">A</h1>
          ) : (
            <div>
              <h1 className="text-lg font-bold">Aling</h1>
              <p className="text-xs text-muted-foreground">语练</p>
            </div>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setCollapsed(!collapsed)}
            title={collapsed ? '展开侧栏' : '收起侧栏'}
          >
            {collapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </Button>
        </div>
        <nav className="flex-1 p-2 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon
            const active =
              item.path === '/'
                ? location.pathname === '/'
                : location.pathname === item.path || location.pathname.startsWith(item.path + '/')
            const badge =
              item.path === '/card'
                ? Math.max(0, reviewCount - (location.pathname === '/card' ? reviewCompleted : 0))
                : 0
            return (
              <Button
                key={item.path}
                variant={active ? 'secondary' : 'ghost'}
                className={`relative w-full justify-start gap-3 ${collapsed ? 'px-0 justify-center' : ''}`}
                onClick={() => navigate(item.path)}
                title={collapsed ? item.label : undefined}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && item.label}
                {badge > 0 && (
                  <span
                    className={`ml-auto rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground ${collapsed ? 'absolute top-1 right-1 ml-0' : ''}`}
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </Button>
            )
          })}
        </nav>
        <div className="p-3 border-t flex items-center justify-between">
          <button
            type="button"
            className={`flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors ${collapsed ? 'justify-center w-4' : ''}`}
            title={hasUpdate ? `发现新版本 v${latestVersion}，点击查看` : '检查更新'}
            onClick={() => navigate('/settings')}
          >
            {!collapsed && <span>{`v${appVersion}`}</span>}
            {hasUpdate && <span className="h-1.5 w-1.5 rounded-full bg-destructive" />}
          </button>
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <main
          className={`flex-1 overflow-y-auto ${
            isPlayerRoute ? 'px-3 pb-3 pt-10 md:px-6 md:pb-6 md:pt-10' : 'p-6'
          }`}
        >
          {children}
        </main>

        {/* Mini 播放条 — 有文件时在非播放页显示；阅读器（PDF/网页）进入听力阶段后
            页面自身已是播放器，隐藏 mini 条，阅读阶段仍保留可直接控制上次播放的媒体 */}
        {miniBarVisible && (
          <div className="border-t bg-card px-4 py-2 flex items-center gap-3 shrink-0">
            <Button variant="ghost" size="sm" onClick={() => setPlaying(!playing)}>
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span
                className="max-w-[30%] shrink-0 truncate text-sm"
                title={mediaTitle || basename(filePath)}
              >
                {mediaTitle || basename(filePath)}
              </span>
              <MiniSubtitle />
            </div>
            {transcribing && (
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" />
                {progress >= 0 ? `转录中 ${progress}%` : '转录中'}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="text-xs"
              onClick={() => navigate('/player', { state: { from: location.pathname } })}
            >
              打开播放器
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={handleCloseFile}
              title="关闭文件"
            >
              <X className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
