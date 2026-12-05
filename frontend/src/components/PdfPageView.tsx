import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { TextLayer, Util } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import type { PdfSentencePart, PdfSentenceSpan, PdfTextItem, PdfTextRect } from '@/lib/pdfReader'

export interface PdfWordHoverHandlers {
  scheduleHover: (word: string, sentence: string, anchor: DOMRect) => void
  scheduleHideHover: () => void
  handleWordClick: (word: string, sentence: string) => void
}

interface PdfPageViewProps {
  pdf: PDFDocumentProxy
  pageNumber: number
  scale: number
  sentences: PdfSentenceSpan[]
  items: PdfTextItem[]
  wordHover?: PdfWordHoverHandlers
}

interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

/** 只保留当前句在文本块内覆盖的水平范围。 */
function sentencePartRect(item: PdfTextItem, part: PdfSentencePart): PdfTextRect {
  if (part.start === 0 && part.end === item.text.length) return item.rect
  return {
    ...item.rect,
    x: item.rect.x + (item.rect.width * part.start) / item.text.length,
    width: (item.rect.width * (part.end - part.start)) / item.text.length,
  }
}

/** 同一行的相邻文本片段合并，得到接近 Edge 的整句高亮块。 */
function mergeRects(rects: PdfTextRect[], scale: number): ScreenRect[] {
  const scaled = rects
    .map((r) => ({
      x: r.x * scale,
      y: r.y * scale,
      width: r.width * scale,
      height: r.height * scale,
    }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const merged: ScreenRect[] = []
  for (const rect of scaled) {
    const last = merged[merged.length - 1]
    if (
      last &&
      Math.abs(last.y - rect.y) < Math.max(3, rect.height * 0.35) &&
      rect.x <= last.x + last.width + 10
    ) {
      const right = Math.max(last.x + last.width, rect.x + rect.width)
      last.width = right - last.x
      last.height = Math.max(last.height, rect.height)
    } else {
      merged.push({ ...rect })
    }
  }
  return merged
}

/** 含中文的字符范围：CJK 统一表意文字 + 全角标点。 */
const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/

// pdf.js 文本层按文本块生成 span，一个 span 可能包含多个英文单词。
const WORD_RE = /[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g

/** 按鼠标坐标定位 span 里的英文单词，并用字符 Range 得到卡片锚点。 */
function wordAtPoint(
  span: Element,
  x: number,
  y: number,
): { word: string; anchor: DOMRect } | null {
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
  let node: Node | null = walker.nextNode()
  while (node) {
    const text = node.textContent ?? ''
    WORD_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = WORD_RE.exec(text))) {
      const range = document.createRange()
      range.setStart(node, match.index)
      range.setEnd(node, match.index + match[0].length)
      const rect = range.getBoundingClientRect()
      if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 4 && y <= rect.bottom + 4) {
        return { word: match[0], anchor: rect }
      }
    }
    node = walker.nextNode()
  }
  return null
}

function sentenceOfWord(sentences: PdfSentenceSpan[], word: string): string {
  const lower = word.toLowerCase()
  return sentences.find((item) => item.text.toLowerCase().includes(lower))?.text ?? word
}

interface TextItemWithRect {
  str: string
  transform: number[]
  width: number
}

/**
 * pdf.js 在 WKWebView 下把部分以系统字体名引用的中文画成了 ASCII 乱码（如
 * "!\"#$%&..."，但 getTextContent 取到的文本是正确的）。这里对这类文字块
 * 先用背景色覆盖乱码，再用系统字体重绘正确文本。
 *
 * 用像素密度判定乱码：正常中文笔画密集（实测 >0.25），乱码 ASCII 稀疏
 * （实测 <0.11），取 0.15 作为分界。只处理含 CJK 的文本项，避免影响英文和数字。
 */
function redrawCjkText(
  context: CanvasRenderingContext2D,
  textItems: TextItemWithRect[],
  viewport: PageViewport,
  dpr: number,
): void {
  if (textItems.length === 0) return

  // transform / fontSize / item.width 都是 CSS 像素；getImageData 用的是物理像素，需单独换算。
  const canvas = context.canvas
  context.save()
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.textBaseline = 'alphabetic'

  for (const item of textItems) {
    const transform = Util.transform(viewport.transform, item.transform)
    const fontSize = Math.hypot(transform[2], transform[3])
    const x = transform[4]
    const baselineY = transform[5]
    const width = Math.max(item.width * viewport.scale, fontSize * item.str.length * 0.6)
    const boxX = Math.max(0, Math.floor(x - 2))
    const boxY = Math.max(0, Math.floor(baselineY - fontSize * 1.05))
    const boxW = Math.min(viewport.width - boxX, Math.ceil(width + 6))
    const boxH = Math.min(viewport.height - boxY, Math.ceil(fontSize * 1.35))
    if (boxW <= 0 || boxH <= 0) continue

    const px = Math.round(boxX * dpr)
    const py = Math.round(boxY * dpr)
    const pw = Math.min(canvas.width - px, Math.round(boxW * dpr))
    const ph = Math.min(canvas.height - py, Math.round(boxH * dpr))
    if (pw <= 0 || ph <= 0) continue

    const image = context.getImageData(px, py, pw, ph)
    let dark = 0
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i] < 150 && image.data[i + 1] < 150 && image.data[i + 2] < 150) dark++
    }
    if (dark / (pw * ph) >= 0.15) continue

    // 背景色取该块左上角，避免把带底色的文字块盖成白块。
    const bg = context.getImageData(px, py, 1, 1).data
    context.fillStyle = `rgb(${bg[0]}, ${bg[1]}, ${bg[2]})`
    context.fillRect(boxX, boxY, boxW, boxH)
    context.fillStyle = '#000000'
    context.font = `${fontSize}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`
    context.fillText(item.str, x, baselineY)
  }

  context.restore()
}

