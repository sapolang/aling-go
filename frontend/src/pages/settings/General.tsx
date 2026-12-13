import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Download, Loader2, RefreshCw, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingsGroup, SettingsRow } from './primitives'
import { useThemeStore } from '@/stores/themeStore'
import type { ThemeMode } from '@/stores/themeStore'
import { useUpdateStore } from '@/stores/updateStore'

/**
 * GitHub Release 的 notes 是 Markdown（## 标题 / - 列表 / [文字](链接)）。
 * 这里只解析更新日志实际用到的子集，不引入完整 markdown 依赖。
 */
type NoteLine = { kind: 'heading' | 'item' | 'text'; text: string }

function parseNotes(notes: string): NoteLine[] {
  return notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      if (/^#{1,6}\s/.test(line)) {
        return { kind: 'heading', text: line.replace(/^#{1,6}\s+/, '') }
      }
      if (/^[-*]\s+/.test(line)) {
        return { kind: 'item', text: line.replace(/^[-*]\s+/, '') }
      }
      return { kind: 'text', text: line }
    })
}

// GitHub 自动生成的 changelog 末尾带 ([sha](url))，对普通用户是噪音
function stripCommitLink(text: string): string {
  return text.replace(/\s*\(\[[0-9a-f]{7,40}\]\([^)]+\)\)\s*$/i, '')
}

// 行内 [文字](链接) 渲染成可点击链接；只放行 http(s)，不用 dangerouslySetInnerHTML
function renderInline(text: string): ReactNode[] {
  return text
    .split(/(\[[^\]]+\]\([^)]+\))/g)
    .filter(Boolean)
    .map((part, i) => {
      const match = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
      if (!match) return <Fragment key={i}>{part}</Fragment>
      const [, label, href] = match
      return /^https?:\/\//i.test(href) ? (
        <a
          key={i}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          {label}
        </a>
      ) : (
        <Fragment key={i}>{label}</Fragment>
      )
    })
}

export default function SettingsGeneral() {
  const themeMode = useThemeStore((s) => s.mode)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const [appVersion, setAppVersion] = useState('dev')

  // --- 版本更新（状态保存在全局 store，切换页面不会丢失下载进度） ---
  const updateStep = useUpdateStore((s) => s.step)
  const updateVersion = useUpdateStore((s) => s.latestVersion)
  const updateProgress = useUpdateStore((s) => s.progress)
  const updateError = useUpdateStore((s) => s.error)
  const updateNotes = useUpdateStore((s) => s.notes)
  const hasUpdateHint = useUpdateStore((s) => s.hasUpdate)

  // 回到设置页时与后端真实阶段对齐（下载可能在离开期间完成）
  useEffect(() => {
    useUpdateStore.getState().sync()
    window.api.getVersion().then(setAppVersion)
  }, [])

  // 历史版本遗留的状态未同步时，用后台检查结果兜底展示
  const displayStep = updateStep === 'idle' && hasUpdateHint ? 'available' : updateStep
  const displayVersion = updateVersion

  const handleUpdateAction = () => {
    const store = useUpdateStore.getState()
    if (displayStep === 'ready') {
      void store.apply()
      return
    }
    if (displayStep === 'available') {
      void store.download()
      return
    }
    void store.check()
  }

  const updateStatus = updateError
    ? updateError
    : displayStep === 'checking'
      ? '正在检查更新…'
      : displayStep === 'latest'
        ? '已是最新版本'
        : displayStep === 'available'
          ? `发现新版本 v${displayVersion}`
          : displayStep === 'downloading'
            ? `正在下载更新 ${updateProgress}%`
            : displayStep === 'ready'
              ? '更新已就绪，重启应用后完成安装'
              : '通过 GitHub Releases 检查新版本'

  return (
    <>
      <SettingsGroup title="外观">
        <SettingsRow title="主题" description="选择亮色、暗色，或跟随系统外观">
          <Select value={themeMode} onValueChange={(v) => setThemeMode(v as ThemeMode)}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="system">跟随系统</SelectItem>
              <SelectItem value="light">亮色</SelectItem>
              <SelectItem value="dark">暗色</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="关于">
        <SettingsRow title="语练" description="英语输入输出训练台">
          <span className="font-mono text-sm text-muted-foreground">v{appVersion}</span>
        </SettingsRow>
        <SettingsRow
          title="版本更新"
          description={
            <span className={updateError ? 'text-destructive' : undefined}>{updateStatus}</span>
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={displayStep === 'checking' || displayStep === 'downloading'}
            onClick={handleUpdateAction}
          >
            {displayStep === 'checking' || displayStep === 'downloading' ? (
              <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
            ) : displayStep === 'ready' ? (
              <RotateCcw className="h-3.5 w-3.5 mr-1" />
            ) : displayStep === 'available' ? (
              <Download className="h-3.5 w-3.5 mr-1" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 mr-1" />
            )}
            {displayStep === 'checking'
              ? '检查中…'
              : displayStep === 'downloading'
                ? `下载中 ${updateProgress}%`
                : displayStep === 'ready'
                  ? '重启并安装'
                  : displayStep === 'available'
                    ? '下载更新'
                    : '检查更新'}
          </Button>
        </SettingsRow>
        {updateNotes && (displayStep === 'available' || displayStep === 'ready') && (
          <details className="group py-3.5">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
              更新日志
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
            </summary>
            <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-2 text-xs leading-relaxed text-muted-foreground">
              {parseNotes(updateNotes).map((line, i) => {
                const text = stripCommitLink(line.text)
                if (line.kind === 'heading') {
                  return (
                    <p key={i} className="font-medium text-foreground">
                      {renderInline(text)}
                    </p>
                  )
                }
                if (line.kind === 'item') {
                  return (
                    <div key={i} className="flex gap-2">
                      <span className="mt-[0.45rem] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" />
                      <span className="min-w-0 break-words">{renderInline(text)}</span>
                    </div>
                  )
                }
                return <p key={i}>{renderInline(text)}</p>
              })}
            </div>
          </details>
        )}
      </SettingsGroup>
    </>
  )
}
