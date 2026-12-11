import { type ChangeEvent, type RefObject, useEffect, useState } from 'react'
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react'
import { formatTime } from '../lib/format'

// 自建播放控件，替换浏览器原生 controls。进度、状态全部从媒体元素同步，
// 与迷你条共用同一个 ref，因此最小化后仍可控制同一段播放。
export function MediaControls({ mediaRef }: { mediaRef: RefObject<HTMLMediaElement> }) {
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    const el = mediaRef.current
    if (!el) return
    const sync = () => {
      setCurrent(el.currentTime)
      setDuration(Number.isFinite(el.duration) ? el.duration : 0)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    el.addEventListener('timeupdate', sync)
    el.addEventListener('loadedmetadata', sync)
    el.addEventListener('durationchange', sync)
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    sync()
    return () => {
      el.removeEventListener('timeupdate', sync)
      el.removeEventListener('loadedmetadata', sync)
      el.removeEventListener('durationchange', sync)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
    }
  }, [mediaRef])

  const toggle = () => {
    const el = mediaRef.current
    if (!el) return
    if (el.paused) void el.play().catch(() => {})
    else el.pause()
  }

  const skip = (delta: number) => {
    const el = mediaRef.current
    if (!el) return
    el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + delta))
    setCurrent(el.currentTime)
  }

  const onSeek = (e: ChangeEvent<HTMLInputElement>) => {
    const el = mediaRef.current
    if (!el || !duration) return
    el.currentTime = (Number(e.target.value) / 100) * duration
    setCurrent(el.currentTime)
  }

  const progress = duration > 0 ? (current / duration) * 100 : 0

  return (
    <div className="m-controls">
      <input
        className="m-scrub"
        type="range"
        min={0}
        max={100}
        step={0.5}
        value={progress}
        onChange={onSeek}
        aria-label="播放进度"
      />
      <div className="m-control-times">
        <span>{formatTime(current)}</span>
        <span>{formatTime(duration)}</span>
      </div>
      <div className="m-control-row">
        <button className="m-skip" onClick={() => skip(-15)} aria-label="后退 15 秒">
          <RotateCcw size={22} />
          <span>15</span>
        </button>
        <button className="m-play" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
          {playing ? (
            <Pause size={26} fill="currentColor" />
          ) : (
            <Play size={26} fill="currentColor" />
          )}
        </button>
        <button className="m-skip" onClick={() => skip(15)} aria-label="前进 15 秒">
          <RotateCw size={22} />
          <span>15</span>
        </button>
      </div>
    </div>
  )
}
