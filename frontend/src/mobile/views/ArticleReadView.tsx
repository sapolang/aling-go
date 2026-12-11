import { type LibraryFile, type ReadResult, api } from '../api'
import { errorMessage } from '../helpers'
import { useEffect, useState } from 'react'
import { LoadingCards } from '../components/LoadingCards'

export function ArticleReadView({ file }: { file: LibraryFile }) {
  const [result, setResult] = useState<ReadResult | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .read(file.path)
      .then((data) => {
        if (cancelled) return
        if (!data.ok) {
          setError(data.error || '读取失败')
          return
        }
        setResult(data)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '读取失败'))
      })
    return () => {
      cancelled = true
    }
  }, [file.path])

  return (
    <div>
      {error && <p className="m-error">{error}</p>}
      {!result && !error ? (
        <LoadingCards count={4} />
      ) : result ? (
        <>
          {result.title && <h2 className="m-read-title">{result.title}</h2>}
          {result.kind === 'web' && result.sourceUrl && (
            <a
              className="m-read-source"
              href={result.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              打开原网页 ↗
            </a>
          )}
          {result.blocks.length === 0 ? (
            <p className="m-hint">该材料没有可阅读的正文。</p>
          ) : (
            <div className="m-read-body">
              {result.blocks.map((block, i) => {
                if (block.kind.startsWith('h')) {
                  return (
                    <h3 key={i} className="m-read-heading">
                      {block.text}
                    </h3>
                  )
                }
                if (block.kind === 'blockquote') {
                  return (
                    <blockquote key={i} className="m-read-quote">
                      {block.text}
                    </blockquote>
                  )
                }
                return (
                  <p key={i} className="m-read-para">
                    {block.page ? <span className="m-read-page">第 {block.page} 页</span> : null}
                    {block.text}
                  </p>
                )
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
