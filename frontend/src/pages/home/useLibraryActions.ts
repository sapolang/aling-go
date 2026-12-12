import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type LibraryFile } from '@/stores/libraryStore'
import { showToast, confirmDialog } from '@/components/feedback'
import { looksLikeMediaLink, openResolvedMedia, extractFirstURL } from '@/utils/mediaLink'
import { openLocalMedia } from '@/lib/openMedia'

interface ImportResultLike {
  imported?: number
  skipped?: number
  dropped?: number
}

function notifyImportResult(result: ImportResultLike) {
  const imported = result.imported || 0
  const skipped = result.skipped || 0
  const dropped = result.dropped || 0
  const parts: string[] = []
  if (imported > 0) parts.push(`导入成功 ${imported} 个`)
  if (skipped > 0) parts.push(`跳过 ${skipped} 个（已存在或不支持）`)
  if (dropped > 0) parts.push(`已达上限，丢弃 ${dropped} 个`)
  const msg = parts.join('，')
  if (imported > 0) {
    showToast(msg, 'success')
  } else if (dropped > 0) {
    showToast(msg, 'warning')
  } else {
    showToast('所选文件均已导入过或不支持', 'warning')
  }
}

interface RenameDialogState {
  visible: boolean
  name: string
  itemPath: string
  isFolder: boolean
}

const EMPTY_RENAME: RenameDialogState = { visible: false, name: '', itemPath: '', isFolder: false }

/**
 * 文件库的交互逻辑：导入/删除/重命名/移动/新建文件夹、打开文件或链接、
 * 搜索快捷键、拖拽导入与右键菜单状态。主组件只消费状态与回调，不承载写操作。
 */
