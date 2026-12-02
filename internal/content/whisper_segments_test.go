package content

import (
	"math"
	"reflect"
	"testing"
)

func TestPlanWhisperWindows(t *testing.T) {
	tests := []struct {
		name     string
		duration float64
		window   float64
		overlap  float64
		want     []audioWindow
	}{
		{
			name:     "短媒体只用一个窗口",
			duration: 20,
			window:   25,
			overlap:  3,
			want:     []audioWindow{{StartTime: 0, Duration: 20}},
		},
		{
			name:     "长媒体按步长切分并裁剪尾窗",
			duration: 60,
			window:   25,
			overlap:  3,
			want: []audioWindow{
				{StartTime: 0, Duration: 25},
				{StartTime: 22, Duration: 25},
				{StartTime: 44, Duration: 16},
			},
		},
		{
			name:     "极短尾窗并入上一窗",
			duration: 46,
			window:   25,
			overlap:  3,
			want: []audioWindow{
				{StartTime: 0, Duration: 25},
				{StartTime: 22, Duration: 24},
			},
		},
		{
			name:     "无时长返回空",
			duration: 0,
			window:   25,
			overlap:  3,
			want:     nil,
		},
		{
			name:     "重叠不小于窗口返回空",
			duration: 60,
			window:   25,
			overlap:  25,
			want:     nil,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := planWhisperWindows(tt.duration, tt.window, tt.overlap)
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("窗口 = %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestWhisperWindowsCoverMediaWithoutGaps(t *testing.T) {
	windows := planWhisperWindows(183, 25, 3)
	if len(windows) < 2 {
		t.Fatalf("长媒体应产生多个窗口, got %d", len(windows))
	}
	if windows[0].StartTime != 0 {
		t.Fatalf("首个窗口必须从 0 开始, got %+v", windows[0])
	}
	for i := 1; i < len(windows); i++ {
		prevEnd := windows[i-1].StartTime + windows[i-1].Duration
		if windows[i].StartTime >= prevEnd {
			t.Fatalf("窗口 %d 与前窗存在间隙: %+v / %+v", i, windows[i-1], windows[i])
		}
		if gap := prevEnd - windows[i].StartTime; math.Abs(gap-whisperWindowOverlap) > 1e-6 {
			t.Fatalf("窗口 %d 重叠 = %v, want %v", i, gap, whisperWindowOverlap)
		}
	}
	last := windows[len(windows)-1]
	if math.Abs(last.StartTime+last.Duration-183) > 1e-6 {
		t.Fatalf("末窗应覆盖到媒体结尾, got %+v", last)
	}
}

func TestMergeWindowItemsDeduplicatesOverlap(t *testing.T) {
	existing := []SubtitleItem{
		{ID: 1, StartTime: 20, EndTime: 24, Text: "hello"},
		{ID: 2, StartTime: 24.2, EndTime: 27, Text: "world"},
	}
	incoming := []SubtitleItem{
		{ID: 1, StartTime: 20.05, EndTime: 24.1, Text: "hello"}, // 重叠区重复
		{ID: 2, StartTime: 26.9, EndTime: 30, Text: "again"},
	}
	got := mergeWindowItems(existing, incoming, 0.2)
	if len(got) != 3 {
		t.Fatalf("合并结果 = %+v, want 3 条", got)
	}
	if got[0].Text != "hello" || got[0].StartTime != 20 {
		t.Fatalf("重复项应保留先到的那条, got %+v", got[0])
	}
	if got[2].Text != "again" || got[2].StartTime != 26.9 {
		t.Fatalf("新句应追加, got %+v", got[2])
	}
	for i, item := range got {
		if item.ID != i+1 {
			t.Fatalf("ID 应重新连续编号, got %+v", got)
		}
	}
}

func TestShiftWhisperItems(t *testing.T) {
	items := []SubtitleItem{{ID: 1, StartTime: 1.5, EndTime: 3, Text: "x"}}
	got := shiftWhisperItems(items, 22)
	if got[0].StartTime != 23.5 || got[0].EndTime != 25 {
		t.Fatalf("偏移换算错误: %+v", got[0])
	}
	if items[0].StartTime != 1.5 {
		t.Fatal("shift 不应修改输入切片")
	}
	if got := shiftWhisperItems(items, 0); &got[0] == &items[0] {
		t.Fatal("offset=0 时也应返回独立副本")
	}
}

func TestWhisperDeduperTruncateDropsFailedAttemptItems(t *testing.T) {
	d := newWhisperDeduper(0.2)
	if !d.add(SubtitleItem{StartTime: 1, EndTime: 2, Text: "prior"}) {
		t.Fatal("前一窗口的句子应被接受")
	}
	// GPU 尝试在失败前已经流式产出了当前窗口的部分句子。
	before := d.len()
	if !d.add(SubtitleItem{StartTime: 22, EndTime: 24, Text: "gpu partial"}) {
		t.Fatal("当前窗口的首句应被接受")
	}

	// 回退到 CPU 前应把这些残留丢掉，避免两种识别结果混在一起。
	d.truncate(before)
	snapshot := d.snapshot()
	if len(snapshot) != 1 || snapshot[0].Text != "prior" {
		t.Fatalf("truncate 后应只保留当前窗口之前的条目, got %+v", snapshot)
	}

	// 丢弃后 CPU 产出的同一句必须能重新加入，否则会被误判为重复而丢失。
	if !d.add(SubtitleItem{StartTime: 22, EndTime: 24, Text: "gpu partial"}) {
		t.Fatal("truncate 后同一句应可重新加入")
	}
	if d.len() != 2 {
		t.Fatalf("重新加入后 len = %d, want 2", d.len())
	}
}

func TestWhisperDeduperDeduplicatesAcrossWindows(t *testing.T) {
	d := newWhisperDeduper(0.2)
	if !d.add(SubtitleItem{StartTime: 20, EndTime: 24, Text: "hello"}) {
		t.Fatal("首句应被接受")
	}
	if d.add(SubtitleItem{StartTime: 20.1, EndTime: 24.1, Text: "hello"}) {
		t.Fatal("重叠区的重复句应被丢弃")
	}
	if !d.add(SubtitleItem{StartTime: 24.5, EndTime: 28, Text: "world"}) {
		t.Fatal("不同句应被接受")
	}
	snapshot := d.snapshot()
	if len(snapshot) != 2 {
		t.Fatalf("快照 = %+v, want 2 条", snapshot)
	}
	if snapshot[0].Text != "hello" || snapshot[1].Text != "world" {
		t.Fatalf("快照顺序错误: %+v", snapshot)
	}
	for i, item := range snapshot {
		if item.ID != i+1 {
			t.Fatalf("ID 应连续编号, got %+v", snapshot)
		}
	}
}

func TestParseFFmpegDuration(t *testing.T) {
	stderr := `Input #0, mov,mp4 from "a.mp4":
  Duration: 01:02:03.45, start: 0.000000, bitrate: 128 kb/s
    Stream #0:0: Audio: aac`
	got, ok := parseFFmpegDuration(stderr)
	if !ok || math.Abs(got-3723.45) > 1e-6 {
		t.Fatalf("时长 = %v, ok = %v, want 3723.45", got, ok)
	}
	if _, ok := parseFFmpegDuration("no duration here"); ok {
		t.Fatal("无 Duration 字段时不应成功")
	}
}

func TestContinuousCoveredUntil(t *testing.T) {
	windows := planWhisperWindows(100, 25, 5) // 0,20,40,60,80 起点的窗口
	if len(windows) != 5 {
		t.Fatalf("窗口数 = %d, want 5", len(windows))
	}
	cov := func(idxs ...int) map[float64]bool {
		m := make(map[float64]bool)
		for _, i := range idxs {
			m[windows[i].StartTime] = true
		}
		return m
	}

	// 播放头所在窗口未覆盖：截止点就是该窗口起点，滞后 = 播放头 - 起点。
	if got := continuousCoveredUntil(windows, cov(0, 1), 45); math.Abs(got-40) > 1e-6 {
		t.Fatalf("未覆盖窗口截止点 = %v, want 40", got)
	}
	// 从播放头向后连续覆盖：取连续性末端。
	if got := continuousCoveredUntil(windows, cov(0, 1, 2, 3), 25); math.Abs(got-85) > 1e-6 {
		t.Fatalf("连续覆盖末端 = %v, want 85", got)
	}
	// 中间有空洞：只算到空洞前，不能因为更远的窗口已缓存就报零滞后。
	if got := continuousCoveredUntil(windows, cov(0, 1, 3), 25); math.Abs(got-45) > 1e-6 {
		t.Fatalf("空洞后截止点 = %v, want 45", got)
	}
	// 播放头超出媒体末端时夹到最后一个窗口。
	if got := continuousCoveredUntil(windows, cov(4), 999); math.Abs(got-100) > 1e-6 {
		t.Fatalf("超出末端截止点 = %v, want 100", got)
	}
	// 无窗口时返回 0。
	if got := continuousCoveredUntil(nil, map[float64]bool{}, 10); got != 0 {
		t.Fatalf("空窗口 = %v, want 0", got)
	}
}
