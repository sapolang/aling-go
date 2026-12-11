import type { LibraryFile } from '../api'

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  return formatTime(seconds)
}

// 把原文/译文按行拆开，译文行与原文行一一对应（保留空行占位）。
export function articleLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim())
}

// 素材库里的显示名可能带目录或文件系统不接受的字符，落盘前清理一遍。
export function downloadFileName(file: LibraryFile): string {
  const raw = file.name || file.path.split('/').pop() || 'document.pdf'
  const cleaned = raw.replace(/[\\/:*?"<>|]/g, '_').trim()
  return cleaned || 'document.pdf'
}
