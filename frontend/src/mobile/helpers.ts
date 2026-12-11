import type { MouseEvent } from 'react'

/** 把 catch 到的异常转成可展示文案，统一各视图的错误兜底。 */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

/** 封面加载失败时隐藏图片，避免留下破图占位。 */
export function hideImageOnError(e: MouseEvent<HTMLImageElement>): void {
  e.currentTarget.style.visibility = 'hidden'
}
