export interface FavoriteClip {
  id: number
  filePath: string
  fileName: string
  startTime: number
  endTime: number
  text: string
  tagId: number
  tagName: string
  word: string
  reviewCount: number
  lastReviewedAt: string
  nextReview: string
  createdAt: string
}

export interface FavoriteTag {
  id: number
  name: string
}

export const formatDate = (s: string) => (s ? s.split(' ')[0] : '')

export const localDateStr = () => {
  const d = new Date()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}
