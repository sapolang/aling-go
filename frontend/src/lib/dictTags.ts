// ECDICT 标签码 → 中文考试标签
const TAG_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: '四级',
  cet6: '六级',
  ky: '考研',
  toefl: '托福',
  ielts: '雅思',
}

/** 把 ECDICT 的 tag 字符串转成中文标签；未知标签原样保留。 */
export function dictTagLabels(tag: string): string[] {
  return tag
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((t) => TAG_LABELS[t.toLowerCase()] || t)
}

/** 音标统一用一对斜杠包裹；已有斜杠时不重复添加。 */
export function formatPhonetic(phonetic: string): string {
  const value = phonetic.trim().replace(/^\/+|\/+$/g, '')
  return value ? `/${value}/` : ''
}

/** 把 "n. 个性，人格" 拆成词性 + 释义两部分。 */
export function splitWordPos(line: string): { pos: string; text: string } {
  const match = line.match(/^([a-z]+\.)\s*(.*)$/i)
  return match ? { pos: match[1], text: match[2] } : { pos: '', text: line }
}
