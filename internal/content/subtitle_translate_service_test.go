package content

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeBatchTranslator struct {
	calls   [][]string
	results map[string]string
	err     error
}

func (f *fakeBatchTranslator) TranslateBatch(texts []string) ([]string, error) {
	f.calls = append(f.calls, texts)
	if f.err != nil {
		return nil, f.err
	}
	out := make([]string, len(texts))
	for i, t := range texts {
		if v, ok := f.results[t]; ok {
			out[i] = v
		} else {
			out[i] = "译:" + t
		}
	}
	return out, nil
}

func TestSubtitleHasCJK(t *testing.T) {
	cases := []struct {
		text string
		want bool
	}{
		{"Hello world", false},
		{"你好世界", true},
		{"Hello 你好", true},
		{"こんにちは", true},
		{"안녕하세요", true},
		{"", false},
		{"[Music]", false},
	}
	for _, c := range cases {
		if got := subtitleHasCJK(c.text); got != c.want {
			t.Errorf("subtitleHasCJK(%q) = %v, want %v", c.text, got, c.want)
		}
	}
}

func TestTranslateSubtitlesBilingualAndScoped(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/talk.mp3"
	// 三条英文字幕 + 一条已是中文 + 一条双语 + 一条空
	subs := []SubtitleItem{
		{ID: 1, StartTime: 0, EndTime: 1, Text: "Hello world"},
		{ID: 2, StartTime: 1, EndTime: 2, Text: "Good morning"},
		{ID: 3, StartTime: 2, EndTime: 3, Text: "你好世界"},
		{ID: 4, StartTime: 3, EndTime: 4, Text: "Nice day\n美好的一天"},
		{ID: 5, StartTime: 4, EndTime: 5, Text: "   "},
	}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	res := svc.TranslateSubtitles("html5", file, subs)
	if !res.OK || res.Error != "" {
		t.Fatalf("TranslateSubtitles: %+v", res)
	}
	// 只翻 2 条英文；中文、双语、空行跳过
	if len(fake.calls) != 1 || len(fake.calls[0]) != 2 {
		t.Fatalf("batch calls = %v, want one batch of 2", fake.calls)
	}
	if res.Count != 5 || res.Skipped != 3 {
		t.Fatalf("result = %+v, want Count=5 Skipped=3", res)
	}

	got := lib.GetCachedSubtitles(file)
	if len(got) != 5 {
		t.Fatalf("cached count = %d, want 5", len(got))
	}
	if got[0].Text != "Hello world\n译:Hello world" {
		t.Errorf("sub 1 text = %q", got[0].Text)
	}
	if got[1].Text != "Good morning\n译:Good morning" {
		t.Errorf("sub 2 text = %q", got[1].Text)
	}
	if got[2].Text != "你好世界" {
		t.Errorf("Chinese line changed: %q", got[2].Text)
	}
	if got[3].Text != "Nice day\n美好的一天" {
		t.Errorf("bilingual line changed: %q", got[3].Text)
	}
}

func TestTranslateSubtitlesBatchesAndCache(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/long.mp3"
	// 31 条英文，应分两批（30 + 1）
	subs := make([]SubtitleItem, 31)
	for i := range subs {
		subs[i] = SubtitleItem{ID: i + 1, Text: "English " + string(rune('A'+i))}
	}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	if res := svc.TranslateSubtitles("html5", file, subs); !res.OK {
		t.Fatalf("TranslateSubtitles: %+v", res)
	}
	if len(fake.calls) != 2 {
		t.Fatalf("batch count = %d, want 2", len(fake.calls))
	}
	if len(fake.calls[0]) != 30 || len(fake.calls[1]) != 1 {
		t.Fatalf("batch sizes = %d, %d; want 30, 1", len(fake.calls[0]), len(fake.calls[1]))
	}
	got := lib.GetCachedSubtitles(file)
	if !strings.Contains(got[30].Text, "\n译:") {
		t.Errorf("last subtitle not translated: %q", got[30].Text)
	}

	// 第二次调用：全部已含中文，不再请求 AI
	fake2 := &fakeBatchTranslator{}
	svc2 := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake2}
	res := svc2.TranslateSubtitles("html5", file, got)
	if !res.OK {
		t.Fatalf("second TranslateSubtitles: %+v", res)
	}
	if len(fake2.calls) != 0 {
		t.Fatalf("second run called AI %d times, want 0", len(fake2.calls))
	}
	if res.Skipped != 31 {
		t.Errorf("second run skipped = %d, want 31", res.Skipped)
	}
}

