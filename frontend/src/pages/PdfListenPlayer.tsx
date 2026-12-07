import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  BookOpen,
  Download,
  FileText,
  Headphones,
  Loader2,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PdfPageView } from '@/components/PdfPageView'
import ArticleAIPanel, { type ArticleAIPanelTarget } from '@/components/ArticleAIPanel'
import ListeningStage from '@/components/ListeningStage'
import { VocabExtractPanel } from '@/components/VocabExtractPanel'
import WordHoverCard from '@/components/WordHoverCard'
import WordLookupModal from '@/components/WordLookupModal'
import { showToast } from '@/components/feedback'
import { useListeningTranslation } from '@/hooks/useListeningTranslation'
import { usePdfReadAloud } from '@/hooks/usePdfReadAloud'
import { useTextWordHover } from '@/hooks/useTextWordHover'
import { flattenSentences, firstSentenceOfParagraph, toSentenceParagraphs } from '@/lib/listenStage'
import { TTS_VOICE_STORAGE_KEY as VOICE_STORAGE_KEY } from '@/lib/tts'
import {
  loadPdfDocument,
  type PdfDocumentData,
  type PdfReadParagraph,
  type PdfSentenceSpan,
} from '@/lib/pdfReader'
import { useTtsInstallStore } from '@/stores/ttsInstallStore'
import { useReaderStageStore } from '@/stores/readerStageStore'
import type { EngineStatus } from '@/types/api'
import './PdfListenPlayer.css'

// 页面缩放：0.75~2，步进 0.1。原 PDF 版式不变，只整体放大缩小。
const SCALE_MIN = 0.75
const SCALE_MAX = 2
const SCALE_STEP = 0.1

// 每次打开默认放大到 150%，缩放调整仅在当前阅读会话生效。
const DEFAULT_SCALE = 1.5

// 与 internal/tts/install.go 的 localVoiceCatalog 保持一致
const LOCAL_VOICES = [
  { id: 'en_US-lessac-medium', name: 'Lessac · 美式女声（推荐）' },
  { id: 'en_US-amy-medium', name: 'Amy · 美式女声' },
  { id: 'en_GB-alan-medium', name: 'Alan · 英式男声' },
]

interface PdfRouteState {
  path?: string
  name?: string
}

const ENGINE_LABELS: Record<string, string> = {
  edge: '在线 Edge 语音',
  local: '本地离线语音',
  browser: '浏览器语音（降级）',
}

/** 进度以全局句下标存储，找到它所属的段落下标。 */
function findParagraphIndex(paragraphs: PdfReadParagraph[], sentenceIndex: number): number {
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    if (paragraphs[i].firstSentence <= sentenceIndex) return i
  }
  return 0
}

