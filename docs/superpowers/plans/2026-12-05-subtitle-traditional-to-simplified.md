# 字幕繁转简 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Whisper 转录和 YouTube 繁体字幕统一显示为简体，并让旧字幕缓存在读取时自动转换。

**Architecture:** 在 `internal/content` 增加一个基于纯 Go OpenCC `t2s` 的共享转换器；Whisper 在流式 stdout 和最终 JSON 两个入口按语言规范化，YouTube 在选中中文轨道后规范化；所有旧缓存在读取时用同一套函数做只读转换。

**Tech Stack:** Go 1.26、`github.com/longbridgeapp/opencc` v0.3.10、`unicode`、`sync/atomic`/`sync`、现有测试框架。

**Spec:** `docs/superpowers/specs/2026-12-05-subtitle-traditional-to-simplified-design.md`

## Global Constraints

- 只新增 `github.com/longbridgeapp/opencc` v0.3.10；它是纯 Go + `go:embed` 词典，禁止引入 CGO 或外部转换进程。
- 只转换中文；英文、日文（含假名）、韩文必须保持原样。
- 旧缓存只在读取时转换，禁止回写或删除缓存文件。
- 不改 whisper.cpp sidecar、数据库 schema、设置项、前端 bindings 或用户数据目录。
- 每完成一个任务运行该任务的测试并提交；不要顺手修改无关文件。

## Review Focus

- 日文字幕含假名时不能被转成简体汉字；对应 `TestMaybeToSimplified` 与 `TestNormalizeSubtitleCues`。
- Whisper `auto` 模式在语言检测行到达前不能漏转首段；对应 `TestParseWhisperDetectedLanguage` 与 `TestWhisperLanguageTracker`。
- 旧窗口缓存、整份字幕缓存、平台字幕缓存读取后必须变简体；对应 Task 5 的三组测试。
- YouTube 优先简体轨，只有繁体轨时可选中并转换；对应 `TestPickSubtitleFileReturnsLanguage`。
- 简体文本再次转换必须不变；对应 `TestToSimplifiedChinese` 的幂等用例。

---

### Task 1: 共享繁简转换器

**Files:**
- Create: `internal/content/chinese_convert.go`
- Create: `internal/content/chinese_convert_test.go`
- Modify: `go.mod`, `go.sum`

**Interfaces:**
- Consumes: 无
- Produces:
  - `func isChineseLanguage(lang string) bool`
  - `func toSimplifiedChinese(text string) string`
  - `func maybeToSimplified(text string) string`
  - `func normalizeByLanguage(text, lang string) string`
  - `func normalizeSubtitleItems(items []SubtitleItem, lang string) []SubtitleItem`

- [ ] **Step 1: 添加 OpenCC 依赖**

Run: `go get github.com/longbridgeapp/opencc@v0.3.10`
Expected: `go.mod` 出现该依赖，`go.sum` 更新。

- [ ] **Step 2: 写失败测试**

Create `internal/content/chinese_convert_test.go`:

