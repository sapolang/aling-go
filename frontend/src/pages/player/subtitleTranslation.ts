import { usePlayerStore, type SubtitleDisplayMode } from '@/stores/playerStore'
import type { SubtitleItem } from '@/types/api'
import { showToast } from '@/components/feedback'
import { filterSubtitleText } from './constants'

export type SubtitleTranslationStart = 'started' | 'busy' | 'no-key' | 'done'

// 每次启动翻译递增；切换媒体后旧请求返回时据此丢弃结果，
// 同时避免旧请求收尾把新请求的「翻译中」状态清掉。
let translationRun = 0

/** 需要翻译的句数：有英文内容但还没有中文字幕行 */
export function countMissingChinese(subs: SubtitleItem[]): number {
  let count = 0
  for (const sub of subs) {
    if (
      filterSubtitleText(sub.text, 'en').length > 0 &&
      filterSubtitleText(sub.text, 'zh').length === 0
    ) {
      count += 1
    }
  }
  return count
}

/**
 * 启动整份字幕翻译。配置检查完成后立即返回，实际翻译在后台继续，
 * 调用方无需等待整份字幕翻完才切换显示模式。
 */
export async function startSubtitleTranslation(): Promise<SubtitleTranslationStart> {
  const st = usePlayerStore.getState()
  if (st.subtitleTranslating) return 'busy'
  if (st.transcribing) {
    showToast('正在转录字幕，请完成后再翻译', 'info')
    return 'busy'
  }
  const missingBefore = countMissingChinese(st.subtitles)
  if (st.subtitles.length === 0 || missingBefore === 0) return 'done'

  // 同步置位，挡住连续点击与快捷键在配置请求期间重复触发
  st.setSubtitleTranslating(true)
  const run = ++translationRun
  const session = st.playSession
  const subtitlePath = st.subtitlePath
  const isCurrent = () =>
    translationRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath
  const finish = () => {
    if (translationRun === run) usePlayerStore.getState().setSubtitleTranslating(false)
  }

  let cfg: Awaited<ReturnType<typeof window.api.aiGetConfig>>
  try {
    cfg = await window.api.aiGetConfig()
  } catch {
    finish()
    if (isCurrent()) showToast('读取 AI 配置失败，请稍后重试', 'error')
    return 'done'
  }
  if (!isCurrent()) {
    finish()
    return 'done'
  }
  if (!cfg.hasKey) {
    finish()
    showToast('请先在「设置 → 语音与 AI」中填写 API Key', 'warning')
    return 'no-key'
  }

  showToast('正在翻译全部字幕，请稍候...', 'info')
  void runSubtitleTranslation(run, session, subtitlePath, missingBefore)
  return 'started'
}

/** 取消当前翻译：切到转录或用户主动替换字幕时调用，迟到结果会被丢弃 */
export function cancelSubtitleTranslation(): void {
  translationRun += 1
  if (usePlayerStore.getState().subtitleTranslating) {
    usePlayerStore.getState().setSubtitleTranslating(false)
  }
}

async function runSubtitleTranslation(
  run: number,
  session: number,
  subtitlePath: string | null,
  missingBefore: number,
): Promise<void> {
  const isCurrent = () =>
    translationRun === run &&
    usePlayerStore.getState().playSession === session &&
    usePlayerStore.getState().subtitlePath === subtitlePath
  try {
    const cur = usePlayerStore.getState()
    // 导入 SRT 时按播放路径写回文件缓存，避免覆盖平台官方字幕缓存。
    const sourceKind = cur.subtitlePath ? 'html5' : cur.sourceKind
    const sourceKey = cur.subtitlePath ? cur.filePath || '' : cur.historyKey || cur.filePath || ''
    const res = await window.api.translateSubtitles(sourceKind, sourceKey, cur.subtitles)
    if (!isCurrent()) return

    // 失败时后端也会带上已翻译的批次，先应用再做提示，避免已完成的部分白翻。
    const items = res.items || []
    if (items.length > 0) usePlayerStore.getState().setSubtitles(items)
    const remaining = countMissingChinese(
      items.length > 0 ? items : usePlayerStore.getState().subtitles,
    )
    const translated = Math.max(0, missingBefore - remaining)

    if (!res.ok && res.error) {
      showToast(
        translated > 0 ? `已翻译 ${translated} 句，后续失败：${res.error}` : res.error,
        'error',
      )
    } else if (translated > 0) {
      showToast(`字幕翻译完成（${translated} 句）`, 'success')
    }
  } catch (err) {
    if (isCurrent()) {
      showToast(`字幕翻译失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  } finally {
    if (translationRun === run) usePlayerStore.getState().setSubtitleTranslating(false)
  }
}

/**
 * 切换字幕显示模式；切到「仅中文」且还有未翻译句时自动补翻。
 * 未配置 API Key 时不切模式，由调用方决定是否跳转设置页，避免留下空白面板。
 */
export async function switchSubtitleMode(mode: SubtitleDisplayMode): Promise<'ok' | 'no-key'> {
  const st = usePlayerStore.getState()
  if (mode === 'zh' && countMissingChinese(st.subtitles) > 0 && !st.subtitleTranslating) {
    const result = await startSubtitleTranslation()
    if (result === 'no-key') return 'no-key'
  }
  usePlayerStore.getState().setSubtitleDisplayMode(mode)
  return 'ok'
}
