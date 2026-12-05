import { memo, type ReactNode } from 'react'

interface TranscriptRowProps {
  /** 行首标签：音频端是时间戳，PDF 端是句序号 */
  label: string
  /** 标签的鼠标悬停提示；音频端提示可拖动选区间 */
  labelTitle?: string
  /** 行首标签的交互：音频端按下可拖动选多句循环，PDF 端无 */
  onLabelMouseDown?: (e: React.MouseEvent) => void
  isActive?: boolean
  isPast?: boolean
  isRange?: boolean
  fontScale?: number
  onClick: () => void
  onMouseEnter?: () => void
  onKeyDown?: (e: React.KeyboardEvent) => void
  /** 正文内容：音频端是渲染后的字幕（可能含翻译），PDF 端是句子文本 */
  children: ReactNode
  /** 行内操作按钮：音频端的播放原声 / 收藏当前句 */
  actions?: ReactNode
  /** 供 PDF 端自动滚动定位 */
  dataSentenceIndex?: number
}

/**
 * 播放器右侧字幕栏的共用行组件（音频端与 PDF 听力端共用）。
 * 统一使用音频端的 pp-cue 视觉：衬线体、行首标签、当前句高亮与行内操作。
 */
const TranscriptRow = memo(function TranscriptRow({
  label,
  labelTitle,
  onLabelMouseDown,
  isActive = false,
  isPast = false,
  isRange = false,
  fontScale = 1,
  onClick,
  onMouseEnter,
  onKeyDown,
  children,
  actions,
  dataSentenceIndex,
}: TranscriptRowProps) {
  return (
    <div className="pp-cue-shell">
      <div
        onMouseEnter={onMouseEnter}
        className={`pp-cue ${isRange ? 'is-range' : ''} ${isActive ? 'is-active' : ''} ${isPast ? 'is-past' : ''}`}
        style={{ fontSize: `${1.125 * fontScale}rem` }}
        onClick={onClick}
        role="button"
        tabIndex={0}
        aria-current={isActive ? 'true' : undefined}
        data-sentence-index={dataSentenceIndex}
        onKeyDown={onKeyDown}
      >
        <span
          className="pp-cue-time"
          title={labelTitle}
          onMouseDown={onLabelMouseDown}
          style={onLabelMouseDown ? undefined : { cursor: 'default' }}
        >
          {label}
        </span>
        {children}
        {actions}
      </div>
    </div>
  )
})

export default TranscriptRow
