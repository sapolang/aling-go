import {
  createContext,
  useContext,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

// ---------- 长按查词：文章正文与字幕共用底部查词卡片 ----------
export type LookupHandler = (
  word: string,
  sentence: string,
  onSaved?: (word: string) => void,
) => void
export const WordLookupContext = createContext<LookupHandler>(() => {})
export function useWordLookup() {
  return useContext(WordLookupContext)
}

// 单词查词状态按 DOM 节点存，避免字幕随播放刷新时定时器丢失。
export const LOOKUP_LONG_PRESS_MS = 420
export const LOOKUP_MOVE_TOLERANCE = 14
export const wordLookupState = new WeakMap<
  Element,
  {
    timer: number | null
    x: number
    y: number
    scrollX: number
    scrollY: number
    startAt: number
    fired: boolean
    moved: boolean
  }
>()
// 生成单词查词事件：长按 420ms 或点击都能打开查词卡片。
// 移动端长按单词时浏览器会发 pointercancel / contextmenu，不能据此取消计时器，
// 只靠位移判断是否在滚动；fired 标记避免长按后紧接着的 click 重复打开。
export function lookupWordProps(onLookup: () => void) {
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const el = e.currentTarget
      wordLookupState.set(el, {
        timer: null,
        x: e.clientX,
        y: e.clientY,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        startAt: Date.now(),
        fired: false,
        moved: false,
      })
      const st = wordLookupState.get(el)!
      st.timer = window.setTimeout(() => {
        if (st.moved) return
        st.fired = true
        st.timer = null
        onLookup()
      }, LOOKUP_LONG_PRESS_MS)
    },
    onPointerMove: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      // 明显滑动视为滚动，取消长按；14px 容忍手指轻微抖动。
      // moved 必须一直保留到 click，避免滚动结束时浏览器补发的 click 打开查词。
      if (
        st &&
        !st.moved &&
        (Math.abs(e.clientX - st.x) > LOOKUP_MOVE_TOLERANCE ||
          Math.abs(e.clientY - st.y) > LOOKUP_MOVE_TOLERANCE)
      ) {
        st.moved = true
        if (st.timer !== null) {
          window.clearTimeout(st.timer)
          st.timer = null
        }
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      if (st && st.timer !== null) {
        window.clearTimeout(st.timer)
        st.timer = null
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      if (!st) return
      // 滚动会触发 pointercancel，并可能伴随页面滚动；这种要取消长按并抑制后续 click。
      // 若只是系统选词菜单抢走长按，位移和滚动都没变，保留定时器让查词照常弹出。
      const scrolled = window.scrollX !== st.scrollX || window.scrollY !== st.scrollY
      const earlyCancel = Date.now() - st.startAt < 120
      if (st.moved || scrolled || earlyCancel) {
        st.moved = true
        if (st.timer !== null) {
          window.clearTimeout(st.timer)
          st.timer = null
        }
      }
    },
    // 阻止系统长按弹出的选词菜单，否则手势会被系统接管。
    onContextMenu: (e: ReactMouseEvent<HTMLSpanElement>) => e.preventDefault(),
    // 点击兜底：长按没被系统识别时点一下也能查词；滑动和长按后的 click 不再重复。
    onClick: (e: ReactMouseEvent<HTMLSpanElement>) => {
      const st = wordLookupState.get(e.currentTarget)
      e.stopPropagation()
      if (!st || st.moved || st.fired) {
        if (st) {
          st.moved = false
          st.fired = false
        }
        return
      }
      onLookup()
    },
  }
}
