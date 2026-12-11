import { type DictEntry, api } from '../api'
import { SpeakIcon } from '../primitives'
import { X } from 'lucide-react'
import { errorMessage } from '../helpers'
import { getSpeakingKey, speak } from '../tts'
import { splitWordPos, wordTagLabels } from '../lib/word'
import { useEffect, useState } from 'react'

// 手机端查词卡片：底部抽屉，展示词典详情并支持朗读与收藏。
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
  const [added, setAdded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    Promise.all([api.dictLookup(word), api.words()])
      .then(([e, words]) => {
        if (cancelled) return
        setEntry(e)
        const key = (e?.word || word).toLowerCase()
        setExists(words.some((w) => w.word.toLowerCase() === key))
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

  const handleSave = async () => {
    if (!entry || exists || added || saving) return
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
      onSaved?.(entry.word)
    } catch (err) {
      setError(errorMessage(err, '收藏失败'))
    } finally {
      setSaving(false)
    }
  }

  const marked = added || exists
  const tags = entry ? wordTagLabels(entry.tag || '') : []
  const lines = (entry?.translation || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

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
              {entry.phonetic && <span className="m-phonetic">/{entry.phonetic}/</span>}
              <button
                type="button"
                className="m-speak"
                aria-label="朗读单词"
                data-active={getSpeakingKey() === `lookup-${entry.word}`}
                onClick={() => void speak(entry.word, `lookup-${entry.word}`)}
              >
                <SpeakIcon />
              </button>
              <button
                type="button"
                className="m-word-sheet-star"
                aria-label={marked ? '已在生词本' : '收藏到生词本'}
                disabled={marked || saving}
                onClick={() => void handleSave()}
              >
                {marked ? '★ 已收藏' : saving ? '收藏中…' : '☆ 收藏'}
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
          <p className="m-hint">词典未收录该词</p>
        )}
      </div>
    </div>
  )
}
