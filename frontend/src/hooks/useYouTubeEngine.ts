import { useCallback, useEffect, useRef } from 'react'
import { usePlayerStore } from '@/stores/playerStore'

// /yt-embed 中转页每 250ms 回传一次播放状态
interface YouTubeStatusMessage {
  source: 'yt-embed'
  event: 'status'
  currentTime?: number
  duration?: number
  // YouTube 播放器状态：-1 未开始 / 0 结束 / 1 播放 / 2 暂停 / 3 缓冲 / 5 已就绪
  state?: number
}

/**
 * 把 YouTube iframe 伪装成一个普通的播放引擎：
 * 时间轴回写 store，store 的播放/跳转/倍速/音量再转发给中转页。
 * 这样播放页的其余逻辑只依赖 store，无需感知 iframe 的存在。
 */
export function useYouTubeEngine(
  active: boolean,
  videoId: string,
  mediaPort: number,
  routeActive = true,
) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  // 记录正片时长：广告播放时 getDuration 会临时变成广告时长，用来识别广告
  const videoDurationRef = useRef(0)
  const playing = usePlayerStore((s) => s.playing)
  const playbackRate = usePlayerStore((s) => s.playbackRate)
  const volume = usePlayerStore((s) => s.volume)
  const muted = usePlayerStore((s) => s.muted)
  const seekTo = usePlayerStore((s) => s.seekTo)

  const post = useCallback((payload: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage({ source: 'aling', ...payload }, '*')
  }, [])

  useEffect(() => {
    videoDurationRef.current = 0
  }, [active, videoId])

  // 进度回写：未开始和已就绪状态下 getCurrentTime 恒为 0，不能拿来更新字幕
  useEffect(() => {
    if (!active) return
    const onMessage = (event: MessageEvent) => {
      const data = event.data as YouTubeStatusMessage | undefined
      if (!data || data.source !== 'yt-embed' || data.event !== 'status') return
      const st = usePlayerStore.getState()
      const duration = typeof data.duration === 'number' ? data.duration : 0
      // 广告期间时长会骤降（正片 → 广告），此时暂停时间轴回写，避免字幕跳到错误位置
      const isAd =
        videoDurationRef.current > 0 && duration > 0 && duration < videoDurationRef.current - 5
      if (isAd) return
      if (duration > 0) videoDurationRef.current = duration
      if (data.state !== -1 && data.state !== 5 && typeof data.currentTime === 'number') {
        st.setPlayed(data.currentTime)
      }
      if (duration > 0) {
        st.setDuration(duration)
      }
      // 视频播完时同步播放状态，避免按钮一直停留在「播放中」
      if (data.state === 0 && st.playing) st.setPlaying(false)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [active])

  // 离开播放页时同样要暂停：iframe 不随路由卸载，否则退出后仍在出声
  useEffect(() => {
    post({ command: active && routeActive && playing ? 'play' : 'pause' })
  }, [active, routeActive, playing, post])

  useEffect(() => {
    if (!active || seekTo === null || seekTo < 0) return
    // 先本地推进时间轴，避免中转页响应慢时点击字幕看起来没反应
    usePlayerStore.getState().setPlayed(seekTo)
    post({ command: 'seek', time: seekTo, playing })
    usePlayerStore.getState().requestSeek(-1)
  }, [active, seekTo, playing, post])

  useEffect(() => {
    if (!active) return
    post({ command: 'rate', rate: playbackRate })
  }, [active, playbackRate, post])

  useEffect(() => {
    if (!active) return
    post({ command: 'volume', volume, muted })
  }, [active, volume, muted, post])

  const embedUrl =
    active && videoId && mediaPort
      ? `http://127.0.0.1:${mediaPort}/yt-embed?v=${encodeURIComponent(videoId)}`
      : ''

  return { iframeRef, embedUrl }
}