```go
package content

import "testing"

func TestToSimplifiedChinese(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"繁体词组", "繁體中文和頭髮", "繁体中文和头发"},
		{"简体幂等", "繁体中文和头发", "繁体中文和头发"},
		{"非中文", "Hello, 123!", "Hello, 123!"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := toSimplifiedChinese(tt.in); got != tt.want {
				t.Fatalf("toSimplifiedChinese(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestMaybeToSimplified(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"繁体中文", "繁體中文", "繁体中文"},
		{"日文含假名", "日本語の字幕です", "日本語の字幕です"},
		{"韩文", "한국어 자막", "한국어 자막"},
		{"英文", "Hello world", "Hello world"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := maybeToSimplified(tt.in); got != tt.want {
				t.Fatalf("maybeToSimplified(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestNormalizeByLanguage(t *testing.T) {
	tests := []struct {
		name string
		lang string
		in   string
		want string
	}{
		{"指定中文", "zh", "繁體中文", "繁体中文"},
		{"指定繁体中文", "zh-Hant", "繁體中文", "繁体中文"},
		{"指定日文", "ja", "日本語の字幕です", "日本語の字幕です"},
		{"英文", "en", "Hello world", "Hello world"},
		{"自动识别中文", "auto", "繁體中文", "繁体中文"},
		{"自动识别日文", "auto", "日本語の字幕です", "日本語の字幕です"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := normalizeByLanguage(tt.in, tt.lang); got != tt.want {
				t.Fatalf("normalizeByLanguage(%q, %q) = %q, want %q", tt.in, tt.lang, got, tt.want)
			}
		})
	}
}

func TestNormalizeSubtitleItems(t *testing.T) {
	items := []SubtitleItem{{Text: "繁體中文"}, {Text: "日本語の字幕です"}}
	got := normalizeSubtitleItems(items, "zh")
	if got[0].Text != "繁体中文" || got[1].Text != "日本语の字幕です" {
		t.Fatalf("normalizeSubtitleItems = %+v", got)
	}
}
```

- [ ] **Step 3: 运行测试确认失败**

Run: `go test ./internal/content -run 'TestToSimplifiedChinese|TestMaybeToSimplified|TestNormalizeByLanguage|TestNormalizeSubtitleItems' -v`
Expected: FAIL，提示 `undefined: toSimplifiedChinese` 等。

- [ ] **Step 4: 实现转换器**

Create `internal/content/chinese_convert.go`。要求：

- 用 `sync.Once` 懒加载 `opencc.New("t2s")`，失败时用 `slog.Warn` 记录一次并回退原文。
- 用 `sync.Mutex` 包住 `Convert`，避免并发转录同时调用转换器。
- `isChineseLanguage`：`lang == "zh"` 或以 `zh-` / `zh_` 开头（大小写不敏感，先 `strings.ToLower`）。
- `normalizeByLanguage`：
  - 中文语言走 `toSimplifiedChinese`。
  - 非空且不是 `auto` 的其他语言直接返回原文。
  - 空或 `auto` 走 `maybeToSimplified`。
- `maybeToSimplified`：文本为空、不含 `unicode.Han`、或含 `unicode.Hiragana`/`unicode.Katakana`/`unicode.Hangul` 时返回原文；否则 `toSimplifiedChinese`。
- `normalizeSubtitleItems`：遍历并原地替换 `Text`，返回同一 slice。

- [ ] **Step 5: 运行测试确认通过**

