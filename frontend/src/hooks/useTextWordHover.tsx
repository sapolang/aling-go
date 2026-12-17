import { useCallback, useRef, useState, type ReactNode } from 'react'

interface HoverState {
  word: string
  sentence: string
  anchor: DOMRect
}

export interface TextWordHoverHandle {
  hover: HoverState | null
  selectedWord: string
  currentSentence: string
  showLookup: boolean
  renderWords: (text: string, sentence: string, keyPrefix: string) => ReactNode
  /** 给 PDF 文本层这类非 React 渲染的文字定位查词卡片（单击触发） */
  scheduleHover: (word: string, sentence: string, target: HTMLElement | DOMRect) => void
  handleWordClick: (word: string, sentence: string) => void
  cancelHover: () => void
  scheduleHideHover: () => void
  keepHover: () => void
  closeLookup: () => void
}

interface UseTextWordHoverOptions {
  /** 生词本中的词在正文里高亮；PDF 文本层由 pdf.js 渲染，不需要 */
  isSavedWord?: (word: string) => boolean
  /** 点击单词准备查词时调用，精听页可在这里暂停朗读 */
  onWordOpen?: () => void
  /**
   * 查词卡片触发方式：
   * - 'hover'：悬停 150ms 弹出
   * - 'click'：单击弹出，不会在连续滚动时误弹（默认）
   */
  trigger?: 'hover' | 'click'
}

/**
 * 与播放页字幕相同的查词交互，但不依赖播放器 store / media 元素。
 * 触发方式由 trigger 决定，默认单击，避免鼠标划过或连续滚动时误弹查词卡。
 * 点击详情弹窗（showLookup/handleWordClick 等）仍供网页阅读器等页面使用。
 */
export function useTextWordHover({
  isSavedWord = () => false,
  onWordOpen,
  trigger = 'click',
}: UseTextWordHoverOptions): TextWordHoverHandle {
  const [selectedWord, setSelectedWord] = useState('')
  const [currentSentence, setCurrentSentence] = useState('')
  const [hover, setHover] = useState<HoverState | null>(null)
  const [showLookup, setShowLookup] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearShowTimer = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }, [])

  const cancelHover = useCallback(() => {
    clearShowTimer()
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = null
    setHover(null)
  }, [clearShowTimer])

  /**
   * 弹出查词卡片：hover 模式延迟 150ms（避免划过误弹），click 模式立即弹出。
   * PDF 文本层传入的是 DOMRect（无 getBoundingClientRect），网页词是 HTMLElement。
   */
  const scheduleHover = useCallback(
    (word: string, sentence: string, target: HTMLElement | DOMRect) => {
      const clean = word.replace(/[^a-zA-Z0-9\-']/g, '')
      if (clean.length < 2) return
      clearShowTimer()
      if (hideTimer.current) clearTimeout(hideTimer.current)
      hideTimer.current = null
      const anchor = 'getBoundingClientRect' in target ? target.getBoundingClientRect() : target
      const show = () => setHover({ word: clean, sentence, anchor })
      if (trigger === 'hover') {
        hoverTimer.current = setTimeout(show, 150)
      } else {
        show()
      }
    },
    [clearShowTimer, trigger],
  )

  const scheduleHideHover = useCallback(() => {
    clearShowTimer()
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      setHover(null)
    }, 250)
  }, [clearShowTimer])

  const keepHover = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
  }, [])

  const handleWordClick = useCallback(
    (word: string, sentence: string) => {
      const clean = word.replace(/[^a-zA-Z0-9\-']/g, '')
      if (!clean) return
      onWordOpen?.()
      cancelHover()
      setSelectedWord(clean)
      setCurrentSentence(sentence)
      setShowLookup(true)
    },
    [cancelHover, onWordOpen],
  )

  const renderWords = useCallback(
    (text: string, sentence: string, keyPrefix: string) =>
      text.split(/(\s+)/).map((part, i) => {
        const clean = part.replace(/[^a-zA-Z0-9\-']/g, '')
        if (clean.length > 1) {
          return (
            <span
              key={`${keyPrefix}-${i}`}
              className={`pdf-word ${isSavedWord(part) ? 'is-saved' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                onWordOpen?.()
                scheduleHover(part, sentence, e.currentTarget)
              }}
            >
              {part}
            </span>
          )
        }
        return <span key={`${keyPrefix}-${i}`}>{part}</span>
      }),
    [onWordOpen, scheduleHover, isSavedWord],
  )

  return {
    hover,
    selectedWord,
    currentSentence,
    showLookup,
    renderWords,
    scheduleHover,
    handleWordClick,
    cancelHover,
    scheduleHideHover,
    keepHover,
    closeLookup: () => setShowLookup(false),
  }
}
