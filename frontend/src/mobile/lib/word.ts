// ECDICT 标签码 → 中文考试标签，与桌面端 WordHoverCard 保持一致。
export const WORD_TAG_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: '四级',
  cet6: '六级',
  ky: '考研',
  toefl: '托福',
  ielts: '雅思',
}
export function wordTagLabels(tag: string) {
  return tag
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((t) => WORD_TAG_LABELS[t.toLowerCase()] || t)
}
// 把 "n. 苹果" 拆成词性 + 释义。
export function splitWordPos(line: string) {
  const m = line.match(/^([a-z]+\.)\s*(.*)$/i)
  return m ? { pos: m[1], text: m[2] } : { pos: '', text: line }
}
