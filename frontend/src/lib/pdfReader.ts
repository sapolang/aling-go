import { charRangeForTextOffsets } from '@embedpdf/engine/portable'
import type { ReadAloudParagraph } from '@/hooks/usePdfReadAloud'
import { openEmbedDocument, type EmbedDocument } from '@/lib/embedPdfEngine'

/** 一句在页面字符空间里的范围，交给渲染层用 layout.segments() 换算成高亮矩形。 */
export interface PdfSentencePart {
  /** 该句覆盖的字符范围（page 级），语义同 EmbedPDF 的 TextRange */
  start: number
  count: number
}

/** 一句在原 PDF 中的位置，用于画高亮。 */
export interface PdfSentenceSpan {
  index: number
  page: number
  paragraph: number
  text: string
  /** 该句在所属页的字符范围；一句可能跨多个视觉行，segments() 会拆成多个矩形 */
  parts: PdfSentencePart[]
}

export interface PdfReadParagraph extends ReadAloudParagraph {
  /** 该段首句在整个文档中的下标，用于把段内句号换算成全局句号 */
  firstSentence: number
}

export interface PdfDocumentData {
  doc: EmbedDocument
  /** 释放 PDFium 文档资源 */
  dispose: () => Promise<void>
  pageCount: number
  paragraphs: PdfReadParagraph[]
  sentences: PdfSentenceSpan[]
}

// 常见缩写：缩写后的点不是句末标点
const ABBREVIATIONS = new Set([
  'Mr',
  'Mrs',
  'Ms',
  'Dr',
  'Prof',
  'Sr',
  'Jr',
  'St',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'U.S',
  'U.K',
  'a.m',
  'p.m',
  'No',
  'Fig',
  'Inc',
  'Ltd',
])

/** 找出句末标点的结束位置（含收尾引号/括号），跳过缩写、小数和省略号。 */
function findSentenceEnds(text: string): number[] {
  const ends: number[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch !== '.' && ch !== '?' && ch !== '!') continue
    if (ch === '.') {
      if (text[i + 1] === '.') continue
      if (/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '')) continue
      const prefix = text.slice(Math.max(0, i - 12), i + 1)
      const word = prefix.match(/([A-Za-z]+(?:\.[A-Za-z]+)*\.)$/)?.[1]?.slice(0, -1)
      if (word && ABBREVIATIONS.has(word)) continue
    }
    let end = i + 1
    while (end < text.length && /["')\]]/.test(text[end])) end++
    if (end === text.length || /\s/.test(text[end])) ends.push(end)
  }
  return ends
}

/** 把一段文本切成连续的句范围。 */
function sentenceRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  let start = 0
  for (const end of findSentenceEnds(text)) {
    if (end > start) ranges.push({ start, end })
    start = end
  }
  if (start < text.length) ranges.push({ start, end: text.length })
  return ranges
}

/**
 * 加载原 PDF 并建立朗读段落与句子高亮映射。
 * 文本与坐标全部来自 EmbedPDF（PDFium），句子位置用 page 级字符范围表示，
 * 渲染层再用 layout.segments() 换算成矩形，保证高亮与页面文字逐字对应。
 */
export async function loadPdfDocument(base64: string): Promise<PdfDocumentData> {
  const doc = await openEmbedDocument(base64, 'pdf-listen')
  const sentences: PdfSentenceSpan[] = []
  const paragraphs: PdfReadParagraph[] = []

  try {
    for (const page of doc.pages) {
      // text 与 layout 使用同一套 page 级字符编号；get()/layout() 各取一次。
      const snapshot = await page.handle.text.get()
      const text = snapshot.text

      // 按空行切段，与旧版一致：段落之间用双换行分隔，段内换行压成空格。
      let segmentStart = 0
      while (segmentStart <= text.length) {
        const separator = text.indexOf('\n\n', segmentStart)
        const segmentEnd = separator < 0 ? text.length : separator
        const normalized = text.slice(segmentStart, segmentEnd).trim()

        if (normalized) {
          const paragraphNo = paragraphs.length + 1
          const firstSentence = sentences.length
          const pieceTexts: string[] = []

          for (const range of sentenceRanges(normalized)) {
            const piece = normalized.slice(range.start, range.end).trim()
            if (!piece) continue
            // 把 normalized 内的偏移还原到 page 级字符索引：
            // 段首在 text 中的位置 + trim 掉的前导空白 + 句偏移 + 句内 trim 的前导空白。
            const rawSegment = text.slice(segmentStart, segmentEnd)
            const leading = rawSegment.length - rawSegment.trimStart().length
            const leadInNormalized =
              range.start +
              (normalized.slice(range.start, range.end).length -
                normalized.slice(range.start, range.end).trimStart().length)
            const from = segmentStart + leading + leadInNormalized

            // 分句在 text 字符串（UTF-16 文本空间）上做，但 layout.segments() 用的是
            // PDFium 字符空间，两套编号在有不可打印字符/代理对时不同。这里转换一次。
            const charRange = charRangeForTextOffsets(snapshot, {
              start: from,
              count: piece.length,
            })

            sentences.push({
              index: sentences.length,
              page: page.number,
              paragraph: paragraphNo,
              text: piece,
              parts: [{ start: charRange.start, count: charRange.count }],
            })
            pieceTexts.push(piece)
          }

          if (pieceTexts.length > 0) {
            const joined = pieceTexts.map((piece, i) =>
              i === pieceTexts.length - 1 ? piece : `${piece} `,
            )
            let cursor = 0
            const ends = joined.map((part) => (cursor += part.length))
            paragraphs.push({
              number: paragraphNo,
              page: page.number,
              sentences: pieceTexts,
              text: joined.join(''),
              ends,
              firstSentence,
            })
          }
        }
        if (separator < 0) break
        segmentStart = separator + 2
      }
    }
  } catch (err) {
    await doc.dispose()
    throw err
  }

  return {
    doc,
    dispose: () => doc.dispose(),
    pageCount: doc.pageCount,
    paragraphs,
    sentences,
  }
}
