package content

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"aling-go/internal/config"
)

func TestListWhisperModelsReturnsTypedList(t *testing.T) {
	s := &WhisperService{dataDir: t.TempDir()}

	list := s.ListWhisperModels()
	if len(list) != len(whisperModels) {
		t.Fatalf("模型数量 = %d, want %d", len(list), len(whisperModels))
	}
	for _, m := range list {
		if m.Downloaded {
			t.Fatalf("空目录下不应标记已下载: %+v", m)
		}
	}

	modelDir := filepath.Join(s.dataDir, "whisper-models")
	if err := os.MkdirAll(modelDir, 0755); err != nil {
		t.Fatal(err)
	}
	first := whisperModels[0]
	if err := os.WriteFile(filepath.Join(modelDir, first.File), []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}

	list = s.ListWhisperModels()
	if !list[0].Downloaded {
		t.Fatalf("已存在的模型应标记为已下载: %+v", list[0])
	}
}

func TestWhisperHTTPTransportUsesProxyFunc(t *testing.T) {
	transport := whisperHTTPTransport()
	if transport.Proxy == nil {
		t.Fatal("Whisper 下载的 transport 应配置代理函数（环境变量优先，回退系统代理）")
	}
	// 必须是独立 clone，不能改到全局 DefaultTransport 上影响其他 HTTP 客户端
	if defaultTransport, ok := http.DefaultTransport.(*http.Transport); ok && transport == defaultTransport {
		t.Fatal("不应直接复用全局 DefaultTransport")
	}
}

func TestWhisperTransportForSource(t *testing.T) {
	// 国内镜像源完全不走代理（含环境变量代理），避免出口在海外被甩到美国 CDN；
	// huggingface.co 兜底源则继续走统一的代理策略。
	mirror := whisperTransportFor("https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin")
	if mirror.Proxy != nil {
		t.Fatal("hf-mirror transport 不应走代理（Proxy 应为 nil）")
	}
	hf := whisperTransportFor("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin")
	if hf.Proxy == nil {
		t.Fatal("huggingface transport 应配置代理函数")
	}
	if mirror == hf {
		t.Fatal("国内外镜像源应使用不同的 transport 实例")
	}
}

func TestTurboModelAvailable(t *testing.T) {
	s := &WhisperService{dataDir: t.TempDir()}

	if got := s.modelFileFor("turbo"); got != "ggml-large-v3-turbo.bin" {
		t.Fatalf("turbo 模型文件 = %s, want ggml-large-v3-turbo.bin", got)
	}

	var found bool
	for _, m := range s.ListWhisperModels() {
		if m.Name == "turbo" {
			found = true
			if m.File != "ggml-large-v3-turbo.bin" {
				t.Fatalf("列表中的 turbo 文件 = %s", m.File)
			}
		}
	}
	if !found {
		t.Fatal("turbo 应出现在可选模型列表中")
	}

	// 校验条目里的 SHA256 有效，避免下载后校验永远失败
	var want string
	for _, m := range whisperModels {
		if m.Name == "turbo" {
			want = m.SHA256
		}
	}
	if len(want) != sha256.Size*2 {
		t.Fatalf("turbo 的 SHA256 长度非法: %q", want)
	}
	if _, err := hex.DecodeString(want); err != nil {
		t.Fatalf("turbo 的 SHA256 不是合法十六进制: %v", err)
	}
}

func TestGetDownloadProgressReturnsTypedState(t *testing.T) {
	s := &WhisperService{dataDir: t.TempDir(), dlProgress: -1}
	if got := s.GetDownloadProgress(); got != nil {
		t.Fatalf("空闲时应返回 nil, got %+v", got)
	}

	s.dlModel = "base"
	s.dlProgress = 42
	got := s.GetDownloadProgress()
	if got == nil || got.Model != "base" || got.Progress != 42 {
		t.Fatalf("下载进度不符: %+v", got)
	}
}

