import { Fragment, type ReactNode } from 'react'
import type { ReadAloudParagraph } from '@/hooks/usePdfReadAloud'
import type { WebArticleBlock, WebArticleSentence } from '@/types/api'

// 块类型 → HTML 标签。h1/h2/h3 对应文章各级标题，列表项用 p + CSS 圆点。
export const BLOCK_TAGS: Record<string, 'h1' | 'h2' | 'h3' | 'p' | 'blockquote'> = {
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

export const LOCAL_VOICES = [
  { id: 'en_US-lessac-medium', name: 'Lessac · 美式女声（推荐）' },
  { id: 'en_US-amy-medium', name: 'Amy · 美式女声' },
  { id: 'en_GB-alan-medium', name: 'Alan · 英式男声' },
]

export const ENGINE_LABELS: Record<string, string> = {
  edge: '在线 Edge 语音',
  local: '本地离线语音',
  browser: '浏览器语音（降级）',
}

export interface ArticleRouteState {
  path?: string
  url?: string
  title?: string
}

// 把后端返回的块拼成朗读段落，并算出每句在整段文本中的结束位置，
// 供 usePdfReadAloud 按字符进度把高亮映射到句。图片的空块不参与朗读。
export function toReadParagraphs(blocks: WebArticleBlock[]): ReadAloudParagraph[] {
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

// 按行内样式片段渲染句子；每个片段内部仍交给 renderWords 支持悬停查词。
export function renderStyledSentence(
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
