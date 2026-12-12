import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { QRCodeSVG } from 'qrcode.react'
import { ChevronDown, ChevronUp, Loader2, Plus } from 'lucide-react'
import { recommendedFeeds } from './helpers'

type QRStatus = 'loading' | 'waiting' | 'scanned' | 'expired' | 'failed'

interface AddDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  feedURL: string
  setFeedURL: (value: string) => void
  adding: boolean
  handleAdd: (url?: string) => void
  showPlatformConvert: boolean
  setShowPlatformConvert: (value: boolean) => void
  platformURL: string
  setPlatformURL: (value: string) => void
  converting: boolean
  handleConvertPlatform: () => void
}

export function AddFeedDialog({
  open,
  onOpenChange,
  feedURL,
  setFeedURL,
  adding,
  handleAdd,
  showPlatformConvert,
  setShowPlatformConvert,
  platformURL,
  setPlatformURL,
  converting,
  handleConvertPlatform,
}: AddDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>添加播客订阅</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="feed-url">RSS 地址</Label>
            <Input
              id="feed-url"
              placeholder="https://example.com/podcast.rss"
              value={feedURL}
              onChange={(e) => setFeedURL(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAdd()
              }}
            />
            <p className="text-xs text-muted-foreground">
              支持标准 RSS 2.0 播客源；拉取失败时请检查系统代理，或在右上角「代理」中手动配置
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>推荐订阅源</Label>
            <div className="flex flex-wrap gap-2">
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
          </div>
          <div>
            <button
              type="button"
              onClick={() => setShowPlatformConvert(!showPlatformConvert)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {showPlatformConvert ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              从 YouTube / B站 频道链接生成 RSS
            </button>
            {showPlatformConvert && (
              <div className="mt-2 space-y-1.5 rounded-md border border-border p-3">
                <Label htmlFor="platform-url" className="text-xs">
                  YouTube 频道主页或 B站 UP主 空间链接
                </Label>
                <Input
                  id="platform-url"
                  placeholder="https://www.youtube.com/@MKBHD 或 https://space.bilibili.com/123456"
                  value={platformURL}
                  onChange={(e) => setPlatformURL(e.target.value)}
                  disabled={converting}
                />
                <p className="text-[11px] text-muted-foreground">
                  YouTube 自动识别频道 ID；B站 通过 RSSHub 桥接，若转换失败请在播客页代理设置旁配置
                  RSSHub 实例
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!platformURL.trim() || converting}
                  onClick={handleConvertPlatform}
                >
                  {converting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  转换为 RSS
                </Button>
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={adding || !feedURL.trim()} onClick={() => handleAdd()}>
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            订阅
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface ProxyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  proxy: string
  setProxy: (value: string) => void
  biliCookie: string
  setBiliCookie: (value: string) => void
  qrOpen: boolean
  qrURL: string
  qrStatus: QRStatus
  qrStatusText: string
  startQR: () => void
  savingProxy: boolean
  handleSaveProxy: () => void
}

export function ProxyDialog({
  open,
  onOpenChange,
  proxy,
  setProxy,
  biliCookie,
  setBiliCookie,
  qrOpen,
  qrURL,
  qrStatus,
  qrStatusText,
  startQR,
  savingProxy,
  handleSaveProxy,
}: ProxyDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>网络与 Cookie</DialogTitle>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="feed-proxy">代理地址</Label>
          <Input
            id="feed-proxy"
            placeholder="http://127.0.0.1:7890"
            value={proxy}
            onChange={(e) => setProxy(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            仅用于拉取订阅源和下载节目音频；留空时自动使用系统代理（如 Clash），也可填写地址手动覆盖
          </p>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label>B站 登录态</Label>
            <Button
              variant="outline"
              size="sm"
              disabled={qrOpen && qrStatus === 'loading'}
              onClick={startQR}
            >
              {qrOpen && qrStatus === 'loading' ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : null}
              {qrOpen ? '刷新二维码' : '扫码登录'}
            </Button>
          </div>
          {qrOpen ? (
            <div className="flex flex-col items-center gap-2 rounded-md border p-3">
              {qrURL ? (
                <QRCodeSVG value={qrURL} size={160} />
              ) : (
                <div className="flex h-40 w-40 items-center justify-center text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              )}
              <p
                className={`text-xs ${
                  qrStatus === 'expired' || qrStatus === 'failed'
                    ? 'text-destructive'
                    : 'text-muted-foreground'
                }`}
              >
                {qrStatusText}
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              扫码登录后可稳定拉取 B站 订阅源列表，登录态仅保存在本机。
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bili-cookie">B站 Cookie（可选）</Label>
          <Input
            id="bili-cookie"
            placeholder="SESSDATA=xxx; bili_jct=xxx"
            value={biliCookie}
            onChange={(e) => setBiliCookie(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            扫码成功后会自动填入。也可以手动在浏览器登录 B站 后按 F12 → Application → Cookies，复制
            SESSDATA（建议连同 bili_jct、buvid3）粘贴到这里。
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={savingProxy} onClick={handleSaveProxy}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
