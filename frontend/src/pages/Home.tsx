import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type Folder } from '@/stores/libraryStore'
import { useWordStore } from '@/stores/wordStore'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { LoadingState, ErrorState } from '@/components/AsyncState'
import { GridFolderCard, GridFileCard, ListFolderRow, ListFileRow } from './home/LibraryCards'
import { useLibraryView } from './home/useLibraryView'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { looksLikeMediaLink } from '@/utils/mediaLink'
import { useLibraryActions } from './home/useLibraryActions'
import {
  FileUp,
  Pencil,
  FolderPlus,
  LayoutGrid,
  List,
  ArrowUpDown,
  Trash2,
  Film,
  Music,
  FileText,
  Folder as FolderIcon,
  Globe,
  CheckSquare,
  Square,
  ArrowLeft,
  ChevronRight,
  Home,
  FolderOutput,
  Search,
  X,
  UploadCloud,
  Link2,
} from 'lucide-react'

const CATEGORIES = [
  { key: 'all' as const, label: '全部' },
  { key: 'folder' as const, label: '文件夹', icon: FolderIcon },
  { key: 'video' as const, label: '视频', icon: Film },
  { key: 'audio' as const, label: '音频', icon: Music },
  { key: 'pdf' as const, label: 'PDF', icon: FileText },
  { key: 'web' as const, label: '网页', icon: Globe },
]

