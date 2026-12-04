import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  Volume2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { showToast } from '@/components/feedback'
import WordHoverCard from '@/components/WordHoverCard'
import WordLookupModal from '@/components/WordLookupModal'
import { usePdfReadAloud, type ReadAloudParagraph } from '@/hooks/usePdfReadAloud'
import { useTextWordHover } from '@/hooks/useTextWordHover'
import { TTS_VOICE_STORAGE_KEY as VOICE_STORAGE_KEY } from '@/lib/tts'
import { isSavedWord as isSavedWordShared } from '@/lib/wordMatch'
import { useWordStore } from '@/stores/wordStore'
import type {
  EngineStatus,
  InstallProgress,
  WebArticle,
  WebArticleBlock,
  WebArticleSentence,
} from '@/types/api'
import './WebArticleReader.css'

const RATES = [0.6, 0.8, 1, 1.2, 1.5]

// 块类型 → HTML 标签。h1/h2/h3 对应文章各级标题，列表项用 p + CSS 圆点。
const BLOCK_TAGS: Record<string, 'h1' | 'h2' | 'h3' | 'p' | 'blockquote'> = {
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h3',
  h5: 'h3',
  h6: 'h3',
  p: 'p',
  blockquote: 'blockquote',
  li: 'p',
  pre: 'p',
  figcaption: 'p',
}

const LOCAL_VOICES = [
  { id: 'en_US-lessac-medium', name: 'Lessac · 美式女声（推荐）' },
  { id: 'en_US-amy-medium', name: 'Amy · 美式女声' },
  { id: 'en_GB-alan-medium', name: 'Alan · 英式男声' },
]

const ENGINE_LABELS: Record<string, string> = {
  edge: '在线 Edge 语音',
  local: '本地离线语音',
  browser: '浏览器语音（降级）',
}

interface ArticleRouteState {
  path?: string
  url?: string
  title?: string
}

// 把后端返回的块拼成朗读段落，并算出每句在整段文本中的结束位置，
// 供 usePdfReadAloud 按字符进度把高亮映射到句。图片的空块不参与朗读。
function toReadParagraphs(blocks: WebArticleBlock[]): ReadAloudParagraph[] {
  return blocks
    .filter((block) => (block.sentences?.length ?? 0) > 0)
    .map((block, i) => {
      const sentences = (block.sentences ?? []).map((s) => s.text)
      let text = ''
      const ends: number[] = []
      for (const sentence of sentences) {
        if (text) text += ' '
        text += sentence
        ends.push(text.length)
      }
      return { number: i + 1, page: 1, sentences, text, ends }
    })
}

// 渲染时按块的顺序走，同时维护一个朗读段落计数器：
// 只有带句子的块消耗一个朗读 index，图片/空块不占用，保持与播放器对齐。
function blockReadIndex(blocks: WebArticleBlock[], blockIndex: number): number {
  let readIndex = -1
  for (let i = 0; i <= blockIndex; i++) {
    if ((blocks[i]?.sentences?.length ?? 0) > 0) readIndex++
  }
  return readIndex
}

// 按行内样式片段渲染句子；每个片段内部仍交给 renderWords 支持悬停查词。
function renderStyledSentence(
  sentence: WebArticleSentence,
  keyPrefix: string,
  renderWords: (text: string, sentence: string, keyPrefix: string) => ReactNode,
): ReactNode {
  const runs = sentence.runs ?? []
  if (!runs.length) {
    return renderWords(sentence.text, sentence.text, keyPrefix)
  }
  return runs.map((run, i) => {
    const key = `${keyPrefix}-run-${i}`
    let node: ReactNode = renderWords(run.text, sentence.text, key)
    if (run.bold) node = <strong>{node}</strong>
    if (run.italic) node = <em>{node}</em>
    if (run.link) {
      node = (
        <a
          href={run.link}
          target="_blank"
          rel="noopener noreferrer"
          title={run.link}
          onClick={(e) => e.stopPropagation()}
        >
          {node}
        </a>
      )
    }
    return <Fragment key={key}>{node}</Fragment>
  })
}