func TestDownloadModelKeepsCurrentModelOnChecksumFailure(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{dataDir: dir, modelFile: "ggml-tiny.bin"}
	modelDir := filepath.Join(dir, "whisper-models")
	if err := os.MkdirAll(modelDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(modelDir, "ggml-tiny.bin"), []byte("current"), 0644); err != nil {
		t.Fatal(err)
	}

	err := s.downloadModel(context.Background(), "base", []string{"https://example.invalid/ggml-base.bin"}, func(_, tmpPath string) error {
		return os.WriteFile(tmpPath, []byte("corrupted"), 0600)
	})
	if err == nil {
		t.Fatal("SHA256 校验失败应返回错误")
	}

	if got := s.WhisperStatus(); got.Model != "ggml-tiny.bin" || !got.Loaded {
		t.Fatalf("下载失败后应保持原模型, got %+v", got)
	}
	if _, err := os.Stat(filepath.Join(modelDir, "ggml-base.bin")); err == nil {
		t.Fatal("校验失败不应安装模型文件")
	}
}

func TestDownloadModelCancelStopsAndKeepsTmp(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{dataDir: dir, dlProgress: -1, modelFile: "ggml-tiny.bin"}
	ctx, cancel := context.WithCancel(context.Background())

	modelDir := filepath.Join(dir, "whisper-models")
	if err := os.MkdirAll(modelDir, 0755); err != nil {
		t.Fatal(err)
	}
	tmpPath := filepath.Join(modelDir, "ggml-base.bin.tmp")
	if err := os.WriteFile(tmpPath, []byte("partial"), 0600); err != nil {
		t.Fatal(err)
	}

	fetchCalls := 0
	err := s.downloadModel(ctx, "base", []string{
		"https://example.invalid/first",
		"https://example.invalid/second",
	}, func(_, _ string) error {
		fetchCalls++
		cancel()
		return context.Canceled
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("取消应返回 context.Canceled, got %v", err)
	}
	if fetchCalls != 1 {
		t.Fatalf("取消后不应再尝试下一个下载源, fetchCalls=%d", fetchCalls)
	}
	if _, statErr := os.Stat(tmpPath); statErr != nil {
		t.Fatalf("取消后应保留 .tmp（下次下载从头覆盖）: %v", statErr)
	}
	if _, statErr := os.Stat(filepath.Join(modelDir, "ggml-base.bin")); statErr == nil {
		t.Fatal("取消后不应安装模型文件")
	}
}

func TestDownloadFromURL429IsTransient(t *testing.T) {
	// 端到端确认 downloadFromURL 返回的 429 错误能被识别为瞬时故障，
	// 否则 fetchWithRetry 不会重试（这是本次修复的关键链路）。
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	s := &WhisperService{}
	err := s.downloadFromURL(context.Background(), srv.URL, filepath.Join(t.TempDir(), "x.tmp"))
	if err == nil {
		t.Fatal("429 应返回错误")
	}
	if !isTransientDownloadError(err) {
		t.Fatalf("downloadFromURL 的 429 错误应被识别为瞬时故障, got %T: %v", err, err)
	}
}

func TestDownloadFromURLResumesWithRange(t *testing.T) {
	const content = "hello world"
	var gotRange string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotRange = r.Header.Get("Range")
		if gotRange != "bytes=6-" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Range", fmt.Sprintf("bytes 6-%d/%d", len(content)-1, len(content)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte(content[6:]))
	}))
	defer srv.Close()

	tmp := filepath.Join(t.TempDir(), "x.tmp")
	if err := os.WriteFile(tmp, []byte(content[:6]), 0644); err != nil {
		t.Fatal(err)
	}
	s := &WhisperService{dlProgress: -1}
	if err := s.downloadFromURL(context.Background(), srv.URL, tmp); err != nil {
		t.Fatalf("续传失败: %v", err)
	}
	got, err := os.ReadFile(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != content {
		t.Fatalf("续传后内容=%q, want %q", got, content)
	}
	if gotRange != "bytes=6-" {
		t.Fatalf("Range=%q, want bytes=6-", gotRange)
	}
}

func TestDownloadFromURLRestartsWhenServerIgnoresRange(t *testing.T) {
	const content = "fresh full body"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 模拟不支持 Range 的服务器：忽略 Range 返回 200 全量内容
		_, _ = w.Write([]byte(content))
	}))
	defer srv.Close()

	tmp := filepath.Join(t.TempDir(), "x.tmp")
	if err := os.WriteFile(tmp, []byte("stale partial"), 0644); err != nil {
		t.Fatal(err)
	}
	s := &WhisperService{dlProgress: -1}
	if err := s.downloadFromURL(context.Background(), srv.URL, tmp); err != nil {
		t.Fatalf("忽略 Range 时从头下载失败: %v", err)
	}
	got, err := os.ReadFile(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != content {
		t.Fatalf("应覆盖为全量内容=%q, got %q", content, got)
	}
}

