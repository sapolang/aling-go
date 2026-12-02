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
