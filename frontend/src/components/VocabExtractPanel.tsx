import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  CATEGORY_ORDER,
  LEVEL_ORDER,
  useVocabExtraction,
  type VocabCandidate,
  type VocabCategory,
} from '@/hooks/useVocabExtraction'
import { speak } from '@/lib/tts'
import { cn } from '@/lib/utils'

interface VocabExtractPanelProps {
  /** 材料句子，顺序与页面展示一致 */
  sentences: string[]
  /** 材料标识，用于来源标签和切换材料时作废旧结果 */
  sourceKey: string
  /** 弹窗标题，默认「整理生词 / 表达」 */
  title?: string
  /** 成功加入生词库后的回调 */
  onAdded?: (count: number) => void
  /** 触发按钮额外样式，用于适配各页面工具栏高度 */
  className?: string
}

const CATEGORY_LABELS: Record<VocabCategory, string> = {
  general: 'CEFR 分级障碍词',
  domain: '领域重要专题词汇',
  phrase: '常用表达与固定短语',
}

const EMPTY_DESELECTED: ReadonlySet<string> = new Set()

function CandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  candidate: VocabCandidate
  checked: boolean
  onToggle: (key: string) => void
}) {
  return (
    <li
      className={cn(
        'grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1.2fr)] items-start gap-3 rounded-md border p-2.5 transition-colors',
        candidate.inLibrary ? 'bg-muted/40 opacity-80' : 'hover:bg-accent/40',
      )}
    >
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed"
        checked={checked}
        disabled={candidate.inLibrary}
        onChange={() => onToggle(candidate.key)}
        aria-label={`选择 ${candidate.word}`}
      />
      <div className="min-w-0">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-sm font-semibold hover:text-primary"
          onClick={() => speak(candidate.word)}
          title="朗读"
        >
          {candidate.word}
          <Volume2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
        {candidate.inLibrary && <span className="ml-1 text-xs text-muted-foreground">已在库</span>}
        {candidate.count > 1 && (
          <span className="ml-1 text-xs text-muted-foreground">×{candidate.count}</span>
        )}
      </div>
      <span className="whitespace-nowrap pt-0.5 text-xs text-muted-foreground">
        {candidate.pos || '—'}
      </span>
      <div className="min-w-0 text-sm">
        <p className="break-words">{candidate.meaning || '—'}</p>
        {candidate.example && (
          <p
            className="mt-0.5 line-clamp-1 text-xs text-muted-foreground"
            title={candidate.example}
          >
            {candidate.example}
          </p>
        )}
      </div>
    </li>
  )
}

/**
 * 通用生词/表达整理面板：三个材料页共用。
 * 抽取结果只作为候选，用户勾选后才写入生词库。
 */
