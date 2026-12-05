import { Ear } from 'lucide-react'

interface CenterRingsProps {
  playing: boolean
  /** 内联模式：随内容排版，用于把耳朵图案放在文字上方 */
  inline?: boolean
}

/**
 * 音频/听力舞台中央的听音图案：同心圆 + 脉动光圈 + 耳朵图标。
 * 播放时两层光圈向外扩散，暂停时保持静止。
 */
export default function CenterRings({ playing, inline = false }: CenterRingsProps) {
  return (
    <div
      className={`pp-hero-rings ${inline ? 'pp-hero-rings--inline' : ''} ${
        playing ? 'is-playing' : ''
      }`}
      aria-hidden="true"
    >
      <span className="pp-hero-ring" />
      <span className="pp-hero-ring" />
      <span className="pp-hero-ring" />
      {playing && (
        <>
          <span className="pp-hero-pulse" />
          <span className="pp-hero-pulse pp-hero-pulse--2" />
        </>
      )}
      <span className="pp-hero-core">
        <Ear className="h-6 w-6" />
      </span>
    </div>
  )
}
