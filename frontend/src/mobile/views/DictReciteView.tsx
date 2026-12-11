import { type DictBook, type DictEntry, api } from '../api'
import { SpeakIcon } from '../primitives'
import { dictLabel } from '../lib/feed'
import { errorMessage } from '../helpers'
import { speak } from '../tts'
import { useEffect, useState } from 'react'

// DictReciteView 分级背诵：翻卡看释义，认识/不认识自动推进，进度保存到桌面端共享的词书进度。
// 结束时可把标记为"不认识"的词批量加入生词本。
export function DictReciteView({ book }: { book: DictBook }) {
  const [words, setWords] = useState<DictEntry[]>([])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [unknown, setUnknown] = useState<DictEntry[]>([])
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([api.dictWords(book.tag), api.dictProgress(book.tag)])
      .then(([data, progress]) => {
        if (cancelled) return
        setWords(data || [])
        // 上次背到的位置继续；越界时从头开始。
        setIndex(progress.index > 0 && progress.index < (data || []).length ? progress.index : 0)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '加载词书失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [book.tag])

  const current = words[index]
  const finished = !loading && !error && index >= words.length

  const advance = (known: boolean) => {
    if (!current) return
    const next = index + 1
    if (!known) setUnknown((prev) => [...prev, current])
    setFlipped(false)
    setIndex(next)
    // 进度按词条索引保存，与桌面端共用；每次推进都落盘，退出也不丢。
    void api.dictSaveProgress(book.tag, next).catch(() => {})
  }

  const addUnknown = async () => {
    if (unknown.length === 0 || saving || added) return
    setSaving(true)
    try {
      await api.dictAdd(unknown)
      setAdded(true)
    } catch (err) {
      setError(errorMessage(err, '加入生词本失败'))
    } finally {
      setSaving(false)
    }
  }

  if (loading)
    return (
      <div className="m-recite">
        <p className="m-hint">正在加载词书…</p>
      </div>
    )
  if (error)
    return (
      <div className="m-recite">
        <p className="m-error">{error}</p>
      </div>
    )

  if (finished) {
    return (
      <div className="m-recite">
        <div className="m-recite-head">
          <span className="m-recite-progress">已完成</span>
        </div>
        <div className="m-recite-done">
          <p className="m-recite-done-title">背诵完成</p>
          <p className="m-hint">
            本词书共 {words.length} 词，本次不认识 {unknown.length} 词
          </p>
          {unknown.length > 0 && (
            <button
              className="m-recite-again"
              disabled={saving || added}
              onClick={() => void addUnknown()}
            >
              {added ? '已加入生词本' : saving ? '正在加入…' : `加入生词本 (${unknown.length})`}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="m-recite">
      <div className="m-recite-head">
        <span className="m-dict-recite-label">{dictLabel(book.tag)}</span>
        <span className="m-recite-progress">
          {index + 1} / {words.length}
        </span>
      </div>
      <div
        className={`m-recite-card${flipped ? ' m-recite-card--flipped' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={flipped ? '翻回正面' : '翻面看释义'}
        onClick={() => setFlipped((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setFlipped((v) => !v)
          }
        }}
      >
        <div className="m-recite-word-row">
          <span className="m-recite-word">{current.word}</span>
          <button
            type="button"
            className="m-speak"
            aria-label={`朗读 ${current.word}`}
            onClick={(e) => {
              e.stopPropagation()
              void speak(current.word, `dict-${current.word}`)
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <SpeakIcon size={20} loud />
          </button>
        </div>
        {current.phonetic && <span className="m-phonetic">/{current.phonetic}/</span>}
        {flipped && (
          <>
            {current.translation && <span className="m-definition">{current.translation}</span>}
            {current.pos && <span className="m-dict-pos">{current.pos}</span>}
          </>
        )}
        <span className="m-recite-hint">{flipped ? '点击翻回正面' : '点击卡片翻面看释义'}</span>
      </div>
      <div className="m-grade m-recite-grade">
        {flipped ? (
          <>
            <button data-grade="1" onClick={() => advance(false)}>
              不认识
            </button>
            <button data-grade="5" onClick={() => advance(true)}>
              认识
            </button>
          </>
        ) : (
          <span className="m-recite-grade-hint">翻面后选择认识或不认识</span>
        )}
      </div>
    </div>
  )
}
