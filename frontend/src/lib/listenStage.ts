import type { ReadAloudParagraph } from '@/hooks/usePdfReadAloud'

/** 听力阶段的最小播放单元：一句话 */
export interface ListenSentence {
  text: string
  /** 所属阅读段落下标 */
  paragraphIndex: number
  /** 在所属段落内的句序号 */
  sentenceOffset: number
}

/** 汉字基本区。英文 TTS 朗读中文会掺入噪声，整句跳过而不是抠掉中文留下残片。 */
const CHINESE_CHAR = /[\u4e00-\u9fff]/

/** 把阅读段落摊平成逐句列表，听力阶段按句播放与回听；含中文的句子不进入列表。 */
export function flattenSentences(paragraphs: ReadAloudParagraph[]): ListenSentence[] {
  const list: ListenSentence[] = []
  paragraphs.forEach((paragraph, paragraphIndex) => {
    paragraph.sentences.forEach((text, sentenceOffset) => {
      if (text.trim() && !CHINESE_CHAR.test(text)) {
        list.push({ text, paragraphIndex, sentenceOffset })
      }
    })
  })
  return list
}

/** 把逐句列表转成逐句朗读段落，复用现有的段落级 TTS 连播能力。 */
export function toSentenceParagraphs(items: ListenSentence[]): ReadAloudParagraph[] {
  return items.map((item, i) => ({
    number: i + 1,
    page: 1,
    sentences: [item.text],
    text: item.text,
    ends: [item.text.length],
  }))
}

/** 找到指定阅读段落的第一句在逐句列表中的下标。 */
export function firstSentenceOfParagraph(items: ListenSentence[], paragraphIndex: number): number {
  const index = items.findIndex((item) => item.paragraphIndex === paragraphIndex)
  return index < 0 ? 0 : index
}
