import { useCallback, useEffect, useRef, useState } from 'react'

// 与后端 SubtitleTranslateBatchSize 一致：一次请求翻一块，缓存按块命中
const BLOCK = 30

// 已是中文的句子不再送翻，避免重复计费
const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\u3040-\u30ff\uac00-\ud7af]/

interface ListeningTranslationOptions {
  /** 全文逐句英文文本 */
  sentences: string[]
  /** 文档标识，变化时清空译文与队列 */
  sourceKey: string
  /** 当前播放句的下标 */
  currentIndex: number
  /** 仅在听力阶段翻译 */
  enabled: boolean
}

/**
 * PDF/网页听力模式的逐句中文翻译。
 *
 * 复用后端 TranslateBatch（按句子数组整批翻译 + AI 缓存），不写字幕缓存：
 * 听力句子来自 PDF/网页解析，重开时重新解析即可，AI 缓存已按句子内容去重计费。
 *
 * 调度与播放器边播边翻一致：当前句所在块进高优先级队列，播放头之前的遗漏块
 * 低优先级补齐；串行执行，切文档/回退时复位并让在途结果失效。
 */
export function useListeningTranslation({
  sentences,
  sourceKey,
  currentIndex,
  enabled,
}: ListeningTranslationOptions): string[] {
  const [translations, setTranslations] = useState<string[]>([])
  const sentencesRef = useRef(sentences)
  sentencesRef.current = sentences
  const translationsRef = useRef<string[]>([])
  const requestedRef = useRef<Set<number>>(new Set())
  const queueRef = useRef<number[]>([])
  const runningRef = useRef(false)
  const runRef = useRef(0)
  const hasKeyRef = useRef<boolean | null>(null)
  // 间接引用 pump，避免 useCallback 内自递归破坏 React Compiler 的 memoization
  const pumpRef = useRef<() => void>(() => {})

  const needsWork = useCallback((start: number, end: number) => {
    const list = sentencesRef.current
    const cur = translationsRef.current
    for (let i = start; i < end && i < list.length; i++) {
      const text = (list[i] ?? '').trim()
      if (!text || CJK_RE.test(text)) continue
      if (!(cur[i] ?? '').trim()) return true
    }
    return false
  }, [])

  const pump = useCallback(async () => {
    if (runningRef.current) return
    const run = runRef.current
    runningRef.current = true
    try {
      while (queueRef.current.length > 0 && run === runRef.current) {
        const block = queueRef.current.shift() as number
        if (requestedRef.current.has(block)) continue
        requestedRef.current.add(block)

        const list = sentencesRef.current
        const start = block * BLOCK
        const end = Math.min(start + BLOCK, list.length)
        if (start >= end) continue
        const texts: string[] = []
        const indices: number[] = []
        for (let i = start; i < end; i++) {
          const text = (list[i] ?? '').trim()
          if (!text || CJK_RE.test(text)) continue
          if ((translationsRef.current[i] ?? '').trim()) continue
          texts.push(text)
          indices.push(i)
        }
        if (texts.length === 0) continue

        if (hasKeyRef.current === null) {
          try {
            const cfg = await window.api.aiGetConfig()
            if (run !== runRef.current) return
            hasKeyRef.current = cfg.hasKey
          } catch {
            hasKeyRef.current = false
          }
        }
        if (!hasKeyRef.current) {
          queueRef.current = []
          return
        }

        try {
          const out = await window.api.aiTranslateBatch(texts)
          if (run !== runRef.current) return
          if (out.length !== texts.length) continue
          const next = [...translationsRef.current]
          indices.forEach((idx, k) => {
            next[idx] = out[k] ?? ''
          })
          translationsRef.current = next
          setTranslations(next)
        } catch {
          // 低优先级翻译失败静默跳过，块已标记，不反复请求
        }
      }
    } finally {
      runningRef.current = false
      // 复位期间新入队的任务由这里接手
      if (queueRef.current.length > 0) pumpRef.current()
    }
  }, [])
  useEffect(() => {
    pumpRef.current = () => void pump()
  }, [pump])

  const enqueue = useCallback(
    (block: number, high: boolean) => {
      if (requestedRef.current.has(block) || queueRef.current.includes(block)) return
      if (high) queueRef.current.unshift(block)
      else queueRef.current.push(block)
      void pump()
    },
    [pump],
  )

  // 切文档：清空译文、队列与已请求标记，让在途结果失效
  useEffect(() => {
    runRef.current += 1
    translationsRef.current = []
    requestedRef.current = new Set()
    queueRef.current = []
    hasKeyRef.current = null
    setTranslations([])
  }, [sourceKey])

  // 当前句所在块优先翻译
  useEffect(() => {
    if (!enabled || sentences.length === 0) return
    enqueue(Math.floor(currentIndex / BLOCK), true)
  }, [enabled, currentIndex, sentences.length, enqueue])

  // 当前窗口处理完后，低优先级补齐播放头之前的遗漏块
  useEffect(() => {
    if (!enabled || sentences.length === 0) return
    const timer = setTimeout(() => {
      const curBlock = Math.floor(currentIndex / BLOCK)
      for (let b = 0; b < curBlock; b++) {
        if (
          !requestedRef.current.has(b) &&
          !queueRef.current.includes(b) &&
          needsWork(b * BLOCK, (b + 1) * BLOCK)
        ) {
          enqueue(b, false)
          break
        }
      }
    }, 300)
    return () => clearTimeout(timer)
  }, [enabled, currentIndex, sentences.length, translations, enqueue, needsWork])

  return translations
}
