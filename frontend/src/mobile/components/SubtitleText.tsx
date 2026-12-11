import { lookupWordProps, useWordLookup } from '../lib/wordLookup'

// 字幕文本按换行拆成原文与译文：翻译过的字幕是 "原文\n译文"，
// 前半句用正常字重，译文用弱化样式独占一行，避免整段挤在一起。
export function SubtitleText({ text, focus = false }: { text: string; focus?: boolean }) {
  const openLookup = useWordLookup()
  const [original, ...rest] = text.split('\n')
  const translation = rest.join('\n').trim()
  return (
    <span className={focus ? 'm-subtitle-text m-subtitle-text-focus' : 'm-subtitle-text'}>
      <span className="m-subtitle-original">
        {original.split(/(\s+)/).map((part, i) => {
          const clean = part.replace(/[^a-zA-Z\-']/g, '')
          if (clean.length < 2) return <span key={i}>{part}</span>
          return (
            <span
              key={i}
              className="m-lookup-word"
              {...lookupWordProps(() => openLookup(clean, original))}
            >
              {part}
            </span>
          )
        })}
      </span>
      {translation && <span className="m-subtitle-translation">{translation}</span>}
    </span>
  )
}