export default function WebArticleReader() {
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = (location.state ?? {}) as ArticleRouteState
  const path = routeState.path || ''
  const url = routeState.url || ''

  const [article, setArticle] = useState<WebArticle | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [voice, setVoice] = useState(
    () => localStorage.getItem(VOICE_STORAGE_KEY) || 'en-US-AriaNeural',
  )
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [autoFollow, setAutoFollow] = useState(true)
  const [installOpen, setInstallOpen] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installProgress, setInstallProgress] = useState<InstallProgress | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const paragraphRefs = useRef<Map<number, HTMLElement>>(new Map())
  const restoreRef = useRef<number | null>(null)

  const blocks = useMemo(() => article?.blocks ?? [], [article])
  const paragraphs = useMemo(() => toReadParagraphs(blocks), [blocks])
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0)

  const savedWordList = useWordStore((s) => s.words)
  const loadWords = useWordStore((s) => s.loadWords)
  const savedWords = useMemo(
    () => new Set(savedWordList.map((w) => w.word.toLowerCase())),
    [savedWordList],
  )
  useEffect(() => {
    void loadWords()
  }, [loadWords])

  const player = usePdfReadAloud({
    paragraphs,
    voice,
    sourceKey: path || url,
    onError: (message) => showToast(message, 'warning'),
  })
  const {
    index,
    sentenceIndex,
    playing,
    loading: audioLoading,
    engine,
    rate,
    playAt,
    seek,
    toggle,
    next,
    prev,
    setRate,
  } = player

  const wordHover = useTextWordHover({
    isSavedWord: (part) => isSavedWordShared(part, savedWords),
    onWordOpen: () => {
      if (playing) player.pause()
    },
  })

  // 加载正文与 TTS 引擎状态
  useEffect(() => {
    let cancelled = false
    setArticle(null)
    setError('')
    setLoading(true)
    if (!path && !url) {
      setLoading(false)
      setError('未指定网页文章，请从文件库打开或粘贴网页链接。')
      return () => {
        cancelled = true
      }
    }
    ;(async () => {
      try {
        const [result, engineStatus, history] = await Promise.all([
          (path ? window.api.webArticleLoadFile(path) : window.api.webArticleLoad(url)).catch(
            () => null,
          ),
          window.api.ttsStatus().catch(() => null),
          path ? window.api.historyGet(path).catch(() => null) : Promise.resolve(null),
        ])
        if (cancelled) return
        if (!result?.ok) {
          setError(result?.error || '无法读取该网页')
          setLoading(false)
          return
        }
        setArticle(result)
        // history.position 存的是 1-based 段号；等正文渲染后再跳转，避免被 clamp 到 0
        restoreRef.current =
          path && history && history.position > 0 ? Math.round(history.position) - 1 : null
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
        setError(err instanceof Error ? err.message : '打开网页失败')
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // voice 只作为兜底，不应触发重新抓取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, url])

  // 恢复上次朗读进度
  useEffect(() => {
    if (loading || !article || restoreRef.current == null) return
    const target = restoreRef.current
    restoreRef.current = null
    seek(target)
  }, [loading, article, seek])

  // 朗读进度写入学习历史：position 用 1-based 段号，duration 用总段数
  useEffect(() => {
    if (!path || loading || paragraphs.length === 0) return
    void window.api.historyUpdatePosition(path, index + 1, paragraphs.length)
  }, [path, loading, index, paragraphs.length])

  // 跟随朗读：滚动到当前段
  useEffect(() => {
    if (!autoFollow || loading) return
    const timer = setTimeout(() => {
      const el = paragraphRefs.current.get(index)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
    return () => clearTimeout(timer)
  }, [index, autoFollow, loading])

  useEffect(() => {
    return window.api.ttsOnInstallProgress((progress) => setInstallProgress(progress))
  }, [])

  // 键盘快捷键：空格播放/暂停，左右切段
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
      if (e.code === 'Space') {
        e.preventDefault()
        toggle()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        prev()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        next()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [installOpen, next, prev, toggle])

  const handleVoiceChange = (nextVoice: string) => {
    setVoice(nextVoice)
    localStorage.setItem(VOICE_STORAGE_KEY, nextVoice)
  }

  const handleInstall = async (voiceID: string) => {
    if (installing) return
    setInstalling(true)
    setInstallProgress(null)
    try {
      const result = await window.api.installLocalTTS(voiceID)
      setStatus(result.status)
      if (result.ok) {
        setVoice(voiceID)
        localStorage.setItem(VOICE_STORAGE_KEY, voiceID)
        showToast('离线语音已安装，可以在发音列表中选择', 'success')
      } else {
        showToast(result.error || '离线语音安装失败', 'error')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '离线语音安装失败', 'error')
    } finally {
      setInstalling(false)
    }
  }

  const handleSentenceClick = (paragraphIndex: number) => {
    playAt(paragraphIndex)
  }

  const handleOpenOriginal = () => {
    if (!url) return
    void window.api.openExternal(url).catch(() => showToast('打开原网页失败', 'error'))
  }

  const voiceOptions = useMemo(
    () => [...(status?.edgeVoices ?? []), ...(status?.localModels ?? [])],
    [status],
  )
  const engineLabel = ENGINE_LABELS[engine] || '准备就绪'

  if (loading) {
    return (
      <div className="flex h-[calc(100vh-3rem)] items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        正在抓取网页正文…
      </div>
    )
  }

  if (error || !article) {
    return (
      <div className="flex h-[calc(100vh-3rem)] flex-col items-center justify-center gap-4 text-center">
        <Volume2 className="h-10 w-10 text-muted-foreground" />
        <div>
          <p className="text-lg font-medium">网页精读不可用</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {error || '没有可朗读的内容'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => navigate('/')}>
            返回文件库
          </Button>
          {url && (
            <Button variant="secondary" onClick={handleOpenOriginal}>
              用浏览器打开
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="wa-root flex h-[calc(100vh-3rem)] min-h-[520px] flex-col">
      <header className="wa-header">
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
            <h1 className="truncate text-xl font-semibold" title={article.title || url}>
              {article.title || routeState.title || '网页精读'}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {paragraphs.length} 段 · {sentenceCount} 句 · {engineLabel}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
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
            onClick={handleOpenOriginal}
          >
            <ExternalLink className="mr-1 h-3.5 w-3.5" />
            原网页
          </Button>
        </div>
      </header>

      <div className="wa-controls">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9"
            title="上一段（←）"
            onClick={prev}
            disabled={paragraphs.length === 0}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            className="h-10 w-10 rounded-full"
            title={playing ? '暂停（空格）' : '播放（空格）'}
            onClick={toggle}
            disabled={paragraphs.length === 0}
          >
            {audioLoading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : playing ? (
              <Pause className="h-5 w-5" />
            ) : (
              <Play className="h-5 w-5" />
            )}
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9"
            title="下一段（→）"
            onClick={next}
            disabled={paragraphs.length === 0}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <div className="wa-divider" />

        <div className="flex items-center gap-1.5">
          <span className="wa-label">语速</span>
          {RATES.map((value) => (
            <button
              type="button"
              key={value}
              className={`wa-pill ${Math.abs(rate - value) < 0.001 ? 'is-active' : ''}`}
              onClick={() => setRate(value)}
            >
              {value}x
            </button>
          ))}
        </div>

        <div className="wa-divider" />

        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={autoFollow}
            onChange={(e) => setAutoFollow(e.target.checked)}
          />
          跟随朗读
        </label>
      </div>

      <div className="wa-body" ref={scrollRef}>
        <article className="wa-article">
          {blocks.map((block, blockIndex) => {
            const readIndex = blockReadIndex(blocks, blockIndex)
            const active = readIndex >= 0 && readIndex === index
            if (block.kind === 'img' && block.imageUrl) {
              return (
                <figure key={`block-${blockIndex}`} className="wa-figure">
                  <img src={block.imageUrl} alt={block.imageAlt || ''} loading="lazy" />
                  {block.imageAlt && (
                    <figcaption className="wa-figure-caption">{block.imageAlt}</figcaption>
                  )}
                </figure>
              )
            }
            const sentences = block.sentences ?? []
            if (!sentences.length) return null
            const Tag = BLOCK_TAGS[block.kind] ?? 'p'
            return (
              <Tag
                key={`block-${blockIndex}`}
                ref={(el: HTMLElement | null) => {
                  if (readIndex < 0) return
                  if (el) paragraphRefs.current.set(readIndex + 1, el)
                  else paragraphRefs.current.delete(readIndex + 1)
                }}
                className={`wa-block wa-block-${block.kind} ${active ? 'is-active' : ''}`}
                onClick={() => readIndex >= 0 && seek(readIndex)}
              >
                {sentences.map((sentence, sentenceIndexInBlock) => {
                  const isCurrent = active && sentenceIndex === sentenceIndexInBlock
                  return (
                    <span
                      key={`${blockIndex}-${sentenceIndexInBlock}`}
                      className={`wa-sentence ${isCurrent ? 'is-current' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        handleSentenceClick(readIndex)
                      }}
                      title="点击从本句朗读"
                    >
                      {renderStyledSentence(
                        sentence,
                        `${blockIndex}-${sentenceIndexInBlock}`,
                        wordHover.renderWords,
                      )}{' '}
                    </span>
                  )
                })}
              </Tag>
            )
          })}
        </article>
      </div>

      {wordHover.hover && (
        <WordHoverCard
          word={wordHover.hover.word}
          sentence={wordHover.hover.sentence}
          anchor={wordHover.hover.anchor}
          onMouseEnter={wordHover.keepHover}
          onMouseLeave={wordHover.scheduleHideHover}
        />
      )}
      {wordHover.showLookup && (
        <WordLookupModal
          word={wordHover.selectedWord}
          sentence={wordHover.currentSentence}
          onClose={wordHover.closeLookup}
        />
      )}

      {installOpen && (
        <div className="wa-install-backdrop" onClick={() => setInstallOpen(false)}>
          <div className="wa-install-panel" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold">安装离线语音包</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              离线语音无需联网即可朗读，安装后可到上方发音列表选择。
            </p>
            <div className="mt-3 space-y-2">
              {LOCAL_VOICES.map((item) => (
                <Button
                  key={item.id}
                  variant="outline"
                  size="sm"
                  className="w-full justify-start text-xs"
                  disabled={installing}
                  onClick={() => void handleInstall(item.id)}
                >
                  <Download className="mr-2 h-3.5 w-3.5" />
                  {item.name}
                </Button>
              ))}
              {installing && installProgress && (
                <p className="text-xs text-muted-foreground">
                  正在安装：{installProgress.stage || '下载中'} {installProgress.progress ?? 0}%
                </p>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => setInstallOpen(false)}>
                关闭
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
