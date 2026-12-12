import { useRef, useState, useCallback } from 'react'
import type { LibraryFile, Folder } from '@/stores/libraryStore'
import { formatClockTime as formatTime } from '@/lib/subtitles'
import {
  Film,
  Music,
  FileText,
  Folder as FolderIcon,
  Globe,
  CheckSquare,
  Square,
  MoreHorizontal,
  History,
} from 'lucide-react'

const TYPE_ICON: Record<string, typeof FileText> = {
  video: Film,
  audio: Music,
  pdf: FileText,
  web: Globe,
}

function useLongPress(onLongPress: (x: number, y: number) => void, ms = 500) {
  const timerRef = useRef<ReturnType<typeof setTimeout>>()
  const longPressTriggered = useRef(false)
  const moved = useRef(false)

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      longPressTriggered.current = false
      moved.current = false
      const touch = e.touches[0]
      timerRef.current = setTimeout(() => {
        longPressTriggered.current = true
        onLongPress(touch.clientX, touch.clientY)
      }, ms)
    },
    [onLongPress, ms],
  )

  const onTouchMove = useCallback(() => {
    moved.current = true
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const onTouchEnd = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      onLongPress(e.clientX, e.clientY)
    },
    [onLongPress],
  )

  return { onTouchStart, onTouchMove, onTouchEnd, onContextMenu, longPressTriggered, moved }
}

export function GridFolderCard({
  folder,
  fileCount,
  editing,
  selected,
  onToggle,
  onClick,
  onContextMenu,
}: {
  folder: Folder
  fileCount: number
  editing: boolean
  selected: boolean
  onToggle: () => void
  onClick: () => void
  onContextMenu: (x: number, y: number) => void
}) {
  const longPress = useLongPress(onContextMenu)
  const handleClick = () => {
    if (longPress.longPressTriggered.current) {
      longPress.longPressTriggered.current = false
      return
    }
    onClick()
  }
  const handleMoreClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onContextMenu(e.clientX, e.clientY)
  }
  return (
    <div
      className={`group relative rounded-lg border bg-card hover:bg-accent/50 transition-colors cursor-pointer ${selected ? 'ring-2 ring-primary' : ''}`}
      onClick={handleClick}
      onContextMenu={longPress.onContextMenu}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      {editing && (
        <button
          className="absolute top-2 left-2 z-10"
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
        >
          {selected ? (
            <CheckSquare className="h-5 w-5 text-primary" />
          ) : (
            <Square className="h-5 w-5 text-muted-foreground" />
          )}
        </button>
      )}
      <button
        className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
        onClick={handleMoreClick}
      >
        <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
      </button>
      <div className="flex flex-col items-center justify-center h-28">
        <FolderIcon className="h-12 w-12 text-yellow-500" />
        <p className="text-sm font-medium mt-1 truncate px-2 max-w-full">{folder.name}</p>
        <p className="text-xs text-muted-foreground">{fileCount} 个文件</p>
      </div>
    </div>
  )
}

export function GridFileCard({
  file,
  lastPosition,
  thumbUrl,
  editing,
  selected,
  onToggle,
  onClick,
  onContextMenu,
}: {
  file: LibraryFile
  lastPosition: number
  thumbUrl: string
  editing: boolean
  selected: boolean
  onToggle: () => void
  onClick: () => void
  onContextMenu: (x: number, y: number) => void
}) {
  const Icon = TYPE_ICON[file.type] || FileText
  // 截帧失败（不支持解码、文件已删除等）时退回类型图标，避免出现破图；
  // 记录失败的具体 URL，文件变化后自动恢复尝试
  const [failedThumbUrl, setFailedThumbUrl] = useState('')
  const showThumb = file.type === 'video' && thumbUrl !== '' && failedThumbUrl !== thumbUrl
  const longPress = useLongPress(onContextMenu)
  const handleClick = () => {
    if (longPress.longPressTriggered.current) {
      longPress.longPressTriggered.current = false
      return
    }
    onClick()
  }
  const handleMoreClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onContextMenu(e.clientX, e.clientY)
  }
  return (
    <div
      className={`group relative rounded-lg border bg-card hover:bg-accent/50 transition-colors cursor-pointer ${selected ? 'ring-2 ring-primary' : ''}`}
      onClick={handleClick}
      onContextMenu={longPress.onContextMenu}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      {editing && (
        <button
          className="absolute top-2 left-2 z-10"
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
        >
          {selected ? (
            <CheckSquare className="h-5 w-5 text-primary" />
          ) : (
            <Square className="h-5 w-5 text-muted-foreground" />
          )}
        </button>
      )}
      <button
        className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
        onClick={handleMoreClick}
      >
        <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
      </button>
      <div className="flex flex-col items-center justify-center h-28 overflow-hidden">
        {showThumb ? (
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
            onError={() => setFailedThumbUrl(thumbUrl)}
          />
        ) : file.type === 'video' || file.type === 'audio' ? (
          <div
            className={`w-full flex items-center justify-center ${file.type === 'audio' ? 'bg-blue-50 dark:bg-blue-950/30' : 'bg-purple-50 dark:bg-purple-950/30'}`}
            style={{ height: '100%' }}
          >
            <Icon className="h-10 w-10 text-muted-foreground" />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full">
            <Icon className="h-10 w-10 text-muted-foreground" />
          </div>
        )}
      </div>
      <div className="p-2 border-t">
        <p className="text-xs truncate">{file.name}</p>
        {lastPosition > 0 && (
          <p className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
            <History className="h-2.5 w-2.5 shrink-0" />
            上次播放到 {formatTime(lastPosition)}
          </p>
        )}
      </div>
    </div>
  )
}