func TestDownloadFromURLRestartsOn416(t *testing.T) {
	const content = "restart ok"
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Header.Get("Range") != "" {
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		_, _ = w.Write([]byte(content))
	}))
	defer srv.Close()

	tmp := filepath.Join(t.TempDir(), "x.tmp")
	if err := os.WriteFile(tmp, []byte("corrupt partial larger than remote"), 0644); err != nil {
		t.Fatal(err)
	}
	s := &WhisperService{dlProgress: -1}
	if err := s.downloadFromURL(context.Background(), srv.URL, tmp); err != nil {
		t.Fatalf("416 后应从头下载成功: %v", err)
	}
	got, err := os.ReadFile(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != content {
		t.Fatalf("416 后内容=%q, want %q", got, content)
	}
	if requests != 2 {
		t.Fatalf("应发出一次 Range 请求和一次重试请求，共 %d 次", requests)
	}
}

func TestDownloadFromURLRestartsOnInvalidContentRange(t *testing.T) {
	const content = "range mismatch restart"
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Header.Get("Range") != "" {
			// 起点与请求的 offset 不匹配
			w.Header().Set("Content-Range", "bytes 0-3/20")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("abcd"))
			return
		}
		_, _ = w.Write([]byte(content))
	}))
	defer srv.Close()

	tmp := filepath.Join(t.TempDir(), "x.tmp")
	if err := os.WriteFile(tmp, []byte("partial"), 0644); err != nil {
		t.Fatal(err)
	}
	s := &WhisperService{dlProgress: -1}
	if err := s.downloadFromURL(context.Background(), srv.URL, tmp); err != nil {
		t.Fatalf("Content-Range 不匹配后应从头下载成功: %v", err)
	}
	got, err := os.ReadFile(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != content {
		t.Fatalf("Content-Range 不匹配后内容=%q, want %q", got, content)
	}
	if requests != 2 {
		t.Fatalf("应发出一次 Range 请求和一次重试请求，共 %d 次", requests)
	}
}

func TestParseContentRange(t *testing.T) {
	tests := []struct {
		header  string
		start   int64
		total   int64
		wantErr bool
	}{
		{"bytes 6-10/11", 6, 11, false},
		{"bytes 0-0/1", 0, 1, false},
		{"bytes 6-10/*", 6, -1, false},
		{"", 0, 0, true},
		{"items 0-1/2", 0, 0, true},
		{"bytes 6-10", 0, 0, true},
		{"bytes -1-10/11", 0, 0, true},
		{"bytes 10-6/11", 0, 0, true},
		{"bytes 6-10/10", 0, 0, true},
		{"bytes 6-10/x", 0, 0, true},
	}
	for _, tt := range tests {
		start, total, err := parseContentRange(tt.header)
		if tt.wantErr {
			if err == nil {
				t.Errorf("parseContentRange(%q) 应返回错误", tt.header)
			}
			continue
		}
		if err != nil {
			t.Errorf("parseContentRange(%q) 意外错误: %v", tt.header, err)
			continue
		}
		if start != tt.start || total != tt.total {
			t.Errorf("parseContentRange(%q)=(%d,%d), want (%d,%d)", tt.header, start, total, tt.start, tt.total)
		}
	}
}

