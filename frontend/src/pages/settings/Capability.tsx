import { useEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { Check, Download, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { showToast } from '@/components/feedback'
import type { WhisperDownloadProgress } from '@/types/api'
import { SettingsGroup, SettingsRow } from './primitives'

// 设置页输入框聚焦时不用外扩 ring，避免在滚动容器里被裁掉左边框
const inputFocusClass =
  'focus-visible:border-primary/50 focus-visible:ring-0 focus-visible:ring-offset-0'

// 取消标志必须跨组件实例共享：切到别的设置页再切回时，下载 Promise 仍属于已卸载的旧组件，
// 新组件只恢复了进度监听，旧组件的 catch 看不到新组件的 ref。
// 读写封装在模块级函数里，避免组件内直接修改模块级值（违反 React purity 规则）。
const downloadState = { cancelled: false }
const markDownloadCancelled = () => {
  downloadState.cancelled = true
}
const clearDownloadCancelled = () => {
  downloadState.cancelled = false
}
const wasDownloadCancelled = () => downloadState.cancelled

function Field({
  id,
  label,
  className,
  ...inputProps
}: {
  id: string
  label: string
} & ComponentProps<typeof Input>) {
  return (
    <div className="py-3 first:pt-4">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input id={id} className={cn('mt-1.5', className)} {...inputProps} />
    </div>
  )
}

export default function SettingsCapability() {
  const [whisperStatus, setWhisperStatus] = useState<{
    loaded: boolean
    loading: boolean
    model: string
  } | null>(null)
  const [whisperModels, setWhisperModels] = useState<
    { name: string; file: string; size: string; downloaded: boolean }[]
  >([])
  const [selectedModel, setSelectedModel] = useState('tiny')
  const [transcribeLang, setTranscribeLang] = useState('auto')
  const [downloading, setDownloading] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState(0)

  // --- AI 翻译配置 ---
  const [aiBaseURL, setAiBaseURL] = useState('')
  const [aiModel, setAiModel] = useState('')
  const [aiKey, setAiKey] = useState('')
  const [aiTesting, setAiTesting] = useState(false)
  const [aiTestMsg, setAiTestMsg] = useState<{ ok: boolean; message: string } | null>(null)
  const [aiModels, setAiModels] = useState<string[]>([])
  const [aiFetchingModels, setAiFetchingModels] = useState(false)
  const [aiFetchMsg, setAiFetchMsg] = useState<{ ok: boolean; message: string } | null>(null)
  // 记录上次成功拉取的配置签名，聚焦时配置变了才重新拉
  const aiFetchedForRef = useRef('')
  const aiModelWrapRef = useRef<HTMLDivElement>(null)
  const [aiModelOpen, setAiModelOpen] = useState(false)

  useEffect(() => {
    if (!aiModelOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (!aiModelWrapRef.current?.contains(e.target as Node)) setAiModelOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [aiModelOpen])

  useEffect(() => {
    window.api.whisperStatus().then((s: any) => {
      setWhisperStatus(s)
      const current = s.model.replace(/\.bin$/, '').replace('ggml-', '')
      setSelectedModel(current)
    })
    window.api.listWhisperModels().then(setWhisperModels)
    window.api.getWhisperLang().then(setTranscribeLang)

    window.api.aiGetConfig().then((cfg: any) => {
      setAiBaseURL(cfg.baseUrl)
      setAiModel(cfg.model)
      setAiKey(cfg.apiKeyMask || '')
    })

    let resumeCleanup: (() => void) | null = null
    window.api.getDownloadProgress().then((d: WhisperDownloadProgress | null) => {
      if (d) {
        setSelectedModel(d.model)
        setDownloading(true)
        setDownloadProgress(d.progress)
        resumeCleanup = window.api.onDownloadProgress((pct: number) => setDownloadProgress(pct))
      }
    })

    return () => {
      resumeCleanup?.()
    }
  }, [])

  const handleDownloadModel = async (name?: string) => {
    const modelName = name || selectedModel
    setSelectedModel(modelName)
    setDownloading(true)
    setDownloadProgress(0)
    clearDownloadCancelled()
    const cleanup = window.api.onDownloadProgress((pct: number) => setDownloadProgress(pct))
    try {
      await window.api.downloadWhisperModel(modelName)
      await window.api.setWhisperModel(modelName)
      const status = await window.api.whisperStatus()
      setWhisperStatus(status)
      window.api.listWhisperModels().then(setWhisperModels)
    } catch (err: any) {
      // 用户主动取消不算失败；后端保留 .tmp，下次下载从头覆盖
      if (!wasDownloadCancelled()) {
        showToast('下载失败: ' + (err?.message || String(err)), 'error')
      }
    } finally {
      cleanup()
      setDownloading(false)
    }
  }

  const handleCancelDownload = () => {
    markDownloadCancelled()
    // resume 场景下没有 handleDownloadModel 的 finally 兜底，这里主动复位 UI
    setDownloading(false)
    window.api.cancelWhisperDownload()
  }

  // 输入框里的掩码原样提交时视为不修改，由后端保留原 Key
  const aiKeyInput = () => (aiKey.includes('***') ? '' : aiKey.trim())

  const handleFetchModels = async () => {
    setAiFetchingModels(true)
    setAiFetchMsg(null)
    const res = await window.api.aiListModels({
      baseUrl: aiBaseURL,
      model: aiModel,
      apiKey: aiKeyInput(),
    })
    setAiFetchingModels(false)
    if (!res.ok) {
      setAiModels([])
      setAiFetchMsg({ ok: false, message: res.error || '拉取模型失败' })
      return
    }
    const models = res.models ?? []
    setAiModels(models)
    // 只在成功后记录，失败时再次聚焦仍会重试
    aiFetchedForRef.current = `${aiBaseURL}::${aiKeyInput()}`
    setAiFetchMsg({
      ok: true,
      message: models.length ? `拉到 ${models.length} 个模型，可直接选择` : '服务端未返回模型',
    })
  }

  const handleAISave = async () => {
    const res = await window.api.aiSetConfig({
      baseUrl: aiBaseURL,
      model: aiModel,
      apiKey: aiKeyInput(),
    })
    if (!res.ok) {
      showToast(res.error, 'error')
      return
    }
    const cfg: any = await window.api.aiGetConfig()
    setAiKey(cfg.apiKeyMask || '')
    showToast('已保存')
  }

  const handleAITest = async () => {
    setAiTesting(true)
    setAiTestMsg(null)
    const res = await window.api.aiSetConfig({
      baseUrl: aiBaseURL,
      model: aiModel,
      apiKey: aiKeyInput(),
    })
    if (!res.ok) {
      setAiTesting(false)
      setAiTestMsg({ ok: false, message: res.error })
      return
    }
    const cfg: any = await window.api.aiGetConfig()
    setAiKey(cfg.apiKeyMask || '')
    const r = await window.api.aiTest()
    setAiTestMsg(r)
    setAiTesting(false)
  }

  return (
    <>
      <SettingsGroup>
        <SettingsRow title="转录语言" description="默认自动检测，也可按音频语言手动指定">
          <Select
            value={transcribeLang}
            onValueChange={(value) => {
              setTranscribeLang(value)
              window.api.setWhisperLang(value)
            }}
          >
            <SelectTrigger className="w-[160px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">自动检测</SelectItem>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="zh">中文</SelectItem>
              <SelectItem value="ja">日本語</SelectItem>
              <SelectItem value="ko">한국어</SelectItem>
              <SelectItem value="fr">Français</SelectItem>
              <SelectItem value="de">Deutsch</SelectItem>
              <SelectItem value="es">Español</SelectItem>
              <SelectItem value="ru">Русский</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>

        {whisperModels.map((m) => {
          const active = whisperStatus?.model === m.file && m.downloaded
          const isDownloading = downloading && selectedModel === m.name
          return (
            <div key={m.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-sm font-medium capitalize">{m.name}</span>
                <span className="text-xs text-muted-foreground">{m.size}</span>
                {m.downloaded && (
                  <span className="text-xs text-green-600 dark:text-green-400">已下载</span>
                )}
                {active && (
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                    使用中
                  </span>
                )}
              </div>
              <div className="ml-auto flex items-center gap-1">
                {isDownloading ? (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-primary transition-all"
                        style={{ width: `${downloadProgress}%` }}
                      />
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {downloadProgress}%
                    </span>
                    <Button size="sm" variant="ghost" onClick={handleCancelDownload}>
                      <X className="h-3 w-3 mr-1" /> 取消
                    </Button>
                  </div>
                ) : m.downloaded ? (
                  <Button
                    size="sm"
                    variant={active ? 'secondary' : 'outline'}
                    disabled={active}
                    onClick={() => {
                      window.api.setWhisperModel(m.name)
                      setSelectedModel(m.name)
                      window.api.whisperStatus().then(setWhisperStatus)
                    }}
                  >
                    {active ? '使用中' : '切换'}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={downloading}
                    onClick={() => handleDownloadModel(m.name)}
                  >
                    <Download className="h-3 w-3 mr-1" /> 下载
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </SettingsGroup>

      <SettingsGroup title="AI 翻译" description="兼容 OpenAI 协议">
        <div>
          <p className="pt-4 text-xs leading-relaxed text-muted-foreground">
            用于播放器选句翻译与句子详解。DeepSeek / 通义 / Kimi / 本地 Ollama 等兼容 OpenAI
            协议的接口都可以接入。
          </p>
          <Field
            id="ai-base-url"
            label="接口地址"
            className={inputFocusClass}
            value={aiBaseURL}
            onChange={(e) => {
              setAiBaseURL(e.target.value)
              setAiModels([])
              setAiFetchMsg(null)
              aiFetchedForRef.current = ''
            }}
            placeholder="https://api.deepseek.com"
          />
          <div className="py-3 first:pt-4">
            <label htmlFor="ai-model" className="text-sm font-medium">
              模型
            </label>
            <div className="relative mt-1.5" ref={aiModelWrapRef}>
              <Input
                id="ai-model"
                className={cn('w-full', inputFocusClass)}
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value)}
                onFocus={() => {
                  setAiModelOpen(true)
                  if (!aiBaseURL.trim() || aiFetchingModels) return
                  const signature = `${aiBaseURL}::${aiKeyInput()}`
                  if (aiFetchedForRef.current !== signature) handleFetchModels()
                }}
                placeholder="deepseek-flash"
                autoComplete="off"
              />
              {aiModelOpen && (
                <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
                  {aiFetchingModels ? (
                    <p className="px-2 py-1.5 text-sm text-muted-foreground">拉取中…</p>
                  ) : aiModels.length ? (
                    aiModels.map((model) => (
                      <button
                        key={model}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setAiModel(model)
                          setAiModelOpen(false)
                        }}
                        className={cn(
                          'flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground',
                          aiModel === model && 'bg-accent text-accent-foreground',
                        )}
                      >
                        {aiModel === model && (
                          <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                            <Check className="h-4 w-4" />
                          </span>
                        )}
                        {model}
                      </button>
                    ))
                  ) : (
                    <p className="px-2 py-1.5 text-sm text-muted-foreground">
                      暂无可用模型，可直接输入
                    </p>
                  )}
                </div>
              )}
            </div>
            {aiFetchMsg && (
              <p
                className={`mt-1.5 text-xs ${aiFetchMsg.ok ? 'text-muted-foreground' : 'text-destructive'}`}
              >
                {aiFetchMsg.message}
              </p>
            )}
          </div>
          <Field
            id="ai-api-key"
            label="API Key"
            className={inputFocusClass}
            value={aiKey}
            onChange={(e) => {
              setAiKey(e.target.value)
              setAiModels([])
              setAiFetchMsg(null)
              aiFetchedForRef.current = ''
            }}
            placeholder="sk-..."
          />
          <div className="flex flex-wrap items-center gap-2 pb-4 pt-1">
            <Button onClick={handleAISave}>保存</Button>
            <Button variant="outline" disabled={aiTesting} onClick={handleAITest}>
              {aiTesting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} 测试连接
            </Button>
            {aiTestMsg && (
              <span className={`text-xs ${aiTestMsg.ok ? 'text-green-600' : 'text-destructive'}`}>
                {aiTestMsg.message}
              </span>
            )}
          </div>
        </div>
      </SettingsGroup>
    </>
  )
}
