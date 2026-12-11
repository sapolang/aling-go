import {
  type BiliPart,
  type FeedEpisode,
  api,
  bilibiliEmbedURL,
  mediaURL,
  podcastStreamURL,
  youtubeEmbedURL,
} from '../api'
import { ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../helpers'
import { historyInputOf } from '../lib/playback'
import { usePlaybackProgress } from '../usePlaybackProgress'
import { MediaControls } from '../components/MediaControls'

// EpisodePlayer 播放订阅节目：已下载文件走 /media，音频/直链视频走 /podcast-stream，
// YouTube/B站走各自官方 iframe，视频由平台 CDN 直接送到手机，不经过桌面代理或 tunnel。
export function EpisodePlayer({
  episode,
  onMediaRef,
}: {
  episode: FeedEpisode
  onMediaRef: (el: HTMLMediaElement | null) => void
}) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const biliBVID = episode.link?.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/)?.[1] ?? ''
  // B站节目先解析 cid 再写历史，保证 key 与桌面端 bili:<bvid>:<cid> 一致，
  // 否则多 P 视频会静默播 P1，且两端续播进度无法互通。
  const [biliCid, setBiliCid] = useState(episode.biliCid ?? 0)
  const [biliParts, setBiliParts] = useState<BiliPart[]>([])
  const [partsOpen, setPartsOpen] = useState(false)
  const [cidReady, setCidReady] = useState(!biliBVID || (episode.biliCid ?? 0) > 0)
  const [source, setSource] = useState<{
    kind: 'audio' | 'video' | 'iframe'
    url: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const effectiveEpisode = useMemo(
    () => (biliCid > 0 ? { ...episode, biliCid } : episode),
    [episode, biliCid],
  )
  const historyInput = useMemo(() => {
    const input = historyInputOf(effectiveEpisode)
    // cid 解析完成前不写历史，避免先落一条 bili:<bvid> 的错误 key。
    return cidReady ? input : { ...input, mediaKey: '' }
  }, [effectiveEpisode, cidReady])

  // 平台 iframe 无法读取进度，只在开始播放时记录一条历史。
  usePlaybackProgress(mediaRef, historyInput, source?.kind === 'audio' || source?.kind === 'video')

  useEffect(() => {
    // iframe 来源没有可控制的媒体元素，迷你条此时只做展开入口。
    onMediaRef(source?.kind === 'iframe' ? null : mediaRef.current)
    return () => onMediaRef(null)
  }, [onMediaRef, source?.kind])

  useEffect(() => {
    let cancelled = false
    const resolve = async () => {
      if (episode.localPath) {
        const isVideo = /\.(mp4|m4v|mov|webm|mkv)$/i.test(episode.localPath)
        return {
          kind: (isVideo ? 'video' : 'audio') as 'audio' | 'video',
          url: mediaURL(episode.localPath),
        }
      }
      if (episode.audioUrl || episode.mediaUrl) {
        return {
          kind: (episode.mediaUrl ? 'video' : 'audio') as 'audio' | 'video',
          url: podcastStreamURL(episode.id),
        }
      }
      const yt = episode.link?.match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
      if (yt) {
        return { kind: 'iframe' as const, url: youtubeEmbedURL(yt[1]) }
      }
      if (biliBVID) {
        let cid = episode.biliCid ?? 0
        let parts: BiliPart[] = []
        try {
          const info = await api.biliInfo(biliBVID)
          parts = info.ok ? info.parts || [] : []
          if (!cancelled) setBiliParts(parts)
          // 历史里已记录分 P 时沿用该 cid，否则用接口返回的默认 P。
          if (cid <= 0 && info.ok && info.cid > 0) cid = info.cid
        } catch {
          // 分 P 信息拿不到时仍可播放默认 P1；历史 key 会退化为 bili:<bvid>。
        }
        const page = parts.find((p) => p.cid === cid)?.page ?? 1
        if (!cancelled) {
          setBiliCid(cid)
          setCidReady(true)
        }
        return { kind: 'iframe' as const, url: bilibiliEmbedURL(biliBVID, cid, page) }
      }
      throw new Error('该节目没有可播放的媒体地址')
    }
    resolve()
      .then((src) => {
        if (!cancelled) setSource(src)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [episode, biliBVID])

  const playError = () => setError('媒体加载失败，请确认桌面服务正在运行且节目源有效')

  // 切换分 P：换 iframe 的 cid+page 重载播放器，biliCid 变化后 historyInput
  // 会生成新的 bili:<bvid>:<cid> key，进度按 P 隔离，与桌面端一致。
  const selectBiliPart = (part: BiliPart) => {
    setPartsOpen(false)
    if (!biliBVID || part.cid === biliCid) return
    setBiliCid(part.cid)
    setSource({
      kind: 'iframe',
      url: bilibiliEmbedURL(biliBVID, part.cid, part.page),
    })
  }

  return (
    <div>
      {loading && <p className="m-hint">正在获取播放地址…</p>}
      {error && <p className="m-error">{error}</p>}
      {source?.kind === 'iframe' ? (
        <iframe
          key={source.url}
          className="m-video-frame"
          src={source.url}
          title={episode.title || '视频播放器'}
          allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
        />
      ) : source?.kind === 'video' ? (
        <video
          ref={mediaRef as React.RefObject<HTMLVideoElement>}
          className="m-media"
          src={source.url}
          controls
          playsInline
          autoPlay
          onError={playError}
        />
      ) : source ? (
        <>
          <audio
            ref={mediaRef as React.RefObject<HTMLAudioElement>}
            className="m-audio"
            src={source.url}
            autoPlay
            onError={playError}
          />
          <MediaControls mediaRef={mediaRef} />
        </>
      ) : null}
      {biliBVID && biliParts.length > 1 && (
        <>
          <button type="button" className="m-bili-parts-trigger" onClick={() => setPartsOpen(true)}>
            <span>
              选集 · P{biliParts.find((p) => p.cid === biliCid)?.page ?? 1}/{biliParts.length}
            </span>
            <ChevronRight size={16} />
          </button>
          {partsOpen && (
            <div
              className="m-bili-sheet"
              onClick={() => setPartsOpen(false)}
              onTouchStart={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
            >
              <div className="m-bili-sheet-panel" onClick={(e) => e.stopPropagation()}>
                <div className="m-bili-sheet-head">
                  <span>选集（共 {biliParts.length} P）</span>
                  <button type="button" onClick={() => setPartsOpen(false)}>
                    关闭
                  </button>
                </div>
                <div className="m-bili-sheet-grid">
                  {biliParts.map((part) => (
                    <button
                      key={part.cid}
                      type="button"
                      className={`m-bili-sheet-part${
                        part.cid === biliCid ? ' m-bili-sheet-part--active' : ''
                      }`}
                      aria-pressed={part.cid === biliCid}
                      onClick={() => selectBiliPart(part)}
                    >
                      <span className="m-bili-sheet-part-index">P{part.page}</span>
                      <span className="m-bili-sheet-part-name">
                        {part.title || `P${part.page}`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {episode.description && <p className="m-feed-desc">{episode.description}</p>}
    </div>
  )
}
