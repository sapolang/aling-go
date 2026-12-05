import { useState } from 'react'
import { Loader2, Sparkles, X as XIcon } from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import type { AIExplainState, AITarget, AITranslateState } from './useAIPanel'

/** 后端返回的 AI 错误多为原始网络错误，转成用户可理解的提示 */
function formatAIError(error?: string): string | undefined {
  if (!error) return undefined
  if (/connection refused|dial tcp|ECONNREFUSED|fetch failed/i.test(error)) {
    return 'AI 服务未连接，请检查服务是否已启动、地址配置是否正确'
  }
  if (/timeout|deadline exceeded/i.test(error)) {
    return 'AI 服务响应超时，请稍后重试'
  }
  return error
}

interface AISentencePanelProps {
  aiTarget: AITarget | null
  aiTranslate: AITranslateState | null
  aiExplain: AIExplainState | null
  onTranslate: () => void
  onExplain: () => void
  onCloseTarget: () => void
  onDismissExplain: () => void
}

/** AI 当前句翻译面板与详解全屏画布 */
export default function AISentencePanel({ aiExplain, onDismissExplain }: AISentencePanelProps) {
  return (
    <>
      {/* 全屏黑色遮罩 + 居中详解画布（直接调接口，跳过中间面板） */}
      {(aiExplain?.loading || aiExplain?.data || aiExplain?.error) && (
        <Dialog open onOpenChange={(open) => !open && onDismissExplain()}>
          <DialogContent className="ai-explain-mask" overlayClassName="ai-explain-overlay">
            <AIExplainCanvas explain={aiExplain} onClose={onDismissExplain} />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

// --- 全屏详解画布 ---

interface Keyword {
  word: string
  meaning: string
  note?: string
}

function AIExplainCanvas({ explain, onClose }: { explain: AIExplainState; onClose: () => void }) {
  const [hoverChip, setHoverChip] = useState<Keyword | null>(null)

  if (explain.error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center">
        <div className="text-rose-400 text-lg mb-3">详解生成失败</div>
        <p className="text-sm text-zinc-400 max-w-md">{formatAIError(explain.error)}</p>
        <button
          type="button"
          onClick={onClose}
          className="mt-6 px-4 py-2 text-sm rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
        >
          关闭
        </button>
      </div>
    )
  }

  if (explain.loading || !explain.data) {
    return <ExplainSkeleton />
  }

  const d = explain.data
  const keywords: Keyword[] = Array.isArray(d.keywords) ? d.keywords : []

  return (
    <div className="ai-explain-scroll">
      <div className="ai-explain-wrap">
        {/* 顶部：标题 + 关闭 */}
        <header className="ai-explain-head">
          <div className="flex items-center gap-2 text-zinc-400">
            <Sparkles className="h-4 w-4" />
            <span className="text-xs tracking-wide uppercase">AI 详解</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ai-explain-close"
            aria-label="关闭 (Esc)"
          >
            <XIcon className="h-4 w-4" />
            <span className="text-[11px] tracking-wide text-zinc-500">Esc</span>
          </button>
        </header>

        {/* 原句 — serif 斜体大字号 */}
        {explain.text && <p className="ai-explain-sentence">&ldquo;{explain.text}&rdquo;</p>}

        {/* 译文 — 醒目大卡片 */}
        {d.translation && (
          <section className="ai-explain-translation">
            <div className="ai-explain-translation-label">中文译文</div>
            <p className="ai-explain-translation-text">{d.translation}</p>
          </section>
        )}

        {/* 关键词 chips */}
        {keywords.length > 0 && (
          <section className="ai-explain-section">
            <SectionIcon label="关键词" hint="点击或悬停查看释义" />
            <div className="flex flex-wrap gap-2">
              {keywords.map((k, i) => (
                <div
                  key={i}
                  className="ai-keyword-chip"
                  onMouseEnter={() => setHoverChip(k)}
                  onMouseLeave={() => setHoverChip(null)}
                >
                  <span className="ai-keyword-word">{k.word}</span>
                  <span className="ai-keyword-meaning">— {k.meaning}</span>
                  {hoverChip === k && k.note && <span className="ai-keyword-note">{k.note}</span>}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 下半部分：两列 */}
        <div className="ai-explain-grid">
          {/* 语法结构 */}
          {d.grammar && (
            <section className="ai-explain-section">
              <SectionIcon label="语法结构" hint="拆解主干 / 从句 / 时态" />
              <pre className="ai-explain-grammar">{d.grammar}</pre>
            </section>
          )}

          {/* 语境 + 易错点 */}
          <div className="flex flex-col gap-5">
            {d.context && (
              <section className="ai-explain-section">
                <SectionIcon label="语境" hint="上下文里的作用与语气" />
                <p className="ai-explain-prose">{d.context}</p>
              </section>
            )}
            {d.pitfalls && (
              <section className="ai-explain-section">
                <SectionIcon label="易错点" hint="中文母语者易误读之处" />
                <p className="ai-explain-prose ai-explain-pitfalls">{d.pitfalls}</p>
              </section>
            )}
          </div>
        </div>

        <footer className="ai-explain-footer">
          <span className="text-[11px] text-zinc-500">按 Esc 关闭</span>
        </footer>
      </div>
    </div>
  )
}

function SectionIcon({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between mb-2">
      <h3 className="ai-explain-section-title">{label}</h3>
      {hint && <span className="text-[11px] text-zinc-600">{hint}</span>}
    </div>
  )
}

function ExplainSkeleton() {
  return (
    <div className="ai-explain-scroll">
      <div className="ai-explain-wrap animate-pulse">
        <div className="h-3 w-24 bg-zinc-800 rounded mb-6" />
        <div className="h-6 w-3/4 bg-zinc-800 rounded mb-10" />
        <div className="h-28 bg-zinc-800 rounded-lg mb-6" />
        <div className="h-4 w-32 bg-zinc-800 rounded mb-3" />
        <div className="flex gap-2 mb-8">
          <div className="h-7 w-20 bg-zinc-800 rounded-full" />
          <div className="h-7 w-28 bg-zinc-800 rounded-full" />
          <div className="h-7 w-16 bg-zinc-800 rounded-full" />
          <div className="h-7 w-24 bg-zinc-800 rounded-full" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="h-40 bg-zinc-800 rounded" />
          <div className="flex flex-col gap-4">
            <div className="h-16 bg-zinc-800 rounded" />
            <div className="h-16 bg-zinc-800 rounded" />
          </div>
        </div>
        <div className="flex items-center gap-2 text-zinc-500 mt-8">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span className="text-xs">AI 正在分析句子...</span>
        </div>
      </div>
    </div>
  )
}
