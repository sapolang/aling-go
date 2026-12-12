import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useFeedStore } from '@/stores/feedStore'
import { confirmDialog, showToast } from '@/components/feedback'

type QRStatus = 'loading' | 'waiting' | 'scanned' | 'expired' | 'failed'

/**
 * 订阅源管理：拉取/订阅/刷新/删除、代理与 B站 Cookie 设置、扫码登录、频道链接转 RSS。
 * 承载播客页除播放外的全部交互状态与副作用。
 */
export function usePodcastFeeds() {
  const navigate = useNavigate()
  const location = useLocation()
  const {
    feeds,
    episodes,
    selectedFeedId,
    loadingFeeds,
    loadingEpisodes,
    hasMoreEpisodes,
    loadingMoreEpisodes,
    refreshing,
    downloadProgress,
    loadFeeds,
    addFeed,
    removeFeed,
    refreshFeed,
    selectFeed,
    loadMoreEpisodes,
    setDownloadProgress,
  } = useFeedStore()

  // 首页「打开链接」识别到频道时通过导航状态带入，首屏直接展开订阅面板
  const navState = (location.state || {}) as { feedUrl?: string; platformUrl?: string }

  const [showAdd, setShowAdd] = useState(!!navState.platformUrl || !!navState.feedUrl)
  const [showProxy, setShowProxy] = useState(false)
  const [feedURL, setFeedURL] = useState(navState.feedUrl || '')
  const [adding, setAdding] = useState(false)
  const [proxy, setProxy] = useState('')
  const [biliCookie, setBiliCookie] = useState('')
  const [savingProxy, setSavingProxy] = useState(false)

  // B站 扫码登录
  const [qrOpen, setQrOpen] = useState(false)
  const [qrURL, setQrURL] = useState('')
  const [qrKey, setQrKey] = useState('')
  const [qrStatus, setQrStatus] = useState<QRStatus>('loading')
  const [qrError, setQrError] = useState('')

  // YouTube/B站 链接转换
  const [showPlatformConvert, setShowPlatformConvert] = useState(!!navState.platformUrl)
  const [platformURL, setPlatformURL] = useState(navState.platformUrl || '')
  const [converting, setConverting] = useState(false)

  const selectedFeed = useMemo(
    () => feeds.find((f) => f.id === selectedFeedId) || null,
    [feeds, selectedFeedId],
  )

  useEffect(() => {
    // 每次进入播客页都刷新当前订阅源的节目：在设置里清理下载后，
    // 后端的 local_path 会变化，不刷新会继续显示「已下载」。
    const { selectedFeedId: currentFeedID, loadEpisodes: reloadEpisodes } = useFeedStore.getState()
    if (currentFeedID) void reloadEpisodes(currentFeedID)
    loadFeeds()
  }, [loadFeeds])

  // 消费一次导航状态，避免返回页面时重复弹出订阅面板
  useEffect(() => {
    if (location.state) navigate(location.pathname, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 下载进度由后端事件推送，避免前端轮询
  useEffect(() => {
    const cleanup = window.api.feedOnProgress((data: { episodeId: number; pct: number }) => {
      setDownloadProgress(data.episodeId, data.pct)
    })
    return () => cleanup()
  }, [setDownloadProgress])

  const handleAdd = async (url?: string) => {
    const target = (url ?? feedURL).trim()
    if (!target) return
    setAdding(true)
    try {
      const res = await addFeed(target)
      if (res.ok) {
        showToast(res.message || '订阅成功', 'success')
        setShowAdd(false)
        setFeedURL('')
      } else {
        showToast(res.message || '订阅失败', 'error')
      }
    } finally {
      setAdding(false)
    }
  }

  const handleRemove = async (id: number, title: string) => {
    const ok = await confirmDialog({
      title: `取消订阅《${title || '未命名'}》？`,
      description: '将移除订阅记录与节目列表，随后可选择是否一并删除已下载的音频文件。',
      confirmText: '取消订阅',
      cancelText: '保留',
      destructive: true,
    })
    if (!ok) return
    // 二次确认删除音频：Esc / 点遮罩都会落到「保留音频」，避免误删
    const deleteDownloads = await confirmDialog({
      title: '删除已下载的音频？',
      description: '已下载的音频文件会从磁盘删除，并同时移出媒体库。选择「保留音频」只取消订阅。',
      confirmText: '一并删除',
      cancelText: '保留音频',
      destructive: true,
    })
    await removeFeed(id, deleteDownloads)
    showToast(deleteDownloads ? '已取消订阅并删除音频' : '已取消订阅', 'success')
  }

  const handleRefresh = async (id: number) => {
    const res = await refreshFeed(id)
    showToast(res.message || (res.ok ? '已更新' : '更新失败'), res.ok ? 'success' : 'error')
  }

  const openProxyDialog = async () => {
    setProxy(await window.api.feedGetProxy())
    setBiliCookie(await window.api.feedGetBilibiliCookie())
    setShowProxy(true)
  }

  const handleSaveProxy = async () => {
    setSavingProxy(true)
    try {
      const res = await window.api.feedSetProxy(proxy)
      if (!res?.ok) {
        showToast(res?.error || '保存失败', 'error')
        return
      }
      const cookieRes = await window.api.feedSetBilibiliCookie(biliCookie)
      if (cookieRes?.ok) {
        showToast('网络与 Cookie 设置已保存', 'success')
        setShowProxy(false)
      } else {
        showToast(cookieRes?.error || '保存失败', 'error')
      }
    } finally {
      setSavingProxy(false)
    }
  }

  const resetQR = () => {
    setQrOpen(false)
    setQrURL('')
    setQrKey('')
    setQrStatus('loading')
    setQrError('')
  }

  const startQR = async () => {
    setQrOpen(true)
    setQrStatus('loading')
    setQrError('')
    setQrURL('')
    setQrKey('')
    const res = await window.api.feedStartBilibiliQRLogin()
    if (!res?.ok || !res.url || !res.key) {
      setQrStatus('failed')
      setQrError(res?.error || '生成二维码失败')
      return
    }
    setQrURL(res.url)
    setQrKey(res.key)
    setQrStatus('waiting')
  }

  // 扫码后每 2 秒轮询一次登录状态
  useEffect(() => {
    if (!qrOpen || !qrKey) return
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      const res = await window.api.feedPollBilibiliQRLogin(qrKey)
      if (cancelled) return
      if (res?.ok && res.status === 'success') {
        showToast('B站 登录成功', 'success')
        setBiliCookie(await window.api.feedGetBilibiliCookie())
        resetQR()
        return
      }
      if (res?.status === 'expired' || res?.status === 'failed' || !res?.ok) {
        setQrStatus(res?.status === 'expired' ? 'expired' : 'failed')
        setQrError(res?.error || '')
        return
      }
      setQrStatus(res.status === 'scanned' ? 'scanned' : 'waiting')
      timer = window.setTimeout(tick, 2000)
    }
    timer = window.setTimeout(tick, 1500)
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [qrOpen, qrKey])

  const qrStatusText =
    qrStatus === 'loading'
      ? '正在生成二维码…'
      : qrStatus === 'waiting'
        ? '请使用 B站 App 扫码'
        : qrStatus === 'scanned'
          ? '已扫码，请在手机上确认登录'
          : qrStatus === 'expired'
            ? '二维码已过期，请刷新'
            : qrError || '登录失败，请重试'

  const handleConvertPlatform = async () => {
    const url = platformURL.trim()
    if (!url) return
    setConverting(true)
    try {
      const res = await window.api.platformConvertToRSS(url)
      if (res.ok && res.rssUrl) {
        setFeedURL(res.rssUrl)
        setShowPlatformConvert(false)
        setPlatformURL('')
        showToast(`已转换为 ${res.platform} 订阅源 RSS，点击下方「订阅」即可`, 'success')
      } else {
        showToast(res.error || '转换失败', 'error')
      }
    } catch {
      showToast('转换请求失败，请检查网络或代理设置', 'error')
    } finally {
      setConverting(false)
    }
  }

  return {
    feeds,
    episodes,
    selectedFeedId,
    selectedFeed,
    loadingFeeds,
    loadingEpisodes,
    hasMoreEpisodes,
    loadingMoreEpisodes,
    refreshing,
    downloadProgress,
    loadFeeds,
    selectFeed,
    loadMoreEpisodes,
    showAdd,
    setShowAdd,
    feedURL,
    setFeedURL,
    adding,
    handleAdd,
    showProxy,
    setShowProxy,
    proxy,
    setProxy,
    biliCookie,
    setBiliCookie,
    savingProxy,
    openProxyDialog,
    handleSaveProxy,
    resetQR,
    qrOpen,
    qrURL,
    qrStatus,
    qrStatusText,
    startQR,
    showPlatformConvert,
    setShowPlatformConvert,
    platformURL,
    setPlatformURL,
    converting,
    handleConvertPlatform,
    handleRemove,
    handleRefresh,
  }
}