export default function HomePage() {
  const store = useLibraryStore()
  const reviewCount = useWordStore((s) => s.reviewTotal)
  const navigate = useNavigate()

  const {
    debouncedSearch,
    mediaPort,
    progressByPath,
    currentFolder,
    visibleFolders,
    visibleFiles,
    folderFileCounts,
    breadcrumbPath,
    isAllSelected,
  } = useLibraryView(store)

  const {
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
  } = useLibraryActions(store, navigate, visibleFolders, visibleFiles, isAllSelected)

  const handleEnterFolder = (folder: Folder) => {
    store.setCurrentFolder(folder.id)
  }

  const sortOptions: { key: typeof store.sortBy; label: string }[] = [
    { key: 'addedAt', label: '添加时间 (新→旧)' },
    { key: 'name', label: '名称 (A-Z)' },
    { key: 'type', label: '类型' },
  ]

  const searchQuery = debouncedSearch.trim().toLowerCase()

  const handleExitFolder = () => {
    store.setCurrentFolder(currentFolder?.parentId || null)
  }

  return (
    <div className="space-y-4">
      {reviewCount > 0 && (
        <Card className="flex items-center justify-between gap-3 border-primary/30 bg-primary/5 p-4">
          <div>
            <p className="text-sm font-medium">今日待复习 {reviewCount} 个单词</p>
            <p className="text-xs text-muted-foreground">按 SRS 计划，趁热打铁</p>
          </div>
          <Button size="sm" onClick={() => navigate('/card')}>
            开始复习
          </Button>
        </Card>
      )}

      {/* Toolbar */}
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="sm" onClick={handleImport}>
          <FileUp className="h-4 w-4 mr-1" /> 导入
        </Button>
        <Button size="sm" variant="outline" onClick={() => setLinkOpen(true)}>
          <Link2 className="h-4 w-4 mr-1" /> 打开链接
        </Button>
        <Button
          size="sm"
          variant={store.editing ? 'default' : 'outline'}
          onClick={store.toggleEditing}
        >
          <Pencil className="h-4 w-4 mr-1" /> 编辑
        </Button>
        {store.category === 'folder' && (
          <Button size="sm" variant="outline" onClick={() => setShowNewFolder(true)}>
            <FolderPlus className="h-4 w-4 mr-1" /> 新建文件夹
          </Button>
        )}

        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
          <Input
            value={store.searchQuery}
            onChange={(e) => store.setSearchQuery(e.target.value)}
            placeholder="搜索文件名"
            className="h-8 w-32 sm:w-48 md:w-56 pl-7 pr-6 text-xs"
          />
          {store.searchQuery && (
            <button
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => store.setSearchQuery('')}
              aria-label="清除搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-1 border rounded p-0.5">
          <Button
            size="sm"
            variant={store.viewMode === 'grid' ? 'secondary' : 'ghost'}
            onClick={() => store.setViewMode('grid')}
          >
            <LayoutGrid className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant={store.viewMode === 'list' ? 'secondary' : 'ghost'}
            onClick={() => store.setViewMode('list')}
          >
            <List className="h-4 w-4" />
          </Button>
        </div>

        <div className="relative">
          <Button size="sm" variant="outline" onClick={() => setSortOpen(!sortOpen)}>
            <ArrowUpDown className="h-4 w-4 mr-1" />{' '}
            {sortOptions.find((o) => o.key === store.sortBy)?.label}
          </Button>
          {sortOpen && <div className="fixed inset-0 z-40" onClick={() => setSortOpen(false)} />}
          {sortOpen && (
            <div
              className="absolute right-0 top-full mt-1 bg-popover border rounded shadow-lg py-1 z-50 min-w-[160px]"
              onClick={() => setSortOpen(false)}
            >
              {sortOptions.map((o) => (
                <button
                  key={o.key}
                  className={`w-full px-3 py-1.5 text-xs hover:bg-accent text-left ${store.sortBy === o.key ? 'font-medium' : ''}`}
                  onClick={() => {
                    store.setSortBy(o.key)
                    setSortOpen(false)
                  }}
                >
                  {o.label} {store.sortBy === o.key ? '✓' : ''}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex items-center gap-1 border-b pb-2 flex-wrap gap-y-1">
        {currentFolder && (
          <Button variant="ghost" size="sm" className="mr-2" onClick={handleExitFolder}>
            <ArrowLeft className="h-4 w-4 mr-1" /> 返回
          </Button>
        )}
        {CATEGORIES.map((cat) => {
          const Icon = cat.icon
          return (
            <Button
              key={cat.key}
              size="sm"
              variant={store.category === cat.key ? 'secondary' : 'ghost'}
              onClick={() => {
                store.setCategory(cat.key)
                handleExitFolder()
              }}
            >
              {Icon && <Icon className="h-3.5 w-3.5 mr-1" />}
              {cat.label}
            </Button>
          )
        })}
      </div>

      {/* Breadcrumb for folder */}
      {currentFolder && (
        <div className="flex items-center gap-1 text-sm text-muted-foreground">
          <button onClick={() => store.setCurrentFolder(null)} className="hover:text-foreground">
            <Home className="h-3.5 w-3.5 inline" />
          </button>
          {breadcrumbPath.map((f, i) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight className="h-3.5 w-3.5" />
              {i < breadcrumbPath.length - 1 ? (
                <button
                  onClick={() => store.setCurrentFolder(f.id)}
                  className="hover:text-foreground"
                >
                  {f.name}
                </button>
              ) : (
                <span className="font-medium text-foreground">{f.name}</span>
              )}
            </span>
          ))}
        </div>
      )}

      {/* Edit mode controls */}
      {store.editing && (
        <div className="flex items-center gap-2 flex-wrap p-2 bg-muted/50 rounded relative">
          {showMoveMenu && (
            <div className="fixed inset-0 z-40" onClick={() => setShowMoveMenu(false)} />
          )}
          <Button size="sm" variant="ghost" onClick={handleSelectAll}>
            {isAllSelected ? (
              <CheckSquare className="h-4 w-4 mr-1" />
            ) : (
              <Square className="h-4 w-4 mr-1" />
            )}
            {isAllSelected ? '取消全选' : '全选'}
          </Button>
          <span className="text-xs text-muted-foreground">已选 {store.selectedPaths.size} 项</span>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowMoveMenu(!showMoveMenu)}
            disabled={store.selectedPaths.size === 0}
          >
            移动到
          </Button>
          {showMoveMenu && (
            <div className="absolute right-[72px] top-full mt-1 bg-popover border rounded shadow-lg py-1 z-50 min-w-[140px]">
              <button
                className="w-full px-3 py-1.5 text-xs hover:bg-accent text-left"
                onClick={() => handleMove('')}
              >
                未归类
              </button>
              {store.folders.map((f) => (
                <button
                  key={f.id}
                  className="w-full px-3 py-1.5 text-xs hover:bg-accent text-left"
                  onClick={() => handleMove(f.id)}
                >
                  {f.name}
                </button>
              ))}
            </div>
          )}
          <Button
            size="sm"
            variant="destructive"
            onClick={() => handleDelete()}
            disabled={store.selectedPaths.size === 0}
          >
            <Trash2 className="h-4 w-4 mr-1" /> 删除
          </Button>
        </div>
      )}

      {/* 打开链接 */}
      <Dialog
        open={linkOpen}
        onOpenChange={(open) => {
          setLinkOpen(open)
          if (!open) setLinkInput('')
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">打开链接</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Input
              autoFocus
              value={linkInput}
              placeholder="粘贴视频链接或博客文章地址"
              onChange={(e) => setLinkInput(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text')
                if (!looksLikeMediaLink(text)) return
                e.preventDefault()
                setLinkInput(text.trim())
                handleOpenLink(text)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleOpenLink()
              }}
            />
            <p className="text-xs text-muted-foreground">
              YouTube / B站
              视频在应用内播放，频道链接引导订阅；博客文章会保存到文件库，可随时打开精读（朗读、查词）
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setLinkOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!linkInput.trim() || resolving}
              onClick={() => handleOpenLink()}
            >
              {resolving ? '解析中…' : '打开'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New folder dialog */}
      <Dialog open={showNewFolder} onOpenChange={setShowNewFolder}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-sm">新建文件夹</DialogTitle>
          </DialogHeader>
          <Input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="输入文件夹名称"
            autoFocus
            onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setShowNewFolder(false)}>
              取消
            </Button>
            <Button size="sm" onClick={handleCreateFolder}>
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename dialog */}
      <Dialog
        open={renameDialog.visible}
        onOpenChange={(open) => setRenameDialog((p) => ({ ...p, visible: open }))}
      >
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-sm">重命名</DialogTitle>
          </DialogHeader>
          <Input
            value={renameDialog.name}
            onChange={(e) => setRenameDialog((p) => ({ ...p, name: e.target.value }))}
            placeholder="输入新名称"
            autoFocus
            onKeyDown={(e) => e.key === 'Enter' && handleRenameSubmit()}
          />
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRenameDialog((p) => ({ ...p, visible: false }))}
            >
              取消
            </Button>
            <Button size="sm" onClick={handleRenameSubmit}>
              确定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {store.loading && <LoadingState text="正在加载文件库…" />}
      {store.error && <ErrorState message={store.error} onRetry={store.load} />}

      {/* Grid View */}
      {!store.loading && !store.error && store.viewMode === 'grid' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
          {visibleFolders.map((folder) => (
            <GridFolderCard
              key={folder.id}
              folder={folder}
              fileCount={folderFileCounts.get(folder.id) ?? 0}
              editing={store.editing}
              selected={store.selectedPaths.has(folder.id)}
              onToggle={() => store.toggleSelect(folder.id)}
              onClick={() =>
                store.editing ? store.toggleSelect(folder.id) : handleEnterFolder(folder)
              }
              onContextMenu={(x, y) => openContextMenu(x, y, folder.id, true)}
            />
          ))}
          {visibleFiles.map((file) => (
            <GridFileCard
              key={file.path}
              file={file}
              lastPosition={progressByPath[file.path] ?? file.lastPosition ?? 0}
              thumbUrl={
                file.type === 'video' && mediaPort > 0
                  ? `http://127.0.0.1:${mediaPort}/thumb?path=${encodeURIComponent(file.path)}`
                  : ''
              }
              editing={store.editing}
              selected={store.selectedPaths.has(file.path)}
              onToggle={() => store.toggleSelect(file.path)}
              onClick={() => (store.editing ? store.toggleSelect(file.path) : handleOpenFile(file))}
              onContextMenu={(x, y) => openContextMenu(x, y, file.path, false)}
            />
          ))}
        </div>
      )}

      {/* List View */}
      {!store.loading && !store.error && store.viewMode === 'list' && (
        <div className="border rounded-lg overflow-hidden">
          <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-muted/50 text-xs font-medium text-muted-foreground border-b">
            <div className="col-span-6 sm:col-span-5">名称</div>
            <div className="hidden sm:block sm:col-span-3">类型</div>
            <div className="col-span-6 sm:col-span-4 text-right sm:text-left">添加时间</div>
          </div>
          <div className="divide-y">
            {visibleFolders.map((folder) => (
              <ListFolderRow
                key={folder.id}
                folder={folder}
                editing={store.editing}
                selected={store.selectedPaths.has(folder.id)}
                onClick={() =>
                  store.editing ? store.toggleSelect(folder.id) : handleEnterFolder(folder)
                }
                onContextMenu={(x, y) => openContextMenu(x, y, folder.id, true)}
              />
            ))}
            {visibleFiles.map((file) => (
              <ListFileRow
                key={file.path}
                file={file}
                lastPosition={progressByPath[file.path] ?? file.lastPosition ?? 0}
                editing={store.editing}
                selected={store.selectedPaths.has(file.path)}
                onClick={() =>
                  store.editing ? store.toggleSelect(file.path) : handleOpenFile(file)
                }
                onContextMenu={(x, y) => openContextMenu(x, y, file.path, false)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Empty state */}
      {!store.loading &&
        !store.error &&
        visibleFolders.length === 0 &&
        visibleFiles.length === 0 &&
        searchQuery !== '' && (
          <div className="text-center py-20 text-muted-foreground">
            <p className="text-lg mb-2">未找到匹配「{debouncedSearch.trim()}」的文件</p>
            <p className="text-sm">试试其他关键词，或清除搜索</p>
          </div>
        )}
      {!store.loading &&
        !store.error &&
        visibleFolders.length === 0 &&
        visibleFiles.length === 0 &&
        searchQuery === '' && (
          <div className="text-center py-20 text-muted-foreground">
            <p className="text-lg mb-2">{currentFolder ? '此文件夹为空' : '暂无文件'}</p>
            <p className="text-sm mb-4">
              {currentFolder
                ? '点击导入添加文件到此文件夹，或直接拖拽文件到窗口'
                : '点击「导入」添加音视频或 PDF 文件，或直接拖拽文件到窗口'}
            </p>
            <Button size="sm" onClick={handleImport}>
              <FileUp className="h-4 w-4 mr-1" /> 导入文件
            </Button>
          </div>
        )}

      {/* Drag & drop overlay */}
      {dragActive && (
        <div className="fixed inset-0 z-[70] pointer-events-none flex items-center justify-center bg-primary/10">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-background/90 px-10 py-8 shadow-xl">
            <UploadCloud className="h-12 w-12 text-primary" />
            <p className="text-base font-medium">松开鼠标导入文件</p>
            <p className="text-xs text-muted-foreground">
              支持视频 / 音频 / PDF
              {currentFolder ? `，导入到「${currentFolder.name}」` : '，导入到当前位置'}
            </p>
          </div>
        </div>
      )}

      {/* Context Menu */}
      {contextMenu.visible && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={closeContextMenu} />
          <div
            className="fixed z-[61] bg-popover border rounded-lg shadow-lg py-1 min-w-[140px]"
            style={{
              left: Math.min(contextMenu.x, window.innerWidth - 150),
              top: Math.min(contextMenu.y, window.innerHeight - 120),
            }}
          >
            <button
              className="w-full px-3 py-2 text-xs hover:bg-accent text-left flex items-center gap-2"
              onClick={(e) => {
                e.stopPropagation()
                setContextMoveOpen(!contextMoveOpen)
              }}
            >
              <FolderOutput className="h-3.5 w-3.5" /> 移动到
            </button>
            {contextMoveOpen && (
              <div className="border-t py-1">
                <button
                  className="w-full px-3 py-1.5 text-xs hover:bg-accent text-left"
                  onClick={() => handleMove('')}
                >
                  未归类
                </button>
                {store.folders
                  .filter((f) => f.id !== contextMenu.itemPath)
                  .map((f) => (
                    <button
                      key={f.id}
                      className="w-full px-3 py-1.5 text-xs hover:bg-accent text-left"
                      onClick={() => handleMove(f.id)}
                    >
                      {f.name}
                    </button>
                  ))}
              </div>
            )}
            <button
              className="w-full px-3 py-2 text-xs hover:bg-accent text-left flex items-center gap-2"
              onClick={() => {
                const itemName = contextMenu.isFolder
                  ? store.folders.find((f) => f.id === contextMenu.itemPath)?.name || ''
                  : store.files.find((f) => f.path === contextMenu.itemPath)?.name || ''
                closeContextMenu()
                setRenameDialog({
                  visible: true,
                  name: itemName,
                  itemPath: contextMenu.itemPath,
                  isFolder: contextMenu.isFolder,
                })
              }}
            >
              <Pencil className="h-3.5 w-3.5" /> 重命名
            </button>
            <button
              className="w-full px-3 py-2 text-xs hover:bg-accent text-left flex items-center gap-2 text-destructive"
              onClick={handleContextDelete}
            >
              <Trash2 className="h-3.5 w-3.5" /> 删除
            </button>
          </div>
        </>
      )}
    </div>
  )
}