export function ListFolderRow({
  folder,
  editing,
  selected,
  onClick,
  onContextMenu,
}: {
  folder: Folder
  editing: boolean
  selected: boolean
  onClick: () => void
  onContextMenu: (x: number, y: number) => void
}) {
  const longPress = useLongPress(onContextMenu)
  const handleClick = () => {
    if (longPress.longPressTriggered.current) {
      longPress.longPressTriggered.current = false
      return
    }
    onClick()
  }
  return (
    <div
      className={`grid grid-cols-12 gap-2 px-4 py-2.5 items-center hover:bg-accent/50 cursor-pointer text-sm ${selected ? 'bg-primary/5' : ''}`}
      onClick={handleClick}
      onContextMenu={longPress.onContextMenu}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      <div className="col-span-6 sm:col-span-5 flex items-center gap-2">
        {editing &&
          (selected ? (
            <CheckSquare className="h-4 w-4 text-primary" />
          ) : (
            <Square className="h-4 w-4 text-muted-foreground" />
          ))}
        <FolderIcon className="h-4 w-4 text-yellow-500 shrink-0" />
        <span className="truncate">{folder.name}</span>
      </div>
      <div className="hidden sm:block sm:col-span-3 text-muted-foreground text-xs">文件夹</div>
      <div className="col-span-6 sm:col-span-4 text-muted-foreground text-xs text-right sm:text-left">
        {new Date(folder.createdAt).toLocaleDateString('zh-CN')}
      </div>
    </div>
  )
}

export function ListFileRow({
  file,
  lastPosition,
  editing,
  selected,
  onClick,
  onContextMenu,
}: {
  file: LibraryFile
  lastPosition: number
  editing: boolean
  selected: boolean
  onClick: () => void
  onContextMenu: (x: number, y: number) => void
}) {
  const Icon = TYPE_ICON[file.type] || FileText
  const longPress = useLongPress(onContextMenu)
  const handleClick = () => {
    if (longPress.longPressTriggered.current) {
      longPress.longPressTriggered.current = false
      return
    }
    onClick()
  }
  return (
    <div
      className={`grid grid-cols-12 gap-2 px-4 py-2.5 items-center hover:bg-accent/50 cursor-pointer text-sm ${selected ? 'bg-primary/5' : ''}`}
      onClick={handleClick}
      onContextMenu={longPress.onContextMenu}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
    >
      <div className="col-span-6 sm:col-span-5 flex items-center gap-2">
        {editing &&
          (selected ? (
            <CheckSquare className="h-4 w-4 text-primary" />
          ) : (
            <Square className="h-4 w-4 text-muted-foreground" />
          ))}
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{file.name}</span>
      </div>
      <div className="hidden sm:block sm:col-span-3 text-muted-foreground text-xs">
        {file.type === 'video' ? '视频' : file.type === 'audio' ? '音频' : 'PDF'}
        {lastPosition > 0 && <span className="ml-1">· 播至 {formatTime(lastPosition)}</span>}
      </div>
      <div className="col-span-6 sm:col-span-4 text-muted-foreground text-xs text-right sm:text-left">
        {new Date(file.addedAt).toLocaleDateString('zh-CN')}
      </div>
    </div>
  )
}
