package content

import "sort"

// 分段识别的默认参数。窗口 25 秒、重叠 3 秒，首段足够短以便尽快出首句。
const (
	whisperWindowDuration = 25.0
	whisperWindowOverlap  = 3.0
)

// planWhisperWindows 按窗口长度与重叠生成覆盖 [0, duration] 的窗口序列。
// 首个窗口从 0 开始，后续窗口步长为 duration-overlap；最后一个窗口被裁剪到媒体总长。
// duration <= 0 或参数非法时返回 nil，调用方应回退到整文件转录。
func planWhisperWindows(duration, window, overlap float64) []audioWindow {
	if duration <= 0 || window <= 0 || overlap < 0 || overlap >= window {
		return nil
	}
	step := window - overlap
	windows := make([]audioWindow, 0, int(duration/step)+1)
	for start := 0.0; start < duration; start += step {
		end := start + window
		if end > duration {
			end = duration
		}
		length := end - start
		// 太短的尾窗没有识别价值，且 whisper 对极短音频容易误判；并入上一窗即可。
		if length < 1.0 && len(windows) > 0 {
			break
		}
		windows = append(windows, audioWindow{StartTime: start, Duration: length})
		if end >= duration {
			break
		}
	}
	return windows
}

// mergeWindowItems 把新窗口的字幕合并进已有结果，按绝对开始时间去重。
// 重叠区里同一句可能被两个窗口各识别一次：开始时间相差不超过 tolerance、
// 文本相同时视为重复，保留先到的一条（更早窗口通常识别更稳）。
func mergeWindowItems(existing, incoming []SubtitleItem, tolerance float64) []SubtitleItem {
	merged := make([]SubtitleItem, 0, len(existing)+len(incoming))
	merged = append(merged, existing...)
	for _, item := range incoming {
		duplicate := false
		for _, prev := range existing {
			if sameWhisperItem(prev, item, tolerance) {
				duplicate = true
				break
			}
		}
		if !duplicate {
			merged = append(merged, item)
		}
	}
	sort.SliceStable(merged, func(i, j int) bool {
		if merged[i].StartTime == merged[j].StartTime {
			return merged[i].EndTime < merged[j].EndTime
		}
		return merged[i].StartTime < merged[j].StartTime
	})
	for i := range merged {
		merged[i].ID = i + 1
	}
	return merged
}

// whisperDeduper 在增量推送阶段就按绝对时间戳去掉重叠区重复，
// 令 whisper:segments 事件里的字幕与最终结果保持一致。
type whisperDeduper struct {
	items     []SubtitleItem
	tolerance float64
}

func newWhisperDeduper(tolerance float64) *whisperDeduper {
	return &whisperDeduper{tolerance: tolerance}
}

// add 判断是否新句；是新句时记录并返回 true。
func (d *whisperDeduper) add(item SubtitleItem) bool {
	for _, prev := range d.items {
		if sameWhisperItem(prev, item, d.tolerance) {
			return false
		}
	}
	d.items = append(d.items, item)
	return true
}

// len 返回当前已接受的条目数，用于回退时记录窗口开始前的进度。
func (d *whisperDeduper) len() int {
	return len(d.items)
}

// truncate 丢弃索引 n 之后新加入的条目。GPU 尝试失败、改用 CPU 重试前用它
// 撤销当前窗口已推送的残留，避免两次识别结果混在一起。
func (d *whisperDeduper) truncate(n int) {
	if n < 0 {
		n = 0
	}
	if n >= len(d.items) {
		return
	}
	d.items = d.items[:n]
}

// snapshot 返回按开始时间排序、ID 连续编号的当前结果副本。
func (d *whisperDeduper) snapshot() []SubtitleItem {
	return mergeWindowItems(nil, d.items, d.tolerance)
}

// sameWhisperItem 判断两条字幕是否指向重叠区里的同一句。
func sameWhisperItem(a, b SubtitleItem, tolerance float64) bool {
	if a.Text != b.Text {
		return false
	}
	diff := a.StartTime - b.StartTime
	if diff < 0 {
		diff = -diff
	}
	return diff <= tolerance
}

// continuousCoveredUntil 返回从 playPosition 起「连续已缓存」区间的末端。
// 滞后指标要衡量播放头能否连续播放出字幕：用「最远覆盖点」会把结尾已缓存、
// 中间还有空洞的情况算成零滞后，用户实际还是会等字幕。
// covered 以窗口起点为键，窗口起点由 planWhisperWindows 保证唯一。
func continuousCoveredUntil(windows []audioWindow, covered map[float64]bool, playPosition float64) float64 {
	if len(windows) == 0 {
		return 0
	}
	idx := -1
	for i, win := range windows {
		if playPosition >= win.StartTime && playPosition < win.StartTime+win.Duration {
			idx = i
			break
		}
	}
	if idx < 0 {
		// 播放头落在媒体范围外时夹到首/尾窗口，避免返回 0 让滞后虚高。
		last := windows[len(windows)-1]
		if playPosition >= last.StartTime+last.Duration {
			idx = len(windows) - 1
		} else {
			idx = 0
		}
	}
	if !covered[windows[idx].StartTime] {
		return windows[idx].StartTime
	}
	until := windows[idx].StartTime + windows[idx].Duration
	for i := idx + 1; i < len(windows); i++ {
		if !covered[windows[i].StartTime] {
			break
		}
		until = windows[i].StartTime + windows[i].Duration
	}
	return until
}

// shiftWhisperItems 把窗口内的相对时间戳换算成媒体中的绝对时间戳。
func shiftWhisperItems(items []SubtitleItem, offset float64) []SubtitleItem {
	shifted := make([]SubtitleItem, len(items))
	copy(shifted, items)
	for i := range shifted {
		shifted[i].StartTime += offset
		shifted[i].EndTime += offset
	}
	return shifted
}
