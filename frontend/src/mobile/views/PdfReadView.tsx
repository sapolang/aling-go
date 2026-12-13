import { PDFViewer } from '@embedpdf/viewer-react'
import type { ScopedViewer, Viewer } from '@embedpdf/viewer-react'
import { AnnotationTransfer } from '@embedpdf/plugin-annotation'
import { mediaURL, notifyUnauthorized } from '../api'
import type { LibraryFile } from '../api'
import { useWordLookup } from '../lib/wordLookup'
import { clearPdfAnnotations, loadPdfAnnotations, savePdfAnnotations } from '../lib/pdfAnnotations'
import { useCallback, useEffect, useRef } from 'react'

// PWA 的 PDF 阅读交给 EmbedPDF 的 drop-in viewer：PDFium WASM 渲染，中文不依赖 pdf.js 的
// CMap/字体补丁；工具栏自带翻页、缩放、搜索、选词和下载。
// src 走同源 /media 地址会带上登录 Cookie；401 时通知 App 回到访问码输入页。

/** 去掉拖选时手势带上的首尾标点，保留词内撇号/连字符与词组中间内容。 */
const stripEdgePunctuation = (text: string) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

/** 选中文字查词：订阅选词完成事件，读文字后弹查词卡片。 */
function useSelectionLookup(openLookup: (word: string, sentence: string) => void) {
  const viewerSub = useRef<AbortController | null>(null)
  const selectionSub = useRef<AbortController | null>(null)

  const handleReady = useCallback(
    (viewer: Viewer) => {
      const controller = new AbortController()
      viewerSub.current?.abort()
      viewerSub.current = controller
      const signal = controller.signal

      // 文档打开且插件就绪后，订阅选词；换文档/关闭时 abort 上一个选词订阅。
      viewer.documents.onOpened(
        ({ documentId }) => {
          selectionSub.current?.abort()
          const sub = new AbortController()
          selectionSub.current = sub
          const scoped = viewer.forDocument(documentId)
          const selection = scoped.tryGet('selection')
          selection?.onCommitted(
            () => {
              void selection
                .readText({ signal: sub.signal })
                .then((text) => {
                  if (sub.signal.aborted) return
                  // 词组按原文整段查；拖选常把词旁的标点一起选中，先去掉首尾标点。
                  const phrase = stripEdgePunctuation(text.trim().replace(/\s+/g, ' '))
                  if (!phrase || phrase.length > 60) return
                  openLookup(phrase, phrase)
                })
                .catch(() => {})
            },
            { signal: sub.signal },
          )
        },
        { signal },
      )
      viewer.documents.onClosed(
        () => {
          selectionSub.current?.abort()
          selectionSub.current = null
        },
        { signal },
      )
    },
    [openLookup],
  )

  useEffect(
    () => () => {
      viewerSub.current?.abort()
      selectionSub.current?.abort()
    },
    [],
  )

  return handleReady
}

/**
 * 批注本地持久化：文档打开时从 IndexedDB 还原，批注变更时防抖写回。
 * 导入期间打标志跳过保存事件，避免「导入 → onCreated → 保存」的回环。
 */
