package system

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"aling-go/internal/core"
	"aling-go/internal/store"

	_ "modernc.org/sqlite"
)

// setupAITestDB 准备一份带 AI 缓存表的内存库，避免 TranslateBatch 读写缓存时 panic。
func setupAITestDB(t *testing.T) *sql.DB {
	t.Helper()
	prev := core.DB
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(store.Schema); err != nil {
		_ = db.Close()
		t.Fatalf("create schema: %v", err)
	}
	core.DB = db
	t.Cleanup(func() {
		core.DB = prev
		_ = db.Close()
	})
	return db
}

// chatCompletionBody 拼一个最小的 OpenAI chat completion 响应。
func chatCompletionBody(content string) string {
	payload := map[string]any{
		"id":      "chatcmpl-test",
		"object":  "chat.completion",
		"created": 0,
		"model":   "test-model",
		"choices": []map[string]any{
			{
				"index": 0,
				"message": map[string]string{
					"role":    "assistant",
					"content": content,
				},
				"finish_reason": "stop",
			},
		},
	}
	b, _ := json.Marshal(payload)
	return string(b)
}

func TestTranslateBatchParsesFencedJSON(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-fenced", "```json\n[\"你好\"]\n```")

	out, err := s.service.TranslateBatch([]string{"Hello"})
	if err != nil {
		t.Fatalf("TranslateBatch: %v", err)
	}
	if len(out) != 1 || out[0] != "你好" {
		t.Fatalf("out = %v, want [你好]", out)
	}
	if got := atomic.LoadInt32(s.calls); got != 1 {
		t.Fatalf("request count = %d, want 1", got)
	}
}

// 模型漏译导致条数不齐时，回退逐句翻译，返回等长结果而不是让整批失败。
func TestTranslateBatchFallsBackOnLengthMismatch(t *testing.T) {
	setupAITestDB(t)
	// 批量请求返回 1 条（不匹配），逐句请求各返回 1 条（匹配）
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		content := `["译:one"]`
		// 请求体里 user content 的引号被转义，用关键词判断批量还是逐句
		if strings.Contains(string(body), "one") && strings.Contains(string(body), "two") {
			content = `["只有一条"]`
		} else if strings.Contains(string(body), "two") {
			content = `["译:two"]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-fallback", APIKey: "test-key"}}

	out, err := s.TranslateBatch([]string{"one", "two"})
	if err != nil {
		t.Fatalf("TranslateBatch: %v", err)
	}
	if len(out) != 2 || out[0] != "译:one" || out[1] != "译:two" {
		t.Fatalf("out = %v, want [译:one 译:two]", out)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 batch + 2 single)", got)
	}
}

// 逐句回退仍失败时保留原文，保证整批等长、不让窗口翻译整体失败。
func TestTranslateBatchFallbackKeepsSourceOnFailure(t *testing.T) {
	setupAITestDB(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		content := `[]`
		if strings.Contains(string(body), "one") && strings.Contains(string(body), "two") {
			content = `["只有一条"]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-keep", APIKey: "test-key"}}

	out, err := s.TranslateBatch([]string{"one", "two"})
	if err != nil {
		t.Fatalf("TranslateBatch: %v", err)
	}
	if len(out) != 2 || out[0] != "one" || out[1] != "two" {
		t.Fatalf("out = %v, want original texts", out)
	}
}

func TestTranslateBatchReportsMalformedJSON(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-malformed", "not json")

	if _, err := s.service.TranslateBatch([]string{"one"}); err == nil ||
		!strings.Contains(err.Error(), "解析译文失败") {
		t.Fatalf("err = %v, want 解析译文失败", err)
	}
}

func TestTranslateBatchUsesCache(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-cache", `["缓存译文"]`)
	texts := []string{"Cache me please"}

	for i := 0; i < 2; i++ {
		out, err := s.service.TranslateBatch(texts)
		if err != nil {
			t.Fatalf("call %d: %v", i+1, err)
		}
		if len(out) != 1 || out[0] != "缓存译文" {
			t.Fatalf("call %d out = %v", i+1, out)
		}
	}
	if got := atomic.LoadInt32(s.calls); got != 1 {
		t.Fatalf("request count = %d, want 1 (second call should hit cache)", got)
	}
}

// testAIService 把服务与请求计数打包，避免每个测试重复声明。
type testAIService struct {
	service *AIService
	calls   *int32
}

func newTestAIServiceFor(t *testing.T, model, content string) testAIService {
	t.Helper()
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	t.Cleanup(srv.Close)
	return testAIService{
		service: &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: model, APIKey: "test-key"}},
		calls:   &calls,
	}
}
