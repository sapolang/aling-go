package content

import (
	"errors"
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
	lib.CacheSubtitles(file, subs)

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, ai: fake}
	res := svc.TranslateSubtitles(file)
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
	lib.CacheSubtitles(file, subs)

	fake := &fakeBatchTranslator{}
	svc := &SubtitleTranslateService{library: lib, ai: fake}
	if res := svc.TranslateSubtitles(file); !res.OK {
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
	svc2 := &SubtitleTranslateService{library: lib, ai: fake2}
	res := svc2.TranslateSubtitles(file)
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
	svc := &SubtitleTranslateService{library: lib, ai: &fakeBatchTranslator{}}
	res := svc.TranslateSubtitles("/media/none.mp3")
	if res.OK || res.Error == "" {
		t.Fatalf("expected error for empty subtitles, got %+v", res)
	}
}

func TestTranslateSubtitlesError(t *testing.T) {
	dir := t.TempDir()
	lib := NewLibraryService(nil, dir)
	file := "/media/err.mp3"
	lib.CacheSubtitles(file, []SubtitleItem{{ID: 1, Text: "Hello"}})
	fake := &fakeBatchTranslator{err: errors.New("api down")}
	svc := &SubtitleTranslateService{library: lib, ai: fake}
	res := svc.TranslateSubtitles(file)
	if res.OK || res.Error == "" {
		t.Fatalf("expected error from translator, got %+v", res)
	}
	// 失败也要带回原始字幕，供前端恢复显示
	if len(res.Items) != 1 || res.Items[0].Text != "Hello" {
		t.Fatalf("items on error = %+v, want original subtitle", res.Items)
	}
}
