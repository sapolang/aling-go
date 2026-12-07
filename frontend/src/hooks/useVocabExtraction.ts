import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWordStore } from '@/stores/wordStore'

// 与后端一次请求的容量匹配：20 句一块，块间让出事件循环并更新进度
const BLOCK_SIZE = 20
const EMPTY_PROGRESS = { done: 0, total: 0 }

/** 整理出的一个候选词/表达（已跨句合并、已标记是否在生词库） */
export interface VocabCandidate {
  /** 归一化后的去重 key（小写，简单词形合并） */
  key: string
  /** 展示用词或短语，保留首次出现的大小写 */
  word: string
  meaning: string
  note: string
  type: 'word' | 'phrase'
  example: string
  /** 首次出现所在句子的下标 */
  sentenceIndex: number
  /** 在材料中出现的次数 */
  count: number
  inLibrary: boolean
}

export interface VocabProgress {
  done: number
  total: number
}

type RawCandidate = Omit<VocabCandidate, 'inLibrary'>

interface SentenceRef {
  text: string
  index: number
}

/**
 * 简单的词形归一：仅合并复数/过去式等常见屈折形式，不做词形还原。
 * 短语（含空格）只做小写归一，避免把搭配拆错。
 */
function singularize(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && word.endsWith('ied')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1)
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2)
  return word
}

export function normalizeTermKey(term: string): string {
  const lower = term.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!lower) return ''
  if (lower.includes(' ')) return lower
  return singularize(lower.replace(/'s$/, ''))
}

function sortCandidates(list: RawCandidate[]): RawCandidate[] {
  return [...list].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count
    const ta = a.type === 'word' ? 0 : 1
    const tb = b.type === 'word' ? 0 : 1
    if (ta !== tb) return ta - tb
    return a.word.localeCompare(b.word)
  })
}