Run: `go test ./internal/content -run 'TestToSimplifiedChinese|TestMaybeToSimplified|TestNormalizeByLanguage|TestNormalizeSubtitleItems' -v`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add go.mod go.sum internal/content/chinese_convert.go internal/content/chinese_convert_test.go
git commit -m "feat: add OpenCC based Chinese subtitle conversion"
```

---

### Task 2: Whisper 最终 JSON 按语言转换

**Files:**
- Modify: `internal/content/whisper_service.go`
- Test: `internal/content/whisper_service_test.go`

**Interfaces:**
- Consumes: `normalizeSubtitleItems`（Task 1）
- Produces:
  - `type whisperJSONOutput struct`
  - `func parseWhisperJSON(data []byte, offset float64, fallbackLang string) ([]SubtitleItem, error)`

- [ ] **Step 1: 写失败测试**

在 `internal/content/whisper_service_test.go` 末尾添加：

```go
func TestParseWhisperJSONConvertsChinese(t *testing.T) {
	data := []byte(`{
		"result": {"language": "zh"},
		"transcription": [
			{"offsets": {"from": 1000, "to": 2500}, "text": " 繁體中文 "}
		]
	}`)
	items, err := parseWhisperJSON(data, 5, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 {
		t.Fatalf("items = %d, want 1", len(items))
	}
	if items[0].Text != "繁体中文" || items[0].StartTime != 6 || items[0].EndTime != 7.5 {
		t.Fatalf("item = %+v", items[0])
	}
}

func TestParseWhisperJSONKeepsJapanese(t *testing.T) {
	data := []byte(`{
		"result": {"language": "ja"},
		"transcription": [
			{"offsets": {"from": 0, "to": 1000}, "text": "日本語の字幕です"}
		]
	}`)
	items, err := parseWhisperJSON(data, 0, "auto")
	if err != nil {
		t.Fatal(err)
	}
	if items[0].Text != "日本語の字幕です" {
		t.Fatalf("text = %q", items[0].Text)
	}
}

func TestParseWhisperJSONUsesFallbackLanguage(t *testing.T) {
	data := []byte(`{"transcription": [
		{"offsets": {"from": 0, "to": 1000}, "text": "繁體中文"}
	]}`)
	items, err := parseWhisperJSON(data, 0, "zh")
	if err != nil {
		t.Fatal(err)
	}
	if items[0].Text != "繁体中文" {
		t.Fatalf("text = %q", items[0].Text)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go test ./internal/content -run 'TestParseWhisperJSON' -v`
Expected: FAIL，提示 `undefined: parseWhisperJSON`。

- [ ] **Step 3: 实现解析函数并接入 runWhisper**

在 `whisper_service.go` 中：

- 定义文件级类型 `whisperJSONOutput`，字段与现有匿名结构一致，并增加：
  - `Result struct { Language string \`json:"language"\` } \`json:"result"\``
- 实现 `parseWhisperJSON`：
  - `json.Unmarshal` 到 `whisperJSONOutput`。
  - 语言取 `out.Result.Language`，为空时取 `fallbackLang`。
  - 时间戳换算保持 `float64(offsets.From)/1000 + offset`。
  - 每条 `Text` 先 `strings.TrimSpace`，再 `normalizeByLanguage(text, lang)`。
- 把 `runWhisper` 里原有的匿名结构解析和循环替换为：
  `result, err := parseWhisperJSON(data, opts.Offset, s.currentWhisperLang())`
  错误仍用 `fmt.Errorf("解析 whisper 输出失败: %w", err)` 包装。

- [ ] **Step 4: 运行测试确认通过**

Run: `go test ./internal/content -run 'TestParseWhisperJSON' -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add internal/content/whisper_service.go internal/content/whisper_service_test.go
git commit -m "feat: convert Whisper JSON subtitles by detected language"
```

---

### Task 3: Whisper 流式字幕语言跟踪

**Files:**
- Modify: `internal/content/whisper_service.go`
- Test: `internal/content/whisper_service_test.go`

**Interfaces:**
- Consumes: `normalizeByLanguage`（Task 1）、`parseWhisperJSON`（Task 2）
- Produces:
  - `func parseWhisperDetectedLanguage(line string) (string, bool)`
  - `type whisperLanguageTracker struct`
  - `func (t *whisperLanguageTracker) set(lang string)`
  - `func (t *whisperLanguageTracker) language(requested string) string`

- [ ] **Step 1: 写失败测试**

在 `internal/content/whisper_service_test.go` 末尾添加：

```go
func TestParseWhisperDetectedLanguage(t *testing.T) {
	tests := []struct {
		name   string
		line   string
		want   string
		wantOK bool
	}{
		{
			name:   "自动检测中文",
			line:   "whisper_full_with_state: auto-detected language: zh (p = 0.987654)",
			want:   "zh",
			wantOK: true,
		},
		{
			name:   "自动检测日文",
			line:   "whisper_full_with_state: auto-detected language: ja (p = 0.500000)",
			want:   "ja",
			wantOK: true,
		},
		{
			name:   "普通日志",
			line:   "whisper_full_with_state: processing audio",
			wantOK: false,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := parseWhisperDetectedLanguage(tt.line)
			if got != tt.want || ok != tt.wantOK {
				t.Fatalf("parseWhisperDetectedLanguage(%q) = %q, %v; want %q, %v", tt.line, got, ok, tt.want, tt.wantOK)
			}
		})
	}
}

func TestWhisperLanguageTracker(t *testing.T) {
	var tr whisperLanguageTracker

	if got := tr.language("auto"); got != "auto" {
		t.Fatalf("未检测时 = %q, want auto", got)
	}
	tr.set("ja")
	if got := tr.language("auto"); got != "ja" {
		t.Fatalf("自动检测后 = %q, want ja", got)
	}
	if got := tr.language("zh"); got != "zh" {
		t.Fatalf("显式语言应优先 = %q, want zh", got)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go test ./internal/content -run 'TestParseWhisperDetectedLanguage|TestWhisperLanguageTracker' -v`
Expected: FAIL，提示 `undefined: parseWhisperDetectedLanguage` 等。

- [ ] **Step 3: 实现语言跟踪**

在 `whisper_service.go` 中：

- `parseWhisperDetectedLanguage` 查找 `auto-detected language:`，取冒号后的第一个字段并 `strings.ToLower`；找不到返回 `("", false)`。
- `whisperLanguageTracker` 用 `sync.RWMutex` 保存 `detected`；`set` 忽略空值；`language(requested)` 在 `requested` 非空且不是 `auto` 时直接返回它，否则优先返回已检测语言，没有则返回 `requested`。
- 在 `runWhisper` 中：
  - 在启动子进程前读取一次 `requested := s.currentWhisperLang()`，参数 `-l` 和后续解析都用它。
  - 创建 tracker；stderr 扫描到匹配行时调用 `tracker.set`。
  - stdout 解析出 `item` 后、换算绝对时间和去重之前，执行
    `item.Text = normalizeByLanguage(item.Text, tracker.language(requested))`。
  - 最终 `parseWhisperJSON(data, opts.Offset, tracker.language(requested))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `go test ./internal/content -run 'TestParseWhisperDetectedLanguage|TestWhisperLanguageTracker|TestParseWhisperJSON' -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add internal/content/whisper_service.go internal/content/whisper_service_test.go
git commit -m "feat: track Whisper language for streaming subtitle conversion"
```

---

### Task 4: YouTube 中文轨道转换

**Files:**
- Modify: `internal/content/youtube_subtitles.go`
- Test: `internal/content/youtube_subtitles_test.go`

**Interfaces:**
- Consumes: `isChineseLanguage`、`normalizeByLanguage`（Task 1）
- Produces:
  - `func pickSubtitleFile(files []string) (path string, lang string)`
  - `func normalizeSubtitleCues(cues []SubtitleCue, lang string) []SubtitleCue`

- [ ] **Step 1: 写失败测试**

在 `internal/content/youtube_subtitles_test.go` 末尾添加：

```go
func TestPickSubtitleFileReturnsLanguage(t *testing.T) {
	files := []string{
		filepath.Join(t.TempDir(), "id.en.vtt"),
		filepath.Join(t.TempDir(), "id.zh-Hant.vtt"),
		filepath.Join(t.TempDir(), "id.zh-Hans.vtt"),
	}
	path, lang := pickSubtitleFile(files)
	if filepath.Base(path) != "id.zh-Hans.vtt" || lang != "zh-Hans" {
		t.Fatalf("pick = %q, %q; want zh-Hans", path, lang)
	}

	files = []string{
		filepath.Join(t.TempDir(), "id.en.vtt"),
		filepath.Join(t.TempDir(), "id.zh-Hant.vtt"),
	}
	path, lang = pickSubtitleFile(files)
	if filepath.Base(path) != "id.zh-Hant.vtt" || lang != "zh-Hant" {
		t.Fatalf("pick = %q, %q; want zh-Hant", path, lang)
	}
}

func TestNormalizeSubtitleCues(t *testing.T) {
	cues := []SubtitleCue{
		{Start: 0, End: 1, Text: "繁體中文"},
		{Start: 1, End: 2, Text: "Hello world"},
	}
	got := normalizeSubtitleCues(cues, "zh-Hant")
	if got[0].Text != "繁体中文" || got[1].Text != "Hello world" {
		t.Fatalf("zh-Hant cues = %+v", got)
	}

	ja := normalizeSubtitleCues([]SubtitleCue{{Text: "日本語の字幕です"}}, "ja")
	if ja[0].Text != "日本語の字幕です" {
		t.Fatalf("ja cue = %+v", ja)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go test ./internal/content -run 'TestPickSubtitleFileReturnsLanguage|TestNormalizeSubtitleCues' -v`
Expected: FAIL，`pickSubtitleFile` 返回值数量不符或 `normalizeSubtitleCues` 未定义。

- [ ] **Step 3: 实现 YouTube 转换**

在 `youtube_subtitles.go` 中：

- `pickSubtitleFile` 改为返回 `(path, lang)`；语言从 `<id>.<lang>.vtt` 的最后一段扩展名提取；无扩展名时语言为空；都没命中时返回 `files[0]` 及其语言。
- 新增 `normalizeSubtitleCues`：逐条 `normalizeByLanguage(cue.Text, lang)`，返回同一 slice。
- `fetchYouTubeSubtitlesViaYtDlp` 读取 `path, lang := pickSubtitleFile(files)`，解析 VTT 后调用 `normalizeSubtitleCues(cues, lang)` 再返回。

- [ ] **Step 4: 运行测试确认通过**

Run: `go test ./internal/content -run 'TestPickSubtitleFileReturnsLanguage|TestNormalizeSubtitleCues' -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add internal/content/youtube_subtitles.go internal/content/youtube_subtitles_test.go
git commit -m "feat: convert YouTube zh subtitle tracks to simplified Chinese"
```

---

### Task 5: 旧缓存读取时自动转换

**Files:**
- Modify: `internal/content/whisper_cache.go`
- Modify: `internal/content/library_service.go`
- Modify: `internal/content/platform_service.go`
- Test: `internal/content/whisper_cache_test.go`
- Test: `internal/content/library_service_test.go`
- Test: `internal/content/platform_service_test.go`

**Interfaces:**
- Consumes: `normalizeSubtitleItems`（Task 1）、`normalizeSubtitleCues`（Task 4）
- Produces: 无新接口；缓存读取路径返回简体文本。

- [ ] **Step 1: 写失败测试**

在 `whisper_cache_test.go` 末尾添加：

```go
func TestWhisperWindowCacheLoadConvertsLegacyChinese(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/cn.mp4", Model: "m", Lang: "zh", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	win := audioWindow{StartTime: 0, Duration: 25}
	if err := cache.save(win, []SubtitleItem{{ID: 1, Text: "繁體中文"}}); err != nil {
		t.Fatal(err)
	}
	items, ok := cache.load(win)
	if !ok || items[0].Text != "繁体中文" {
		t.Fatalf("load = %+v, %v", items, ok)
	}
}

func TestWhisperWindowCacheLoadKeepsJapanese(t *testing.T) {
	dir := t.TempDir()
	sig := whisperCacheSignature{MediaID: "/video/ja.mp4", Model: "m", Lang: "ja", Window: 25, Overlap: 3}
	cache := newWhisperWindowCache(dir, sig)
	win := audioWindow{StartTime: 0, Duration: 25}
	if err := cache.save(win, []SubtitleItem{{ID: 1, Text: "日本語の字幕です"}}); err != nil {
		t.Fatal(err)
	}
	items, ok := cache.load(win)
	if !ok || items[0].Text != "日本語の字幕です" {
		t.Fatalf("load = %+v, %v", items, ok)
	}
}
```

在 `library_service_test.go` 末尾添加（同时补充 `strings` 导入）：

```go
func TestGetCachedSubtitlesConvertsLegacyChineseWithoutRewriting(t *testing.T) {
	s := newTestLibraryService(t)
	file := writeTestFile(t, "legacy.mp4")
	legacy := []SubtitleItem{{ID: 1, StartTime: 0, EndTime: 1, Text: "繁體中文"}}
	s.CacheSubtitles(file, legacy)

	got := s.GetCachedSubtitles(file)
	if len(got) != 1 || got[0].Text != "繁体中文" {
		t.Fatalf("got = %+v", got)
	}

	raw, err := os.ReadFile(filepath.Join(s.dataDir, "subtitle-cache", md5Hash(file)+".json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "繁體中文") {
		t.Fatalf("旧缓存不应被回写: %s", raw)
	}
}
```

在 `platform_service_test.go` 末尾添加：

```go
func TestCachedPlatformSubtitlesConvertLegacyChinese(t *testing.T) {
	s := &PlatformService{dataDir: t.TempDir()}
	id := "video:dQw4w9WgXcQ"
	writeSubtitleCache(t, s, platformYouTube, id, []SubtitleCue{{Start: 0, End: 1, Text: "繁體中文"}})

	got := s.subtitlesByPlatform(platformYouTube, id)
	if !got.OK || len(got.Cues) != 1 || got.Cues[0].Text != "繁体中文" {
		t.Fatalf("subtitlesByPlatform = %+v", got)
	}

	tr := s.TranscribeBySource("youtube", "dQw4w9WgXcQ", false)
	if !tr.OK || len(tr.Cues) != 1 || tr.Cues[0].Text != "繁体中文" {
		t.Fatalf("TranscribeBySource = %+v", tr)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go test ./internal/content -run 'TestWhisperWindowCacheLoadConvertsLegacyChinese|TestWhisperWindowCacheLoadKeepsJapanese|TestGetCachedSubtitlesConvertsLegacyChineseWithoutRewriting|TestCachedPlatformSubtitlesConvertLegacyChinese' -v`
Expected: FAIL，读取结果仍为繁体。

- [ ] **Step 3: 实现缓存读取转换**

- `whisper_cache.go` 的 `load`：命中后返回 `normalizeSubtitleItems(f.Items, f.Lang)`，不要修改磁盘文件。
- `library_service.go` 的 `GetCachedSubtitles`：解析成功后返回 `normalizeSubtitleItems(subs, "")`。
- `platform_service.go`：
  - `TranscribePodcast` 读取 `[]SubtitleItem` 缓存后返回 `normalizeSubtitleItems(cached, "")`。
  - `TranscribeBySource` 读取 `[]SubtitleCue` 缓存后返回 `normalizeSubtitleCues(cached, "")`。
  - `subtitlesByPlatform` 读取 `[]SubtitleCue` 缓存后返回 `normalizeSubtitleCues(cached, "")`。
- 所有缓存写入路径保持原样；新写入的文本已经在上游转换。

- [ ] **Step 4: 运行测试确认通过**

Run: `go test ./internal/content -run 'TestWhisperWindowCacheLoadConvertsLegacyChinese|TestWhisperWindowCacheLoadKeepsJapanese|TestGetCachedSubtitlesConvertsLegacyChineseWithoutRewriting|TestCachedPlatformSubtitlesConvertLegacyChinese' -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add internal/content/whisper_cache.go internal/content/library_service.go internal/content/platform_service.go internal/content/whisper_cache_test.go internal/content/library_service_test.go internal/content/platform_service_test.go
git commit -m "fix: convert legacy subtitle caches on read"
```

---

### Task 6: 全量验证

**Files:**
- 无代码改动

- [ ] **Step 1: 运行 Go 测试**

Run: `go test ./...`
Expected: PASS。

- [ ] **Step 2: 运行 Go vet**

Run: `go vet ./...`
Expected: 无输出、退出码 0。

- [ ] **Step 3: 运行 lint**

Run: `make lint`
Expected: PASS。若本机缺少 lint 工具，记录具体缺失项并说明未运行原因。

- [ ] **Step 4: 检查最终差异**

Run: `git status --short && git diff --stat HEAD~5..HEAD`
Expected: 只有设计与计划文档、`go.mod`/`go.sum`、`internal/content` 下相关文件有改动。
