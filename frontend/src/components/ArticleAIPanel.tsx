import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, Send, Sparkles, Volume2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { speak } from '@/lib/tts'
import { useIsSpeaking } from '@/hooks/useSpeaking'
import SpeakerIcon from '@/components/SpeakerIcon'
import type { AIExplainData } from '../../bindings/aling-go/internal/system/models'

export interface ArticleAIPanelTarget {
  /** 选中的句子或单词 */
  text: string
  /** 所在段落或整段上下文 */
  context: string
}

interface ArticleAIPanelProps {
  target: ArticleAIPanelTarget | null
  onClose: () => void
}

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
  error?: string
}

interface TranslateState {
  loading: boolean
  text: string
  error?: string
}

interface ExplainState {
  loading: boolean
  data?: AIExplainData
  error?: string
}

function updateLastAssistant(
  list: ChatMessage[],
  patch: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].role === 'assistant' && list[i].streaming) {
      const next = list.slice()
      next[i] = patch(list[i])
      return next
    }
  }
  return list
}

/** 阅读阶段的精读助手：翻译、结构化详解，以及围绕当前句的多轮问答。 */
export default function ArticleAIPanel({ target, onClose }: ArticleAIPanelProps) {
  const navigate = useNavigate()
  const [translation, setTranslation] = useState<TranslateState | null>(null)
  const [explain, setExplain] = useState<ExplainState | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [keyMissing, setKeyMissing] = useState(false)
  const [chatBusy, setChatBusy] = useState(false)

  const transReqRef = useRef('')
  const chatReqRef = useRef('')
  const reqSeq = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const speaking = useIsSpeaking(target?.text)

  useEffect(() => {
    const offTransChunk = window.api.aiOnChunk(({ reqId, delta }) => {
      if (reqId !== transReqRef.current) return
      setTranslation((s) => (s ? { ...s, text: s.text + delta, loading: true } : s))
    })
    const offTransDone = window.api.aiOnDone(({ reqId, text, error }) => {
      if (reqId !== transReqRef.current) return
      setTranslation({ loading: false, text: text || '', error })
    })
    const offChatChunk = window.api.aiOnChatChunk(({ reqId, delta }) => {
      if (reqId !== chatReqRef.current) return
      setMessages((prev) =>
        updateLastAssistant(prev, (message) => ({
          ...message,
          content: message.content + delta,
        })),
      )
    })
    const offChatDone = window.api.aiOnChatDone(({ reqId, text, error }) => {
      if (reqId !== chatReqRef.current) return
      setMessages((prev) =>
        updateLastAssistant(prev, (message) => ({
          ...message,
          content: text || message.content,
          streaming: false,
          error,
        })),
      )
      setChatBusy(false)
    })
    return () => {
      offTransChunk()
      offTransDone()
      offChatChunk()
      offChatDone()
    }
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, translation, explain])

  const ensureKey = useCallback(async () => {
    const cfg = await window.api.aiGetConfig()
    if (cfg.hasKey) {
      setKeyMissing(false)
      return true
    }
    setKeyMissing(true)
    return false
  }, [])

  const translate = async () => {
    if (!target || !(await ensureKey())) return
    const id = `at${++reqSeq.current}`
    transReqRef.current = id
    setExplain(null)
    setTranslation({ loading: true, text: '' })
    const r = await window.api.aiTranslateStream(target.text, target.context, id)
    if (r.error) {
      setTranslation({ loading: false, text: '', error: r.error })
      return
    }
    if (r.cached) setTranslation({ loading: false, text: r.text })
  }

  const explainText = async () => {
    if (!target || !(await ensureKey())) return
    transReqRef.current = ''
    setTranslation(null)
    setExplain({ loading: true })
    const r = await window.api.aiExplain(target.text, target.context)
    if (!r.ok) {
      setExplain({ loading: false, error: r.error })
      return
    }
    setExplain({ loading: false, data: r.data ?? undefined })
  }

  const send = async () => {
    const question = input.trim()
    if (!target || !question || chatBusy) return
    if (!(await ensureKey())) return

    const history = messages
      .filter((m) => !m.streaming && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }))
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: question },
      { role: 'assistant', content: '', streaming: true },
    ])
    setInput('')
    setChatBusy(true)

    const id = `ac${++reqSeq.current}`
    chatReqRef.current = id
    const r = await window.api.aiChatStream(
      {
        sentence: target.text,
        context: target.context,
        question,
        history,
      },
      id,
    )
    if (r.error) {
      setMessages((prev) =>
        updateLastAssistant(prev, (message) => ({
          ...message,
          streaming: false,
          error: r.error,
        })),
      )
      setChatBusy(false)
    }
  }

  if (!target) return null

  const data = explain?.data
  const keywords = Array.isArray(data?.keywords) ? data.keywords : []

  return (
    <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-[400px] flex-col border-l bg-background shadow-2xl">
      <header className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">精读助手</span>
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} title="关闭">
          <X className="h-4 w-4" />
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4" ref={scrollRef}>
        <div className="rounded-lg border-l-2 border-primary/60 bg-muted/40 px-3 py-2">
          <p className="font-serif text-sm leading-relaxed text-foreground">{target.text}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void translate()}>
            翻译
          </Button>
          <Button size="sm" variant="outline" onClick={() => void explainText()}>
            详解
          </Button>
          <Button size="sm" variant="ghost" onClick={() => speak(target.text)}>
            <SpeakerIcon speaking={speaking} className="mr-1 h-3.5 w-3.5" />
            朗读
          </Button>
        </div>

        {keyMissing && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
            还没有配置 AI API Key。
            <button
              type="button"
              className="ml-1 underline"
              onClick={() => navigate('/settings/capability')}
            >
              去设置
            </button>
          </div>
        )}

        {translation && (
          <section className="rounded-lg border bg-card px-3 py-2">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground">中文译文</p>
            {translation.loading ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在翻译…
              </p>
            ) : translation.error ? (
              <p className="text-sm text-destructive">{translation.error}</p>
            ) : (
              <p className="whitespace-pre-line text-sm leading-relaxed">{translation.text}</p>
            )}
          </section>
        )}

        {explain && (
          <section className="space-y-3 rounded-lg border bg-card px-3 py-3">
            {explain.loading ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> AI 正在分析句子…
              </p>
            ) : explain.error ? (
              <p className="text-sm text-destructive">{explain.error}</p>
            ) : data ? (
              <>
                {data.translation && (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">中文译文</p>
                    <p className="text-sm leading-relaxed">{data.translation}</p>
                  </div>
                )}
                {keywords.length > 0 && (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">关键词</p>
                    <div className="flex flex-wrap gap-1.5">
                      {keywords.map((k, i) => (
                        <span
                          key={`${k.word}-${i}`}
                          className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary"
                          title={k.note || ''}
                        >
                          {k.word}
                          {k.meaning ? ` — ${k.meaning}` : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {data.grammar && (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">语法结构</p>
                    <pre className="whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-xs leading-relaxed">
                      {data.grammar}
                    </pre>
                  </div>
                )}
                {data.context && (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">语境</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">{data.context}</p>
                  </div>
                )}
                {data.pitfalls && (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">易错点</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">{data.pitfalls}</p>
                  </div>
                )}
              </>
            ) : null}
          </section>
        )}

        <div className="space-y-3 border-t pt-3">
          <p className="text-[11px] font-medium text-muted-foreground">继续追问</p>
          {messages.length === 0 && (
            <p className="text-xs leading-relaxed text-muted-foreground/80">
              可以问：这句话为什么用这个时态？某个词在这里是什么意思？换种更自然的说法？
            </p>
          )}
          {messages.map((message, i) => (
            <div
              key={i}
              className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[88%] whitespace-pre-line rounded-lg px-3 py-2 text-sm leading-relaxed ${
                  message.role === 'user'
                    ? 'bg-primary text-primary-foreground'
                    : 'border bg-muted/50 text-foreground'
                }`}
              >
                {message.content}
                {message.streaming && !message.content && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                {message.error && (
                  <span className="mt-1 block text-xs text-rose-400">{message.error}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <footer className="border-t p-3">
        <div className="flex items-center gap-2">
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder="针对这句话提问…"
            disabled={chatBusy}
          />
          <Button
            size="icon"
            className="h-9 w-9 shrink-0"
            disabled={chatBusy || !input.trim()}
            onClick={() => void send()}
            title="发送"
          >
            {chatBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </div>
        <p className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground">
          <Volume2 className="h-3 w-3" /> 回答基于当前句与所选上下文生成
        </p>
      </footer>
    </aside>
  )
}