function useAnnotationPersistence(storageKey: string) {
  const viewerSub = useRef<AbortController | null>(null)
  const docSub = useRef<AbortController | null>(null)
  const stopWatch = useRef<(() => void) | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoring = useRef(false)

  // 单个文档就绪后：先挂变更订阅（导入期间忽略），再从本地还原批注。
  const restoreAndWatch = useCallback(
    async (scoped: ScopedViewer, signal: AbortSignal) => {
      const annotation = scoped.tryGet('annotation')
      if (!annotation) return

      const scheduleSave = () => {
        if (restoring.current || signal.aborted) return
        if (saveTimer.current) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(() => {
          void annotation
            .export()
            .then(async (bundle) => {
              if (signal.aborted) return
              if (bundle.items.length === 0) await clearPdfAnnotations(storageKey)
              else await savePdfAnnotations(storageKey, AnnotationTransfer.stringify(bundle))
            })
            .catch(() => {})
        }, 400)
      }
      annotation.onCreated(scheduleSave, { signal })
      annotation.onUpdated(scheduleSave, { signal })
      annotation.onDeleted(scheduleSave, { signal })

      try {
        const json = await loadPdfAnnotations(storageKey)
        if (signal.aborted || !json) return
        restoring.current = true
        const bundle = await AnnotationTransfer.parse(json)
        if (signal.aborted) return
        // stamp 模式：保留批注内容与位置，作者/时间记为当前会话，避免 restore 权限要求。
        await annotation.import(bundle, { attribution: 'stamp', history: false, signal })
      } catch {
        // 存坏的批注不该挡住阅读，忽略即可。
      } finally {
        restoring.current = false
      }
    },
    [storageKey],
  )

  const handleReady = useCallback(
    (viewer: Viewer) => {
      const controller = new AbortController()
      viewerSub.current?.abort()
      viewerSub.current = controller
      const signal = controller.signal

      viewer.documents.onOpened(
        ({ documentId }) => {
          docSub.current?.abort()
          stopWatch.current?.()
          const sub = new AbortController()
          docSub.current = sub
          const scoped = viewer.forDocument(documentId)

          // 等 annotation capability 就绪：文档未打开/正在打开时 get() 会抛 not-ready，
          // watch 会自动等到可用。就绪后还原本地批注并订阅变更。
          // immediate 确保文档已 ready 时也能立刻触发；watch 无 signal 选项，手动退订。
          stopWatch.current = viewer.watch(
            () => scoped.get('annotation').getStatus(),
            (status) => {
              if (status !== 'ready') return
              void restoreAndWatch(scoped, sub.signal)
            },
            { immediate: true },
          )
        },
        { signal },
      )
      viewer.documents.onClosed(
        () => {
          docSub.current?.abort()
          docSub.current = null
          stopWatch.current?.()
          stopWatch.current = null
        },
        { signal },
      )
    },
    [restoreAndWatch],
  )

  useEffect(
    () => () => {
      viewerSub.current?.abort()
      docSub.current?.abort()
      stopWatch.current?.()
      if (saveTimer.current) clearTimeout(saveTimer.current)
    },
    [],
  )

  return handleReady
}

export function PdfReadView({ file }: { file: LibraryFile }) {
  const openLookup = useWordLookup()
  const selectionReady = useSelectionLookup(openLookup)
  // 同一路径的书共用本机一份批注，键用路径即可。
  const annotationReady = useAnnotationPersistence(file.path)

  const handleReady = useCallback(
    (viewer: Viewer) => {
      selectionReady(viewer)
      annotationReady(viewer)
    },
    [selectionReady, annotationReady],
  )

  return (
    <div className="m-pdf">
      <PDFViewer
        src={mediaURL(file.path)}
        fetch={(url, init) =>
          fetch(url, { credentials: 'include', signal: init.signal }).then((resp) => {
            if (resp.status === 401) notifyUnauthorized()
            return resp
          })
        }
        onReady={handleReady}
        locale="zh-CN"
        // 主题 token 指向项目的 --m-*，工具栏配色/圆角/字体随 App 深浅模式自动切换。
        // 值里用 var() 引用，EmbedPDF 会原样写进 --epdf-*，在同一文档里解析。
        theme={{
          tokens: {
            accent: 'var(--m-primary)',
            background: 'var(--m-surface-2)',
            surface: 'var(--m-surface)',
            'surface-raised': 'var(--m-surface)',
            text: 'var(--m-text)',
            'text-muted': 'var(--m-text-2)',
            border: 'var(--m-border)',
            hover: 'var(--m-primary-soft)',
            radius: 'var(--m-r-control)',
            font: 'var(--m-font)',
            // page-background 保持 EmbedPDF 默认的白色：PDF 内容按白底设计，深色模式下染深会让黑字看不清。
            'page-shadow': 'var(--m-shadow-float)',
          },
        }}
        // paged+horizontal：一次一页、左右滑动翻页（翻页手势默认开启）。
        // fit-width 让页宽铺满屏幕，A4 竖版按此比例高度也能落在屏内，不会撑出去。
        plugins={{
          stage: {
            flow: 'paged',
            layout: 'horizontal',
            zoom: { mode: 'fit-width' },
          },
        }}
        features={{
          annotations: true,
          comments: true,
          shapes: false,
          stamps: false,
          forms: false,
          signatures: false,
          redaction: false,
          measurement: false,
          pages: false,
          attachments: false,
          'outline.editing': false,
          'documents.open': false,
          'documents.tabs': false,
          'documents.print': false,
        }}
        style={{ height: '100%' }}
      />
    </div>
  )
}
