package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"aling-go/internal/content"
)

// fakeTranscriber 记录调用次数，并可控制返回结果与是否阻塞。
type fakeTranscriber struct {
	mu       sync.Mutex
	calls    int
	block    chan struct{}
	subs     []content.SubtitleItem
	err      error
	gotPath  string
	gotStart float64
}

func (f *fakeTranscriber) TranscribeAt(path string, start float64) ([]content.SubtitleItem, error) {
	f.mu.Lock()
	f.calls++
	f.gotPath = path
	f.gotStart = start
	block := f.block
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	return f.subs, f.err
}

func (f *fakeTranscriber) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

// setupTranscribeAPITest 构造带一个已登记音频文件的测试服务。
func setupTranscribeAPITest(t *testing.T) (*Server, http.Handler, string, *fakeTranscriber) {
	t.Helper()
	s, mux := setupAPITestService(t)

	media := filepath.Join(t.TempDir(), "lesson.mp3")
	if err := os.WriteFile(media, []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}
	if res := s.deps.Library.LibraryImportPaths([]string{media}, ""); res.Imported != 1 {
		t.Fatalf("import media: %+v", res)
	}
	fake := &fakeTranscriber{subs: []content.SubtitleItem{{StartTime: 0, EndTime: 1, Text: "hi"}}}
	s.deps.Transcriber = fake
	return s, mux, media, fake
}

func callTranscribe(s *Server, mux http.Handler, method, path, media string) *httptest.ResponseRecorder {
	target := path
	if media != "" {
		target += "?path=" + url.QueryEscape(media)
	}
	req := httptest.NewRequest(method, target, nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: s.IssueToken()})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func decodeJob(t *testing.T, rec *httptest.ResponseRecorder) transcribeJob {
	t.Helper()
	var job transcribeJob
	if err := json.Unmarshal(rec.Body.Bytes(), &job); err != nil {
		t.Fatalf("decode job: %v, body=%s", err, rec.Body.String())
	}
	return job
}

func TestTranscribeStatusIdleThenDone(t *testing.T) {
	s, mux, media, fake := setupTranscribeAPITest(t)

	if rec := callTranscribe(s, mux, http.MethodGet, "/api/transcribe/status", media); rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	} else if job := decodeJob(t, rec); job.Status != "idle" {
		t.Fatalf("initial status = %s, want idle", job.Status)
	}

	rec := callTranscribe(s, mux, http.MethodPost, "/api/transcribe", media)
	if rec.Code != http.StatusOK {
		t.Fatalf("trigger status = %d, body=%s", rec.Code, rec.Body.String())
	}
	var ack transcribeTrigger
	if err := json.Unmarshal(rec.Body.Bytes(), &ack); err != nil || !ack.Accepted {
		t.Fatalf("trigger ack = %s, err=%v", rec.Body.String(), err)
	}

	// 等异步 goroutine 完成并写状态
	deadline := time.Now().Add(2 * time.Second)
	for {
		rec = callTranscribe(s, mux, http.MethodGet, "/api/transcribe/status", media)
		job := decodeJob(t, rec)
		if job.Status == "done" {
			if job.Count != 1 {
				t.Fatalf("count = %d, want 1", job.Count)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("status never done, got %s", job.Status)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if fake.callCount() != 1 || fake.gotPath != media || fake.gotStart != 0 {
		t.Fatalf("transcriber args: calls=%d path=%s start=%v", fake.callCount(), fake.gotPath, fake.gotStart)
	}
}

func TestTranscribeRejectsDuplicateWhileRunning(t *testing.T) {
	s, mux, media, fake := setupTranscribeAPITest(t)
	fake.block = make(chan struct{})
	defer close(fake.block)

	first := callTranscribe(s, mux, http.MethodPost, "/api/transcribe", media)
	if first.Code != http.StatusOK {
		t.Fatalf("first trigger = %d", first.Code)
	}
	// 等第一次进入 running
	time.Sleep(20 * time.Millisecond)

	second := callTranscribe(s, mux, http.MethodPost, "/api/transcribe", media)
	var ack transcribeTrigger
	if err := json.Unmarshal(second.Body.Bytes(), &ack); err != nil {
		t.Fatal(err)
	}
	if !ack.AlreadyRunning {
		t.Fatalf("second trigger should report alreadyRunning, body=%s", second.Body.String())
	}
	if got := fake.callCount(); got != 1 {
		t.Fatalf("transcriber called %d times, want 1", got)
	}
}

func TestTranscribeValidatesPathAndMethod(t *testing.T) {
	s, mux, _, _ := setupTranscribeAPITest(t)

	if rec := callTranscribe(s, mux, http.MethodGet, "/api/transcribe", ""); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET trigger = %d, want 405", rec.Code)
	}
	if rec := callTranscribe(s, mux, http.MethodPost, "/api/transcribe/status", ""); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", rec.Code)
	}
	if rec := callTranscribe(s, mux, http.MethodPost, "/api/transcribe", ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing path = %d, want 400", rec.Code)
	}
	outside := filepath.Join(os.TempDir(), "not-in-library.mp3")
	if rec := callTranscribe(s, mux, http.MethodPost, "/api/transcribe", outside); rec.Code != http.StatusForbidden && rec.Code != http.StatusNotFound {
		t.Fatalf("outside path = %d, want 403/404", rec.Code)
	}
}

func TestTranscribeStatusDoneFromCacheAfterRestart(t *testing.T) {
	s, mux, media, _ := setupTranscribeAPITest(t)

	// 无缓存时为 idle
	rec := callTranscribe(s, mux, http.MethodGet, "/api/transcribe/status", media)
	if job := decodeJob(t, rec); job.Status != "idle" {
		t.Fatalf("no cache status = %s, want idle", job.Status)
	}

	// 模拟应用重启后内存态为空、但字幕缓存已存在的情况。
	s.deps.Library.CacheSubtitles(media, []content.SubtitleItem{
		{StartTime: 0, EndTime: 2, Text: "hello"},
		{StartTime: 2, EndTime: 4, Text: "world"},
	})
	rec = callTranscribe(s, mux, http.MethodGet, "/api/transcribe/status", media)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	job := decodeJob(t, rec)
	if job.Status != "done" || job.Count != 2 {
		t.Fatalf("cached status = %+v, want done/2", job)
	}
}
