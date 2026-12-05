import { create } from 'zustand'

interface ReaderStageStore {
  /** 阅读器（PDF / 网页）是否处于听力阶段 */
  listening: boolean
  setListening: (listening: boolean) => void
}

/**
 * 供 Layout 决定是否显示底部 mini 播放条：
 * 阅读阶段显示上次播放的媒体，听力阶段隐藏（页面自身已是播放器）。
 */
export const useReaderStageStore = create<ReaderStageStore>((set) => ({
  listening: false,
  setListening: (listening) => set({ listening }),
}))