/** 从材料标识生成来源标签，用作生词的 tags。 */
function tagFromSourceKey(sourceKey: string): string {
  const raw = sourceKey.trim()
  if (!raw) return '词汇整理'
  let name = raw
  try {
    if (/^https?:\/\//i.test(raw)) name = new URL(raw).hostname
  } catch {
    // 非法 URL 就按普通路径处理
  }
  name = name.split(/[\\/]/).filter(Boolean).pop() || raw
  name = name.replace(/\.[^.]+$/, '').trim()
  return name ? name.slice(0, 24) : '词汇整理'
}

function collectBlock(
  block: SentenceRef[],
  data:
    | (
        { word?: string; meaning?: string; note?: string; type?: string; example?: string }[] | null
      )[]
    | null,
  acc: Map<string, RawCandidate>,
) {
  const rows = data ?? []
  rows.forEach((items, i) => {
    const sentence = block[i]
    for (const item of items ?? []) {
      const word = (item.word ?? '').trim().replace(/\s+/g, ' ')
      const key = normalizeTermKey(word)
      if (!key) continue
      const meaning = (item.meaning ?? '').trim()
      const note = (item.note ?? '').trim()
      const existing = acc.get(key)
      if (existing) {
        existing.count += 1
        if (!existing.meaning && meaning) existing.meaning = meaning
        if (!existing.note && note) existing.note = note
        continue
      }
      acc.set(key, {
        key,
        word,
        meaning,
        note,
        type: item.type === 'phrase' ? 'phrase' : 'word',
        example: (item.example ?? '').trim() || sentence?.text || '',
        sentenceIndex: sentence?.index ?? -1,
        count: 1,
      })
    }
  })
}

/**
 * 从材料句子批量整理生词与常用表达。
 *
 * - 按 20 句分块串行调用后端 ExtractVocab，块间让出事件循环并更新进度；
 * - 跨句按归一化 key 合并、累计次数，例句保留首次出现；
 * - 用生词库现有词表标记 inLibrary（大小写不敏感）；
 * - 用 run 守卫让切换材料/关闭面板后的旧结果失效；
 * - 只有用户勾选后才写入生词库，已在库的词不会重复插入。
 */
export function useVocabExtraction() {
  const words = useWordStore((s) => s.words)
  const [rawCandidates, setRawCandidates] = useState<RawCandidate[]>([])
  const [progress, setProgress] = useState<VocabProgress>(EMPTY_PROGRESS)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const runRef = useRef(0)
  const sourceKeyRef = useRef('')

  // 卸载时作废在途结果，避免对已卸载组件 setState
  useEffect(() => {
    return () => {
      runRef.current += 1
    }
  }, [])

  const candidates = useMemo<VocabCandidate[]>(() => {
    const library = new Set<string>()
    for (const w of words) {
      const key = normalizeTermKey(w.word)
      if (key) library.add(key)
    }
    return rawCandidates.map((c) => ({ ...c, inLibrary: library.has(c.key) }))
  }, [rawCandidates, words])

  const extract = useCallback(async (sentences: string[], sourceKey: string) => {
    const run = ++runRef.current
    sourceKeyRef.current = sourceKey
    const items: SentenceRef[] = []
    sentences.forEach((text, index) => {
      const trimmed = text.trim()
      if (trimmed) items.push({ text: trimmed, index })
    })

    setRawCandidates([])
    setProgress({ done: 0, total: items.length })
    setError(null)
    setLoading(true)
    try {
      // 面板可能先于词库页打开，确保查重用的词表已加载
      const store = useWordStore.getState()
      if (store.words.length === 0) await store.loadWords()
      if (runRef.current !== run) return

      const cfg = await window.api.aiGetConfig()
      if (runRef.current !== run) return
      if (!cfg.hasKey) {
        setError('未配置 AI Key，无法整理生词。请先在设置中填写 API Key。')
        return
      }
      if (items.length === 0) {
        setError('没有可整理的英文句子')
        return
      }

      const acc = new Map<string, RawCandidate>()
      let done = 0
      for (let start = 0; start < items.length; start += BLOCK_SIZE) {
        const block = items.slice(start, start + BLOCK_SIZE)
        const res = await window.api.aiExtractVocab(block.map((s) => s.text))
        if (runRef.current !== run) return
        if (!res.ok) {
          setError(res.error || '词汇整理失败，请稍后重试')
          return
        }
        collectBlock(block, res.data, acc)
        done += block.length
        setRawCandidates(sortCandidates([...acc.values()]))
        setProgress({ done, total: items.length })
        // 块间让出事件循环，保持界面响应
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (runRef.current !== run) return
      }
    } catch (e) {
      if (runRef.current === run) {
        setError(e instanceof Error ? e.message : '词汇整理失败，请稍后重试')
      }
    } finally {
      if (runRef.current === run) setLoading(false)
    }
  }, [])

  const addSelected = useCallback(
    async (keys: string[]) => {
      const chosen = new Set(keys)
      const store = useWordStore.getState()
      const existing = new Set<string>()
      for (const w of store.words) {
        const key = normalizeTermKey(w.word)
        if (key) existing.add(key)
      }
      const list = rawCandidates.filter((c) => chosen.has(c.key) && !existing.has(c.key))
      if (list.length === 0) return 0

      const tag = tagFromSourceKey(sourceKeyRef.current)
      const today = new Date().toISOString().split('T')[0]
      let added = 0
      for (const c of list) {
        try {
          await store.addWord({
            word: c.word,
            definition: c.meaning,
            phonetic: '',
            example: c.note ? `${c.example}\n${c.note}` : c.example,
            tags: tag,
            level: 1,
            next_review: today,
            repetitions: 0,
            efactor: 2.5,
            interval: 0,
          })
          added += 1
        } catch {
          // 单个词入库失败不影响其余候选
        }
      }
      // addWord 内部的刷新不等待，这里确保词库列表已更新
      await useWordStore.getState().loadWords()
      return added
    },
    [rawCandidates],
  )

  const reset = useCallback(() => {
    runRef.current += 1
    sourceKeyRef.current = ''
    setRawCandidates([])
    setProgress(EMPTY_PROGRESS)
    setError(null)
    setLoading(false)
  }, [])

  return { candidates, extract, addSelected, progress, loading, error, reset }
}
