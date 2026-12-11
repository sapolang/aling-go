import { BookOpen, Play } from 'lucide-react'
import { type LibraryFile, api, thumbnailURL } from '../api'
import { errorMessage } from '../helpers'
import { formatTime } from '../lib/format'
import { useEffect, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'
import { MediaIcon } from '../components/MediaIcon'

const FILE_TYPE_LABELS: Record<string, string> = {
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  web: '网页',
}

export function LibraryView({
  onPlay,
  onRead,
}: {
  onPlay: (file: LibraryFile) => void
  onRead: (file: LibraryFile) => void
}) {
  const [files, setFiles] = useState<LibraryFile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .library()
      .then((data) => {
        if (!cancelled) setFiles(data.files || [])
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
  }, [])

  if (loading) return <LoadingCards />
  if (error) return <p className="m-error">{error}</p>
  if (files.length === 0) return <p className="m-hint">媒体库为空，请先在桌面端导入材料。</p>

  return (
    <div>
      {files.map((file) => {
        const reading = file.type === 'pdf' || file.type === 'web'
        return (
          <div className="m-card m-media-item" key={file.path}>
            {file.type === 'video' ? (
              <img className="m-media-thumb" src={thumbnailURL(file.path)} alt="" loading="lazy" />
            ) : (
              <span className="m-media-icon" data-type={file.type}>
                <MediaIcon kind={file.type} />
              </span>
            )}
            <div className="m-media-info">
              <div className="m-media-title">{file.name}</div>
              <div className="m-meta">
                {FILE_TYPE_LABELS[file.type] || file.type || '未知类型'}
                {file.lastPosition ? ` · 上次 ${formatTime(file.lastPosition)}` : ''}
              </div>
            </div>
            <button
              className="m-media-action"
              aria-label={reading ? '阅读' : '播放'}
              onClick={() => (reading ? onRead(file) : onPlay(file))}
            >
              {reading ? <BookOpen size={20} /> : <Play size={20} fill="currentColor" />}
            </button>
          </div>
        )
      })}
    </div>
  )
}
