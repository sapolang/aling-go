import { CJK_RE, type CjkTextItem, patchCjkText } from '../pdfCjk'
import { Check, ChevronLeft, ChevronRight, Download, Minus, Plus, RotateCw } from 'lucide-react'
import {
  DOWNLOAD_FEEDBACK_MS,
  DOWNLOAD_LABELS,
  MAX_CANVAS_PIXELS,
  OBJECT_URL_RELEASE_MS,
  PDFJS_DATA_BASE,
} from '../constants'
import { type LibraryFile, mediaURL } from '../api'
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from 'pdfjs-dist'
import { downloadFileName } from '../lib/format'
import { errorMessage } from '../helpers'
import { useEffect, useRef, useState } from 'react'

// PdfReadView 把素材库里的 PDF 原样画到 canvas 上，代价是字体、版式、图片都跟原件一致。
// pdf.js 体积不小，所以按需动态引入，只有真正打开 PDF 时才下载对应的 chunk。
export function PdfReadView({ file }: { file: LibraryFile }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageNumber, setPageNumber] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [stageWidth, setStageWidth] = useState(0)
  const [rendering, setRendering] = useState(true)
  const [error, setError] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  // pdfjs 是动态 import 的，渲染页和文本层都要用，加载完存一份引用。
  const pdfjsRef = useRef<typeof import('pdfjs-dist') | null>(null)
  // 自己取字节再落地，而不是把 /media 地址交给浏览器：PWA 里直接跳转会被
  // 内联阅读器或外部应用接管，阅读进度就断了；这样还能给出下载结果反馈。
  const [downloadState, setDownloadState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')

  useEffect(() => {
    let cancelled = false
    let loading: PDFDocumentLoadingTask | undefined
    void (async () => {
      try {
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ])
        if (cancelled) return
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        pdfjsRef.current = pdfjs
        // 同源请求会带上登录 Cookie，路径白名单与媒体播放一致。
        loading = pdfjs.getDocument({
          url: mediaURL(file.path),
          cMapUrl: `${PDFJS_DATA_BASE}/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${PDFJS_DATA_BASE}/standard_fonts/`,
        })
        const loaded = await loading.promise
        if (cancelled) {
          // 文档已解析但组件已卸载，交由 loadingTask 释放 worker 与页面资源。
          void loading.destroy()
          return
        }
        setDoc(loaded)
      } catch (err) {
        if (cancelled) return
        setError(errorMessage(err, 'PDF 加载失败'))
      }
    })()
    return () => {
      cancelled = true
      void loading?.destroy()
    }
  }, [file.path])

  // 画布宽度跟随可视区域，横竖屏切换后重新排版。
  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      setStageWidth(Math.floor(entries[0]?.contentRect.width ?? 0))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!doc || !canvas || stageWidth === 0) return
    let cancelled = false
    let task: RenderTask | undefined
    let textTask: TextLayer | undefined
    setRendering(true)
    void (async () => {
      try {
        const page = await doc.getPage(pageNumber)
        if (cancelled) return
        // 舞台左右各留 8px 内边距，再乘用户缩放倍数。
        const base = page.getViewport({ scale: 1 })
        const scale = Math.max(0.1, ((stageWidth - 16) / base.width) * zoom)
        const viewport = page.getViewport({ scale })
        // 画布按物理像素渲染。原来固定卡在 2 倍，3 倍屏上等于整页被放大 1.5 倍显示，
        // 笔画边缘多一圈灰阶、小字发虚；现在跟随设备像素比，只用像素总量兜内存
        // （12MP ≈ 48MB RGBA），放大到 3 倍时自动退到能容纳的倍数。
        const budgetDpr = Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
        const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, budgetDpr))
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const context = canvas.getContext('2d')
        if (!context) return
        task = page.render({
          canvas,
          viewport,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        })
        await task.promise
        if (cancelled) return
        // 文本层和中文重绘共用同一份文本内容，只取一次。
        const content = await page.getTextContent().catch((err: unknown) => {
          console.error('PDF 文本内容获取失败', err)
          return null
        })
        if (cancelled) return
        // 页面已经画好，中文重绘失败不该影响阅读，所以单独兜住异常。
        try {
          if (content) {
            const cjkItems: CjkTextItem[] = []
            for (const item of content.items) {
              if ('str' in item && typeof item.str === 'string' && CJK_RE.test(item.str)) {
                const style = readFontStyle(page, item.fontName)
                cjkItems.push({
                  str: item.str,
                  transform: item.transform,
                  width: item.width ?? 0,
                  serif: style.serif,
                  bold: style.bold,
                })
              }
            }
            patchCjkText(context, cjkItems, viewport, dpr)
          }
        } catch (err) {
          console.error('PDF 中文重绘失败', err)
        }
        // 文本层：canvas 只有像素，长按选不中文字；叠一层透明文本让系统能选中、复制。
        // 和画布共用同一个 viewport，位置才对得上（页宽按 --total-scale-factor 换算）。
        const layer = textLayerRef.current
        const pdfjsApi = pdfjsRef.current
        if (content && layer && pdfjsApi) {
          try {
            layer.textContent = ''
            layer.style.setProperty('--total-scale-factor', String(viewport.scale))
            layer.style.width = `${Math.floor(viewport.width)}px`
            layer.style.height = `${Math.floor(viewport.height)}px`
            textTask = new pdfjsApi.TextLayer({
              textContentSource: content,
              container: layer,
              viewport,
            })
            await textTask.render()
          } catch (err) {
            console.error('PDF 文本层渲染失败', err)
          }
        }
        if (!cancelled) setRendering(false)
      } catch (err) {
        if (cancelled) return
        // 快速翻页/缩放会取消上一次渲染，属于正常流程，不该当错误展示。
        if (err instanceof Error && err.name === 'RenderingCancelledException') return
        setError(errorMessage(err, 'PDF 渲染失败'))
        setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
      textTask?.cancel()
    }
  }, [doc, pageNumber, zoom, stageWidth])

  // 换页或缩放后回到左上角，否则会停在上一页的滚动位置。
  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0, left: 0 })
  }, [pageNumber, zoom])

  // 结果只在按钮上短暂反馈，避免用户以为还能再点一次。
  useEffect(() => {
    if (downloadState !== 'done' && downloadState !== 'failed') return
    const timer = window.setTimeout(() => setDownloadState('idle'), DOWNLOAD_FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [downloadState])

  const handleDownload = async () => {
    if (downloadState === 'busy') return
    setDownloadState('busy')
    try {
      // 同源请求会带上登录 Cookie，和媒体播放走同一条鉴权链路。
      const response = await fetch(mediaURL(file.path))
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = downloadFileName(file)
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      // 立刻 revoke 会让部分浏览器中断保存，推迟释放；对象 URL 只是个引用，留一会儿无妨。
      window.setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_RELEASE_MS)
      setDownloadState('done')
    } catch (err) {
      console.error('PDF 下载失败', err)
      setDownloadState('failed')
    }
  }

  if (error) return <p className="m-error m-pdf-message">{error}</p>

  const pageCount = doc?.numPages ?? 0

  return (
    <div className="m-pdf">
      <div className="m-pdf-stage" ref={stageRef}>
        {doc ? (
          <div className="m-pdf-page">
            <canvas
              className="m-pdf-canvas"
              ref={canvasRef}
              role="img"
              data-rendering={rendering ? 'true' : 'false'}
              aria-label={`第 ${pageNumber} 页，共 ${pageCount} 页`}
            />
            {/* 透明文字层：canvas 里没有文本节点，长按选不中，这层让系统能识别成可选文字。 */}
            <div className="m-pdf-text" ref={textLayerRef} />
          </div>
        ) : (
          <p className="m-hint m-pdf-message">正在加载 PDF…</p>
        )}
      </div>

      {doc && (
        <div className="m-pdf-bar">
          <button
            aria-label="上一页"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((n) => Math.max(1, n - 1))}
          >
            <ChevronLeft size={20} strokeWidth={2} />
          </button>
          <span className="m-pdf-page">
            {pageNumber} / {pageCount}
          </span>
          <button
            aria-label="下一页"
            disabled={pageNumber >= pageCount}
            onClick={() => setPageNumber((n) => Math.min(pageCount, n + 1))}
          >
            <ChevronRight size={20} strokeWidth={2} />
          </button>
          <button
            aria-label="缩小"
            disabled={zoom <= 1}
            onClick={() => setZoom(Math.max(1, zoom - 0.5))}
          >
            <Minus size={18} strokeWidth={2} />
          </button>
          <button
            aria-label="放大"
            disabled={zoom >= 3}
            onClick={() => setZoom(Math.min(3, zoom + 0.5))}
          >
            <Plus size={18} strokeWidth={2} />
          </button>
          <button
            type="button"
            data-kind="download"
            data-state={downloadState}
            aria-label={DOWNLOAD_LABELS[downloadState]}
            title={DOWNLOAD_LABELS[downloadState]}
            disabled={downloadState === 'busy'}
            onClick={() => void handleDownload()}
          >
            {downloadState === 'busy' ? (
              <RotateCw className="m-spin" size={18} strokeWidth={2} />
            ) : downloadState === 'done' ? (
              <Check size={18} strokeWidth={2} />
            ) : (
              <Download size={18} strokeWidth={2} />
            )}
          </button>
        </div>
      )}
    </div>
  )
}