export function PdfPageView({
  pdf,
  pageNumber,
  scale,
  sentences,
  items,
  wordHover,
}: PdfPageViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const textLayerInstanceRef = useRef<TextLayer | null>(null)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [visible, setVisible] = useState(false)
  const [rendered, setRendered] = useState(false)
  const [error, setError] = useState('')

  const hoveredWordAt = (e: MouseEvent<HTMLDivElement>) => {
    if (!wordHover) return null
    const span = (e.target as Element).closest('span')
    if (!span || !textLayerRef.current?.contains(span)) return null
    return wordAtPoint(span, e.clientX, e.clientY)
  }

  const handleTextLayerMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!wordHover) return
    // 拖选文字时不弹查词卡片；已有选区时也不覆盖选区高亮。
    if (e.buttons !== 0 || window.getSelection()?.toString()) {
      wordHover.scheduleHideHover()
      return
    }
    const hit = hoveredWordAt(e)
    if (!hit) {
      wordHover.scheduleHideHover()
      return
    }
    wordHover.scheduleHover(hit.word, sentenceOfWord(sentences, hit.word), hit.anchor)
  }

  const handleTextLayerClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!wordHover) return
    if (window.getSelection()?.toString()) return
    const hit = hoveredWordAt(e)
    if (!hit) return
    wordHover.handleWordClick(hit.word, sentenceOfWord(sentences, hit.word))
  }

  useEffect(() => {
    let cancelled = false
    void pdf.getPage(pageNumber).then((loaded) => {
      if (!cancelled) setPage(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [pdf, pageNumber])

  // 尺寸随 page/scale 直接派生，缩放时渲染 effect 会用新 scale 重画 canvas 与高亮。
  const size = useMemo(() => {
    if (!page) return { width: 0, height: 0 }
    const base = page.getViewport({ scale: 1 })
    return { width: base.width * scale, height: base.height * scale }
  }, [page, scale])

  // 只渲染进入视口附近的页面，长文档不会一次性占满内存。
  useEffect(() => {
    const element = containerRef.current
    if (!element || size.width === 0) return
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
  }, [size.width])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!visible || !canvas || !page) return
    let cancelled = false
    setRendered(false)
    setError('')
    const viewport = page.getViewport({ scale })
    const context = canvas.getContext('2d')
    if (!context) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.floor(viewport.width * dpr)
    canvas.height = Math.floor(viewport.height * dpr)
    canvas.style.width = `${viewport.width}px`
    canvas.style.height = `${viewport.height}px`
    const task = page.render({
      canvas,
      viewport,
      transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
    })
    void task.promise
      .then(async () => {
        if (cancelled) return
        const content = await page.getTextContent()
        try {
          const cjkItems: TextItemWithRect[] = []
          for (const item of content.items) {
            if (
              'str' in item &&
              typeof item.str === 'string' &&
              CJK_RE.test(item.str) &&
              Array.isArray(item.transform)
            ) {
              cjkItems.push({ str: item.str, transform: item.transform, width: item.width ?? 0 })
            }
          }
          redrawCjkText(context, cjkItems, viewport, dpr)
        } catch (err) {
          console.error('PDF 中文重绘失败', err)
        }

        // 透明文本层叠在 canvas 上，让文字可以像普通 PDF 一样拖选复制。
        const layerContainer = textLayerRef.current
        if (layerContainer) {
          layerContainer.replaceChildren()
          // TextLayer 以原始尺寸计算位置和字号，由这个变量统一缩放到当前 viewport。
          layerContainer.style.setProperty('--total-scale-factor', String(scale))
          try {
            const layer = new TextLayer({
              textContentSource: content,
              container: layerContainer,
              viewport,
            })
            await layer.render()
            if (cancelled) {
              layer.cancel()
              return
            }
            textLayerInstanceRef.current = layer
          } catch (err) {
            console.error('PDF 文本层渲染失败', err)
          }
        }
        if (!cancelled) setRendered(true)
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        console.error('PDF page render failed', err)
        if (!cancelled) setError(`这一页渲染失败：${message}`)
      })
    return () => {
      cancelled = true
      task.cancel()
      textLayerInstanceRef.current?.cancel()
      textLayerInstanceRef.current = null
    }
  }, [visible, scale, page])

  return (
    <div
      ref={containerRef}
      className="pdf-page"
      style={{ width: size.width || '100%', height: size.height || 400 }}
      data-page={pageNumber}
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" />
      {error && <p className="pdf-page-error">{error}</p>}
      {rendered && (
        <div className="pdf-page-highlights">
          {sentences.map((sentence) => {
            const rects = mergeRects(
              sentence.parts
                .map((part) => {
                  const item = items[part.itemIndex]
                  return item && item.page === pageNumber ? sentencePartRect(item, part) : null
                })
                .filter((rect): rect is PdfTextRect => !!rect),
              scale,
            )
            return rects.map((rect, rectIndex) => (
              <div
                key={`${sentence.index}-${rectIndex}`}
                className="pdf-page-highlight"
                style={{
                  left: rect.x,
                  top: rect.y,
                  width: rect.width,
                  height: rect.height,
                }}
              />
            ))
          })}
        </div>
      )}
      <div
        ref={textLayerRef}
        className="pdf-page-text-layer"
        onMouseMove={wordHover ? handleTextLayerMouseMove : undefined}
        onMouseLeave={wordHover?.scheduleHideHover}
        onClick={wordHover ? handleTextLayerClick : undefined}
      />
      <span className="pdf-page-number">{pageNumber}</span>
    </div>
  )
}
