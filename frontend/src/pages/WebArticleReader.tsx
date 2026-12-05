import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  BookOpen,
  Download,
  ExternalLink,
  Headphones,
  Loader2,
  Sparkles,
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
import ArticleAIPanel, { type ArticleAIPanelTarget } from '@/components/ArticleAIPanel'
import ListeningStage from '@/components/ListeningStage'
import { usePdfReadAloud, type ReadAloudParagraph } from '@/hooks/usePdfReadAloud'
import { useTextWordHover } from '@/hooks/useTextWordHover'
import { flattenSentences, firstSentenceOfParagraph, toSentenceParagraphs } from '@/lib/listenStage'
import { TTS_VOICE_STORAGE_KEY as VOICE_STORAGE_KEY } from '@/lib/tts'
import { isSavedWord as isSavedWordShared } from '@/lib/wordMatch'
import { useWordStore } from '@/stores/wordStore'
import { useTtsInstallStore } from '@/stores/ttsInstallStore'
import { useReaderStageStore } from '@/stores/readerStageStore'
import type { EngineStatus, WebArticle, WebArticleBlock, WebArticleSentence } from '@/types/api'
import './WebArticleReader.css'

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
  const [installOpen, setInstallOpen] = useState(false)
  const [stage, setStageState] = useState<'read' | 'listen'>('read')
  const setListening = useReaderStageStore((s) => s.setListening)
  const setStage = (next: 'read' | 'listen') => {
    setStageState(next)
    setListening(next === 'listen')
  }
  // 卸载时复位，避免从听力页跳走后 mini 条被永久隐藏
  useEffect(() => () => setListening(false), [setListening])
  const [aiTarget, setAiTarget] = useState<ArticleAIPanelTarget | null>(null)
  const [selectedSentenceKey, setSelectedSentenceKey] = useState('')
  const [listenLoop, setListenLoop] = useState(false)
  const installing = useTtsInstallStore((s) => s.installing)
  const installMessage = useTtsInstallStore((s) => s.message)
  const installPct = useTtsInstallStore((s) => s.progress)

  const scrollRef = useRef<HTMLDivElement>(null)
  const paragraphRefs = useRef<Map<number, HTMLElement>>(new Map())
  const restoreRef = useRef<number | null>(null)

  const blocks = useMemo(() => article?.blocks ?? [], [article])
  const paragraphs = useMemo(() => toReadParagraphs(blocks), [blocks])
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0)

  // 听力阶段把每句当成独立播放单元，便于逐句回听
  const listenSentences = useMemo(() => flattenSentences(paragraphs), [paragraphs])
  const listenParagraphs = useMemo(() => toSentenceParagraphs(listenSentences), [listenSentences])

  const savedWordList = useWordStore((s) => s.words)
  const loadWords = useWordStore((s) => s.loadWords)
  const savedWords = useMemo(
    () => new Set(savedWordList.map((w) => w.word.toLowerCase())),
    [savedWordList],
  )
  useEffect(() => {
    void loadWords()
  }, [loadWords])

  const handleListenIndex = useCallback(
    (sentenceIndexInListen: number) => {
      if (!path) return
      const item = listenSentences[sentenceIndexInListen]
      if (!item) return
      void window.api.historyUpdatePosition(
        path,
        item.paragraphIndex + 1,
        Math.max(paragraphs.length, 1),
      )
    },
    [listenSentences, paragraphs.length, path],
  )

  const player = usePdfReadAloud({
    paragraphs,
    voice,
    sourceKey: `${path || url}#read`,
    onError: (message) => showToast(message, 'warning'),
  })
  const listener = usePdfReadAloud({
    paragraphs: listenParagraphs,
    voice,
    sourceKey: `${path || url}#listen`,
    repeat: listenLoop,
    onIndexChange: handleListenIndex,
    onError: (message) => showToast(message, 'warning'),
  })
  const { index, sentenceIndex, seek } = player

  const switchStage = (nextStage: 'read' | 'listen') => {
    if (nextStage === stage) return
    player.pause()
    listener.pause()
    setAiTarget(null)
    setSelectedSentenceKey('')
    if (nextStage === 'listen') {
      listener.seek(firstSentenceOfParagraph(listenSentences, player.index))
    }
    setStage(nextStage)
  }

  const wordHover = useTextWordHover({
    isSavedWord: (part) => isSavedWordShared(part, savedWords),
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

  // 恢复上次朗读进度：阅读定位到段，听力定位到该段首句
  useEffect(() => {
    if (loading || !article || restoreRef.current == null) return
    const target = restoreRef.current
    restoreRef.current = null
    seek(target)
    listener.seek(firstSentenceOfParagraph(listenSentences, target))
  }, [loading, article, seek, listener, listenSentences])

  // 阅读阶段把朗读进度写入学习历史：position 用 1-based 段号，duration 用总段数
  useEffect(() => {
    if (!path || loading || stage !== 'read' || paragraphs.length === 0) return
    void window.api.historyUpdatePosition(path, index + 1, paragraphs.length)
  }, [path, loading, stage, index, paragraphs.length])

  // 键盘快捷键只在听力阶段生效，阅读阶段不占用空格/方向键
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
      if (installOpen || stage !== 'listen') return
      if (e.code === 'Space') {
        e.preventDefault()
        listener.toggle()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        listener.prev()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        listener.next()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [installOpen, listener, stage])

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

  // 阅读阶段点击句子：记录阅读位置和高亮，并交给精读助手
  const handleSentenceClick = (
    readIndex: number,
    sentence: WebArticleSentence,
    paragraphText: string,
    sentenceKey: string,
  ) => {
    if (readIndex >= 0) seek(readIndex)
    setSelectedSentenceKey(sentenceKey)
    setAiTarget({ text: sentence.text, context: paragraphText })
  }

  // 从当前朗读位置打开精读助手，给句子级提问一个明确入口
  const openCurrentAI = () => {
    const paragraph = paragraphs[player.index]
    if (!paragraph) return
    const text =
      paragraph.sentences[player.sentenceIndex] ?? paragraph.sentences[0] ?? paragraph.text
    setAiTarget({ text, context: paragraph.text })
  }

  const handleOpenOriginal = () => {
    // 从文件库打开时路由 state 没有 url，文章文件里保存了 sourceUrl，用它兜底。
    const target = url || article?.sourceUrl
    if (!target) {
      showToast('这篇文章没有记录原始网址', 'error')
      return
    }
    void window.api.openExternal(target).catch(() => showToast('打开原网页失败', 'error'))
  }

  const voiceOptions = useMemo(
    () => [...(status?.edgeVoices ?? []), ...(status?.localModels ?? [])],
    [status],
  )
  const engineLabel = ENGINE_LABELS[listener.engine] || '准备就绪'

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
            onClick={handleOpenOriginal}
            disabled={!url && !article?.sourceUrl}
            title="在浏览器中打开原始网页"
          >
            <ExternalLink className="mr-1 h-3.5 w-3.5" />
            原网页
          </Button>
        </div>
      </header>

      {stage === 'listen' && (
        <ListeningStage
          title={article.title || '网页听力'}
          paragraphLabel={
            listenSentences[listener.index]
              ? `第 ${listenSentences[listener.index].paragraphIndex + 1} 段`
              : ''
          }
          total={listenParagraphs.length}
          index={listener.index}
          sentence={listenSentences[listener.index]?.text || ''}
          sentences={listenSentences.map((item) => item.text)}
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

      <div
        className="wa-body"
        ref={scrollRef}
        style={{ display: stage === 'read' ? undefined : 'none' }}
      >
        <article className="wa-article">
          {blocks.map((block, blockIndex) => {
            const readIndex = blockReadIndex(blocks, blockIndex)
            const isActiveParagraph = readIndex >= 0 && readIndex === index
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
                className={`wa-block wa-block-${block.kind} ${isActiveParagraph ? 'is-active' : ''}`}
                onClick={() => {
                  setSelectedSentenceKey('')
                  if (readIndex >= 0) seek(readIndex)
                }}
              >
                {sentences.map((sentence, sentenceIndexInBlock) => {
                  const sentenceKey = `${blockIndex}-${sentenceIndexInBlock}`
                  const isCurrent = selectedSentenceKey === sentenceKey
                  return (
                    <span
                      key={sentenceKey}
                      className={`wa-sentence ${isCurrent ? 'is-current' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        handleSentenceClick(
                          readIndex,
                          sentence,
                          sentences.map((item) => item.text).join(' '),
                          sentenceKey,
                        )
                      }}
                      title="点击查看 AI 精读"
                    >
                      {renderStyledSentence(sentence, sentenceKey, wordHover.renderWords)}{' '}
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
              {installing && (
                <p className="text-xs text-muted-foreground">
                  正在安装：{installMessage || '下载中'} {installPct}%
                  <br />
                  可以关闭面板，下载会在后台继续。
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