export function useLibraryActions(
  store: ReturnType<typeof useLibraryStore.getState>,
  navigate: ReturnType<typeof useNavigate>,
  visibleFolders: { id: string }[],
  visibleFiles: { path: string }[],
  isAllSelected: boolean,
) {
  const [showNewFolder, setShowNewFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [showMoveMenu, setShowMoveMenu] = useState(false)
  const [contextMoveOpen, setContextMoveOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState({
    visible: false,
    x: 0,
    y: 0,
    itemPath: '',
    isFolder: false,
  })
  // 打开链接弹窗（全局 Ctrl/Cmd+V 可直接识别播放）
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkInput, setLinkInput] = useState('')
  const [resolving, setResolving] = useState(false)
  const [renameDialog, setRenameDialog] = useState<RenameDialogState>(EMPTY_RENAME)
  const [dragActive, setDragActive] = useState(false)

  // Cmd/Ctrl + L 打开链接输入框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        setLinkOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const closeContextMenu = useCallback(() => {
    setContextMenu((p) => ({ ...p, visible: false }))
    setContextMoveOpen(false)
  }, [])

  const openContextMenu = useCallback(
    (x: number, y: number, itemPath: string, isFolder: boolean) => {
      setContextMenu({ visible: true, x, y, itemPath, isFolder })
    },
    [],
  )

  const handleImport = useCallback(async () => {
    const { category, currentFolderId, load } = useLibraryStore.getState()
    const result = await window.api.libraryImport(category, currentFolderId || '')
    if (result.imported === 0 && result.skipped === 0 && (result.dropped || 0) === 0) return
    await load()
    notifyImportResult(result)
  }, [])

  const handleDropImport = useCallback(async (paths: string[]) => {
    try {
      const { currentFolderId, load } = useLibraryStore.getState()
      const result = await window.api.libraryImportPaths(paths, currentFolderId || '')
      await load()
      notifyImportResult(result)
    } catch (err) {
      console.error('[DropImport] ERROR:', err)
      showToast('导入失败', 'error')
    }
  }, [])

  useEffect(() => {
    let counter = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      counter++
      setDragActive(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      counter--
      if (counter <= 0) {
        counter = 0
        setDragActive(false)
      }
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      counter = 0
      setDragActive(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      const paths = files
        .map((f) => (f as unknown as { path?: string }).path || '')
        .filter((p) => p.length > 0)
      if (paths.length > 0) {
        handleDropImport(paths)
      } else {
        showToast('当前环境无法读取拖入文件的路径，请在弹出的窗口中选择文件导入', 'info')
        handleImport()
      }
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [handleDropImport, handleImport])

  const handleDelete = async (paths?: string[]) => {
    const itemsToDelete = paths || Array.from(store.selectedPaths)
    if (itemsToDelete.length === 0) return

    const folderIds: string[] = []
    const filePaths: string[] = []
    const allFolders = new Set(store.folders.map((f) => f.id))
    itemsToDelete.forEach((p) => {
      if (allFolders.has(p)) folderIds.push(p)
      else filePaths.push(p)
    })

    const ok = await confirmDialog({
      title: `删除 ${itemsToDelete.length} 项？`,
      description:
        folderIds.length > 0
          ? '仅从媒体库移除，不会删除磁盘上的原文件。文件夹内的文件将移到未归类。'
          : '仅从媒体库移除，不会删除磁盘上的原文件。',
      confirmText: '删除',
      destructive: true,
    })
    if (!ok) return

    try {
      if (filePaths.length > 0) await window.api.libraryRemove(filePaths)
      for (const id of folderIds) {
        await window.api.folderDelete(id)
      }
      await store.load()
      store.clearSelection()
      closeContextMenu()
      showToast(`已从媒体库移除 ${itemsToDelete.length} 项`, 'success')
    } catch (err) {
      console.error('[Delete] ERROR:', err)
      showToast('删除失败', 'error')
    }
  }

  const handleContextDelete = () => {
    handleDelete([contextMenu.itemPath])
  }

  const handleRenameSubmit = async () => {
    if (!renameDialog.name.trim()) return
    if (renameDialog.isFolder) {
      await window.api.folderRename(renameDialog.itemPath, renameDialog.name.trim())
    } else {
      await window.api.libraryRename(renameDialog.itemPath, renameDialog.name.trim())
    }
    await store.load()
    setRenameDialog(EMPTY_RENAME)
    closeContextMenu()
    showToast('重命名成功', 'success')
  }

  const handleMove = async (folderId: string) => {
    const paths = contextMenu.visible ? [contextMenu.itemPath] : Array.from(store.selectedPaths)
    if (paths.length === 0) return
    await window.api.libraryMove(paths, folderId)
    await store.load()
    store.clearSelection()
    setShowMoveMenu(false)
    closeContextMenu()
  }

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return
    try {
      await window.api.folderCreate(newFolderName.trim(), store.currentFolderId || '')
      await store.load()
      setNewFolderName('')
      setShowNewFolder(false)
      showToast('文件夹已创建', 'success')
    } catch (err) {
      console.error('[CreateFolder] ERROR:', err)
      showToast('创建文件夹失败', 'error')
    }
  }

  const handleOpenFile = async (file: LibraryFile) => {
    if (file.type === 'pdf') {
      // PDF 不再交给系统阅读器，直接进入逐句 TTS 精听页
      navigate('/pdf-listen', { state: { path: file.path, name: file.name } })
      return
    }
    if (file.type === 'web') {
      // 网页文章已保存为本地文件，直接打开，无需重新联网
      navigate('/web-article', { state: { path: file.path, title: file.name } })
      return
    }
    // 记录来源页面，播放页的返回按钮回到这里而不是固定回文件库
    navigate('/player', { state: { from: '/' } })
    // 与播放页共用同一打开入口：波形与字幕缓存
    await openLocalMedia(file.path)
  }

  const handleOpenLink = async (raw?: string) => {
    const target = (raw ?? linkInput).trim()
    if (!target || resolving) return
    // 非视频链接（博客、文章等网页）进入应用内精读页
    if (!looksLikeMediaLink(target)) {
      const webURL = extractFirstURL(target)
      if (!webURL) {
        showToast('没有识别到有效的网页链接', 'error')
        return
      }
      setLinkOpen(false)
      setLinkInput('')
      try {
        const saved = await window.api.webArticleSave(webURL)
        if (!saved.ok) {
          showToast(saved.error || '保存网页失败', 'error')
          return
        }
        navigate('/web-article', {
          state: { path: saved.path, title: saved.title, url: saved.sourceUrl },
        })
      } catch {
        showToast('保存网页失败，请检查网络后重试', 'error')
      }
      return
    }
    setResolving(true)
    try {
      const res = await window.api.resolveMediaURL(target)
      if (res.needSubscribe) {
        const ok = await confirmDialog({
          title: '这是一个频道链接',
          description: '频道链接不能直接播放。是否前往播客页订阅该频道？',
          confirmText: '去订阅',
          cancelText: '取消',
        })
        if (!ok) return
        setLinkOpen(false)
        setLinkInput('')
        navigate('/podcast', { state: { feedUrl: res.feedUrl, platformUrl: target } })
        return
      }
      if (!res.ok) {
        showToast(res.error || '无法播放该链接', 'error')
        return
      }
      if (!openResolvedMedia(res, navigate, '/')) {
        showToast(res.error || '暂不支持该链接', 'error')
        return
      }
      setLinkOpen(false)
      setLinkInput('')
    } catch {
      showToast('解析链接失败，请检查网络后重试', 'error')
    } finally {
      setResolving(false)
    }
  }

  const handleSelectAll = () => {
    if (isAllSelected) {
      store.clearSelection()
    } else {
      store.selectAll(
        visibleFolders.map((f) => f.id),
        visibleFiles.map((f) => f.path),
      )
    }
  }

  return {
    showNewFolder,
    setShowNewFolder,
    newFolderName,
    setNewFolderName,
    showMoveMenu,
    setShowMoveMenu,
    contextMoveOpen,
    setContextMoveOpen,
    sortOpen,
    setSortOpen,
    contextMenu,
    linkOpen,
    setLinkOpen,
    linkInput,
    setLinkInput,
    resolving,
    renameDialog,
    setRenameDialog,
    dragActive,
    closeContextMenu,
    openContextMenu,
    handleImport,
    handleDelete,
    handleContextDelete,
    handleRenameSubmit,
    handleMove,
    handleCreateFolder,
    handleOpenFile,
    handleOpenLink,
    handleSelectAll,
  }
}
