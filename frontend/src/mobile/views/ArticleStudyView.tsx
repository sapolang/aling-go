import { type ArticleDetail, type ArticleItem, api, articleAudioURL } from '../api'
import { SpeakIcon } from '../primitives'
import { articleLines } from '../lib/format'
import { errorMessage } from '../helpers'
import { lookupWordProps, useWordLookup } from '../lib/wordLookup'
import { speak, stopSpeaking } from '../tts'
import { useEffect, useRef, useState } from 'react'

// 新概念文章阅读页：原文/译文对照、整篇音频、逐句朗读、点词加入生词本、阅读进度。
export function ArticleStudyView({ article }: { article: ArticleItem }) {
  const openLookup = useWordLookup()
  const [detail, setDetail] = useState<ArticleDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [addedWords, setAddedWords] = useState<Set<string>>(new Set())
  const [completed, setCompleted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [audioPlaying, setAudioPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const audioURL = detail ? articleAudioURL(detail.audioSrc) : ''

  useEffect(() => {
    let cancelled = false
    Promise.all([api.articleDetail(article.id), api.articleProgress(article.id)])
      .then(([d, progress]) => {
        if (!cancelled) {
          setDetail(d)
          setCompleted(progress?.completed ?? false)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      stopSpeaking()
    }
  }, [article.id])

  useEffect(() => {
    const el = audioRef.current
    return () => el?.pause()
  }, [audioURL])

  // 阅读进度：离开或点击"标记读完"时保存位置（此处以是否读完为主）。
  const markDone = async () => {
    if (saving) return
    setSaving(true)
    try {
      await api.articleSaveProgress(article.id, 0, true)
      setCompleted(true)
    } catch (err) {
      setError(errorMessage(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <p className="m-hint">正在加载文章…</p>
  if (error) return <p className="m-error">{error}</p>
  if (!detail) return <p className="m-error">文章加载失败</p>

  const originals = articleLines(detail.text)
  const translations = articleLines(detail.textTranslate)

  return (
    <div className="m-article-read">
      <div className="m-article-read-head">
        <div className="m-article-read-titles">
          <h2 className="m-article-read-title">{detail.title}</h2>
          {detail.titleTranslate && (
            <p className="m-article-read-title-tr">{detail.titleTranslate}</p>
          )}
        </div>
        {audioURL && (
          <button
            type="button"
            className="m-speak"
            data-active={audioPlaying}
            aria-label={audioPlaying ? '暂停课文音频' : '播放课文音频'}
            onClick={() => {
              const el = audioRef.current
              if (!el) return
              if (el.paused) void el.play().catch(() => setAudioPlaying(false))
              else el.pause()
            }}
          >
            {audioPlaying ? (
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
              </svg>
            ) : (
              <SpeakIcon size={20} />
            )}
          </button>
        )}
      </div>
      {audioURL && (
        <audio
          ref={audioRef}
          src={audioURL}
          preload="none"
          onPlay={() => setAudioPlaying(true)}
          onPause={() => setAudioPlaying(false)}
          onEnded={() => setAudioPlaying(false)}
        />
      )}

      <div className="m-article-lines">
        {originals.map((line, i) => {
          if (!line) return null
          const translation = translations[i] || ''
          const words = line.split(/(\s+)/)
          return (
            <div key={i} className="m-article-line">
              <div className="m-article-line-en">
                {words.map((w, j) => {
                  if (!w.trim()) return <span key={j}>{w}</span>
                  const clean = w.replace(/[^a-zA-Z\-']/g, '')
                  if (clean.length < 2) return <span key={j}>{w}</span>
                  const onSaved = (saved: string) =>
                    setAddedWords((prev) => new Set(prev).add(saved.toLowerCase()))
                  return (
                    <span
                      key={j}
                      className={`m-article-word${
                        addedWords.has(clean.toLowerCase()) ? ' m-article-word--added' : ''
                      }`}
                      {...lookupWordProps(() => openLookup(clean, line, onSaved))}
                    >
                      {w}
                    </span>
                  )
                })}
                <button
                  type="button"
                  className="m-speak m-article-line-speak"
                  aria-label="朗读本句"
                  onClick={() => void speak(line, `article-${article.id}-line-${i}`)}
                >
                  <SpeakIcon size={16} />
                </button>
              </div>
              {translation && <div className="m-article-line-zh">{translation}</div>}
            </div>
          )
        })}
      </div>

      <p className="m-hint m-article-lookup-hint">长按或点击单词查词、收藏</p>

      <button
        type="button"
        className="m-article-done"
        disabled={saving || completed}
        onClick={() => void markDone()}
      >
        {saving ? '保存中…' : completed ? '✓ 已读完' : '标记读完'}
      </button>
    </div>
  )
}
