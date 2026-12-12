import { useEffect, useState, useMemo } from 'react'
import { useLibraryStore, type LibraryFile, type Folder } from '@/stores/libraryStore'

/**
 * 文件库的视图数据：初始加载、搜索防抖、媒体端口、播放进度，
 * 以及列表/面包屑/文件夹计数等派生结果。仅负责"读到什么、怎么展示"，不含写操作。
 */
export function useLibraryView(store: ReturnType<typeof useLibraryStore.getState>) {
  useEffect(() => {
    store.load()
  }, [])

  // store 是搜索词的唯一状态源，输入框直接读写 store；仅列表过滤使用 120ms 防抖副本，避免逐键触发全量计算
  const [debouncedSearch, setDebouncedSearch] = useState(store.searchQuery)
  useEffect(() => {
    if (debouncedSearch === store.searchQuery) return
    const timer = setTimeout(() => setDebouncedSearch(store.searchQuery), 120)
    return () => clearTimeout(timer)
  }, [store.searchQuery, debouncedSearch])

  // 视频封面通过本地媒体服务按需截帧，首次加载后由磁盘缓存与 HTTP 缓存复用
  const [mediaPort, setMediaPort] = useState(0)
  useEffect(() => {
    window.api
      .getMediaPort()
      .then(setMediaPort)
      .catch(() => {})
  }, [])

  // 播放进度以播放历史为唯一来源，mediaKey 对本地文件即绝对路径
  const [progressByPath, setProgressByPath] = useState<Record<string, number>>({})
  useEffect(() => {
    window.api
      .historyList('', 500, 0)
      .then((list) => {
        const map: Record<string, number> = {}
        for (const e of list) {
          if (e.position > 0) map[e.mediaKey] = e.position
        }
        setProgressByPath(map)
      })
      .catch(() => {})
  }, [store.files])

  const currentFolder = useMemo(
    () =>
      store.currentFolderId
        ? (store.folders.find((f) => f.id === store.currentFolderId) ?? null)
        : null,
    [store.folders, store.currentFolderId],
  )

  const searchQuery = debouncedSearch.trim().toLowerCase()

  const visibleFolders = useMemo(() => {
    const matchQuery = (name: string) =>
      searchQuery === '' || name.toLowerCase().includes(searchQuery)
    return store.folders.filter((f) => {
      if (!matchQuery(f.name)) return false
      if (currentFolder) return f.parentId === currentFolder.id
      if (store.category === 'folder') return !f.parentId
      if (store.category === 'all') return !f.parentId
      return false
    })
  }, [store.folders, store.category, currentFolder, searchQuery])

  const visibleFiles = useMemo(() => {
    const matchQuery = (name: string) =>
      searchQuery === '' || name.toLowerCase().includes(searchQuery)
    const sortFn = (a: LibraryFile, b: LibraryFile) => {
      if (store.sortBy === 'name') return a.name.localeCompare(b.name)
      if (store.sortBy === 'type')
        return a.type.localeCompare(b.type) || a.name.localeCompare(b.name)
      return b.addedAt.localeCompare(a.addedAt)
    }
    return store.files
      .filter((f) => {
        if (!matchQuery(f.name)) return false
        if (currentFolder && f.folderId !== currentFolder.id) return false
        if (!currentFolder && f.folderId) return false
        if (store.category === 'folder') return false
        if (store.category === 'all') return true
        return f.type === store.category
      })
      .sort(sortFn)
  }, [store.files, store.category, store.sortBy, currentFolder, searchQuery])

  // 一次性预计算每个文件夹（含子文件夹）的文件数，避免渲染时逐个递归遍历
  const folderFileCounts = useMemo(() => {
    const directCounts = new Map<string, number>()
    for (const f of store.files) {
      if (!f.folderId) continue
      directCounts.set(f.folderId, (directCounts.get(f.folderId) ?? 0) + 1)
    }
    const childrenByParent = new Map<string, string[]>()
    for (const folder of store.folders) {
      if (!folder.parentId) continue
      const siblings = childrenByParent.get(folder.parentId)
      if (siblings) siblings.push(folder.id)
      else childrenByParent.set(folder.parentId, [folder.id])
    }
    const counts = new Map<string, number>()
    const countFolder = (folderId: string): number => {
      const cached = counts.get(folderId)
      if (cached !== undefined) return cached
      let total = directCounts.get(folderId) ?? 0
      for (const childId of childrenByParent.get(folderId) ?? []) total += countFolder(childId)
      counts.set(folderId, total)
      return total
    }
    for (const folder of store.folders) countFolder(folder.id)
    return counts
  }, [store.files, store.folders])

  const breadcrumbPath = useMemo(() => {
    const parts: Folder[] = []
    const byId = new Map(store.folders.map((f) => [f.id, f]))
    let cur = store.currentFolderId ? byId.get(store.currentFolderId) : undefined
    while (cur) {
      parts.unshift(cur)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    return parts
  }, [store.folders, store.currentFolderId])

  const totalVisible = visibleFolders.length + visibleFiles.length
  const isAllSelected =
    totalVisible > 0 &&
    visibleFolders.every((f) => store.selectedPaths.has(f.id)) &&
    visibleFiles.every((f) => store.selectedPaths.has(f.path))

  return {
    debouncedSearch,
    mediaPort,
    progressByPath,
    currentFolder,
    visibleFolders,
    visibleFiles,
    folderFileCounts,
    breadcrumbPath,
    totalVisible,
    isAllSelected,
  }
}
