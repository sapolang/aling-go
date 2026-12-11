import { BookOpen, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { GRADE_OPTIONS, LEVEL_LABELS, MAX_WORDS } from '../constants'
import { SpeakIcon } from '../primitives'
import { type Word, api } from '../api'
import { errorMessage } from '../helpers'
import { getSpeakingKey, speak, stopSpeaking } from '../tts'
import { useEffect, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'

export function WordsView({
  onOpenDict,
  onOpenArticles,
}: {
  onOpenDict: () => void
  onOpenArticles: () => void
}) {
  const [allWords, setAllWords] = useState<Word[]>([])
  const [reviewWords, setReviewWords] = useState<Word[]>([])
  const [mode, setMode] = useState<'all' | 'review'>('all')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState<number | null>(null)
  const [, forceSpeakUpdate] = useState(0)
  // 极简背诵：翻卡 + 四档评分 + 自动下一个，队列是进入时的待复习快照，
  // 打分后同步移除，不引入每日上限和进度统计。
  const [reciting, setReciting] = useState(false)
  const [reciteQueue, setReciteQueue] = useState<Word[]>([])
  const [reciteIndex, setReciteIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [grading, setGrading] = useState(false)

  useEffect(() => () => stopSpeaking(), [])

  useEffect(() => {
    let cancelled = false
    Promise.all([api.words(), api.review()])
      .then(([all, review]) => {
        if (cancelled) return
        setAllWords(all || [])
        setReviewWords(review || [])
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const grade = async (id: number, quality: number) => {
    setSubmitted(id)
    try {
      await api.submitReview(id, quality)
      setReviewWords((prev) => prev.filter((w) => w.id !== id))
    } catch (err) {
      setError(errorMessage(err, '提交失败'))
    }
  }

  const startRecite = () => {
    setReciteQueue(reviewWords)
    setReciteIndex(0)
    setFlipped(false)
    setReciting(true)
  }

  // 背诵模式打分：复用提交接口，成功后同时从待复习列表移除，翻回正面进入下一个。
  const reciteGrade = async (quality: number) => {
    const current = reciteQueue[reciteIndex]
    if (!current || grading) return
    setGrading(true)
    try {
      await api.submitReview(current.id, quality)
      setReviewWords((prev) => prev.filter((w) => w.id !== current.id))
      setFlipped(false)
      setReciteIndex((i) => i + 1)
    } catch (err) {
      setError(errorMessage(err, '提交失败'))
    } finally {
      setGrading(false)
    }
  }

  // 生词页使用“工具栏固定 + 列表滚动”的布局，加载态和错误态也放进可滚动区域，
  // 避免内容超出固定高度后被裁掉。
  if (loading)
    return (
      <div className="m-words-list">
        <LoadingCards />
      </div>
    )
  if (error)
    return (
      <div className="m-words-list">
        <p className="m-error">{error}</p>
      </div>
    )

  if (reciting) {
    const current = reciteQueue[reciteIndex]
    const finished = reciteIndex >= reciteQueue.length
    return (
      <div className="m-recite">
        <div className="m-recite-head">
          <button className="m-recite-exit" onClick={() => setReciting(false)}>
            <ChevronLeft size={18} />
            退出
          </button>
          <span className="m-recite-progress">
            {finished ? '已完成' : `${reciteIndex + 1} / ${reciteQueue.length}`}
          </span>
        </div>
        {finished ? (
          <div className="m-recite-done">
            <p className="m-recite-done-title">背诵完成</p>
            <p className="m-hint">本次复习了 {reciteQueue.length} 个词</p>
            <button className="m-recite-again" onClick={() => setReciting(false)}>
              返回生词
            </button>
          </div>
        ) : (
          <>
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
                  data-active={getSpeakingKey() === `word-${current.id}`}
                  aria-label={`朗读 ${current.word}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    void speak(current.word, `word-${current.id}`, () =>
                      forceSpeakUpdate((n) => n + 1),
                    )
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <SpeakIcon size={20} loud />
                </button>
              </div>
              {current.phonetic && <span className="m-phonetic">/{current.phonetic}/</span>}
              {flipped && (
                <>
                  {current.definition && <span className="m-definition">{current.definition}</span>}
                  {current.example && <span className="m-example">{current.example}</span>}
                </>
              )}
              <span className="m-recite-hint">
                {flipped ? '点击翻回正面' : '点击卡片翻面看释义'}
              </span>
            </div>
            <div className="m-grade m-recite-grade">
              {flipped ? (
                GRADE_OPTIONS.map((option) => (
                  <button
                    key={option.grade}
                    data-grade={option.grade}
                    disabled={grading}
                    onClick={() => void reciteGrade(option.grade)}
                  >
                    {option.label}
                  </button>
                ))
              ) : (
                <span className="m-recite-grade-hint">先翻面再评分</span>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  const source = mode === 'all' ? allWords : reviewWords
  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? source.filter((word) =>
        [word.word, word.definition, word.phonetic, word.example, word.tags].some((field) =>
          field?.toLowerCase().includes(keyword),
        ),
      )
    : source
  const visible = filtered.slice(0, MAX_WORDS)

  return (
    <div className="m-words">
      <div className="m-words-toolbar">
        <label className="m-search">
          <Search size={18} />
          <input
            type="search"
            placeholder="搜索单词、释义或标签"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="m-segment">
          <button data-active={mode === 'all'} onClick={() => setMode('all')}>
            全部 {allWords.length}
          </button>
          <button data-active={mode === 'review'} onClick={() => setMode('review')}>
            待复习 {reviewWords.length}
          </button>
        </div>
        {mode === 'review' && reviewWords.length > 0 && (
          <button className="m-recite-start" onClick={startRecite}>
            开始背诵
          </button>
        )}
        <button className="m-dict-entry" onClick={onOpenDict}>
          <BookOpen size={17} />
          分级词书
          <ChevronRight size={16} />
        </button>
        <button className="m-dict-entry" onClick={onOpenArticles}>
          <BookOpen size={17} />
          新概念文章
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="m-words-list">
        {filtered.length === 0 ? (
          <p className="m-hint">
            {keyword
              ? '没有匹配的生词'
              : mode === 'review'
                ? '暂无待复习生词。'
                : '暂无生词，可在桌面端添加。'}
          </p>
        ) : (
          <>
            {visible.map((word) => (
              <div className="m-card m-word-card" key={word.id}>
                <div className="m-word-top">
                  <div className="m-word-main">
                    <span className="m-word">{word.word}</span>
                    <button
                      className="m-speak"
                      data-active={getSpeakingKey() === `word-${word.id}`}
                      title="朗读"
                      aria-label={`朗读 ${word.word}`}
                      onClick={() =>
                        void speak(word.word, `word-${word.id}`, () =>
                          forceSpeakUpdate((n) => n + 1),
                        )
                      }
                    >
                      <SpeakIcon loud />
                    </button>
                  </div>
                  <span className="m-level" data-level={word.level}>
                    {LEVEL_LABELS[word.level] ?? '待学习'}
                  </span>
                </div>
                {word.phonetic && <div className="m-phonetic">{word.phonetic}</div>}
                {word.definition && <div className="m-definition">{word.definition}</div>}
                {word.example && <div className="m-example">{word.example}</div>}
                <div className="m-word-foot">
                  <span className="m-tags">
                    {word.tags
                      ?.split(',')
                      .map((tag) => tag.trim())
                      .filter(Boolean)
                      .map((tag) => `#${tag}`)
                      .join('  ') ?? ''}
                  </span>
                  {word.repetitions ? (
                    <span className="m-meta">复习 {word.repetitions} 次</span>
                  ) : null}
                </div>
                {mode === 'review' && (
                  <div className="m-grade">
                    {GRADE_OPTIONS.map((option) => (
                      <button
                        key={option.grade}
                        data-grade={option.grade}
                        disabled={submitted === word.id}
                        onClick={() => void grade(word.id, option.grade)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {filtered.length > visible.length && (
              <p className="m-hint">仅显示前 {MAX_WORDS} 个，用搜索缩小范围。</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
