export function timeToSeconds(time: string): number {
  const [h, m, s] = time.split(':')
  const [sec, ms] = s.split(',')
  return parseInt(h) * 3600 + parseInt(m) * 60 + parseInt(sec) + parseInt(ms || '0') / 1000
}

/**
 * 秒数转 SRT 时间戳（HH:MM:SS,mmm）。
 * 先按总毫秒取整再拆分，避免秒小数四舍五入到 1000 时溢出成非法时间戳，
 * 例如 1.9997s 应进位为 00:00:02,000 而非 00:00:01,1000。
 */
export function secondsToSrtTime(seconds: number): string {
  const totalMs = Math.round(seconds * 1000)
  const h = Math.floor(totalMs / 3_600_000)
  const m = Math.floor((totalMs % 3_600_000) / 60_000)
  const s = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`
}
