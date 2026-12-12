import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePlayerStore } from '@/stores/playerStore'
import type { FeedEpisode } from '@/stores/feedStore'
import { confirmDialog, showToast } from '@/components/feedback'
import { siteHost } from './helpers'

/**
 * 播客节目的播放入口：本地音频、在线直链、B站与 YouTube 视频。
 * 统一在此处理 filePath 切换、异步字幕/波形回写的竞态防护，以及播放页跳转。
 */
export function usePodcastPlayback(
  player: ReturnType<typeof usePlayerStore.getState>,
  navigate: ReturnType<typeof useNavigate>,
  from = '/podcast',
) {
  const openPlayer = () => navigate('/player', { state: { from } })
  // 正在获取 B站 播放地址的节目，避免重复点击
  const [biliLoadingId, setBiliLoadingId] = useState<number | null>(null)

  const playLocalFile = async (path: string, title?: string, ep?: FeedEpisode) => {
    player.setFilePath(path, title, ep?.id, {
      cover: ep?.image,
      sourceUrl: ep?.link,
    })
    // 波形与字幕都是异步读取，期间用户可能已切到别的文件；
    // setFilePath 会清空字幕/波形且 setSubtitles 不校验路径，回写前必须确认仍是当前文件。
    const isCurrent = () => usePlayerStore.getState().filePath === path
    await window.api.recentAdd(path)
    // recentAdd 未返回期间也可能已切换文件，后续打开播放器/加载波形一律不再执行，
    // 否则会把新文件的 waveformLoading 置为 true 却没有对应回调清掉。
    if (!isCurrent()) return
    openPlayer()
    player.setWaveformLoading(true)
    window.api
      .getWaveformData(path)
      .then((data: number[]) => {
        if (!isCurrent()) return
        if (data && data.length > 0) player.setWaveformData(data)
        else player.setWaveformLoading(false)
      })
      .catch(() => {
        if (isCurrent()) player.setWaveformLoading(false)
      })
    const cached = await window.api.getCachedSubtitles(path)
    if (cached && cached.length > 0 && isCurrent()) player.setSubtitles(cached)
  }

  // B站 节目：先用登录态换取本地代理播放地址，再交给统一播放页
  const playBilibiliEpisode = async (ep: FeedEpisode, bvid: string) => {
    if (biliLoadingId !== null) return
    setBiliLoadingId(ep.id)
    try {
      const res = await window.api.getBilibiliStream(bvid)
      if (!res.ok || !res.url) {
        showToast(res.error || '获取 B站 播放地址失败', 'error')
        return
      }
      const parts = (res.parts || []).map((p) => ({
        cid: p.cid,
        page: p.page,
        title: p.title,
        duration: p.duration,
      }))
      const cid = res.cid || 0
      player.setFilePath(res.url, ep.title || res.title || 'B站 视频', ep.id, {
        sourceKind: 'bilibili',
        mediaKind: 'video',
        // 带 cid 的 historyKey 让不同分 P 的字幕/音轨缓存各自隔离
        historyKey: cid ? `bili:${bvid}:${cid}` : `bili:${bvid}`,
        cover: ep.image,
        sourceUrl: `https://www.bilibili.com/video/${bvid}`,
        biliParts: parts,
        biliCID: cid,
      })
      if (res.duration > 0) player.setDuration(res.duration)
      openPlayer()
    } catch {
      showToast('获取 B站 播放地址失败', 'error')
    } finally {
      setBiliLoadingId(null)
    }
  }

  // YouTube 节目：把 videoId 交给统一播放页，iframe 通过本地中转页播放
  const playYouTubeEpisode = (ep: FeedEpisode, videoId: string) => {
    const sourcePath = `yt:${videoId}`
    player.setFilePath(sourcePath, ep.title || 'YouTube', ep.id, {
      sourceKind: 'youtube',
      mediaKind: 'video',
      historyKey: sourcePath,
      cover: ep.image,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    })
    openPlayer()
  }

  const handleEpisodeClick = async (ep: FeedEpisode) => {
    // 订阅源直接给出的视频直链：交给统一播放页在线播放，复用播客页代理配置
    if (ep.mediaUrl) {
      player.setFilePath(ep.mediaUrl, ep.title, ep.id, {
        mediaKind: 'video',
        preferProxy: true,
        cover: ep.image,
        sourceUrl: ep.link,
      })
      openPlayer()
      return
    }
    const isOnlineOnly = !ep.audioUrl && !!ep.link
    // 在线视频：B站 和 YouTube 都进统一播放页
    if (isOnlineOnly) {
      const bv = ep.link.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)
      if (bv) {
        await playBilibiliEpisode(ep, bv[1])
        return
      }
      const yt = ep.link.match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
      if (yt) {
        playYouTubeEpisode(ep, yt[1])
        return
      }
      // 其余站点无法在应用内播放，给出可执行的兜底操作
      const openInBrowser = await confirmDialog({
        title: '暂不支持该站点的视频',
        description: `该节目链接指向 ${siteHost(ep.link)} 的视频页面，应用内暂不支持直接播放，可在浏览器中打开。`,
        confirmText: '在浏览器中打开',
        cancelText: '取消',
      })
      if (openInBrowser) await window.api.openExternal(ep.link)
      return
    }
    // 已下载的音频优先播放本地文件，未下载的直接在线播放
    if (ep.localPath) {
      await playLocalFile(ep.localPath, ep.title, ep)
      return
    }
    if (ep.audioUrl) {
      player.setFilePath(ep.audioUrl, ep.title, ep.id, {
        cover: ep.image,
        sourceUrl: ep.link,
      })
      openPlayer()
      try {
        const cached = await window.api.getCachedSubtitles(ep.audioUrl)
        if (cached && cached.length > 0 && usePlayerStore.getState().filePath === ep.audioUrl) {
          player.setSubtitles(cached)
        }
      } catch {
        // 缓存读取失败不影响在线播放，可在播放页重新转录
      }
    }
  }

  return { biliLoadingId, handleEpisodeClick, openPlayer }
}
