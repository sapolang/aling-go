export const CDN_BASE = 'https://files.typewords.cc'

const AUTO_SKIP_CHARS = new Set([
  '\n',
  ' ',
  '.',
  ',',
  '!',
  '?',
  ';',
  ':',
  '"',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '—',
  '–',
  '…',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
])

export function isAutoSkipChar(char: string): boolean {
  return AUTO_SKIP_CHARS.has(char)
}

export type Mode = 'follow' | 'dictation'

export interface CharState {
  char: string
  status: 'pending' | 'current' | 'correct' | 'wrong'
}

export function sameChar(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase()
}

// 按行切分原文，返回每行在原文中的起止下标（译文与其逐行一一对应）
export function splitLines(text: string): { start: number; end: number; text: string }[] {
  const lines: { start: number; end: number; text: string }[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    lines.push({ start: offset, end: offset + line.length, text: line })
    offset += line.length + 1
  }
  return lines
}

// 取 text 中 index 所在的句子（以换行和句末标点为界），作为查词的上下文例句
export function sentenceAt(text: string, index: number): string {
  let start = Math.min(index, text.length)
  while (start > 0 && !/[\n.!?;]/.test(text[start - 1])) start--
  let end = start
  while (end < text.length && !/[\n.!?;]/.test(text[end])) end++
  return text.slice(start, end).trim()
}
