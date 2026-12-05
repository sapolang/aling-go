import { create } from 'zustand'
import { showToast } from '@/components/feedback'
import type { InstallProgress, InstallResult } from '@/types/api'

/**
 * 离线语音下载状态放在全局 store：下载由后端在后台 goroutine 执行，
 * 关闭对话框或切走页面都不中断；进度和结果通过事件持续更新这里。
 */
interface TtsInstallStore {
  installing: boolean
  voice: string
  progress: number
  message: string
  status: string
  init: () => () => void
  install: (voice: string) => Promise<InstallResult | null>
}

export const useTtsInstallStore = create<TtsInstallStore>((set, get) => ({
  installing: false,
  voice: '',
  progress: 0,
  message: '',
  status: '',

  // 进度订阅只需建立一次，不随任何页面卸载而丢失
  init: () =>
    window.api.ttsOnInstallProgress((p: InstallProgress) => {
      if (!p || (get().voice && p.voice && p.voice !== get().voice)) return
      set({
        progress: p.progress ?? 0,
        message: p.message ?? '',
        status: p.status ?? '',
      })
    }),

  install: async (voice: string) => {
    if (get().installing) return null
    set({ installing: true, voice, progress: 0, message: '正在准备安装…', status: '' })
    try {
      const result = await window.api.installLocalTTS(voice)
      if (result?.ok) {
        showToast('离线语音已安装，可以在发音列表中选择', 'success')
      } else {
        showToast(result?.error || '离线语音安装失败', 'error')
      }
      set({ installing: false, voice: '', progress: 0, message: '', status: '' })
      return result ?? null
    } catch (err) {
      showToast(err instanceof Error ? err.message : '离线语音安装失败', 'error')
      set({ installing: false, voice: '', progress: 0, message: '', status: '' })
      return null
    }
  },
}))
