package system

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"aling-go/internal/core"
	"aling-go/internal/store"

	"github.com/sashabaranov/go-openai"
	_ "modernc.org/sqlite"
)

// 测试里始终启用缓存，覆盖缓存读写路径；应用运行时由 aiCacheEnabled 控制。
func TestMain(m *testing.M) {
	aiCacheEnabled = true
	m.Run()
}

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

func TestIsDeepSeekBaseURL(t *testing.T) {
	cases := []struct {
		url  string
		want bool
	}{
		{"https://api.deepseek.com", true},
		{"https://api.deepseek.com/v1", true},
		{"https://API.DEEPSEEK.COM", true},
		{"http://localhost:11434/v1", false},
		{"https://api.openai.com/v1", false},
		{"not a url", false},
	}
	for _, c := range cases {
		if got := isDeepSeekBaseURL(c.url); got != c.want {
			t.Errorf("isDeepSeekBaseURL(%q) = %v, want %v", c.url, got, c.want)
		}
	}
}

func TestDeepSeekTransportInjectsThinkingDisabled(t *testing.T) {
	// 捕获 transport 实际发出的请求体
	var gotBody []byte
	capture := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		gotBody, _ = io.ReadAll(req.Body)
		return &http.Response{
			StatusCode: 200,
			Body:       io.NopCloser(strings.NewReader("{}")),
			Header:     make(http.Header),
		}, nil
	})

	tr := deepSeekTransport{base: capture}
	body := strings.NewReader(`{"model":"deepseek-flash","messages":[]}`)
	req, err := http.NewRequest(http.MethodPost, "https://api.deepseek.com/chat/completions", body)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if _, err := tr.RoundTrip(req); err != nil {
		t.Fatalf("round trip: %v", err)
	}

	var payload map[string]any
	if err := json.Unmarshal(gotBody, &payload); err != nil {
		t.Fatalf("patched body is not json: %v / %s", err, gotBody)
	}
	thinking, ok := payload["thinking"].(map[string]any)
	if !ok || thinking["type"] != "disabled" {
		t.Fatalf("thinking not injected: %s", gotBody)
	}
	if payload["model"] != "deepseek-flash" {
		t.Fatalf("original fields lost: %s", gotBody)
	}
	if req.ContentLength != int64(len(gotBody)) {
		t.Fatalf("content length = %d, want %d", req.ContentLength, len(gotBody))
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestDeepSeekPeak(t *testing.T) {
	cases := []struct {
		name string
		at   time.Time
		want bool
	}{
		{"周一峰时 01:30 UTC", time.Date(2026, 12, 7, 1, 30, 0, 0, time.UTC), true},
		{"周一峰时 08:00 UTC", time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC), true},
		{"周一谷时 05:00 UTC", time.Date(2026, 12, 7, 5, 0, 0, 0, time.UTC), false},
		{"周一谷时 12:00 UTC", time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC), false},
		{"周六 08:00 UTC", time.Date(2026, 12, 12, 8, 0, 0, 0, time.UTC), false},
	}
	for _, c := range cases {
		if got := deepSeekPeak(c.at); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

func TestAIEstimateCostUSD(t *testing.T) {
	usage := openai.Usage{
		PromptTokens:     1_000_000,
		CompletionTokens: 1_000_000,
		PromptTokensDetails: &openai.PromptTokensDetails{
			CachedTokens: 500_000,
		},
	}
	offPeak := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	peak := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)

	// flash 谷时：0.5M 命中*0.003 + 0.5M 未命中*0.15 + 1M 输出*0.6 = 0.6765
	cost, tier := aiEstimateCostUSD(AIConfig{BaseURL: "https://api.deepseek.com", Model: "deepseek-flash"}, usage, offPeak)
	if tier != "offpeak" || math.Abs(cost-0.6765) > 1e-9 {
		t.Errorf("flash offpeak = %.6f/%s, want 0.6765/offpeak", cost, tier)
	}
	// flash 峰时：0.5M*0.006 + 0.5M*0.3 + 1M*1.2 = 1.353
	cost, tier = aiEstimateCostUSD(AIConfig{BaseURL: "https://api.deepseek.com", Model: "deepseek-flash"}, usage, peak)
	if tier != "peak" || math.Abs(cost-1.353) > 1e-9 {
		t.Errorf("flash peak = %.6f/%s, want 1.353/peak", cost, tier)
	}
	// 本地模型不计价
	cost, tier = aiEstimateCostUSD(AIConfig{BaseURL: "http://localhost:11434/v1", Model: "qwen2.5:3b"}, usage, offPeak)
	if tier != "local" || cost != 0 {
		t.Errorf("local = %.6f/%s, want 0/local", cost, tier)
	}
	// 未知 DeepSeek 模型不猜价格
	cost, tier = aiEstimateCostUSD(AIConfig{BaseURL: "https://api.deepseek.com", Model: "some-new-model"}, usage, offPeak)
	if tier != "unpriced-model" || cost != 0 {
		t.Errorf("unknown = %.6f/%s, want 0/unpriced-model", cost, tier)
	}
}

func TestUsageOrZero(t *testing.T) {
	if got := usageOrZero(nil); got.TotalTokens != 0 {
		t.Errorf("nil usage = %+v, want zero", got)
	}
	u := &openai.Usage{TotalTokens: 42}
	if got := usageOrZero(u); got.TotalTokens != 42 {
		t.Errorf("usage = %+v, want 42", got)
	}
}

func TestListAIModels(t *testing.T) {
	var gotAuth, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		_, _ = w.Write([]byte(`{"data":[{"id":"model-a"},{"id":"model-b"},{"id":" "}]}`))
	}))
	defer srv.Close()

	s := &AIService{}
	res := s.ListAIModels(AIConfig{BaseURL: srv.URL + "/", APIKey: "sk-test"})
	if !res.OK {
		t.Fatalf("result = %+v, want ok", res)
	}
	if len(res.Models) != 2 || res.Models[0] != "model-a" || res.Models[1] != "model-b" {
		t.Fatalf("models = %v, want [model-a model-b]", res.Models)
	}
	if gotPath != "/models" {
		t.Errorf("path = %q, want /models", gotPath)
	}
	if gotAuth != "Bearer sk-test" {
		t.Errorf("auth = %q, want Bearer sk-test", gotAuth)
	}
}

func TestListAIModelsUsesSavedKeyWhenMasked(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer srv.Close()

	s := &AIService{cfg: AIConfig{APIKey: "sk-saved"}}
	res := s.ListAIModels(AIConfig{BaseURL: srv.URL, APIKey: "sk-****abcd"})
	if !res.OK {
		t.Fatalf("result = %+v, want ok", res)
	}
	if gotAuth != "Bearer sk-saved" {
		t.Errorf("auth = %q, want Bearer sk-saved", gotAuth)
	}
}

func TestListAIModelsErrorStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"invalid key"}`))
	}))
	defer srv.Close()

	res := (&AIService{}).ListAIModels(AIConfig{BaseURL: srv.URL, APIKey: ""})
	if res.OK {
		t.Fatalf("result = %+v, want failure", res)
	}
	if !strings.Contains(res.Error, "401") {
		t.Errorf("error = %q, want status code", res.Error)
	}
}
