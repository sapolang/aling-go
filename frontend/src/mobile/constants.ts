// 交互阈值与计时：集中放置，免得同类数字散落在各视图里。
export const TRANSCRIBE_POLL_MS = 1500
export const BACK_GESTURE_EDGE_PX = 60
export const BACK_GESTURE_DISTANCE_PX = 80
export const BACK_GESTURE_TOLERANCE_PX = 60

export const LEVEL_LABELS = ['待学习', '遗忘', '模糊', '熟悉']
export const MAX_WORDS = 200

// 与桌面端 frontend/src/lib/srs.ts 的 gradeOptions 保持一致：
// 忘记=1、困难=3、良好=4、简单=5，后端据此应用 SM-2 排期。
export const GRADE_OPTIONS = [
  { grade: 1, label: '忘记' },
  { grade: 3, label: '困难' },
  { grade: 4, label: '良好' },
  { grade: 5, label: '简单' },
] as const
