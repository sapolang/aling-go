import { useEffect, useState, type CSSProperties } from 'react'
import { Badge } from '@/components/ui/badge'
import { Loader2, Star } from 'lucide-react'
import SpeakerIcon from '@/components/SpeakerIcon'
import { useIsSpeaking } from '@/hooks/useSpeaking'
import { speak } from '@/lib/tts'
import { dictTagLabels, formatPhonetic, splitWordPos } from '@/lib/dictTags'

interface DictEntry {
  word: string
  phonetic: string
  translation: string
  definition: string
  pos: string
  tag: string
}

interface Props {
  word: string
  sentence: string
  anchor: DOMRect
  /** 单击查词模式：点卡片外部或按 Esc 时关闭 */
  onDismiss?: () => void
  /** 悬停查词模式（文章打字页）：移入保持、移出延迟关闭 */
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onAdded?: () => void
  /** 提供时在卡片底部显示「详情」入口，用于打开更完整的查词弹窗 */
  onOpenDetail?: () => void
}

/** 查词浮层：单击模式下点外部 / Esc 关闭，悬停模式下移入保持、移出关闭；卡片内可发音 / 收藏 */
export default function WordHoverCard({
  word,
  sentence,
  anchor,
  onDismiss,
  onMouseEnter,
  onMouseLeave,
  onAdded,
  onOpenDetail,
}: Props) {
  const [loading, setLoading] = useState(true)
  const [entry, setEntry] = useState<DictEntry | null>(null)
  const [exists, setExists] = useState(false)
  const [savedId, setSavedId] = useState<number | null>(null)
  const [added, setAdded] = useState(false)
  const [saving, setSaving] = useState(false)
  const speakingWord = entry?.word || word
  const speaking = useIsSpeaking(speakingWord)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setEntry(null)
    setExists(false)
    setSavedId(null)
    setAdded(false)
    window.api
      .dbDictLookup(word)
      .then((e: DictEntry | null) => {
        if (!cancelled) setEntry(e)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    window.api
      .dbWordsSearch(word)
      .then((res: any) => {
        const list = typeof res === 'string' ? JSON.parse(res || '[]') : res
        const hit = Array.isArray(list)
          ? list.find((x: any) => x.word?.toLowerCase() === word.toLowerCase())
          : null
        if (!cancelled && hit) {
          setExists(true)
          setSavedId(hit.id)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [word])

  const marked = added || exists
  const handleToggle = async () => {
    if (saving) return
    // 已收藏：按词 id 删除，再点一次即可取消
    if (marked && savedId != null) {
      setSaving(true)
      try {
        await window.api.dbWordsDelete(savedId)
        setExists(false)
        setAdded(false)
        setSavedId(null)
        onAdded?.()
      } finally {
        setSaving(false)
      }
      return
    }
    if (!entry) return
    const today = new Date().toISOString().split('T')[0]
    setSaving(true)
    try {
      const id = await window.api.dbWordsAdd({
        word: entry.word,
        definition: entry.translation + (entry.definition ? '\n' + entry.definition : ''),
        phonetic: entry.phonetic,
        example: sentence,
        tags: entry.tag,
        level: 1,
        next_review: today,
        repetitions: 0,
        efactor: 2.5,
        interval: 0,
      })
      if (id) {
        setAdded(true)
        setSavedId(id)
        onAdded?.()
      }
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (!onDismiss) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onDismiss])

  const width = 320
  const left = Math.min(
    Math.max(anchor.left + anchor.width / 2 - width / 2, 8),
    window.innerWidth - width - 8,
  )
  const showBelow = anchor.top < 200
  const style: CSSProperties = {
    position: 'fixed',
    left,
    width,
    zIndex: 70,
    ...(showBelow ? { top: anchor.bottom + 8 } : { bottom: window.innerHeight - anchor.top + 8 }),
  }

  const tags = entry ? dictTagLabels(entry.tag || '') : []
  const lines = (entry?.translation || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const speakerButton = (
    <button
      className="p-1 rounded text-muted-foreground hover:bg-muted hover:text-primary"
      title="发音"
      onClick={() => speak(speakingWord)}
    >
      <SpeakerIcon speaking={speaking} className="h-4 w-4" />
    </button>
  )

  return (
    <>
      {/* 单击模式：透明遮罩承接「点外部关闭」，zIndex 比卡片低一层 */}
      {onDismiss && (
        <div className="fixed inset-0" style={{ zIndex: 69 }} onClick={onDismiss} aria-hidden />
      )}
      <div
        style={style}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <div className="relative rounded-lg border bg-popover text-popover-foreground shadow-lg px-4 py-3">
          <button
            className={`absolute top-2 right-2 p-1 rounded text-muted-foreground hover:bg-muted hover:text-yellow-400 disabled:cursor-not-allowed ${marked ? '' : 'disabled:opacity-40'}`}
            title={marked ? '点击取消收藏' : entry ? '收藏到生词库' : '词典未收录，无法收藏'}
            disabled={saving || (!marked && !entry)}
            onClick={() => void handleToggle()}
          >
            <Star className={`h-4 w-4 ${marked ? 'fill-current text-yellow-400' : ''}`} />
          </button>

          {loading ? (
            <div className="flex items-center justify-center py-3 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : entry ? (
            <>
              <div className="flex items-center gap-2 pr-7">
                <span className="text-lg font-semibold leading-tight">{entry.word}</span>
                {speakerButton}
                {entry.phonetic && (
                  <span className="text-xs text-muted-foreground">
                    {formatPhonetic(entry.phonetic)}
                  </span>
                )}
              </div>

              {(tags.length > 0 || entry.pos) && (
                <div className="flex flex-wrap items-center gap-1 mt-2">
                  {entry.pos && <Badge variant="outline">{entry.pos}</Badge>}
                  {tags.map((t) => (
                    <Badge key={t} variant="secondary" className="text-[11px] font-normal">
                      {t}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="mt-2.5 space-y-1">
                {lines.map((line, i) => {
                  const { pos, text } = splitWordPos(line)
                  return (
                    <p key={i} className="text-sm leading-6">
                      {pos && <span className="text-primary font-medium mr-1.5">{pos}</span>}
                      {text}
                    </p>
                  )
                })}
              </div>

              {entry.definition && (
                <p className="mt-2.5 pt-2 border-t text-xs leading-5 text-muted-foreground line-clamp-4 whitespace-pre-line">
                  {entry.definition}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 pr-7">
                <span className="text-lg font-semibold leading-tight">{word}</span>
                {speakerButton}
              </div>
              <p className="text-sm text-muted-foreground py-1 pr-7">词典未收录该词</p>
            </>
          )}

          {onOpenDetail && (
            <button
              className="mt-2.5 pt-2 w-full border-t text-xs text-muted-foreground hover:text-primary transition-colors text-left"
              onClick={onOpenDetail}
            >
              查看完整释义与例句 →
            </button>
          )}
        </div>
      </div>
    </>
  )
}
