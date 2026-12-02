package content

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWhisperCacheSignatureIncludesRecognitionParams(t *testing.T) {
	base := whisperCacheSignature{
		MediaID: "/video/a.mp4", Model: "ggml-tiny.bin", Lang: "auto",
		Window: 25, Overlap: 3, NoGPU: false,
	}
	variants := []whisperCacheSignature{
		{MediaID: "/video/b.mp4", Model: base.Model, Lang: base.Lang, Window: base.Window, Overlap: base.Overlap},
		{MediaID: base.MediaID, Model: "ggml-small.bin", Lang: base.Lang, Window: base.Window, Overlap: base.Overlap},
		{MediaID: base.MediaID, Model: base.Model, Lang: "zh", Window: base.Window, Overlap: base.Overlap},
		{MediaID: base.MediaID, Model: base.Model, Lang: base.Lang, Window: 30, Overlap: base.Overlap},
		{MediaID: base.MediaID, Model: base.Model, Lang: base.Lang, Window: base.Window, Overlap: base.Overlap, NoGPU: true},
	}
	seen := map[string]bool{base.key(): true}
	for _, v := range variants {
		if seen[v.key()] {
			t.Fatalf("signature %+v produced duplicate cache key %s", v, v.key())
		}
		seen[v.key()] = true
	}
}

func TestWhisperWindowCacheRoundTripAndMissing(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/a.mp4", Model: "ggml-tiny.bin", Lang: "auto", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	windows := planWhisperWindows(60, whisperWindowDuration, whisperWindowOverlap)
	if len(windows) < 2 {
		t.Fatalf("expected multiple windows, got %d", len(windows))
	}

	if got := cache.missing(windows); len(got) != len(windows) {
		t.Fatalf("fresh cache: missing = %d, want %d", len(got), len(windows))
	}

	first := windows[0]
	item := SubtitleItem{ID: 1, StartTime: 1.5, EndTime: 3.0, Text: "你好"}
	if err := cache.save(first, []SubtitleItem{item}); err != nil {
		t.Fatalf("save: %v", err)
	}
	loaded, ok := cache.load(first)
	if !ok || len(loaded) != 1 || loaded[0].Text != item.Text {
		t.Fatalf("load = %v, %v; want the saved item", loaded, ok)
	}
	got := cache.missing(windows)
	if len(got) != len(windows)-1 {
		t.Fatalf("after caching first window: missing = %d, want %d", len(got), len(windows)-1)
	}

	all := cache.all()
	if len(all) != 1 || all[0].Text != item.Text {
		t.Fatalf("all = %v; want the cached item", all)
	}
}

func TestWhisperWindowCacheEmptyWindowCountsAsCovered(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/silent.mp4", Model: "m", Lang: "auto", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	win := audioWindow{StartTime: 0, Duration: 25}
	if err := cache.save(win, []SubtitleItem{}); err != nil {
		t.Fatalf("save empty: %v", err)
	}
	if got := cache.missing([]audioWindow{win}); len(got) != 0 {
		t.Fatalf("silent cached window should be covered, missing = %d", len(got))
	}
}

func TestWhisperWindowCacheRejectsStaleParams(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/a.mp4", Model: "ggml-tiny.bin", Lang: "auto", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	win := audioWindow{StartTime: 0, Duration: 25}
	if err := cache.save(win, []SubtitleItem{{ID: 1, Text: "旧模型结果"}}); err != nil {
		t.Fatal(err)
	}
	// 模型/语言变化后缓存目录不同，旧结果不会被读到
	other := newWhisperWindowCache(dir, whisperCacheSignature{
		MediaID: sig.MediaID, Model: "ggml-small.bin", Lang: sig.Lang, Window: sig.Window, Overlap: sig.Overlap,
	})
	if _, ok := other.load(win); ok {
		t.Fatal("stale model cache must not be loaded")
	}
	// 窗口边界变化也不会误命中
	shifted := audioWindow{StartTime: 1, Duration: 25}
	if _, ok := cache.load(shifted); ok {
		t.Fatal("shifted window must not hit cache")
	}
}

func TestWhisperWindowCacheClear(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/a.mp4", Model: "m", Lang: "auto", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	win := audioWindow{StartTime: 0, Duration: 25}
	if err := cache.save(win, []SubtitleItem{{ID: 1, Text: "x"}}); err != nil {
		t.Fatal(err)
	}
	cache.clear()
	if _, err := os.Stat(cache.dir); !os.IsNotExist(err) {
		t.Fatalf("cache dir should be removed, stat error = %v", err)
	}
	if got := cache.missing([]audioWindow{win}); len(got) != 1 {
		t.Fatalf("after clear: missing = %d, want 1", len(got))
	}
}

func TestOrderWindowsByPosition(t *testing.T) {
	windows := []audioWindow{
		{StartTime: 0, Duration: 25},
		{StartTime: 22, Duration: 25},
		{StartTime: 44, Duration: 25},
		{StartTime: 66, Duration: 14},
	}
	// 播放头在第三个窗口内：它应排第一，其余按距离由近到远
	ordered := orderWindowsByPosition(windows, 50)
	if ordered[0].StartTime != 44 {
		t.Fatalf("first window start = %v, want 44", ordered[0].StartTime)
	}
	if ordered[1].StartTime != 22 || ordered[2].StartTime != 66 || ordered[3].StartTime != 0 {
		t.Fatalf("unexpected order: %+v", ordered)
	}
	// position <= 0 时保持原顺序（首段优先）
	unchanged := orderWindowsByPosition(windows, 0)
	for i := range windows {
		if unchanged[i].StartTime != windows[i].StartTime {
			t.Fatalf("position 0 changed order at %d", i)
		}
	}
	// 不修改原切片
	if windows[0].StartTime != 0 || windows[1].StartTime != 22 {
		t.Fatal("orderWindowsByPosition mutated input")
	}
}

func TestWholeSubtitleCachePathMatchesLibraryService(t *testing.T) {
	dir := t.TempDir()
	mediaID := "/video/a.mp4"
	if got, want := wholeSubtitleCachePath(dir, mediaID), filepath.Join(dir, "subtitle-cache", md5Hash(mediaID)+".json"); got != want {
		t.Fatalf("path = %s, want %s", got, want)
	}
}
