import type { PdfReadParagraph } from '@/lib/pdfReader'

export const SCALE_MIN = 0.75
export const SCALE_MAX = 2
export const SCALE_STEP = 0.1

// 每次打开默认放大到 150%，缩放调整仅在当前阅读会话生效。
export const DEFAULT_SCALE = 1.5

// 与 internal/tts/install.go 的 localVoiceCatalog 保持一致
export const LOCAL_VOICES = [
  { id: 'en_US-lessac-medium', name: 'Lessac · 美式女声（推荐）' },
  { id: 'en_US-amy-medium', name: 'Amy · 美式女声' },
  { id: 'en_GB-alan-medium', name: 'Alan · 英式男声' },
]

export interface PdfRouteState {
  path?: string
  name?: string
}

export const ENGINE_LABELS: Record<string, string> = {
  edge: '在线 Edge 语音',
  local: '本地离线语音',
  browser: '浏览器语音（降级）',
}

/** 进度以全局句下标存储，找到它所属的段落下标。 */
export function findParagraphIndex(paragraphs: PdfReadParagraph[], sentenceIndex: number): number {
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    if (paragraphs[i].firstSentence <= sentenceIndex) return i
  }
  return 0
}