// 判断某个 PDF 字体该用衬线还是黑体来替代，拿不到确切字体名时返回 undefined，
// 交给 patchCjkText 按字号推断。
// pdf.js 的 fallbackName 只看字体描述符里的 Serif 标志位，很多中文字体（比如
// STSongti）根本没设这一位，会被报成 sans-serif，所以这里只认字体名字符串。
function readFontStyle(page: PDFPageProxy, fontName: string): { serif?: boolean; bold: boolean } {
  let hint = ''
  let bold = false
  try {
    const font = page.commonObjs.get(fontName) as {
      bold?: boolean
      black?: boolean
      systemFontInfo?: { baseFontName?: string; css?: string } | null
    } | null
    bold = Boolean(font?.bold || font?.black)
    hint = [font?.systemFontInfo?.baseFontName, font?.systemFontInfo?.css]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
  } catch {
    // 字体还没进 commonObjs 就交给字号推断，不影响正确性。
  }
  // 先判无衬线：'sans-serif' 里也含 'serif'，顺序反了会误判。
  if (/hei|gothic|yahei|pingfang|sans|黑/.test(hint)) return { serif: false, bold }
  if (/song|sung|ming|serif|songti|宋|仿宋|楷|kai/.test(hint)) return { serif: true, bold }
  return { serif: undefined, bold }
}