export default function PdfListenPlayer() {
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = (location.state ?? {}) as PdfRouteState
  const path = routeState.path || ''

  const [reader, setReader] = useState<PdfDocumentData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [voice, setVoice] = useState(
    () => localStorage.getItem(VOICE_STORAGE_KEY) || 'en-US-AriaNeural',
  )
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [installOpen, setInstallOpen] = useState(false)
  const installing = useTtsInstallStore((s) => s.installing)
  const installMessage = useTtsInstallStore((s) => s.message)
  const installPct = useTtsInstallStore((s) => s.progress)
  const [resumeIndex, setResumeIndex] = useState(0)
  const [scale, setScale] = useState(DEFAULT_SCALE)
  const [docVersion, setDocVersion] = useState(0)
  const [stage, setStageState] = useState<'read' | 'listen'>('read')
  const setListening = useReaderStageStore((s) => s.setListening)
  const setStage = (next: 'read' | 'listen') => {
    setStageState(next)
    setListening(next === 'listen')
  }
  // 卸载时复位，避免从听力页跳走后 mini 条被永久隐藏
  useEffect(() => () => setListening(false), [setListening])
  const [aiTarget, setAiTarget] = useState<ArticleAIPanelTarget | null>(null)
  const [listenLoop, setListenLoop] = useState(false)
  const wordHover = useTextWordHover({})

  const scrollRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<PdfDocumentData | null>(null)
  const progressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const progressIndexRef = useRef(0)
  const progressPathRef = useRef('')
  const seekedRef = useRef('')

  const adjustScale = useCallback((delta: number) => {
    setScale((prev) => Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, prev + delta)) * 10) / 10)
  }, [])

  const paragraphs = useMemo(() => reader?.paragraphs ?? [], [reader])
  const paragraphsRef = useRef(paragraphs)
  paragraphsRef.current = paragraphs

  // 听力阶段把每句当成独立播放单元，便于逐句回听
  const listenSentences = useMemo(() => flattenSentences(paragraphs), [paragraphs])
  const listenParagraphs = useMemo(() => toSentenceParagraphs(listenSentences), [listenSentences])

  const sentencesByPage = useMemo(() => {
    const map = new Map<number, PdfSentenceSpan[]>()
    for (const sentence of reader?.sentences ?? []) {
      const list = map.get(sentence.page) ?? []
      list.push(sentence)
      map.set(sentence.page, list)
    }
    return map
  }, [reader])

  // progressIndexRef 与后端 last_sentence 同语义：以全局句为单位的游标。
  const saveProgress = useCallback((sentenceIdx: number, immediate = false) => {
    const pathNow = progressPathRef.current
    if (!pathNow) return
    progressIndexRef.current = sentenceIdx
    if (progressTimer.current) {
      clearTimeout(progressTimer.current)
      progressTimer.current = null
    }
    const commit = () => {
      void window.api.pdfUpdateProgress(pathNow, sentenceIdx).catch(() => {})
    }
    if (immediate) {
      commit()
      return
    }
    progressTimer.current = setTimeout(() => {
      progressTimer.current = null
      commit()
    }, 700)
  }, [])

  // hook 回报的是段落下标，换算成该段首句的全局句下标再落库。
  const handleIndexChange = useCallback(
    (paragraphIdx: number) => {
      saveProgress(paragraphsRef.current[paragraphIdx]?.firstSentence ?? 0)
    },
    [saveProgress],
  )

  // 听力阶段回报的是逐句下标，换算成原文全局句下标再落库。
  const handleListenIndex = useCallback(
    (listenIdx: number) => {
      const item = listenSentences[listenIdx]
      if (!item) return
      const paragraph = paragraphsRef.current[item.paragraphIndex]
      saveProgress((paragraph?.firstSentence ?? 0) + item.sentenceOffset)
    },
    [listenSentences, saveProgress],
  )

  const sourceKey = `${path}#${docVersion}`
  const player = usePdfReadAloud({
    paragraphs,
    voice,
    sourceKey,
    initialIndex: resumeIndex,
    onIndexChange: handleIndexChange,
    onError: (message) => showToast(message, 'warning'),
  })
  const listener = usePdfReadAloud({
    paragraphs: listenParagraphs,
    voice,
    sourceKey: `${sourceKey}#listen`,
    repeat: listenLoop,
    onIndexChange: handleListenIndex,
    onError: (message) => showToast(message, 'warning'),
  })
  // 听力阶段逐句翻译，复用 AI 批量翻译与缓存；阅读阶段不翻译
  const translations = useListeningTranslation({
    sentences: listenSentences.map((item) => item.text),
    sourceKey: `${sourceKey}#listen`,
    currentIndex: listener.index,
    enabled: stage === 'listen',
  })
  const { index, sentenceIndex, seek } = player

  const globalSentenceIndex = paragraphs[index]
    ? paragraphs[index].firstSentence + sentenceIndex
    : 0

  // 打开文档：读取原 PDF 字节，用 pdf.js 渲染并提取句子位置。
  useEffect(() => {
    let cancelled = false
    progressPathRef.current = path
    seekedRef.current = ''
    setReader(null)
    setError('')
    setLoading(true)
    setResumeIndex(0)

    if (!path) {
      setLoading(false)
      setError('未指定 PDF 文件，请从文件库中打开。')
      return () => {
        cancelled = true
      }
    }

    ;(async () => {
      try {
        const [fileResult, loadResult, engineStatus] = await Promise.all([
          window.api.pdfReadFile(path),
          window.api.pdfLoad(path).catch(() => null),
          window.api.ttsStatus().catch(() => null),
        ])
        if (cancelled) return
        if (!fileResult?.ok || !fileResult.data) {
          setError(fileResult?.error || '无法读取原 PDF 文件')
          setLoading(false)
          return
        }
        const data = await loadPdfDocument(fileResult.data)
        if (cancelled) {
          void data.dispose()
          return
        }
        readerRef.current = data
        setReader(data)
        const lastSentence = loadResult?.document?.lastSentence ?? 0
        setResumeIndex(findParagraphIndex(data.paragraphs, lastSentence))
        progressIndexRef.current = lastSentence
        if (engineStatus) {
          setStatus(engineStatus)
          const allVoices = [
            ...(engineStatus.edgeVoices ?? []),
            ...(engineStatus.localModels ?? []),
          ]
          const stored = localStorage.getItem(VOICE_STORAGE_KEY) || ''
          const validStored = allVoices.some((v) => v.id === stored)
          const nextVoice = validStored
            ? stored
            : engineStatus.defaultVoice || allVoices[0]?.id || voice
          setVoice(nextVoice)
          localStorage.setItem(VOICE_STORAGE_KEY, nextVoice)
        }
        setLoading(false)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '打开 PDF 失败')
        setLoading(false)
      }
    })()

    return () => {
      cancelled = true
      // 重新解析或切换文档时释放上一份 pdf.js 资源
      const previous = readerRef.current
      readerRef.current = null
      if (previous) void previous.dispose()
    }
    // voice 只用于无可用引擎状态时的兜底，不应触发重新加载文档
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, docVersion])

  // 打开后把游标定位到上次停下的段落，但不自动播放；听力定位到该段首句。
  useEffect(() => {
    if (!reader || paragraphs.length === 0) return
    if (seekedRef.current === sourceKey) return
    seekedRef.current = sourceKey
    seek(resumeIndex)
    listener.seek(firstSentenceOfParagraph(listenSentences, resumeIndex))
  }, [reader, paragraphs, resumeIndex, seek, listener, listenSentences, sourceKey])

  // 离开页面时立即落盘，避免最后一段进度丢失。
  useEffect(() => {
    return () => {
      if (progressTimer.current) {
        clearTimeout(progressTimer.current)
        progressTimer.current = null
      }
      if (progressPathRef.current) {
        void window.api
          .pdfUpdateProgress(progressPathRef.current, progressIndexRef.current)
          .catch(() => {})
      }
      const data = readerRef.current
      readerRef.current = null
      if (data) void data.dispose()
    }
  }, [])

  // 键盘快捷键：听力阶段控制播放，阅读阶段只保留页面缩放。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return
      }
      if (installOpen) return
      if (stage === 'listen') {
        if (e.code === 'Space') {
          e.preventDefault()
          listener.toggle()
        } else if (e.key === 'ArrowLeft' || e.code === 'KeyA') {
          e.preventDefault()
          listener.prev()
        } else if (e.key === 'ArrowRight' || e.code === 'KeyD') {
          e.preventDefault()
          listener.next()
        }
      } else if (e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault()
        adjustScale(SCALE_STEP)
      } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault()
        adjustScale(-SCALE_STEP)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [adjustScale, installOpen, listener, stage])

  const switchStage = (nextStage: 'read' | 'listen') => {
    if (nextStage === stage) return
    player.pause()
    listener.pause()
    setAiTarget(null)
    if (nextStage === 'listen') {
      listener.seek(firstSentenceOfParagraph(listenSentences, player.index))
    }
    setStage(nextStage)
  }

  const handleVoiceChange = (nextVoice: string) => {
    setVoice(nextVoice)
    localStorage.setItem(VOICE_STORAGE_KEY, nextVoice)
  }

  // 下载交给全局 store 在后台进行：关闭面板或切页都不中断。
  const handleInstall = async (voiceID: string) => {
    const result = await useTtsInstallStore.getState().install(voiceID)
    if (!result) return
    setStatus(result.status)
    if (result.ok) {
      setVoice(voiceID)
      localStorage.setItem(VOICE_STORAGE_KEY, voiceID)
    }
  }

  // 从当前朗读位置打开精读助手，给句子级提问一个明确入口
  const openCurrentAI = () => {
    const paragraph = paragraphs[player.index]
    if (!paragraph) return
    const text =
      paragraph.sentences[player.sentenceIndex] ?? paragraph.sentences[0] ?? paragraph.text
    setAiTarget({ text, context: paragraph.text })
  }

  const handleViewPdf = () => {
    if (!path) return
    void window.api.openExternal(path).catch(() => showToast('打开原版 PDF 失败', 'error'))
  }

  const [reindexing, setReindexing] = useState(false)
  const handleReindex = async () => {
    if (!path || reindexing) return
    setReindexing(true)
    try {
      const result = await window.api.pdfImport(path)
      if (!result?.ok) {
        showToast(result?.error || '重新解析失败', 'error')
        return
      }
      setDocVersion((v) => v + 1)
      showToast(`已重新解析：${result.pageCount} 页，${result.sentenceCount} 句`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重新解析失败', 'error')
    } finally {
      setReindexing(false)
    }
  }

  const voiceOptions = useMemo(
    () => [...(status?.edgeVoices ?? []), ...(status?.localModels ?? [])],
    [status],
  )
  const activePage = reader?.sentences[globalSentenceIndex]?.page ?? 0
  const engineLabel = ENGINE_LABELS[listener.engine] || '准备就绪'

  if (loading) {
    return (
      <div className="flex h-[calc(100vh-3rem)] items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        正在打开原始 PDF 并提取朗读位置…
      </div>
    )
  }

  if (error || !reader) {
    return (
      <div className="flex h-[calc(100vh-3rem)] flex-col items-center justify-center gap-4 text-center">
        <FileText className="h-10 w-10 text-muted-foreground" />
        <div>
          <p className="text-lg font-medium">PDF 朗读不可用</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {error || '没有可朗读的内容'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => navigate('/')}>
            返回文件库
          </Button>
          {path && (
            <Button variant="secondary" onClick={handleViewPdf}>
              查看原版 PDF
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="pdf-listen-root flex h-[calc(100vh-3rem)] min-h-[520px] flex-col">
      <header className="pdf-listen-header">
        <div className="flex min-w-0 items-start gap-3">
          <Button
            variant="ghost"
            size="icon"
            className="mt-0.5 h-8 w-8 shrink-0"
            title="返回文件库"
            onClick={() => navigate('/')}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold" title={path}>
              {routeState.name || path.split('/').pop() || 'PDF 朗读'}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {reader.pageCount} 页 · {paragraphs.length} 段
              {activePage ? ` · 当前第 ${activePage} 页` : ''} · {engineLabel}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {listenSentences.length > 0 && (
            <VocabExtractPanel
              sentences={listenSentences.map((item) => item.text)}
              sourceKey={path}
              title="整理生词"
              className="h-8 text-xs"
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            onClick={openCurrentAI}
            disabled={paragraphs.length === 0}
          >
            <Sparkles className="mr-1 h-3.5 w-3.5" />
            AI 精读
          </Button>
          <div className="flex items-center gap-0.5 rounded-md border p-0.5">
            <Button
              variant={stage === 'read' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 text-xs"
              onClick={() => switchStage('read')}
            >
              <BookOpen className="mr-1 h-3.5 w-3.5" />
              阅读
            </Button>
            <Button
              variant={stage === 'listen' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 text-xs"
              onClick={() => switchStage('listen')}
            >
              <Headphones className="mr-1 h-3.5 w-3.5" />
              听力
            </Button>
          </div>
          <Select value={voice} onValueChange={handleVoiceChange}>
            <SelectTrigger className="h-8 w-48 text-xs" title="朗读发音">
              <Volume2 className="mr-1 h-3.5 w-3.5 shrink-0" />
              <SelectValue placeholder="选择发音" />
            </SelectTrigger>
            <SelectContent>
              {voiceOptions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            title="安装离线语音包（断网时使用）"
            onClick={() => setInstallOpen(true)}
          >
            <Download className="mr-1 h-3.5 w-3.5" />
            离线语音
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            title="文件内容变更后重新提取朗读位置"
            disabled={reindexing}
            onClick={() => void handleReindex()}
          >
            {reindexing ? (
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
            )}
            重新解析
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            onClick={handleViewPdf}
          >
            <FileText className="mr-1 h-3.5 w-3.5" />
            查看原版 PDF
          </Button>
        </div>
      </header>

      {stage === 'read' && (
        <div className="pdf-listen-controls">
          <div className="flex items-center gap-1.5">
            <span className="pdf-listen-label">缩放</span>
            <button
              type="button"
              className="pdf-pill"
              title="缩小页面（-）"
              aria-label="缩小页面"
              disabled={scale <= SCALE_MIN}
              onClick={() => adjustScale(-SCALE_STEP)}
            >
              A-
            </button>
            <span className="pdf-font-scale-value">{Math.round(scale * 100)}%</span>
            <button
              type="button"
              className="pdf-pill"
              title="放大页面（+）"
              aria-label="放大页面"
              disabled={scale >= SCALE_MAX}
              onClick={() => adjustScale(SCALE_STEP)}
            >
              A+
            </button>
          </div>

          <div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {paragraphs.length === 0 ? '0 / 0' : `${index + 1} / ${paragraphs.length}`}
            </span>
            {activePage > 0 && <span className="tabular-nums">P.{activePage}</span>}
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="pdf-page-scroll"
        style={{ display: stage === 'read' ? undefined : 'none' }}
      >
        {paragraphs.length === 0 && (
          <p className="pdf-no-text">这份 PDF 没有可提取的文字，页面仍可查看，但无法朗读。</p>
        )}
        {Array.from({ length: reader.pageCount }, (_, i) => i + 1).map((pageNo) => (
          <PdfPageView
            key={`${sourceKey}-${pageNo}`}
            pdf={reader.pdf}
            pageNumber={pageNo}
            scale={scale}
            sentences={sentencesByPage.get(pageNo) ?? []}
            items={reader.items}
            wordHover={wordHover}
          />
        ))}
      </div>

      {stage === 'listen' && (
        <ListeningStage
          title={routeState.name || path.split('/').pop() || 'PDF 听力'}
          paragraphLabel={
            listenSentences[listener.index]
              ? `第 ${listenSentences[listener.index].paragraphIndex + 1} 段`
              : ''
          }
          total={listenParagraphs.length}
          index={listener.index}
          sentence={listenSentences[listener.index]?.text || ''}
          sentences={listenSentences.map((item) => item.text)}
          translations={translations}
          playing={listener.playing}
          loading={listener.loading}
          rate={listener.rate}
          loop={listenLoop}
          engineLabel={ENGINE_LABELS[listener.engine] || ''}
          onToggle={listener.toggle}
          onPrev={listener.prev}
          onNext={listener.next}
          onReplay={() => listener.playAt(listener.index)}
          onRateChange={listener.setRate}
          onSeek={(i) => (listener.playing ? listener.playAt(i) : listener.seek(i))}
          onSelect={(i) => (listener.playing ? listener.playAt(i) : listener.seek(i))}
          onToggleLoop={() => setListenLoop((v) => !v)}
        />
      )}

      {stage === 'read' && (
        <p className="pdf-listen-hint">+/- 缩放 · 悬停单词查词 · 点击顶部「AI 精读」分析当前句</p>
      )}

      {stage === 'read' && wordHover.hover && (
        <WordHoverCard
          word={wordHover.hover.word}
          sentence={wordHover.hover.sentence}
          anchor={wordHover.hover.anchor}
          onMouseEnter={wordHover.keepHover}
          onMouseLeave={wordHover.scheduleHideHover}
        />
      )}
      {stage === 'read' && wordHover.showLookup && (
        <WordLookupModal
          word={wordHover.selectedWord}
          sentence={wordHover.currentSentence}
          onClose={wordHover.closeLookup}
          onAskAI={(word, sentence) => {
            wordHover.closeLookup()
            setAiTarget({ text: word, context: sentence })
          }}
        />
      )}

      <ArticleAIPanel
        key={`${aiTarget?.text ?? ''}\u0000${aiTarget?.context ?? ''}`}
        target={aiTarget}
        onClose={() => setAiTarget(null)}
      />

      <Dialog open={installOpen} onOpenChange={setInstallOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Download className="h-5 w-5" /> 离线语音包
            </DialogTitle>
            <DialogDescription>
              下载离线语音引擎与语音模型到本地数据目录。断网或在线语音超时后会自动使用；已安装的模型不会重复下载。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            {LOCAL_VOICES.map((item) => {
              const installed = (status?.localModels ?? []).some((m) => m.id === item.id)
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {installed
                        ? '已安装'
                        : status?.localBinaryReady
                          ? '待下载模型'
                          : '首次安装会下载引擎'}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={installed ? 'outline' : 'secondary'}
                    disabled={installing}
                    onClick={() => void handleInstall(item.id)}
                  >
                    {installed ? '重新检查' : '安装'}
                  </Button>
                </div>
              )
            })}
          </div>

          {installing && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {installMessage || '正在准备安装…'}
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${installPct}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">可以关闭面板，下载会在后台继续。</p>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            在线 Edge 语音仍然优先；离线语音只作为断网兜底，不生成或缓存整本音频。
          </p>
        </DialogContent>
      </Dialog>
    </div>
  )
}