func TestDownloadModelRetriesTransientErrorOnSameSource(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{dataDir: dir, dlProgress: -1}

	oldDelay, oldMax := whisperFetchRetryDelay, whisperFetchMaxAttempts
	whisperFetchRetryDelay, whisperFetchMaxAttempts = 0, 3
	defer func() { whisperFetchRetryDelay, whisperFetchMaxAttempts = oldDelay, oldMax }()

	firstCalls, secondCalls := 0, 0
	err := s.downloadModel(context.Background(), "base", []string{
		"https://example.invalid/first",
		"https://example.invalid/second",
	}, func(url, tmpPath string) error {
		if strings.Contains(url, "first") {
			firstCalls++
			// 前两次模拟 429，第三次模拟下载成功（写入非真实模型内容，随后由校验拦截）
			if firstCalls < 3 {
				return &downloadHTTPError{statusCode: http.StatusTooManyRequests, status: "429 Too Many Requests"}
			}
			if err := os.WriteFile(tmpPath, []byte("fake model"), 0644); err != nil {
				return err
			}
			return nil
		}
		secondCalls++
		return errors.New("should not switch source")
	})
	// 校验会失败（内容非真实模型），但关键是不该切到第二个源
	if err == nil {
		t.Fatal("非法内容应校验失败")
	}
	if firstCalls != 3 {
		t.Fatalf("429 应在同一源重试到成功，first 调用次数=%d, want 3", firstCalls)
	}
	if secondCalls != 0 {
		t.Fatalf("重试成功后不应切到第二个源，second 调用次数=%d, want 0", secondCalls)
	}
	if !strings.Contains(err.Error(), "SHA256 mismatch") {
		t.Fatalf("重试成功后应进入校验阶段，got %v", err)
	}
}

func TestDownloadModelSwitchesSourceAfterRetriesExhausted(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{dataDir: dir, dlProgress: -1}

	oldDelay, oldMax := whisperFetchRetryDelay, whisperFetchMaxAttempts
	whisperFetchRetryDelay, whisperFetchMaxAttempts = 0, 2
	defer func() { whisperFetchRetryDelay, whisperFetchMaxAttempts = oldDelay, oldMax }()

	firstCalls, secondCalls := 0, 0
	err := s.downloadModel(context.Background(), "base", []string{
		"https://example.invalid/first",
		"https://example.invalid/second",
	}, func(url, _ string) error {
		if strings.Contains(url, "first") {
			firstCalls++
			return &downloadHTTPError{statusCode: http.StatusTooManyRequests, status: "429"}
		}
		secondCalls++
		return errors.New("second source reached")
	})
	if err == nil {
		t.Fatal("所有源失败应返回错误")
	}
	if firstCalls != 2 {
		t.Fatalf("同源应重试到上限，first 调用次数=%d, want 2", firstCalls)
	}
	if secondCalls != 1 {
		t.Fatalf("重试耗尽后应切到第二个源，second 调用次数=%d, want 1", secondCalls)
	}
}

func TestDownloadModelDoesNotRetryPermanentError(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{dataDir: dir, dlProgress: -1}

	oldDelay, oldMax := whisperFetchRetryDelay, whisperFetchMaxAttempts
	whisperFetchRetryDelay, whisperFetchMaxAttempts = 0, 3
	defer func() { whisperFetchRetryDelay, whisperFetchMaxAttempts = oldDelay, oldMax }()

	calls := 0
	err := s.downloadModel(context.Background(), "base", []string{
		"https://example.invalid/first",
		"https://example.invalid/second",
	}, func(url, _ string) error {
		calls++
		return &downloadHTTPError{statusCode: http.StatusNotFound, status: "404 Not Found"}
	})
	if err == nil {
		t.Fatal("所有源失败应返回错误")
	}
	if calls != 2 {
		t.Fatalf("404 属永久错误不应重试，总调用次数=%d, want 2（每源一次）", calls)
	}
}

