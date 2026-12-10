import type { PageViewport } from 'pdfjs-dist'

/** 含中文的字符范围：CJK 统一表意文字与全角标点。 */
export const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/

export interface CjkTextItem {
  str: string
  transform: number[]
  width: number
  /** 原件这一行的字体风格；拿不到字体名时留空，由字号推断（见 patchCjkText）。 */
  serif?: boolean
  bold?: boolean
}

// 中文字体栈：优先用与原件风格一致的族，再退回系统默认。
// 安卓上 "Noto Sans/Serif CJK SC" 才是实际存在的族名，generic 家族兜底。
const SANS_STACK =
  '-apple-system, "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif'
const SERIF_STACK =
  '"Songti SC", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "Songti TC", serif'

/** 6 元素仿射矩阵相乘，与 pdf.js 的 Util.transform 等价；这里自己算，免得静态引入整个包。 */
export function multiplyTransform(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ]
}

// 底色判定：取样像素里有多少比例落在「底色 ± 容差」范围内，低于这个值就认为
// 文字压在图片或渐变上，直接盖一块底色会破坏原图，宁可不改。
const BACKGROUND_SHARE = 0.6
const BACKGROUND_TOLERANCE = 16

// 字号超过正文中位数的这个倍数就按标题处理。
const HEADING_RATIO = 1.5

function medianFontSize(items: CjkTextItem[], viewport: PageViewport): number {
  const sizes: number[] = []
  for (const item of items) {
    const t = multiplyTransform(viewport.transform, item.transform)
    const size = Math.hypot(t[2], t[3])
    if (Number.isFinite(size) && size >= 2) sizes.push(size)
  }
  if (sizes.length === 0) return 0
  sizes.sort((a, b) => a - b)
  return sizes[sizes.length >> 1]
}

/**
 * 部分 PDF 的中文字体在浏览器里解析失败时，pdf.js 会退回单字节编码把中文画成
 * ASCII 乱码，而 getTextContent 取到的文本是好的。这里按文本块位置用系统字体重绘
 * 一遍中文，把乱码盖掉。
 *
 * 不做「是不是乱码」的猜测：实测笔画密度在正常中文和乱码之间大面积重叠（正常
 * 0.089–0.208，乱码 0.132–0.194），阈值判不准。改成一个确定性的安全条件——只在
 * 底色均匀的文字块上重绘；压在图片上的文字直接跳过。真实文档上对比过，正常页面
 * 重绘前后几乎一致（原位、同宽度），乱码页面则被还原成可读中文。
 *
 * 已知代价：中文块改用系统字体，字形不可能与原件完全一致；竖排或旋转文字跳过。
 * 原件是宋体时走衬线栈、是黑体时走无衬线栈（见 CjkTextItem.serif），避免整体观感
 * 被换成另一种字体。
 */
export function patchCjkText(
  context: CanvasRenderingContext2D,
  items: CjkTextItem[],
  viewport: PageViewport,
  dpr: number,
): void {
  if (items.length === 0) return
  const canvas = context.canvas

  // 先缩到一半再读像素：整页 getImageData 在手机上要几十 MB，缩小后只要几 MB，
  // 判断底色是否均匀不需要全分辨率。
  const sample = document.createElement('canvas')
  sample.width = Math.max(1, Math.floor(canvas.width / 2))
  sample.height = Math.max(1, Math.floor(canvas.height / 2))
  const sampleContext = sample.getContext('2d', { willReadFrequently: true })
  if (!sampleContext) return
  sampleContext.drawImage(canvas, 0, 0, sample.width, sample.height)
  const pixels = sampleContext.getImageData(0, 0, sample.width, sample.height).data
  const ratio = sample.width / canvas.width
  const stride = sample.width * 4

  context.save()
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.textBaseline = 'alphabetic'

  // 拿不到字体名时按中文排版惯例推断：正文用宋体、标题用黑体。以本页中文字号的
  // 中位数为正文基准，明显更大的行当标题。
  const medianSize = medianFontSize(items, viewport)

  for (const item of items) {
    const transform = multiplyTransform(viewport.transform, item.transform)
    // 旋转或竖排文字按横排重画会跑到别处，直接跳过。
    if (Math.abs(transform[1]) > 0.01 || Math.abs(transform[2]) > 0.01) continue
    const fontSize = Math.hypot(transform[2], transform[3])
    if (!Number.isFinite(fontSize) || fontSize < 2) continue
    const x = transform[4]
    const baselineY = transform[5]
    const targetWidth = Math.max(item.width * viewport.scale, fontSize * item.str.length * 0.6)
    const boxX = Math.max(0, Math.floor(x - 2))
    const boxY = Math.max(0, Math.floor(baselineY - fontSize * 1.05))
    const boxW = Math.min(viewport.width - boxX, Math.ceil(targetWidth + 6))
    const boxH = Math.min(viewport.height - boxY, Math.ceil(fontSize * 1.35))
    if (boxW <= 0 || boxH <= 0) continue

    const px = Math.max(0, Math.round(boxX * dpr * ratio))
    const py = Math.max(0, Math.round(boxY * dpr * ratio))
    const pw = Math.min(sample.width - px, Math.round(boxW * dpr * ratio))
    const ph = Math.min(sample.height - py, Math.round(boxH * dpr * ratio))
    if (pw <= 0 || ph <= 0) continue

    // 底色取文字块左上角，再统计有多少像素贴近它；不均匀说明压在图片上，跳过。
    const bgIndex = py * stride + px * 4
    const bgR = pixels[bgIndex]
    const bgG = pixels[bgIndex + 1]
    const bgB = pixels[bgIndex + 2]
    let uniform = 0
    for (let row = 0; row < ph; row++) {
      const start = (py + row) * stride + px * 4
      for (let col = 0; col < pw; col++) {
        const i = start + col * 4
        if (
          Math.abs(pixels[i] - bgR) <= BACKGROUND_TOLERANCE &&
          Math.abs(pixels[i + 1] - bgG) <= BACKGROUND_TOLERANCE &&
          Math.abs(pixels[i + 2] - bgB) <= BACKGROUND_TOLERANCE
        ) {
          uniform++
        }
      }
    }
    if (uniform / (pw * ph) < BACKGROUND_SHARE) continue

    context.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`
    context.fillRect(boxX, boxY, boxW, boxH)
    context.fillStyle = '#000000'
    // 按原件风格选衬线或黑体：中文正文多是宋体，一律用黑体盖上去会显得又粗又陌生。
    const serif = item.serif ?? !(medianSize > 0 && fontSize > medianSize * HEADING_RATIO)
    const stack = serif ? SERIF_STACK : SANS_STACK
    const weight = item.bold ? '600 ' : ''
    context.font = `${weight}${fontSize}px ${stack}`
    // 按原始文本宽度横向缩放，免得重绘的中文压到同一行相邻的英文上。
    const measured = context.measureText(item.str).width
    const scaleX = measured > 0 ? Math.min(1.6, Math.max(0.6, targetWidth / measured)) : 1
    context.save()
    context.translate(x, baselineY)
    context.scale(scaleX, 1)
    context.fillText(item.str, 0, 0)
    context.restore()
  }

  context.restore()
}
