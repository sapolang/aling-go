import { useCallback, useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { AlertTriangle, Loader2, RefreshCw, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { showToast } from '@/components/feedback'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { SettingsGroup, SettingsRow } from './primitives'

type LANStatus = {
  enabled: boolean
  port: number
  localAddress: string
  accessCodeSet: boolean
  running: boolean
}

type ActionResult = { ok: boolean; error?: string }

/** 运行状态指示：运行中为绿色实心点 + 柔和光环，停止为灰点 */
function StatusDot({ running }: { running: boolean }) {
  return (
    <span className="relative flex h-2 w-2 shrink-0">
      {running && (
        <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-500/25 ring-4 ring-emerald-500/20" />
      )}
      <span
        className={cn(
          'relative inline-flex h-2 w-2 rounded-full',
          running ? 'bg-emerald-500' : 'bg-muted-foreground/50',
        )}
      />
    </span>
  )
}

export default function SettingsLAN() {
  const [status, setStatus] = useState<LANStatus | null>(null)
  const [code, setCode] = useState('')
  const [codeInput, setCodeInput] = useState('')
  const [portInput, setPortInput] = useState('8787')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const [next, currentCode] = await Promise.all([
        window.api.lanStatus(),
        window.api.lanGetAccessCode(),
      ])
      setStatus(next)
      setCode(currentCode)
      setCodeInput(currentCode)
      setPortInput(String(next.port || 8787))
    } catch (err) {
      showToast(`读取状态失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const [next, currentCode] = await Promise.all([
          window.api.lanStatus(),
          window.api.lanGetAccessCode(),
        ])
        if (cancelled) return
        setStatus(next)
        setCode(currentCode)
        setCodeInput(currentCode)
        setPortInput(String(next.port || 8787))
      } catch (err) {
        if (!cancelled)
          showToast(`读取状态失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const run = async (action: () => Promise<ActionResult>, successMsg: string) => {
    setBusy(true)
    try {
      const result = await action()
      if (result.ok) {
        showToast(successMsg)
      } else {
        showToast(result.error ?? '操作失败', 'error')
      }
      await refresh()
    } catch (err) {
      showToast(`操作失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const accessURL = status?.localAddress || ''
  const running = status?.running ?? false

  return (
    <>
      {/* 安全提示：用项目已有的 destructive 语义色，克制地表达风险，不引入新色板 */}
      <div className="mb-9 flex gap-3 rounded-xl border border-destructive/15 bg-destructive/[0.04] px-4 py-3">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
          strokeWidth={1.75}
          aria-hidden
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          服务以明文 HTTP 提供，访问码与媒体内容未加密。仅建议在可信的同一 WiFi 网络内使用。
        </p>
      </div>

      {/* 状态 Hero：把最常用的开关与当前地址提为视觉中心 */}
      <section className="mb-9">
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-4 rounded-xl border border-border/60 bg-secondary/30 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              className={cn(
                'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors',
                running
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              <Smartphone className="h-5 w-5" strokeWidth={1.75} aria-hidden />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold">局域网服务</p>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
                    running
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  <StatusDot running={running} />
                  {running ? '运行中' : '已停止'}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {status ? (running ? status.localAddress : '开启后显示访问地址') : '正在读取状态…'}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant={running ? 'outline' : 'default'}
            disabled={busy || !status}
            className="min-w-[4.5rem]"
            onClick={() =>
              run(
                () => window.api.lanSetEnabled(!status!.enabled),
                status?.enabled ? '服务已关闭' : '服务已开启',
              )
            }
          >
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
            {status?.enabled ? '关闭' : '开启'}
          </Button>
        </div>
      </section>

      {/* 扫码连接：二维码作为主视觉 */}
      <SettingsGroup
        title="扫码连接"
        description="手机与电脑接入同一 WiFi，用相机或浏览器扫码即可打开。"
      >
        <div className="pt-4">
          {!status ? (
            <div className="flex h-36 items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              正在读取状态…
            </div>
          ) : (
            <div
              className={cn(
                'flex flex-wrap items-center gap-6 rounded-xl border bg-card p-5 transition-all duration-200',
                running ? 'border-border/60' : 'border-dashed border-border/60 opacity-80',
              )}
            >
              <div className="shrink-0 rounded-xl bg-white p-3 shadow-sm ring-1 ring-black/5">
                <QRCodeSVG value={accessURL || 'http://localhost'} size={116} level="M" />
              </div>
              <div className="min-w-0 flex-1 space-y-2.5">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    访问地址
                  </p>
                  <p className="mt-1 break-all font-mono text-sm font-medium">
                    {accessURL || '暂无地址'}
                  </p>
                </div>
                {!running && (
                  <p className="text-xs text-muted-foreground">开启服务后手机即可扫码访问</p>
                )}
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* 访问设置：端口与访问码 */}
      <SettingsGroup title="访问设置">
        <SettingsRow title="端口" description="默认 8787；修改后服务会自动重启。">
          <div className="flex items-center gap-2">
            <Input
              className="h-9 w-24 font-mono tabular-nums"
              value={portInput}
              inputMode="numeric"
              aria-label="端口"
              onChange={(e) => setPortInput(e.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                run(
                  () => window.api.lanSetPort(Number(portInput)),
                  running ? '端口已保存，服务已重启' : '端口已保存',
                )
              }
            >
              保存
            </Button>
          </div>
        </SettingsRow>

        <SettingsRow
          title="访问码"
          description="手机首次访问时输入。留空则不校验，同一 WiFi 下任意设备可直接访问。"
        >
          <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                className="h-9 font-mono"
                placeholder="4-32 位字母或数字"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy || codeInput.trim() === code}
                onClick={() =>
                  run(() => window.api.lanSetAccessCode(codeInput.trim()), '访问码已保存')
                }
              >
                设置
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => window.api.lanRegenerateCode(), '访问码已重新生成')}
              >
                <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
                重新生成
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-muted-foreground">当前</span>
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[11px] font-medium',
                  code ? 'bg-secondary text-foreground' : 'bg-destructive/10 text-destructive',
                )}
              >
                {code ? code : '免校验 · 任意设备可直接访问'}
              </span>
              {code && (
                <span className="text-[11px] text-muted-foreground">
                  修改后所有已登录设备需重新输入
                </span>
              )}
            </div>
          </div>
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}
