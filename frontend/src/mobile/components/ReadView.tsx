import type { LibraryFile } from '../api'
import { ArticleReadView } from '../views/ArticleReadView'
import { PdfReadView } from '../views/PdfReadView'

export function ReadView({ file }: { file: LibraryFile }) {
  // PDF 用 pdf.js 画原版页面：手机浏览器（尤其 Android）没有内联 PDF 阅读器，
  // 后端抽取的纯文本又会丢版式、图片和表格。网页文章继续用抽取后的正文。
  if (file.type === 'pdf') return <PdfReadView file={file} />
  return <ArticleReadView file={file} />
}
