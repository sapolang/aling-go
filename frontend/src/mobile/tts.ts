import { api } from './api'

const DEFAULT_VOICE = 'en-US-AriaNeural'
const CACHE_LIMIT = 48

let audio: HTMLAudioElement | null = null
let utterance: SpeechSynthesisUtterance | null = null
let activeKey = ''
const cache = new Map<string, string>()

export function getSpeakingKey(): string {
  return activeKey
}

export function stopSpeaking(): void {
  activeKey = ''
  if (audio) {
    const el = audio
    audio = null
    el.onended = null
    el.onerror = null
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
  if (utterance && typeof speechSynthesis !== 'undefined') {
    speechSynthesis.cancel()
    utterance = null
  }
}

function decodeBase64(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function remember(key: string, url: string): void {
  cache.set(key, url)
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    URL.revokeObjectURL(cache.get(oldest) as string)
    cache.delete(oldest)
  }
}

function playBrowser(text: string, key: string, onEnd: () => void): boolean {
  if (typeof speechSynthesis === 'undefined') return false
  utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'en'
  utterance.rate = 0.9
  utterance.onend = () => {
    if (activeKey === key) activeKey = ''
    utterance = null
    onEnd()
  }
  utterance.onerror = () => {
    if (activeKey === key) activeKey = ''
    utterance = null
    onEnd()
  }
  speechSynthesis.cancel()
  speechSynthesis.speak(utterance)
  return true
}

/** 朗读文本。重复调用同一 key 会停止当前播放。onState 在播放状态变化时回调。 */
export async function speak(text: string, key: string, onState?: () => void): Promise<void> {
  const trimmed = text.trim()
  if (!trimmed) return
  if (activeKey === key) {
    stopSpeaking()
    onState?.()
    return
  }
  stopSpeaking()
  activeKey = key
  onState?.()

  const cacheKey = `${DEFAULT_VOICE}\u0000${trimmed}`
  const playFromURL = (url: string, ended: () => void) => {
    const el = new Audio(url)
    audio = el
    el.onended = () => {
      if (audio === el) audio = null
      if (activeKey === key) activeKey = ''
      ended()
      onState?.()
    }
    el.onerror = () => {
      if (audio === el) audio = null
      if (activeKey === key) activeKey = ''
      ended()
      onState?.()
    }
    el.play().catch(() => {
      if (audio === el) audio = null
      if (activeKey === key) activeKey = ''
      ended()
      onState?.()
    })
  }

  const cached = cache.get(cacheKey)
  if (cached) {
    playFromURL(cached, () => {})
    return
  }

  try {
    const result = await api.tts(trimmed)
    if (activeKey !== key) return // 已被停止或被新的朗读取代
    if (result.audioBase64) {
      const bytes = decodeBase64(result.audioBase64)
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType || 'audio/mpeg' }))
      remember(cacheKey, url)
      playFromURL(url, () => {})
      return
    }
  } catch {
    // 请求失败时回退到浏览器语音
  }
  if (activeKey !== key) return
  if (!playBrowser(trimmed, key, () => onState?.())) {
    activeKey = ''
    onState?.()
  }
}