func TestFetchWithRetryRespectsCancelDuringBackoff(t *testing.T) {
	s := &WhisperService{}

	oldDelay, oldMax := whisperFetchRetryDelay, whisperFetchMaxAttempts
	whisperFetchRetryDelay, whisperFetchMaxAttempts = 2*time.Second, 3
	defer func() { whisperFetchRetryDelay, whisperFetchMaxAttempts = oldDelay, oldMax }()

	ctx, cancel := context.WithCancel(context.Background())
	calls := 0
	go func() {
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	err := s.fetchWithRetry(ctx, "https://example.invalid/x", "", func(_, _ string) error {
		calls++
		return &downloadHTTPError{statusCode: http.StatusTooManyRequests, status: "429"}
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("退避中取消应返回 context.Canceled, got %v", err)
	}
	if calls != 1 {
		t.Fatalf("取消后不应再重试，调用次数=%d, want 1", calls)
	}
}

func TestCancelDownloadWhisperModel(t *testing.T) {
	s := &WhisperService{dlProgress: -1}
	// 无任务时是空操作
	s.CancelDownloadWhisperModel()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.dlActive = true
	s.dlCancel = cancel
	s.dlModel = "turbo"
	s.dlProgress = 30

	s.CancelDownloadWhisperModel()
	if ctx.Err() == nil {
		t.Fatal("取消应触发关联的 context")
	}
	// cleanup 由 DownloadWhisperModel 负责，这里只验证 cancel 被调用
}

func TestParseWhisperSegmentLine(t *testing.T) {
	tests := []struct {
		name      string
		line      string
		wantOK    bool
		wantStart float64
		wantEnd   float64
		wantText  string
	}{
		{
			name:      "标准行",
			line:      "[00:00:01.000 --> 00:00:05.500]  Hello world",
			wantOK:    true,
			wantStart: 1.0,
			wantEnd:   5.5,
			wantText:  "Hello world",
		},
		{
			name:      "带毫秒",
			line:      "[00:01:23.456 --> 00:01:28.999]  a longer Chinese text here",
			wantOK:    true,
			wantStart: 83.456,
			wantEnd:   88.999,
			wantText:  "a longer Chinese text here",
		},
		{
			name:   "非字幕行（stderr 被误送进来）",
			line:   "whisper_full_with_state: processing 'foo.wav' ...",
			wantOK: false,
		},
		{
			name:   "空文本段",
			line:   "[00:00:10.000 --> 00:00:15.000]",
			wantOK: false,
		},
		{
			name:   "无方括号",
			line:   "00:00:01.000 --> 00:00:05.500  foo",
			wantOK: false,
		},
		{
			name:   "时间戳非法",
			line:   "[00:60:00.000 --> 00:60:05.000]  bad",
			wantOK: false,
		},
		{
			name:      "含 CR 的 Windows 输出",
			line:      "[00:00:01.000 --> 00:00:02.000]  hi\r",
			wantOK:    true,
			wantStart: 1.0,
			wantEnd:   2.0,
			wantText:  "hi",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			item, ok := parseWhisperSegmentLine(tt.line)
			if ok != tt.wantOK {
				t.Fatalf("ok = %v, want %v (item=%+v)", ok, tt.wantOK, item)
			}
			if !ok {
				return
			}
			if item.StartTime != tt.wantStart {
				t.Errorf("start = %v, want %v", item.StartTime, tt.wantStart)
			}
			if item.EndTime != tt.wantEnd {
				t.Errorf("end = %v, want %v", item.EndTime, tt.wantEnd)
			}
			if item.Text != tt.wantText {
				t.Errorf("text = %q, want %q", item.Text, tt.wantText)
			}
		})
	}
}

func TestParseWhisperTimestamp(t *testing.T) {
	tests := []struct {
		input string
		want  float64
		ok    bool
	}{
		{"00:00:00.000", 0, true},
		{"00:00:01.500", 1.5, true},
		{"00:01:30.000", 90, true},
		{"01:02:03.456", 3723.456, true},
		{"00:00:00,000", 0, true}, // SRT 风格逗号
		{"", 0, false},
		{"abc", 0, false},
		{"00:60:00.000", 0, false}, // 非法分
		{"00:00:60.000", 0, false}, // 非法秒
	}
	for _, tt := range tests {
		got, ok := parseWhisperTimestamp(tt.input)
		if ok != tt.ok {
			t.Errorf("%q: ok = %v, want %v", tt.input, ok, tt.ok)
			continue
		}
		if !ok {
			continue
		}
		if got != tt.want {
			t.Errorf("%q: got %v, want %v", tt.input, got, tt.want)
		}
	}
}

func TestParseYtDlpProgress(t *testing.T) {
	tests := []struct {
		line   string
		want   int
		wantOK bool
	}{
		{"[download]  42.5% of 3.45MiB at 1.23MiB/s ETA 00:02", 43, true},
		{"[download] 100% of 3.45MiB", 100, true},
		{"[download]   0.0% of ~3.45MiB", 0, true},
		{"[info] Some info message", 0, false},
		{"[download] Downloading webpage", 0, false}, // 有 [download] 但没百分比
		{"[download]  99.9%", 100, true},
		{"", 0, false},
	}
	for _, tt := range tests {
		got, ok := parseYtDlpProgress(tt.line)
		if ok != tt.wantOK {
			t.Errorf("%q: ok=%v, want %v", tt.line, ok, tt.wantOK)
			continue
		}
		if !ok {
			continue
		}
		if got != tt.want {
			t.Errorf("%q: got %d, want %d", tt.line, got, tt.want)
		}
	}
}

func TestNewWhisperServiceDefaultsToAutoLanguage(t *testing.T) {
	dir := t.TempDir()
	store := config.New(dir, nil)

	s := NewWhisperService(nil, dir, store)
	if got := s.GetWhisperLang(); got != "auto" {
		t.Fatalf("默认转录语言 = %q, want auto", got)
	}

	// 用户显式选过的语言不能被默认值覆盖
	if err := store.UpdateSettings(func(st *config.Settings) { st.WhisperLang = "zh" }); err != nil {
		t.Fatal(err)
	}
	if got := NewWhisperService(nil, dir, store).GetWhisperLang(); got != "zh" {
		t.Fatalf("已保存的转录语言 = %q, want zh", got)
	}
}

func TestWhisperConfigConcurrentAccess(t *testing.T) {
	dir := t.TempDir()
	s := &WhisperService{
		dataDir:     dir,
		store:       config.New(dir, nil),
		modelFile:   "ggml-tiny.bin",
		whisperLang: "en",
	}

	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				s.SetWhisperModel("base")
				s.SetWhisperLang("zh")
				_ = s.WhisperStatus()
				_ = s.GetWhisperLang()
				_ = s.modelPath()
			}
		}()
	}
	wg.Wait()

	st := s.store.Settings()
	if st.WhisperModel != "ggml-base.bin" || st.WhisperLang != "zh" {
		t.Fatalf("设置未持久化: %+v", st)
	}
}