func TestTranslateSubtitlesNoSubtitles(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: &fakeBatchTranslator{}}
	res := svc.TranslateSubtitles("html5", "/media/none.mp3", nil)
	if res.OK || res.Error == "" {
		t.Fatalf("expected error for empty subtitles, got %+v", res)
	}
}

func TestTranslateSubtitlesError(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/err.mp3"
	fake := &fakeBatchTranslator{err: errors.New("api down")}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	items := []SubtitleItem{{ID: 1, Text: "Hello"}}
	res := svc.TranslateSubtitles("html5", file, items)
	if res.OK || res.Error == "" {
		t.Fatalf("expected error from translator, got %+v", res)
	}
	// 失败也要带回原始字幕，供前端恢复显示
	if len(res.Items) != 1 || res.Items[0].Text != "Hello" {
		t.Fatalf("items on error = %+v, want original subtitle", res.Items)
	}
}

// failSecondBatchTranslator 第一批成功、第二批失败，用于验证部分结果会写回缓存。
type failSecondBatchTranslator struct{ calls int }

func (f *failSecondBatchTranslator) TranslateBatch(texts []string) ([]string, error) {
	f.calls++
	if f.calls == 2 {
		return nil, errors.New("second batch failed")
	}
	out := make([]string, len(texts))
	for i := range texts {
		out[i] = "译:" + texts[i]
	}
	return out, nil
}

func TestTranslateSubtitlesKeepsPartialBatchOnError(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/partial.mp3"
	items := make([]SubtitleItem, 31)
	for i := range items {
		items[i] = SubtitleItem{ID: i + 1, Text: "English " + string(rune('A'+i))}
	}

	svc := &SubtitleTranslateService{
		library:  lib,
		platform: &PlatformService{dataDir: dir},
		ai:       &failSecondBatchTranslator{},
	}
	res := svc.TranslateSubtitles("html5", file, items)
	if res.OK || res.Error == "" {
		t.Fatalf("expected error, got %+v", res)
	}
	// 返回给前端的内容要包含第一批译文
	if !strings.Contains(res.Items[0].Text, "\n译:") {
		t.Fatalf("first batch missing from result: %q", res.Items[0].Text)
	}
	if strings.Contains(res.Items[30].Text, "\n译:") {
		t.Fatalf("second batch should stay untranslated: %q", res.Items[30].Text)
	}
	// 已完成的批次必须已经落盘，重开媒体能恢复
	cached := lib.GetCachedSubtitles(file)
	if !strings.Contains(cached[0].Text, "\n译:") {
		t.Fatalf("first batch not persisted: %q", cached[0].Text)
	}
	if strings.Contains(cached[30].Text, "\n译:") {
		t.Fatalf("failed batch should not be persisted: %q", cached[30].Text)
	}
}

// 在线视频的字幕缓存在平台命名空间下，整份翻译必须写回同一份缓存，
// 否则重开视频读到的仍是未翻译字幕。
func TestTranslateSubtitlesPlatformCache(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	platform := &PlatformService{dataDir: dir}

	const sourceKind = "youtube"
	const sourceKey = "yt:abc12345678"
	kind, id, err := normalizePlatformSource(sourceKind, sourceKey)
	if err != nil {
		t.Fatalf("normalizePlatformSource: %v", err)
	}
	items := []SubtitleItem{
		{ID: 0, StartTime: 0, EndTime: 1, Text: "Hello"},
		{ID: 1, StartTime: 1, EndTime: 2, Text: "你好"},
	}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: platform, ai: fake}
	res := svc.TranslateSubtitles(sourceKind, sourceKey, items)
	if !res.OK || res.Error != "" {
		t.Fatalf("TranslateSubtitles: %+v", res)
	}
	if res.Count != 2 || res.Skipped != 1 {
		t.Fatalf("result = %+v, want Count=2 Skipped=1", res)
	}
	if len(fake.calls) != 1 || len(fake.calls[0]) != 1 || fake.calls[0][0] != "Hello" {
		t.Fatalf("batch calls = %v, want [Hello]", fake.calls)
	}

	// 译文写回平台缓存，重新打开视频仍能读到中文
	gotRaw, err := os.ReadFile(platform.platformSubtitleCachePath(kind, id))
	if err != nil {
		t.Fatal(err)
	}
	var got []SubtitleCue
	if err := json.Unmarshal(gotRaw, &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Text != "Hello\n译:Hello" {
		t.Fatalf("platform cache = %+v, want translated bilingual cue", got)
	}
	if got[1].Text != "你好" {
		t.Errorf("Chinese cue changed: %q", got[1].Text)
	}
}

