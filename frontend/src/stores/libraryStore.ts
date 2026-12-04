import { create } from 'zustand'
import type { LibraryFile, Folder } from '@/types/api'

// 媒体库结构由 Wails bindings 生成，这里仅做转出，避免与后端重复维护
export type { LibraryFile, Folder }

export type Category = 'all' | 'folder' | 'video' | 'audio' | 'pdf' | 'web'
export type ViewMode = 'grid' | 'list'
export type SortBy = 'name' | 'addedAt' | 'type'

interface LibraryState {
  files: LibraryFile[]
  folders: Folder[]
  loading: boolean
  error: string | null
  category: Category
  viewMode: ViewMode
  sortBy: SortBy
  editing: boolean
  selectedPaths: Set<string>
  currentFolderId: string | null
  searchQuery: string

  load: () => Promise<void>
  setCategory: (c: Category) => void
  setViewMode: (v: ViewMode) => void
  setSortBy: (s: SortBy) => void
  toggleEditing: () => void
  toggleSelect: (path: string) => void
  selectAll: (visibleFolderIds: string[], visibleFilePaths: string[]) => void
  clearSelection: () => void
  setCurrentFolder: (id: string | null) => void
  setSearchQuery: (q: string) => void
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  files: [],
  folders: [],
  loading: false,
  error: null,
  category: 'all',
  viewMode: 'grid',
  sortBy: 'addedAt',
  editing: false,
  selectedPaths: new Set(),
  currentFolderId: null,
  searchQuery: '',

  load: async () => {
    set({ loading: true, error: null })
    try {
      const data = await window.api.libraryList()
      set({ files: data.files ?? [], folders: data.folders ?? [] })
    } catch {
      set({ error: '文件库加载失败' })
    } finally {
      set({ loading: false })
    }
  },

  setCategory: (category) => set({ category, editing: false, selectedPaths: new Set() }),

  setViewMode: (viewMode) => set({ viewMode }),

  setSortBy: (sortBy) => set({ sortBy }),

  toggleEditing: () => {
    const { editing } = get()
    set({ editing: !editing, selectedPaths: new Set() })
  },

  toggleSelect: (path) => {
    const next = new Set(get().selectedPaths)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    set({ selectedPaths: next })
  },

  selectAll: (visibleFolderIds: string[], visibleFilePaths: string[]) => {
    const all = new Set<string>()
    visibleFolderIds.forEach((id) => all.add(id))
    visibleFilePaths.forEach((path) => all.add(path))
    set({ selectedPaths: all })
  },

  clearSelection: () => set({ selectedPaths: new Set() }),

  setCurrentFolder: (id) => set({ currentFolderId: id, editing: false, selectedPaths: new Set() }),

  setSearchQuery: (searchQuery) => set({ searchQuery }),
}))
