import { type LibraryFile, type SubtitleItem, api, mediaURL } from '../api'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'
import { TRANSCRIBE_POLL_MS } from '../constants'
import { formatTime } from '../lib/format'
import { usePlaybackProgress } from '../usePlaybackProgress'
import { SubtitleText } from '../components/SubtitleText'
import { MediaControls } from '../components/MediaControls'

export function Player({
  file,
  onMediaRef,
}: {
  file: LibraryFile
  onMediaRef: (el: HTMLMediaElement | null) => void
}) {
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement>(null)
  const subtitleListRef = useRef<HTMLDivElement>(null)
  const [subtitles, setSubtitles] = useState<SubtitleItem[]>([])
  const [currentTime, setCurrentTime] = useState(0)
  const [error, setError] = useState('')
  const [transcribeState, setTranscribeState] = useState<'idle' | 'running' | 'done' | 'failed'>(
    'idle',
  )
  const [transcribeError, setTranscribeError] = useState('')
  const transcribePollRef = useRef<number | null>(null)
  const transcribeActiveRef = useRef(true)
  const isVideo = file.type === 'video'

  // 拉取字幕数据；初次加载与 transcribe 完成后刷新共用这一条路径，
  // 状态更新交给调用点判断是否还挂在当前素材上。
  const fetchSubtitles = useCallback(async () => {
    const subs = await api.subtitles(file.path)
    return subs || []
  }, [file.path])

  usePlaybackProgress(
    mediaRef,
    {
      mediaKey: file.path,
      kind: 'local',
      mediaKind: isVideo ? 'video' : 'audio',
      title: file.name,
    },
    true,
  )

  // 停止轮询，组件卸载或切换素材时调用，避免状态写到已卸载组件。
  const stopPolling = useCallback(() => {
    if (transcribePollRef.current !== null) {
      window.clearTimeout(transcribePollRef.current)
      transcribePollRef.current = null
    }
  }, [])

  // 轮询转录状态：running 时隔 1.5s 再查；done 时重新拉字幕；failed 显示原因。
  const pollTranscribeStatus = useCallback(() => {
    const check = async () => {
      if (!transcribeActiveRef.current) return
      try {
        const status = await api.transcribeStatus(file.path)
        if (!transcribeActiveRef.current) return
        if (status.status === 'running') {
          transcribePollRef.current = window.setTimeout(() => void check(), TRANSCRIBE_POLL_MS)
          return
        }
        setTranscribeState(status.status)
        if (status.status === 'done') {
          setTranscribeError('')
          const subs = await fetchSubtitles().catch(() => [] as SubtitleItem[])
          if (!transcribeActiveRef.current) return
          setSubtitles(subs)
        } else if (status.status === 'failed') {
          setTranscribeError(status.error || '转录失败，请重试')
        }
      } catch {
        if (transcribeActiveRef.current) {
          setTranscribeState('failed')
          setTranscribeError('无法获取转录状态，请确认桌面服务在运行')
        }
      }
    }
    void check()
  }, [file.path, fetchSubtitles])

  const startTranscribe = async () => {
    setTranscribeState('running')
    setTranscribeError('')
    try {
      await api.transcribe(file.path)
      await pollTranscribeStatus()
    } catch {
      setTranscribeState('failed')
      setTranscribeError('触发转录失败，请确认桌面服务在运行')
    }
  }

  useEffect(() => {
    let cancelled = false
    transcribeActiveRef.current = true
    void fetchSubtitles()
      .then((subs) => {
        if (!cancelled) setSubtitles(subs)
      })
      .catch(() => {
        if (!cancelled) setSubtitles([])
      })
    // 已有转录任务在跑时（如重开页面），接续轮询。
    void api
      .transcribeStatus(file.path)
      .then((status) => {
        if (cancelled || status.status !== 'running') return
        setTranscribeState('running')
        void pollTranscribeStatus()
      })
      .catch(() => {})
    return () => {
      cancelled = true
      transcribeActiveRef.current = false
      stopPolling()
    }
  }, [file.path, pollTranscribeStatus, stopPolling, fetchSubtitles])

  const activeIndex = useMemo(() => {
    for (let i = 0; i < subtitles.length; i++) {
      const item = subtitles[i]
      if (currentTime >= item.startTime && currentTime <= item.endTime) return i
    }
    return -1
  }, [subtitles, currentTime])

  const active = activeIndex >= 0 ? subtitles[activeIndex] : null

  // 字幕跟读：当前句滚进可视区即可，不每次都滚，避免逐句跳动。
  useEffect(() => {
    if (activeIndex < 0) return
    const list = subtitleListRef.current
    const line = list?.querySelector<HTMLElement>(`[data-index='${activeIndex}']`)
    if (!list || !line) return
    const top = line.offsetTop - list.offsetTop
    const bottom = top + line.offsetHeight
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) {
      line.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeIndex])

  const onTimeUpdate = () => {
    const media = mediaRef.current
    if (!media) return
    setCurrentTime(media.currentTime)
  }

  const seekTo = (time: number) => {
    const media = mediaRef.current
    if (!media) return
    media.currentTime = time
    media.play().catch(() => {})
    setCurrentTime(time)
  }

  useEffect(() => {
    onMediaRef(mediaRef.current)
    return () => onMediaRef(null)
  }, [onMediaRef])

  const source = mediaURL(file.path)
  return (
    <div>
      {isVideo ? (
        <video
          ref={mediaRef as React.RefObject<HTMLVideoElement>}
          className="m-media"
          src={source}
          controls
          playsInline
          onTimeUpdate={onTimeUpdate}
          onError={() => setError('媒体加载失败，请确认桌面服务正在运行')}
        />
      ) : (
        <>
          <audio
            ref={mediaRef as React.RefObject<HTMLAudioElement>}
            src={source}
            onTimeUpdate={onTimeUpdate}
            onError={() => setError('媒体加载失败，请确认桌面服务正在运行')}
          />
          <MediaControls mediaRef={mediaRef} />
        </>
      )}
      <div className="m-subtitle">
        {active ? (
          <div className="m-subtitle-focus">
            <div className="m-subtitle-focus-head">
              <span className="m-subtitle-focus-dot" />
              <span>正在跟读 · {formatTime(active.startTime)}</span>
              <span className="m-subtitle-focus-index">
                {activeIndex + 1}/{subtitles.length}
              </span>
            </div>
            <SubtitleText text={active.text} focus />
          </div>
        ) : (
          <span className="m-meta">{subtitles.length ? '等待字幕…' : '该材料暂无字幕'}</span>
        )}
        <div className="m-transcribe-bar">
          <button
            className="m-button"
            disabled={transcribeState === 'running'}
            onClick={() => void startTranscribe()}
          >
            {transcribeState === 'running' ? (
              <>
                <RotateCw className="m-spin" size={14} /> 转录中…
              </>
            ) : (
              <>
                <RotateCw size={14} /> {subtitles.length ? '重新转录' : '转录字幕'}
              </>
            )}
          </button>
          {transcribeState === 'running' && (
            <span className="m-meta">转录在桌面端进行，完成后自动更新</span>
          )}
          {transcribeState === 'failed' && <span className="m-error">{transcribeError}</span>}
        </div>
      </div>
      {error && <p className="m-error">{error}</p>}
      {subtitles.length > 0 && (
        <div className="m-subtitle-list" ref={subtitleListRef}>
          {subtitles.map((item, index) => (
            <div
              key={`${item.startTime}-${index}`}
              className="m-subtitle-line"
              data-index={index}
              data-active={index === activeIndex}
              onClick={() => seekTo(item.startTime)}
            >
              <span className="m-subtitle-time">{formatTime(item.startTime)}</span>
              <SubtitleText text={item.text} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
