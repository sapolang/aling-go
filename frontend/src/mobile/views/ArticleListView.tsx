import { type ArticleCategory, type ArticleItem, api } from '../api'
import { errorMessage } from '../helpers'
import { useEffect, useRef, useState } from 'react'

// 新概念文章列表：按分类（新概念一～四册）展示，显示每册篇数。
export function ArticleListView({
  onOpen,
}: {
  onOpen: (item: ArticleItem, title: string) => void
}) {
  const [categories, setCategories] = useState<ArticleCategory[]>([])
  const [active, setActive] = useState<ArticleCategory | null>(null)
  const [articles, setArticles] = useState<ArticleItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .articleCategories()
      .then((cats) => {
        if (!cancelled) setCategories(cats || [])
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

  const categoryReqRef = useRef(0)
  const openCategory = (cat: ArticleCategory) => {
    const req = ++categoryReqRef.current
    setActive(cat)
    setLoading(true)
    api
      .articleList(cat.enName)
      .then((items) => {
        if (req !== categoryReqRef.current) return
        setArticles(items || [])
      })
      .catch((err) => {
        if (req !== categoryReqRef.current) return
        setError(errorMessage(err, '加载失败'))
      })
      .finally(() => {
        if (req === categoryReqRef.current) setLoading(false)
      })
  }

  if (loading && !active) return <p className="m-hint">正在加载文章…</p>
  if (error) return <p className="m-error">{error}</p>

  if (!active) {
    return (
      <div className="m-article-books">
        {categories.length === 0 && <p className="m-hint">暂无文章分类</p>}
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            className="m-article-book"
            onClick={() => openCategory(cat)}
          >
            <span className="m-article-book-name">{cat.name}</span>
            <span className="m-article-book-count">{cat.length} 篇</span>
          </button>
        ))}
      </div>
    )
  }

  return (
    <div className="m-article-list">
      <button
        type="button"
        className="m-article-back"
        onClick={() => {
          categoryReqRef.current++
          setActive(null)
          setArticles([])
          setError('')
        }}
      >
        ← 全部册
      </button>
      <p className="m-article-desc">{active.description}</p>
      {loading && <p className="m-hint">正在加载文章…</p>}
      {!loading && articles.length === 0 && <p className="m-hint">该册暂无文章</p>}
      {articles.map((item, i) => (
        <button
          key={item.id}
          type="button"
          className="m-article-row"
          onClick={() => onOpen(item, item.title)}
        >
          <span className="m-article-index">{i + 1}</span>
          <span className="m-article-titles">
            <span className="m-article-title">{item.title}</span>
            {item.titleTranslate && (
              <span className="m-article-title-tr">{item.titleTranslate}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  )
}
