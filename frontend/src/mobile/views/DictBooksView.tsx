import { BookOpen } from 'lucide-react'
import { type DictBook, api } from '../api'
import { dictLabel } from '../lib/feed'
import { errorMessage } from '../helpers'
import { useEffect, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'

// DictBooksView 列出桌面端词典的各分级词书，显示本机学习进度，点击进入背诵。
export function DictBooksView({ onOpen }: { onOpen: (book: DictBook) => void }) {
  const [books, setBooks] = useState<DictBook[]>([])
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .dictBooks()
      .then((data) => {
        if (cancelled) return
        setBooks(data || [])
        return Promise.all(
          (data || []).map(async (book) => {
            try {
              const p = await api.dictProgress(book.tag)
              return [book.tag, p.index] as const
            } catch {
              return [book.tag, 0] as const
            }
          }),
        ).then((entries) => {
          if (!cancelled) setProgress(Object.fromEntries(entries))
        })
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

  if (loading)
    return (
      <div className="m-dict-grid">
        <LoadingCards />
      </div>
    )
  if (error) return <p className="m-error">{error}</p>
  if (books.length === 0) return <p className="m-hint">暂无分级词书。</p>

  return (
    <div className="m-dict-grid">
      {books.map((book) => {
        const learned = progress[book.tag] || 0
        const pct = book.count > 0 ? Math.min(100, (learned / book.count) * 100) : 0
        return (
          <button key={book.tag} className="m-dict-book" onClick={() => onOpen(book)}>
            <BookOpen size={26} />
            <span className="m-dict-book-name">{dictLabel(book.tag)}</span>
            <span className="m-dict-book-meta">
              {learned > 0
                ? `学到 ${Math.min(learned, book.count)} / ${book.count}`
                : `${book.count} 词`}
            </span>
            {learned > 0 && (
              <span className="m-dict-book-bar">
                <span style={{ width: `${pct}%` }} />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
