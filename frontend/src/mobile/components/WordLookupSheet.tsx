import { type DictEntry, api } from '../api'
import { Star, X } from 'lucide-react'
import { errorMessage } from '../helpers'
import { getSpeakingKey, speak } from '../tts'
import { dictTagLabels, formatPhonetic, splitWordPos } from '@/lib/dictTags'
import SpeakerIcon from '@/components/SpeakerIcon'
import { useEffect, useState } from 'react'

// 手机端查词卡片：底部抽屉，展示内容与桌面查词卡片一致，支持朗读与收藏。
export function WordLookupSheet({
  word,
  sentence,
  onSaved,
  onClose,
}: {
  word: string
  sentence: string
  onSaved?: (word: string) => void
  onClose: () => void
}) {
  const [entry, setEntry] = useState<DictEntry | null>(null)
  const [loading, setLoading] = useState(true)
  const [exists, setExists] = useState(false)
  const [savedId, setSavedId] = useState<number | null>(null)
  const [added, setAdded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [speakingKey, setSpeakingKey] = useState('')

  useEffect(() => {
    let cancelled = false
    Promise.all([api.dictLookup(word), api.words()])
      .then(([e, words]) => {
        if (cancelled) return
        setEntry(e)
        const key = (e?.word || word).toLowerCase()
        const hit = words.find((w) => w.word.toLowerCase() === key)
        setExists(!!hit)
        setSavedId(hit?.id ?? null)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '查询失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [word])

  const marked = added || exists
  const handleToggle = async () => {
    if (saving) return
    // 已收藏：再点一次取消。新增后补取 id 可能因弱网失败，
    // 这里按词现查兜底，避免误判为未收藏而重复插入（words 表无 word 唯一约束）。
    if (marked) {
      setSaving(true)
      try {
        const key = (entry?.word || word).toLowerCase()
        let id = savedId
        if (id == null) {
          const words = await api.words()
          id = words.find((w) => w.word.toLowerCase() === key)?.id ?? null
        }
        if (id != null) await api.deleteWord(id)
        setExists(false)
        setAdded(false)
        setSavedId(null)
        onSaved?.(entry?.word || word)
      } catch (err) {
        setError(errorMessage(err, '取消收藏失败'))
      } finally {
        setSaving(false)
      }
      return
    }
    if (!entry) return
    const today = new Date().toISOString().split('T')[0]
    setSaving(true)
    try {
      await api.addWords([
        {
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
        },
      ])
      setAdded(true)
      // 新增接口不返回 id，重新取一次生词表拿到 id，供再次点击时取消收藏
      const words = await api.words().catch(() => [])
      setSavedId(words.find((w) => w.word.toLowerCase() === entry.word.toLowerCase())?.id ?? null)
      onSaved?.(entry.word)
    } catch (err) {
      setError(errorMessage(err, '收藏失败'))
    } finally {
      setSaving(false)
    }
  }

  const tags = entry ? dictTagLabels(entry.tag || '') : []
  const lines = (entry?.translation || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  // 词典未收录时用查询词本身发音；onState 驱动喇叭声波与桌面端一致。
  const speakText = entry?.word || word
  const currentSpeakKey = `lookup-${speakText}`
  const speaking = speakingKey === currentSpeakKey
  const handleSpeak = () =>
    void speak(speakText, currentSpeakKey, () => setSpeakingKey(getSpeakingKey()))
  const speakerButton = (
    <button type="button" className="m-speak" aria-label="朗读单词" onClick={handleSpeak}>
      <SpeakerIcon speaking={speaking} className="m-sheet-speaker" />
    </button>
  )

  return (
    <div
      className="m-word-sheet"
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div className="m-word-sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="m-word-sheet-head">
          <span>查词</span>
          <button type="button" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {loading ? (
          <p className="m-hint">查询中…</p>
        ) : error ? (
          <p className="m-error">{error}</p>
        ) : entry ? (
          <>
            <div className="m-word-sheet-word">
              <strong>{entry.word}</strong>
              {speakerButton}
              {entry.phonetic && (
                <span className="m-phonetic">{formatPhonetic(entry.phonetic)}</span>
              )}
              <button
                type="button"
                className="m-word-sheet-star"
                aria-label={marked ? '点击取消收藏' : '收藏到生词本'}
                title={marked ? '点击取消收藏' : '收藏到生词本'}
                disabled={saving}
                onClick={() => void handleToggle()}
              >
                <Star size={20} className={marked ? 'is-marked' : undefined} />
              </button>
            </div>
            {(tags.length > 0 || entry.pos) && (
              <div className="m-word-sheet-tags">
                {entry.pos && <span className="m-word-sheet-pos">{entry.pos}</span>}
                {tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            )}
            {lines.length > 0 && (
              <div className="m-word-sheet-lines">
                {lines.map((line, i) => {
                  const { pos, text } = splitWordPos(line)
                  return (
                    <p key={i}>
                      {pos && <span className="m-word-sheet-pos">{pos}</span>}
                      {text}
                    </p>
                  )
                })}
              </div>
            )}
            {entry.definition && <p className="m-word-sheet-def">{entry.definition}</p>}
          </>
        ) : (
          <>
            <div className="m-word-sheet-word">
              <strong>{word}</strong>
              {speakerButton}
            </div>
            <p className="m-hint">词典未收录该词</p>
          </>
        )}
      </div>
    </div>
  )
}
