import {
  localEngine,
  type LocalDocumentHandle,
  type LocalEngine,
  type LocalPageHandle,
  type PageLayout,
  type PageRef,
} from '@embedpdf/engine/portable'

/**
 * EmbedPDF 引擎单例。PDFium 走 WASM（内联为 lazy chunk），worker 用 blob URL，
 * 不依赖静态文件路径 —— 这样在 Wails 的 WebView 和 Vite 开发/构建下都能加载。
 *
 * 引擎本身构造很廉价（首次操作才真正编译 WASM），所以这里延迟到第一次用到再建。
 */
let engine: LocalEngine | null = null

function getEngine(): LocalEngine {
  if (!engine) engine = localEngine()
  return engine
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 一页的几何信息，渲染和高亮都按 page space（左上原点、y 向下）的像素坐标算。 */
export interface EmbedPage {
  ref: PageRef
  /** 1 号起、按显示顺序的页码 */
  number: number
  /** 未旋转的页面尺寸（PDF 点，1 点 = 1/72 英寸） */
  size: { width: number; height: number }
  handle: LocalPageHandle
}

export interface EmbedDocument {
  handle: LocalDocumentHandle
  pages: EmbedPage[]
  pageCount: number
  /** 关闭文档并释放 PDFium 资源 */
  dispose: () => Promise<void>
}

/**
 * 从 base64 字节打开一份 PDF，读取页面列表。
 * 调用方负责在不再使用时 dispose()。
 */
export async function openEmbedDocument(base64: string, docId: string): Promise<EmbedDocument> {
  const bytes = decodeBase64(base64)
  const handle = await getEngine().open(
    { kind: 'bytes', id: docId, bytes },
    // 默认 scope 是 ['*']，这里显式声明只用到的读取权限，避免控制台告警。
    { scope: ['*'] },
  )
  const snapshot = await handle.pages.list()
  const pages: EmbedPage[] = snapshot.pages.map((layout: PageLayout) => ({
    ref: layout.ref,
    number: layout.index + 1,
    size: { width: layout.size.width, height: layout.size.height },
    handle: handle.page(layout.ref),
  }))
  return {
    handle,
    pages,
    pageCount: snapshot.pageCount,
    dispose: () => handle.close(),
  }
}
