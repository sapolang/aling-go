import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { boundaryTextOffset, sliceText } from '@embedpdf/engine-core/runtime'
import {
  charRangeForTextOffsets,
  type PageRenderTransform,
  type PageTextSnapshot,
  type TextLayout,
} from '@embedpdf/engine/portable'
import type { EmbedDocument, EmbedPage } from '@/lib/embedPdfEngine'
import type { PdfSentenceSpan } from '@/lib/pdfReader'

export interface PdfWordHoverHandlers {
  scheduleHover: (word: string, sentence: string, anchor: DOMRect) => void
  scheduleHideHover: () => void
}

interface PdfPageViewProps {
  doc: EmbedDocument
  pageNumber: number
  scale: number
  sentences: PdfSentenceSpan[]
  wordHover?: PdfWordHoverHandlers
}

/** 英文单词匹配；PDFium 有时把空格字形漏掉，导致 wordAt 返回相邻两个词。 */
const WORD_RE = /[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/

function sentenceOfWord(sentences: PdfSentenceSpan[], word: string): string {
  const lower = word.toLowerCase()
  return sentences.find((item) => item.text.toLowerCase().includes(lower))?.text ?? word
}

/** 渲染结果与坐标变换一起缓存：高亮和查词都用它做 page space ↔ 屏幕换算。 */
interface RenderInfo {
  transform: PageRenderTransform
  /** canvas 内部像素相对 CSS 像素的倍数 */
  dpr: number
  cssWidth: number
  cssHeight: number
}

/**
 * 单页 PDF 渲染：EmbedPDF（PDFium）把页面画成 RGBA 像素写到 canvas。
 * 高亮用 page.text.layout().segments() 取字符矩形，查词用 wordAt() 命中单词，
 * 二者的 page space 坐标都经 render.transform 换算到屏幕，自动兼容页面旋转。
 */
export function PdfPageView({ doc, pageNumber, scale, sentences, wordHover }: PdfPageViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(false)
  const [renderInfo, setRenderInfo] = useState<RenderInfo | null>(null)
  const [error, setError] = useState('')

  const page: EmbedPage | undefined = doc.pages[pageNumber - 1]

  // 渲染前的占位尺寸；旋转页面渲染后会用 transform 得到的真实尺寸覆盖。
  const placeholder = page
    ? { width: page.size.width * scale, height: page.size.height * scale }
    : { width: 0, height: 0 }

  // 只渲染进入视口附近的页面，长文档不会一次性占满内存。
  useEffect(() => {
    const element = containerRef.current
    if (!element || placeholder.width === 0) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '800px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [placeholder.width])

  // 渲染像素：viewport 的 scale 含 dpr，高分屏下 canvas 不模糊。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!visible || !canvas || !page) return
    let cancelled = false
    setRenderInfo(null)
    setError('')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const pixelScale = scale * dpr
    void page.handle.render
      .raw({ viewport: { kind: 'scale', scale: pixelScale }, background: 'white' })
      .then((raster) => {
        if (cancelled) return
        canvas.width = raster.width
        canvas.height = raster.height
        const context = canvas.getContext('2d')
        if (!context) return
        // PDFium 给的是直 alpha、stride 字节一行的 RGBA；ImageData 只取 width*height*4。
        const image = new ImageData(
          new Uint8ClampedArray(raster.data, 0, raster.stride * raster.height),
          raster.width,
          raster.height,
        )
        context.putImageData(image, 0, 0)
        // 屏幕 CSS 尺寸 = 渲染像素 / dpr；旋转页面的宽高由 transform 给出，不用 page.size。
        setRenderInfo({
          transform: raster.transform,
          dpr,
          cssWidth: raster.transform.width / dpr,
          cssHeight: raster.transform.height / dpr,
        })
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        console.error('PDF page render failed', err)
        if (!cancelled) setError(`这一页渲染失败：${message}`)
      })
    return () => {
      cancelled = true
    }
  }, [visible, scale, page])

  // 布局读一次缓存住：高亮和查词都从它取坐标，避免每次鼠标移动都跨 worker。
  const [layout, setLayout] = useState<TextLayout | null>(null)
  const [snapshot, setSnapshot] = useState<PageTextSnapshot | null>(null)
  useEffect(() => {
    if (!visible || !page) return
    let cancelled = false
    void Promise.all([page.handle.text.layout(), page.handle.text.get()]).then(
      ([loadedLayout, loadedSnapshot]) => {
        if (!cancelled) {
          setLayout(loadedLayout)
          setSnapshot(loadedSnapshot)
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [visible, page])

  /** 屏幕 CSS 坐标 → page space（transform 内含旋转换算）。 */
  const toPagePoint = (clientX: number, clientY: number, info: RenderInfo) => {
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return null
    return info.transform.pixelsToPage({
      x: ((clientX - rect.left) / rect.width) * info.transform.width,
      y: ((clientY - rect.top) / rect.height) * info.transform.height,
    })
  }

  /** 用鼠标坐标查词：layout.wordAt 直接给命中词的字符范围。 */
  const wordAtPoint = (clientX: number, clientY: number) => {
    if (!layout || !snapshot || !renderInfo) return null
    const point = toPagePoint(clientX, clientY, renderInfo)
    if (!point) return null
    const hitRange = layout.wordAt(point)
    if (!hitRange) return null
    // wordAt 给的是 PDFium 字符空间，必须走官方换算；直接 slice 会被不可打印字符偏移吞掉词首。
    const hitText = sliceText(snapshot, hitRange)
    const match = hitText.match(WORD_RE)
    if (!match) return null
    const word = match[0]
    // PDF 的空格字形可能没被标记，wordAt 会把相邻两个词并成一个范围；只取第一个词。
    const wordRange = charRangeForTextOffsets(snapshot, {
      start: boundaryTextOffset(snapshot, hitRange.start) + (match.index ?? 0),
      count: word.length,
    })
    const first = layout.segments(wordRange)[0]?.rect
    if (!first) return null
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return null
    // page space 矩形 → 渲染像素 → 屏幕 DOMRect（查词卡片锚点）
    const px = renderInfo.transform.pageToPixels(first)
    const anchor = new DOMRect(
      rect.left + px.x / renderInfo.dpr,
      rect.top + px.y / renderInfo.dpr,
      px.width / renderInfo.dpr,
      px.height / renderInfo.dpr,
    )
    return { word, anchor }
  }

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!wordHover || !layout) return
    if (e.buttons !== 0 || window.getSelection()?.toString()) {
      wordHover.scheduleHideHover()
      return
    }
    const hit = wordAtPoint(e.clientX, e.clientY)
    if (!hit) {
      wordHover.scheduleHideHover()
      return
    }
    wordHover.scheduleHover(hit.word, sentenceOfWord(sentences, hit.word), hit.anchor)
  }

  return (
    <div
      ref={containerRef}
      className="pdf-page"
      style={{
        width: renderInfo?.cssWidth || placeholder.width || '100%',
        height: renderInfo?.cssHeight || placeholder.height || 400,
      }}
      data-page={pageNumber}
    >
      <canvas
        ref={canvasRef}
        className="pdf-page-canvas"
        style={{
          width: renderInfo?.cssWidth || placeholder.width || '100%',
          height: renderInfo?.cssHeight || placeholder.height,
        }}
      />
      {error && <p className="pdf-page-error">{error}</p>}
      {renderInfo && layout && (
        <div className="pdf-page-highlights">
          {sentences.flatMap((sentence) =>
            sentence.parts.flatMap((part) =>
              layout.segments({ start: part.start, count: part.count }).map((seg, i) => {
                const px = renderInfo.transform.pageToPixels(seg.rect)
                return (
                  <div
                    key={`${sentence.index}-${part.start}-${i}`}
                    className="pdf-page-highlight"
                    style={{
                      left: px.x / renderInfo.dpr,
                      top: px.y / renderInfo.dpr,
                      width: px.width / renderInfo.dpr,
                      height: px.height / renderInfo.dpr,
                    }}
                  />
                )
              }),
            ),
          )}
        </div>
      )}
      <div
        className="pdf-page-text-layer"
        onMouseMove={wordHover ? handleMouseMove : undefined}
        onMouseLeave={wordHover?.scheduleHideHover}
      />
      <span className="pdf-page-number">{pageNumber}</span>
    </div>
  )
}
