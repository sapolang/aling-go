import { useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { api, type PlaybackInput } from './api'

type MediaElement = HTMLAudioElement | HTMLVideoElement

/**
 * 手机端播放进度与历史：
 * - 开始播放时写入一条历史（后端累加播放次数，不覆盖已有进度）；
 * - 从历史读取上次进度，在 loadedmetadata 后自动续播；
 * - 播放中每 5 秒落一次进度，暂停/播完/关闭时立即补落。
 * active=false（YouTube iframe 或播放源尚未解析）时只记录历史，不绑定进度事件。
 */
export function usePlaybackProgress(
  mediaRef: RefObject<MediaElement>,
  input: PlaybackInput,
  active: boolean,
): void {
  const {
    mediaKey,
    kind,
    mediaKind = '',
    preferProxy = false,
    title = '',
    cover = '',
    sourceUrl = '',
    episodeId = 0,
  } = input

  const resumeRef = useRef<number | null>(null)
  const appliedRef = useRef(false)
  // 最近一次上报的进度点，pause 与卸载 cleanup 可能落在同一位置，用它去掉重复请求。
  const lastSavedRef = useRef(-1)

  const applyResume = useCallback(() => {
    const el = mediaRef.current
    const pos = resumeRef.current
    if (!el || appliedRef.current || pos == null || el.readyState < 1) return
    appliedRef.current = true
    if (pos <= 0) return
    const dur = el.duration || 0
    // 已接近结尾则从头开始，避免刚打开就立刻播完
    if (dur > 0 && (dur - pos < 15 || (dur - pos) / dur < 0.05)) return
    el.currentTime = pos
  }, [mediaRef])

  // 开始播放：写历史并读取续播进度。仅依赖媒体标识，进度变化不会重复写历史。
  useEffect(() => {
    if (!mediaKey) return
    let cancelled = false
    resumeRef.current = null
    appliedRef.current = false
    lastSavedRef.current = -1
    void api
      .recordPlayback({
        mediaKey,
        kind,
        mediaKind,
        preferProxy,
        title,
        cover,
        sourceUrl,
        episodeId,
        position: 0,
        duration: 0,
      })
      .catch(() => {})
    api
      .historyEntry(mediaKey)
      .then((entry) => {
        if (cancelled) return
        resumeRef.current = entry.position > 0 ? entry.position : 0
        applyResume()
      })
      .catch(() => {
        if (cancelled) return
        resumeRef.current = 0
        applyResume()
      })
    return () => {
      cancelled = true
    }
  }, [mediaKey, kind, mediaKind, preferProxy, title, cover, sourceUrl, episodeId, applyResume])

  // 播放中每 5 秒落一次进度。
  useEffect(() => {
    if (!mediaKey || !active) return
    const timer = window.setInterval(() => {
      const el = mediaRef.current
      if (el && !el.paused && el.currentTime > 0) {
        lastSavedRef.current = el.currentTime
        void api.submitProgress(mediaKey, el.currentTime, el.duration || 0)
      }
    }, 5000)
    return () => window.clearInterval(timer)
  }, [mediaKey, active, mediaRef])

  // 暂停/播完/关闭时立即补落一次，避免最后几秒进度丢失。
  useEffect(() => {
    const el = mediaRef.current
    if (!el || !mediaKey || !active) return
    const save = () => {
      const position = el.currentTime
      if (position <= 0) return
      // 同一播放位置已上报过（如 pause 紧接着卸载）就不再重复提交。
      if (Math.abs(position - lastSavedRef.current) < 0.5) return
      lastSavedRef.current = position
      void api.submitProgress(mediaKey, position, el.duration || 0)
    }
    const onMeta = () => applyResume()
    el.addEventListener('loadedmetadata', onMeta)
    el.addEventListener('pause', save)
    el.addEventListener('ended', save)
    // 源可能在监听器绑定前就已加载完元数据
    if (el.readyState >= 1) applyResume()
    return () => {
      el.removeEventListener('loadedmetadata', onMeta)
      el.removeEventListener('pause', save)
      el.removeEventListener('ended', save)
      save()
    }
  }, [mediaKey, active, applyResume, mediaRef])
}
