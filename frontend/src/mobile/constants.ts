// 交互阈值与计时：集中放置，免得同类数字散落在各视图里。
export const TRANSCRIBE_POLL_MS = 1500
export const DOWNLOAD_FEEDBACK_MS = 2000
export const OBJECT_URL_RELEASE_MS = 60_000
export const BACK_GESTURE_EDGE_PX = 60
export const BACK_GESTURE_DISTANCE_PX = 80
export const BACK_GESTURE_TOLERANCE_PX = 60

// pdf.js 处理中文还依赖两包旁路数据（都不在模块图里，按需 fetch）：
// cmaps/ 是预定义 CMap，未内嵌中文字体的 PDF（Word、WPS 导出常见）缺了它会画成英文乱码；
// standard_fonts/ 是 14 种标准字体，PDF 只写字体名不嵌字形时靠它还原字形。
// 开发态由 Vite 直接提供 node_modules 下的文件，生产构建由 vite.config.ts 拷到 dist/pdfjs。
export const PDFJS_DATA_BASE = import.meta.env.DEV ? '/node_modules/pdfjs-dist' : '/pdfjs'

// 单页画布的像素上限，用来在「按物理像素渲染」和「别把手机内存撑爆」之间取平衡。
// 12MP 的 RGBA 位图约 48MB，超过这个量级中低端机会 alloc 失败或整页重排卡顿。
export const MAX_CANVAS_PIXELS = 12_000_000

export const DOWNLOAD_LABELS = {
  idle: '下载 PDF',
  busy: '正在下载',
  done: '已开始下载',
  failed: '下载失败，点按重试',
} as const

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
