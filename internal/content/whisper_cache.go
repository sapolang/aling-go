package content

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

// whisperCacheSignature 决定窗口缓存能否复用。模型、语言、窗口参数或 GPU 状态
// 任一变化都会落到不同的缓存目录，从而自动重新识别，无需手动失效界面。
type whisperCacheSignature struct {
	MediaID string
	Model   string
	Lang    string
	Window  float64
	Overlap float64
	NoGPU   bool
}

func (sig whisperCacheSignature) key() string {
	return md5Hash(fmt.Sprintf("%s|%s|%s|%.3f|%.3f|%t",
		sig.MediaID, sig.Model, sig.Lang, sig.Window, sig.Overlap, sig.NoGPU))
}

// whisperWindowCacheFile 是单个窗口的缓存内容。时间戳采用媒体中的绝对秒数，
// 与 whisper:segments 事件保持一致；空识别结果也要落盘（Items 为空数组），
// 否则静音窗口每次重新转录都会被重复识别。
type whisperWindowCacheFile struct {
	StartTime float64        `json:"startTime"`
	Duration  float64        `json:"duration"`
	Model     string         `json:"model"`
	Lang      string         `json:"lang"`
	Items     []SubtitleItem `json:"items"`
}

type whisperWindowCache struct {
	dir string
	sig whisperCacheSignature
}

func newWhisperWindowCache(dataDir string, sig whisperCacheSignature) *whisperWindowCache {
	return &whisperWindowCache{
		dir: filepath.Join(dataDir, "subtitle-cache", "windows", sig.key()),
		sig: sig,
	}
}

func windowCacheFileName(win audioWindow) string {
	return fmt.Sprintf("%d-%d.json", int64(win.StartTime*1000), int64(win.Duration*1000))
}

func (c *whisperWindowCache) path(win audioWindow) string {
	return filepath.Join(c.dir, windowCacheFileName(win))
}

// validWindowFile 校验缓存文件是否与当前窗口和识别参数匹配，避免模型/语言切换后
// 或窗口边界变化后误用旧结果。时间允许 50ms 容差，抵消毫秒取整误差。
func validWindowFile(f whisperWindowCacheFile, sig whisperCacheSignature, win audioWindow) bool {
	if f.Items == nil || f.Model != sig.Model || f.Lang != sig.Lang {
		return false
	}
	if !near(f.StartTime, win.StartTime, 0.05) || !near(f.Duration, win.Duration, 0.05) {
		return false
	}
	return true
}

func near(a, b, tolerance float64) bool {
	diff := a - b
	if diff < 0 {
		diff = -diff
	}
	return diff <= tolerance
}

// load 读取窗口缓存。第二个返回值为是否命中；空数组是有效命中。
func (c *whisperWindowCache) load(win audioWindow) ([]SubtitleItem, bool) {
	data, err := os.ReadFile(c.path(win))
	if err != nil {
		return nil, false
	}
	var f whisperWindowCacheFile
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, false
	}
	if !validWindowFile(f, c.sig, win) {
		return nil, false
	}
	return f.Items, true
}

// save 写入窗口缓存。先写临时文件再重命名，避免中途退出留下半截 JSON。
func (c *whisperWindowCache) save(win audioWindow, items []SubtitleItem) error {
	if err := os.MkdirAll(c.dir, 0755); err != nil {
		return err
	}
	data, err := json.Marshal(whisperWindowCacheFile{
		StartTime: win.StartTime,
		Duration:  win.Duration,
		Model:     c.sig.Model,
		Lang:      c.sig.Lang,
		Items:     items,
	})
	if err != nil {
		return err
	}
	final := c.path(win)
	tmp := final + ".tmp"
	if err := os.WriteFile(tmp, data, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, final)
}

// missing 返回尚未缓存的窗口。已缓存窗口（含静音窗口）不再重复识别。
func (c *whisperWindowCache) missing(windows []audioWindow) []audioWindow {
	out := make([]audioWindow, 0, len(windows))
	for _, win := range windows {
		if _, ok := c.load(win); !ok {
			out = append(out, win)
		}
	}
	return out
}

// clear 删除当前签名下的全部窗口缓存，用于显式重新转录。
func (c *whisperWindowCache) clear() {
	_ = os.RemoveAll(c.dir)
}

// all 合并该媒体、当前签名下的全部窗口缓存，按绝对时间排序去重。
func (c *whisperWindowCache) all() []SubtitleItem {
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return nil
	}
	var items []SubtitleItem
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(c.dir, entry.Name()))
		if err != nil {
			continue
		}
		var f whisperWindowCacheFile
		if err := json.Unmarshal(data, &f); err != nil || f.Model != c.sig.Model || f.Lang != c.sig.Lang || f.Items == nil {
			continue
		}
		items = append(items, f.Items...)
	}
	if len(items) == 0 {
		return nil
	}
	return mergeWindowItems(nil, items, 0.2)
}

// wholeSubtitleCachePath 与 LibraryService.CacheSubtitles 的键规则保持一致，
// 让分段转录的中间结果也能被 openLocalMedia 的 getCachedSubtitles 直接读到。
func wholeSubtitleCachePath(dataDir, mediaID string) string {
	return filepath.Join(dataDir, "subtitle-cache", md5Hash(mediaID)+".json")
}

// writeWholeSubtitleCache 把当前聚合字幕写入整份缓存，使中断后重新打开媒体
// 也能恢复已识别部分。写入失败只记日志，不影响识别主流程。
func writeWholeSubtitleCache(dataDir, mediaID string, items []SubtitleItem) {
	data, err := json.Marshal(items)
	if err != nil {
		return
	}
	_ = os.WriteFile(wholeSubtitleCachePath(dataDir, mediaID), data, 0644)
}

// orderWindowsByPosition 把窗口按与播放头的距离排序：先识别播放头附近的窗口，
// 其余按时间先后顺序跟上。position <= 0 时保持原顺序（首段优先）。
// 排序只影响识别顺序，字幕本身仍按绝对时间合并，不会打乱显示。
func orderWindowsByPosition(windows []audioWindow, position float64) []audioWindow {
	if position <= 0 || len(windows) < 2 {
		return windows
	}
	ordered := make([]audioWindow, len(windows))
	copy(ordered, windows)
	center := func(w audioWindow) float64 { return w.StartTime + w.Duration/2 }
	sort.SliceStable(ordered, func(i, j int) bool {
		di, dj := center(ordered[i])-position, center(ordered[j])-position
		if di < 0 {
			di = -di
		}
		if dj < 0 {
			dj = -dj
		}
		return di < dj
	})
	return ordered
}
