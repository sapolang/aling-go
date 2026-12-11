import { useCallback, useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsGroup, SettingsRow } from './primitives'

type LANStatus = {
  enabled: boolean
  useHttps: boolean
  port: number
  publicUrl: string
  localAddress: string
  certFile: string
  keyFile: string
  certExists: boolean
  certExpiry?: string
  accessCodeSet: boolean
  running: boolean
}

type ActionResult = { ok: boolean; error?: string }

export default function SettingsLAN() {
  const [status, setStatus] = useState<LANStatus | null>(null)
  const [code, setCode] = useState('')
  const [codeInput, setCodeInput] = useState('')
  const [portInput, setPortInput] = useState('8787')
  const [urlInput, setUrlInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [confirmInsecure, setConfirmInsecure] = useState(false)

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
      setUrlInput(next.publicUrl || '')
    } catch (err) {
      setMessage(`读取状态失败：${err instanceof Error ? err.message : String(err)}`)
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
        setUrlInput(next.publicUrl || '')
      } catch (err) {
        if (!cancelled)
          setMessage(`读取状态失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const run = async (action: () => Promise<ActionResult>, successMsg: string) => {
    setBusy(true)
    setMessage('')
    try {
      const result = await action()
      setMessage(result.ok ? successMsg : (result.error ?? '操作失败'))
      await refresh()
    } catch (err) {
      setMessage(`操作失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const accessURL = status?.publicUrl || status?.localAddress || ''
  // 访问码留空表示免认证，不阻止开启。HTTPS 仍需证书；HTTP 是显式的不安全模式。
  const canEnable = Boolean(status && (!status.useHttps || status.certExists))

  return (
    <>
      <SettingsGroup
        title="手机访问"
        description="同一 WiFi 下用手机浏览器访问桌面内容。默认使用 HTTPS，可安装 PWA；明文 HTTP 仅作为不安全模式临时使用。"
      >
        <SettingsRow
          title="服务状态"
          description={
            status ? (status.running ? `运行中：${status.localAddress}` : '已停止') : '加载中…'
          }
        >
          <Button
            size="sm"
            variant={status?.running ? 'outline' : 'default'}
            disabled={busy || !status || (status.enabled ? false : !canEnable)}
            onClick={() =>
              run(
                () => window.api.lanSetEnabled(!status!.enabled),
                status?.enabled ? '服务已关闭' : '服务已开启',
              )
            }
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
            {status?.enabled ? '关闭' : '开启'}
          </Button>
        </SettingsRow>

        <SettingsRow
          title="访问协议"
          description={
            status?.useHttps
              ? 'HTTPS：保护访问码与媒体传输，可安装 PWA。切换前请先关闭服务。'
              : '不安全模式（HTTP）：访问码与媒体明文传输，浏览器不会注册 Service Worker，无法安装 PWA。仅建议在可信网络临时使用。'
          }
        >
          <div className="flex flex-col items-end gap-2">
            <Button
              size="sm"
              variant={status?.useHttps === false ? 'destructive' : 'outline'}
              disabled={busy || !status || status.enabled}
              onClick={() => {
                if (!status) return
                // 从 HTTPS 切到明文 HTTP 需要二次确认，避免误触后长期明文暴露。
                if (status.useHttps && !confirmInsecure) {
                  setConfirmInsecure(true)
                  return
                }
                setConfirmInsecure(false)
                void run(
                  () => window.api.lanSetUseHTTPS(!status.useHttps),
                  status.useHttps ? '已切换为不安全 HTTP 模式' : '已切换为 HTTPS',
                )
              }}
            >
              {status?.useHttps ? '切换为 HTTP（不安全）' : '切换为 HTTPS'}
            </Button>
            {confirmInsecure && (
              <span className="text-xs text-destructive">
                确认后访问码与媒体将明文传输，且无法安装 PWA。
              </span>
            )}
          </div>
        </SettingsRow>

        <SettingsRow title="端口" description="默认 8787；修改前请先关闭服务。">
          <div className="flex items-center gap-2">
            <Input
              className="h-9 w-24"
              value={portInput}
              inputMode="numeric"
              onChange={(e) => setPortInput(e.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || status?.enabled}
              onClick={() => run(() => window.api.lanSetPort(Number(portInput)), '端口已保存')}
            >
              保存
            </Button>
          </div>
        </SettingsRow>

        <SettingsRow
          title="访问地址"
          description="填写 http:// 或 https:// 开头的地址，用于生成二维码。留空则显示局域网地址。"
        >
          <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                className="h-9"
                placeholder={status?.localAddress || 'http://192.168.1.10:8787'}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => run(() => window.api.lanSetPublicURL(urlInput), '访问地址已保存')}
              >
                保存
              </Button>
            </div>
            {accessURL && (
              <div className="flex items-center gap-3 rounded-md border border-border/60 p-3">
                <QRCodeSVG value={accessURL} size={88} />
                <div className="min-w-0 break-all text-xs text-muted-foreground">{accessURL}</div>
              </div>
            )}
          </div>
        </SettingsRow>

        <SettingsRow
          title="访问码"
          description="手机端首次登录时输入。可自定义 4-32 位字母数字；留空则关闭校验，同一 WiFi 下的任何设备都可直接访问，仅建议在可信网络使用。保存或重新生成后，所有旧设备需重新输入。"
        >
          <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                className="h-9 font-mono"
                placeholder="留空则不校验，或输入 4-32 位字母或数字"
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
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                重新生成
              </Button>
            </div>
            <span className="text-xs text-muted-foreground">
              当前：{code ? code : '未设置（免访问码，任何设备可直接访问）'}
            </span>
          </div>
        </SettingsRow>

        <SettingsRow
          title="HTTPS 证书"
          description={
            status?.certExists
              ? `证书文件存在，最近更新 ${status.certExpiry ?? '未知'}。续期后自动生效，无需重启。`
              : status?.useHttps
                ? 'HTTPS 模式需要证书：请在数据目录的 certs/ 下放置 fullchain.pem 与 privkey.pem。'
                : '当前为不安全 HTTP 模式，无需证书；切回 HTTPS 并在 certs/ 放置证书后才能安装 PWA。'
          }
        >
          <span className="text-xs text-muted-foreground">
            {status?.certExists ? '已就绪' : status?.useHttps ? '未就绪' : '不需要'}
          </span>
        </SettingsRow>
      </SettingsGroup>

      {message && <p className="mt-4 text-sm text-muted-foreground">{message}</p>}
    </>
  )
}