export function VocabExtractPanel({
  sentences,
  sourceKey,
  title = '整理生词 / 表达',
  onAdded,
  className,
}: VocabExtractPanelProps) {
  const { candidates, extract, addSelected, progress, loading, error, reset } = useVocabExtraction()
  const [open, setOpen] = useState(false)
  // 记录「用户取消勾选」的 key，默认勾选即「不在 deselected 里」，无需 effect 批量勾选
  const [selection, setSelection] = useState<{ sourceKey: string; deselected: Set<string> }>(
    () => ({ sourceKey, deselected: new Set() }),
  )
  const [adding, setAdding] = useState(false)
  const [addResult, setAddResult] = useState<{
    sourceKey: string
    added: number
    error: string | null
  }>(() => ({ sourceKey, added: 0, error: null }))
  const openRef = useRef(false)
  const sentencesRef = useRef(sentences)
  const extractRef = useRef(extract)

  useEffect(() => {
    sentencesRef.current = sentences
  }, [sentences])
  useEffect(() => {
    extractRef.current = extract
  }, [extract])
  useEffect(() => {
    openRef.current = open
  }, [open])

  // 材料切换时 state 里的旧 sourceKey 自然失配，直接按初始值渲染，
  // 不在 render 期 setState（StrictMode 下会 double-invoke）。
  const currentSelection = selection.sourceKey === sourceKey ? selection : null
  const currentAddResult = addResult.sourceKey === sourceKey ? addResult : null
  const deselected = currentSelection?.deselected ?? EMPTY_DESELECTED
  const added = currentAddResult?.added ?? 0
  const addError = currentAddResult?.error ?? null

  const resetLocal = useCallback(() => {
    setSelection({ sourceKey, deselected: new Set() })
    setAddResult({ sourceKey, added: 0, error: null })
  }, [sourceKey])

  // 面板打开时切换材料：按新材料重新抽取（hook 的 run 守卫会作废旧结果）
  useEffect(() => {
    if (!openRef.current) return
    void extractRef.current(sentencesRef.current, sourceKey)
  }, [sourceKey])

  const start = useCallback(async () => {
    setOpen(true)
    resetLocal()
    await extractRef.current(sentencesRef.current, sourceKey)
  }, [resetLocal, sourceKey])

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next)
      if (!next) {
        reset()
        resetLocal()
      }
    },
    [reset, resetLocal],
  )

  const selectable = candidates.filter((c) => !c.inLibrary)
  const selectedCount = selectable.filter((c) => !deselected.has(c.key)).length
  const allSelected = selectable.length > 0 && selectedCount === selectable.length
  // 三个板块：general 按 CEFR 等级细分，domain/phrase 各一个板块。
  const sections = useMemo(() => {
    const byCategory = new Map<VocabCategory, VocabCandidate[]>()
    for (const candidate of candidates) {
      const list = byCategory.get(candidate.category) ?? []
      list.push(candidate)
      byCategory.set(candidate.category, list)
    }
    const out: { key: string; label: string; items: VocabCandidate[] }[] = []
    for (const category of CATEGORY_ORDER) {
      const list = byCategory.get(category)
      if (!list || list.length === 0) continue
      if (category === 'general') {
        for (const level of LEVEL_ORDER) {
          const items = list.filter((c) => c.level === level)
          if (items.length > 0) {
            out.push({
              key: `general-${level}`,
              label: `${CATEGORY_LABELS.general} · ${level}`,
              items,
            })
          }
        }
        const ungraded = list.filter((c) => !c.level)
        if (ungraded.length > 0) {
          out.push({
            key: 'general-ungraded',
            label: `${CATEGORY_LABELS.general} · 未分级`,
            items: ungraded,
          })
        }
      } else {
        out.push({ key: category, label: CATEGORY_LABELS[category], items: list })
      }
    }
    return out
  }, [candidates])

  const toggle = useCallback(
    (key: string) => {
      setSelection((prev) => {
        const next = new Set(prev.deselected)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return { sourceKey, deselected: next }
      })
    },
    [sourceKey],
  )

  const selectAll = () => setSelection({ sourceKey, deselected: new Set() })
  const invert = () =>
    setSelection({
      sourceKey,
      deselected: new Set(selectable.filter((c) => !deselected.has(c.key)).map((c) => c.key)),
    })

  const handleAdd = async () => {
    const keys = selectable.filter((c) => !deselected.has(c.key)).map((c) => c.key)
    if (keys.length === 0) return
    setAdding(true)
    setAddResult({ sourceKey, added: 0, error: null })
    try {
      const count = await addSelected(keys)
      setAddResult({
        sourceKey,
        added: count,
        error: count === 0 ? '所选词汇已在生词库中，没有新增。' : null,
      })
      onAdded?.(count)
    } catch (e) {
      setAddResult({
        sourceKey,
        added: 0,
        error: e instanceof Error ? e.message : '加入生词库失败，请稍后重试',
      })
    } finally {
      setAdding(false)
    }
  }

  const done = added > 0
  const empty = !loading && !error && candidates.length === 0

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={className}
        onClick={() => void start()}
        disabled={loading}
      >
        {loading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
        {loading ? '正在整理…' : title}
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {loading
                ? progress.done > 0
                  ? `已处理 ${progress.done} / ${progress.total} 句，正在整理…`
                  : `正在整理 ${progress.total} 句材料…`
                : '勾选要加入生词库的单词或表达，已在库中的不会重复加入。'}
            </DialogDescription>
          </DialogHeader>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
              {!loading && (
                <Button
                  variant="link"
                  size="sm"
                  className="ml-2 h-auto p-0 text-destructive"
                  onClick={() => void start()}
                >
                  重试
                </Button>
              )}
            </div>
          )}

          <div className="min-h-24 flex-1 overflow-y-auto pr-1">
            {loading && candidates.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在整理词汇…
              </div>
            )}
            {empty && !addError && (
              <p className="py-10 text-center text-sm text-muted-foreground">
                没有整理出可加入生词库的词汇。
              </p>
            )}
            {sections.map((section) => (
              <section key={section.key} className="mb-5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">{section.label}</span>
                  <span className="text-xs text-muted-foreground">{section.items.length}</span>
                </div>
                <div className="mb-1.5 grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1.2fr)] gap-3 px-2.5 text-xs text-muted-foreground">
                  <span />
                  <span>{section.key.startsWith('general') ? '单词' : '词条'}</span>
                  <span>词性</span>
                  <span>文中中文释义</span>
                </div>
                <ul className="space-y-1.5">
                  {section.items.map((c) => (
                    <CandidateRow
                      key={c.key}
                      candidate={c}
                      checked={!c.inLibrary && !deselected.has(c.key)}
                      onToggle={toggle}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <DialogFooter className="items-center gap-2 sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={selectAll}
                disabled={selectable.length === 0}
              >
                {allSelected ? '已全选' : '全选'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={invert}
                disabled={selectable.length === 0}
              >
                反选
              </Button>
              {addError && <span className="text-xs text-destructive">{addError}</span>}
              {done && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400">
                  已加入 {added} 个，可在生词本查看。
                </span>
              )}
            </div>
            <Button
              size="sm"
              onClick={() => void handleAdd()}
              disabled={adding || done || selectedCount === 0}
            >
              {adding ? '正在加入…' : done ? `已加入 ${added} 个` : `加入生词库 (${selectedCount})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
