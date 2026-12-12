import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { usePlayerStore } from '@/stores/playerStore'
import { Rss, Plus, RefreshCw, Trash2, Settings2, ExternalLink, Loader2 } from 'lucide-react'
import { recommendedFeeds } from './podcast/helpers'
import { EpisodeCard } from './podcast/EpisodeCard'
import { AddFeedDialog, ProxyDialog } from './podcast/PodcastDialogs'
import { usePodcastFeeds } from './podcast/usePodcastFeeds'
import { usePodcastPlayback } from './podcast/usePodcastPlayback'

export default function PodcastPage() {
  const navigate = useNavigate()
  const player = usePlayerStore()
  const {
    feeds,
    episodes,
    selectedFeedId,
    selectedFeed,
    loadingFeeds,
    loadingEpisodes,
    hasMoreEpisodes,
    loadingMoreEpisodes,
    refreshing,
    downloadProgress,
    selectFeed,
    loadMoreEpisodes,
    showAdd,
    setShowAdd,
    feedURL,
    setFeedURL,
    adding,
    handleAdd,
    showProxy,
    setShowProxy,
    proxy,
    setProxy,
    biliCookie,
    setBiliCookie,
    savingProxy,
    openProxyDialog,
    handleSaveProxy,
    resetQR,
    qrOpen,
    qrURL,
    qrStatus,
    qrStatusText,
    startQR,
    showPlatformConvert,
    setShowPlatformConvert,
    platformURL,
    setPlatformURL,
    converting,
    handleConvertPlatform,
    handleRemove,
    handleRefresh,
  } = usePodcastFeeds()
  const { biliLoadingId, handleEpisodeClick } = usePodcastPlayback(player, navigate)

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex items-center gap-2 flex-wrap">
        <Rss className="h-6 w-6 text-muted-foreground" />
        <h1 className="text-2xl font-bold">播客订阅</h1>
        <span className="text-xs text-muted-foreground">
          {feeds.length > 0 ? `${feeds.length} 个订阅源` : '订阅 RSS 后自动获取节目'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={openProxyDialog}
            title="配置拉取订阅源使用的网络代理"
          >
            <Settings2 className="h-4 w-4" />
            代理
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={refreshing !== null || feeds.length === 0}
            onClick={() => handleRefresh(0)}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing === 0 ? 'animate-spin' : ''}`} />
            全部刷新
          </Button>
          <Button size="sm" onClick={() => setShowAdd(true)}>
            <Plus className="h-4 w-4" />
            添加订阅
          </Button>
        </div>
      </div>

      {loadingFeeds && feeds.length === 0 ? (
        <div className="text-center text-muted-foreground py-12">加载中...</div>
      ) : feeds.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center space-y-4">
            <Rss className="h-8 w-8 mx-auto text-muted-foreground" />
            <div className="space-y-1">
              <p className="font-medium">还没有订阅任何播客</p>
              <p className="text-sm text-muted-foreground">
                粘贴一个 RSS 地址，或从下面推荐源开始；下载音频后可直接进入播放器精听
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {recommendedFeeds.map((f) => (
                <Button
                  key={f.url}
                  variant="outline"
                  size="sm"
                  disabled={adding}
                  onClick={() => handleAdd(f.url)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {f.name}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
          {/* 窄窗口下订阅源横向滚动，宽窗口下左侧竖排 */}
          <div className="flex shrink-0 gap-2 overflow-x-auto pb-1 lg:hidden">
            {feeds.map((f) => (
              <button
                key={f.id}
                onClick={() => selectFeed(f.id)}
                className={`shrink-0 max-w-[180px] rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                  selectedFeedId === f.id
                    ? 'border-primary bg-primary/5'
                    : 'border-border hover:bg-muted/50'
                }`}
              >
                <span className="block truncate font-medium">{f.title || '未命名订阅'}</span>
                <span className="text-xs text-muted-foreground">{f.episodeCount} 期</span>
              </button>
            ))}
          </div>

          <Card className="hidden py-2 lg:flex lg:w-[260px] lg:shrink-0 lg:flex-col">
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-2">
              {feeds.map((f) => (
                <div
                  key={f.id}
                  className={`group flex items-center gap-2 rounded-lg px-2 py-2 cursor-pointer transition-colors ${
                    selectedFeedId === f.id ? 'bg-muted' : 'hover:bg-muted/60'
                  }`}
                  onClick={() => selectFeed(f.id)}
                >
                  {f.image ? (
                    <img
                      src={f.image}
                      alt=""
                      className="h-9 w-9 rounded object-cover shrink-0"
                      onError={(e) => {
                        ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                      }}
                    />
                  ) : (
                    <div className="h-9 w-9 rounded bg-muted flex items-center justify-center shrink-0">
                      <Rss className="h-4 w-4 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{f.title || '未命名订阅'}</p>
                    <p className="text-xs text-muted-foreground">
                      {f.episodeCount} 期
                      {f.lastError ? <span className="text-destructive"> · 更新失败</span> : null}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 shrink-0"
                    title="取消订阅"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleRemove(f.id, f.title)
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </Card>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
            {selectedFeed && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="min-w-0">
                  <h3 className="font-semibold truncate">{selectedFeed.title || '未命名订阅'}</h3>
                  {selectedFeed.description && (
                    <p className="text-xs text-muted-foreground line-clamp-1">
                      {selectedFeed.description}
                    </p>
                  )}
                </div>
                <div className="ml-auto flex items-center gap-2 shrink-0">
                  {selectedFeed.siteUrl && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => window.api.openExternal(selectedFeed.siteUrl)}
                    >
                      <ExternalLink className="h-4 w-4" />
                      主页
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={refreshing !== null}
                    onClick={() => handleRefresh(selectedFeed.id)}
                  >
                    <RefreshCw
                      className={`h-4 w-4 ${refreshing === selectedFeed.id ? 'animate-spin' : ''}`}
                    />
                    刷新
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="lg:hidden"
                    onClick={() => handleRemove(selectedFeed.id, selectedFeed.title)}
                  >
                    <Trash2 className="h-4 w-4" />
                    取消订阅
                  </Button>
                </div>
              </div>
            )}

            {selectedFeed?.lastError && (
              <p className="text-xs text-destructive break-all">{selectedFeed.lastError}</p>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
              {loadingEpisodes ? (
                <div className="text-center text-muted-foreground py-12">加载节目列表...</div>
              ) : episodes.length === 0 ? (
                <Card>
                  <CardContent className="p-8 text-center text-sm text-muted-foreground">
                    该订阅源暂无可播放的节目，点「刷新」重新拉取
                  </CardContent>
                </Card>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {episodes.map((ep) => (
                      <EpisodeCard
                        key={ep.id}
                        ep={ep}
                        pct={downloadProgress[ep.id]}
                        fallbackImage={selectedFeed?.image || ''}
                        biliLoading={biliLoadingId === ep.id}
                        onClick={() => handleEpisodeClick(ep)}
                      />
                    ))}
                  </div>
                  {hasMoreEpisodes ? (
                    <div className="flex flex-col items-center gap-2 py-5">
                      <Button
                        variant="outline"
                        onClick={() => void loadMoreEpisodes()}
                        disabled={loadingMoreEpisodes}
                      >
                        {loadingMoreEpisodes && <Loader2 className="h-4 w-4 animate-spin" />}
                        {loadingMoreEpisodes ? '加载中…' : '加载更多'}
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        已显示 {episodes.length} 期 · 还有更多
                      </span>
                    </div>
                  ) : (
                    <p className="text-center text-xs text-muted-foreground py-5">
                      已显示全部 {episodes.length} 期
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <AddFeedDialog
        open={showAdd}
        onOpenChange={(open) => {
          setShowAdd(open)
          if (!open) setFeedURL('')
        }}
        feedURL={feedURL}
        setFeedURL={setFeedURL}
        adding={adding}
        handleAdd={handleAdd}
        showPlatformConvert={showPlatformConvert}
        setShowPlatformConvert={setShowPlatformConvert}
        platformURL={platformURL}
        setPlatformURL={setPlatformURL}
        converting={converting}
        handleConvertPlatform={handleConvertPlatform}
      />

      <ProxyDialog
        open={showProxy}
        onOpenChange={(open) => {
          setShowProxy(open)
          if (!open) resetQR()
        }}
        proxy={proxy}
        setProxy={setProxy}
        biliCookie={biliCookie}
        setBiliCookie={setBiliCookie}
        qrOpen={qrOpen}
        qrURL={qrURL}
        qrStatus={qrStatus}
        qrStatusText={qrStatusText}
        startQR={startQR}
        savingProxy={savingProxy}
        handleSaveProxy={handleSaveProxy}
      />
    </div>
  )
}
