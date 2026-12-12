import type { RefObject } from 'react'
import type { CharState, Mode } from './utils'
import { sentenceAt } from './utils'

interface TextRenderProps {
  sentenceHighlight: { start: number; end: number } | null
  cursorRef: RefObject<HTMLSpanElement>
  lines: { start: number; end: number; text: string }[]
  translations: Record<number, string>
  charStates: CharState[]
  savedWordMark: string
  isSavedWord: (word: string) => boolean
  scheduleHover: (word: string, sentence: string, el: HTMLElement) => void
  scheduleHideHover: () => void
  handleWordClick: (word: string, sentence: string) => void
  sourceText: string
  typed: string
  mode: Mode
}

// 打字练习的文本渲染：跟打逐字着色 / 默写揭示，连同查词悬停交互一并内聚在此。
export function TextRender(props: TextRenderProps) {
  const {
    sentenceHighlight,
    cursorRef,
    lines,
    translations,
    charStates,
    savedWordMark,
    isSavedWord,
    scheduleHover,
    scheduleHideHover,
    handleWordClick,
    sourceText,
    typed,
    mode,
  } = props

  const renderChar = (cs: CharState, key: number, saved = false) => {
    // 生词句导航定位到的句子范围给短暂底色（错字保持红色背景）
    const hl =
      sentenceHighlight !== null && key >= sentenceHighlight.start && key < sentenceHighlight.end
    const hlClass =
      hl && cs.status !== 'wrong' ? ' bg-amber-200/70 dark:bg-amber-500/25 rounded' : ''
    return (
      <span
        key={key}
        ref={cs.status === 'current' ? cursorRef : undefined}
        className={
          (cs.status === 'wrong'
            ? 'bg-red-200 dark:bg-red-800 text-red-800 dark:text-red-200 rounded'
            : cs.status === 'correct'
              ? saved
                ? 'text-amber-500'
                : 'text-muted-foreground'
              : cs.status === 'current'
                ? `border-b-2 border-blue-500 ${saved ? 'text-amber-500' : 'text-foreground'}`
                : saved
                  ? 'text-amber-500'
                  : 'text-foreground') + hlClass
        }
      >
        {cs.char === ' ' && cs.status === 'current' ? '␣' : cs.char}
      </span>
    )
  }

  // Render character display for follow mode
  const renderFollowText = () => (
    <div className="font-mono text-2xl select-none">
      {lines.map((line, li) => {
        const translation = translations[li]?.trim()
        if (!line.text.trim()) return <div key={li} className="h-3" data-line={li} />
        // 把行内字符按空格聚成单词 token，单词整体可悬停查词，字符仍独立着色
        const slice = charStates.slice(line.start, line.end)
        const tokens: { word: boolean; start: number; chars: CharState[] }[] = []
        slice.forEach((cs, i) => {
          const isWordChar = !/\s/.test(cs.char)
          const last = tokens[tokens.length - 1]
          if (isWordChar && last && last.word) {
            last.chars.push(cs)
          } else {
            tokens.push({ word: isWordChar, start: line.start + i, chars: [cs] })
          }
        })
        return (
          <div key={li} className="mb-1" data-line={li}>
            <div
              className="whitespace-pre-wrap break-words leading-normal"
              style={{ letterSpacing: '0.05em' }}
            >
              {tokens.map((tok, ti) => {
                if (!tok.word) {
                  return tok.chars.map((cs, i) => renderChar(cs, tok.start + i))
                }
                const raw = tok.chars.map((c) => c.char).join('')
                const clean = raw.replace(/[^a-zA-Z0-9\-']/g, '')
                const saved = clean.length > 1 && isSavedWord(raw)
                if (clean.length < 2) {
                  return (
                    <span key={ti}>
                      {tok.chars.map((cs, i) => renderChar(cs, tok.start + i, saved))}
                    </span>
                  )
                }
                return (
                  <span
                    key={ti}
                    className={`${saved ? savedWordMark + ' ' : ''}cursor-pointer rounded hover:bg-muted`}
                    onMouseEnter={(e) => scheduleHover(raw, line.text, e.currentTarget)}
                    onMouseLeave={scheduleHideHover}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleWordClick(raw, line.text)
                    }}
                  >
                    {tok.chars.map((cs, i) => renderChar(cs, tok.start + i, saved))}
                  </span>
                )
              })}
            </div>
            {translation && (
              <div className="font-sans text-[17px] leading-snug text-muted-foreground whitespace-pre-wrap">
                {translation}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )

  // Render dictation mode: typed words with reveal
  const renderDictationText = () => {
    const originalWords = sourceText.split(/(\s+)/)
    let typedPos = 0
    const typedWords = typed.split(/(\s+)/)

    return (
      <div className="font-mono text-xl leading-relaxed whitespace-pre-wrap break-words select-none">
        {/* Show already typed words */}
        {typedWords.map((tw, i) => {
          const startPos = typedPos
          typedPos += tw.length
          const ow = originalWords[i]
          const isSpace = /^\s+$/.test(tw)
          if (isSpace) return <span key={i}>{tw}</span>
          const lookupSource = ow || tw
          const clean = lookupSource.replace(/[^a-zA-Z0-9\-']/g, '')
          const saved = clean.length > 1 && isSavedWord(lookupSource)
          const sentence = sentenceAt(sourceText, startPos)
          if (!ow)
            return (
              <span key={i} className="text-muted-foreground">
                {tw}
              </span>
            )
          const matched = ow.toLowerCase() === tw.toLowerCase()
          // 生词句导航定位到的句子范围给短暂底色
          const hl =
            sentenceHighlight !== null &&
            startPos >= sentenceHighlight.start &&
            startPos < sentenceHighlight.end
          // 默写模式保留对错配色，收藏词用点状下划线标示
          const interactive =
            clean.length > 1
              ? {
                  onMouseEnter: (e: React.MouseEvent<HTMLElement>) =>
                    scheduleHover(lookupSource, sentence, e.currentTarget),
                  onMouseLeave: scheduleHideHover,
                  onClick: (e: React.MouseEvent<HTMLElement>) => {
                    e.stopPropagation()
                    handleWordClick(lookupSource, sentence)
                  },
                }
              : {}
          return (
            <span
              key={i}
              className={`${
                matched ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'
              } ${saved ? 'underline decoration-dotted underline-offset-2 ' : ''}${
                clean.length > 1 ? 'cursor-pointer hover:underline' : ''
              }${hl ? ' bg-amber-200/70 dark:bg-amber-500/25 rounded' : ''}`}
              {...interactive}
            >
              {matched ? tw : <span className="line-through mr-1">{tw}</span>}
              {!matched && <span className="text-green-600 text-xs align-super">{ow}</span>}
            </span>
          )
        })}
        {/* Show cursor for remaining */}
        {typed.length < sourceText.length && (
          <span ref={cursorRef} className="border-b-2 border-blue-500 animate-pulse">
            &nbsp;
          </span>
        )}
        {/* Show remaining as hidden */}
        {mode === 'dictation' && (
          <span className="text-muted-foreground/20">
            {'█'.repeat(Math.min(200, sourceText.length - typed.length))}
          </span>
        )}
      </div>
    )
  }

  return mode === 'follow' ? renderFollowText() : renderDictationText()
}