func TestWrapTranscriptionError(t *testing.T) {
	base := errors.New("whisper 退出异常（exit status 1）")
	if got := wrapTranscriptionError(base, false); got != base {
		t.Fatalf("普通失败应原样返回，got %v", got)
	}
	// ffmpeg 没转出 WAV 时，失败原因里要能看出是解码环节，而不是只有 whisper 的报错
	got := wrapTranscriptionError(base, true)
	if !strings.HasPrefix(got.Error(), "音频解码失败") {
		t.Fatalf("解码失败应带上环节提示，got %q", got)
	}
	if !errors.Is(got, base) {
		t.Fatalf("包装后应保留原始错误，got %v", got)
	}
}

func TestSummarizeStderr(t *testing.T) {
	// whisper 的进度是 \r 覆盖式输出，摘要里不能把它原样带给前端
	var b strings.Builder
	for i := 0; i < 200; i++ {
		fmt.Fprintf(&b, "whisper_print_progress_callback: progress = %3d%%\r", i%100)
	}
	b.WriteString("error: failed to load model\n")
	got := summarizeStderr(b.String())
	if strings.ContainsAny(got, "\r\n") {
		t.Fatalf("摘要不应包含换行或回车: %q", got)
	}
	if !strings.HasSuffix(got, "error: failed to load model") {
		t.Fatalf("摘要应保留最后一行错误: %q", got)
	}
	if len(got) > 2000 {
		t.Fatalf("摘要长度应受限，got %d", len(got))
	}
	// 6 行上限：末尾 5 行进度 + 最后 1 行错误
	if lines := strings.Split(got, " | "); len(lines) > 6 {
		t.Fatalf("摘要只应保留末尾少量行，got %d 行: %q", len(lines), got)
	}
}

func TestFinishTaskUnregistersOnlyMatchingTask(t *testing.T) {
	s := &WhisperService{}
	_, first := s.beginTask("/video/a.mp4")
	// 同一 key 启动新任务会取消并替换旧任务的注册。
	_, second := s.beginTask("/video/a.mp4")

	// 旧任务收尾时不得注销新任务的注册。
	s.finishTask(first)
	s.tasksMu.Lock()
	current := s.tasks["/video/a.mp4"]
	s.tasksMu.Unlock()
	if current != second {
		t.Fatal("旧任务收尾不应注销新任务")
	}

	// 当前任务收尾后应从 tasks 中移除，避免 map 持续增长。
	s.finishTask(second)
	s.tasksMu.Lock()
	_, ok := s.tasks["/video/a.mp4"]
	s.tasksMu.Unlock()
	if ok {
		t.Fatal("当前任务收尾后应注销")
	}
}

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