// 播客在线音频的播放路径就是 audio_url，字幕缓存也按这个键保存；
// 翻译必须写回同一个文件，重开节目才能看到译文。
func TestTranslateSubtitlesPodcastAudioURL(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	const audioURL = "https://example.com/episode.mp3"
	items := []SubtitleItem{{ID: 1, StartTime: 0, EndTime: 1, Text: "Hello"}}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	res := svc.TranslateSubtitles("html5", audioURL, items)
	if !res.OK || res.Error != "" {
		t.Fatalf("TranslateSubtitles: %+v", res)
	}

	cachePath := filepath.Join(dir, "subtitle-cache", md5Hash(audioURL)+".json")
	gotRaw, err := os.ReadFile(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	var got []SubtitleItem
	if err := json.Unmarshal(gotRaw, &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Text != "Hello\n译:Hello" {
		t.Fatalf("podcast cache = %+v, want translated bilingual item", got)
	}
}

// 边播边翻只翻译当前 30s 窗口：窗口外不动、已有中文跳过，
// 返回的 Items 仍是完整列表，便于前端整体替换显示。
func TestTranslateSubtitlesRange(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/window.mp3"
	items := []SubtitleItem{
		{ID: 1, StartTime: 0, EndTime: 1, Text: "Before"},
		{ID: 2, StartTime: 5, EndTime: 6, Text: "Hello"},
		{ID: 3, StartTime: 10, EndTime: 11, Text: "你好"},
		{ID: 4, StartTime: 15, EndTime: 16, Text: "World"},
		{ID: 5, StartTime: 40, EndTime: 41, Text: "After"},
	}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	res := svc.TranslateSubtitlesRange("html5", file, items, 5, 30)
	if !res.OK || res.Error != "" {
		t.Fatalf("TranslateSubtitlesRange: %+v", res)
	}
	// 窗口 [5,35) 内仅 2、4 需要翻；3 已有中文，1/5 在窗口外
	if len(fake.calls) != 1 || len(fake.calls[0]) != 2 {
		t.Fatalf("batch calls = %v, want one batch of 2", fake.calls)
	}
	if res.Count != 3 || res.Skipped != 1 {
		t.Fatalf("result = %+v, want Count=3 Skipped=1", res)
	}
	if len(res.Items) != len(items) {
		t.Fatalf("items = %d, want %d", len(res.Items), len(items))
	}
	if res.Items[1].Text != "Hello\n译:Hello" || res.Items[3].Text != "World\n译:World" {
		t.Fatalf("window items not translated: %+v", res.Items)
	}
	if res.Items[0].Text != "Before" || res.Items[4].Text != "After" {
		t.Fatalf("items outside window changed: %+v", res.Items)
	}
	if res.Items[2].Text != "你好" {
		t.Fatalf("Chinese item changed: %q", res.Items[2].Text)
	}

	// 缓存写回完整列表，窗口外保持原样
	got := lib.GetCachedSubtitles(file)
	if len(got) != 5 || got[0].Text != "Before" || got[4].Text != "After" {
		t.Fatalf("cached items = %+v, want full list with outside window untouched", got)
	}
}

// 播放推进到下一个窗口时只翻新进入的句子，已翻过的句子不重复请求。
func TestTranslateSubtitlesRangeRolling(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/rolling.mp3"
	items := []SubtitleItem{
		{ID: 1, StartTime: 0, EndTime: 1, Text: "First"},
		{ID: 2, StartTime: 35, EndTime: 36, Text: "Second"},
	}

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, platform: &PlatformService{dataDir: dir}, ai: fake}
	first := svc.TranslateSubtitlesRange("html5", file, items, 0, 30)
	if !first.OK || first.Count != 1 || len(fake.calls) != 1 {
		t.Fatalf("first window: %+v, calls=%v", first, fake.calls)
	}

	second := svc.TranslateSubtitlesRange("html5", file, first.Items, 10, 30)
	if !second.OK || second.Count != 1 || len(fake.calls) != 2 {
		t.Fatalf("second window: %+v, calls=%v", second, fake.calls)
	}
	if fake.calls[1][0] != "Second" {
		t.Fatalf("second window texts = %v, want [Second]", fake.calls[1])
	}
	if !strings.Contains(second.Items[0].Text, "\n译:") {
		t.Errorf("first window text lost on rolling: %q", second.Items[0].Text)
	}

	// 重复同一窗口不再请求 AI（幂等）
	third := svc.TranslateSubtitlesRange("html5", file, second.Items, 10, 30)
	if !third.OK || third.Count != 1 || third.Skipped != 1 || len(fake.calls) != 2 {
		t.Fatalf("repeat window: %+v, calls=%v", third, fake.calls)
	}
}
