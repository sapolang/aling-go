package system

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// 正常批量抽取：模型返回与输入等长的二维数组，逐句候选解析正确。
func TestExtractVocabParsesBatch(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab", `[[{"term":"give up","meaning":"放弃","note":"动词短语","type":"phrase","example":"Don't give up."}]]`)

	res := s.service.ExtractVocab([]string{"Don't give up."})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok", res)
	}
	if len(res.Data) != 1 || len(res.Data[0]) != 1 {
		t.Fatalf("data = %+v, want 1 sentence with 1 item", res.Data)
	}
	item := res.Data[0][0]
	if item.Word != "give up" || item.Meaning != "放弃" || item.Note != "动词短语" || item.Type != "phrase" || item.Example != "Don't give up." {
		t.Fatalf("item = %+v, want parsed phrase", item)
	}
	if got := atomic.LoadInt32(s.calls); got != 1 {
		t.Fatalf("request count = %d, want 1", got)
	}
}

// 模型返回条数不齐时逐句兜底，最终仍按输入句数返回。
func TestExtractVocabFallsBackOnLengthMismatch(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		content := `[[{"term":"one","meaning":"一","type":"word","example":"one"}]]`
		if strings.Contains(string(body), "one") && strings.Contains(string(body), "two") {
			// 批量请求漏掉第二句
			content = `[[{"term":"one","meaning":"一","type":"word","example":"one"}]]`
		} else if strings.Contains(string(body), "two") {
			content = `[[{"term":"two","meaning":"二","type":"word","example":"two"}]]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-fallback", APIKey: "test-key"}}

	res := s.ExtractVocab([]string{"one", "two"})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok", res)
	}
	if len(res.Data) != 2 {
		t.Fatalf("len(data) = %d, want 2", len(res.Data))
	}
	if len(res.Data[0]) != 1 || res.Data[0][0].Word != "one" {
		t.Fatalf("data[0] = %+v, want one", res.Data[0])
	}
	if len(res.Data[1]) != 1 || res.Data[1][0].Word != "two" {
		t.Fatalf("data[1] = %+v, want two", res.Data[1])
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 batch + 2 single)", got)
	}
}

// 逐句兜底仍失败时保留空候选，整批保持等长，不让整批失败。
func TestExtractVocabFallbackKeepsEmptyOnFailure(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		content := `[]`
		if strings.Contains(string(body), "one") && strings.Contains(string(body), "two") {
			content = `[[{"term":"one","meaning":"一","type":"word","example":"one"}]]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-empty", APIKey: "test-key"}}

	res := s.ExtractVocab([]string{"one", "two"})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok", res)
	}
	if len(res.Data) != 2 || len(res.Data[0]) != 0 || len(res.Data[1]) != 0 {
		t.Fatalf("data = %+v, want two empty candidate lists", res.Data)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 batch + 2 single)", got)
	}
}

// 模型返回非 JSON 时报告解析错误。
func TestExtractVocabReportsMalformedJSON(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab-malformed", "not json")

	res := s.service.ExtractVocab([]string{"one"})
	if res.OK || !strings.Contains(res.Error, "解析词汇失败") {
		t.Fatalf("result = %+v, want 解析词汇失败", res)
	}
}

// 相同输入第二次调用命中缓存，不再请求模型。
func TestExtractVocabUsesCache(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab-cache", `[[{"term":"cache","meaning":"缓存","type":"word","example":"cache me"}]]`)
	texts := []string{"cache me"}

	for i := 0; i < 2; i++ {
		res := s.service.ExtractVocab(texts)
		if !res.OK {
			t.Fatalf("call %d: %+v", i+1, res)
		}
		if len(res.Data) != 1 || len(res.Data[0]) != 1 || res.Data[0][0].Word != "cache" {
			t.Fatalf("call %d data = %+v", i+1, res.Data)
		}
	}
	if got := atomic.LoadInt32(s.calls); got != 1 {
		t.Fatalf("request count = %d, want 1 (second call should hit cache)", got)
	}
}

// 空输入直接返回空结果，不请求模型。
func TestExtractVocabEmptyInput(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab-empty-input", `[]`)

	res := s.service.ExtractVocab(nil)
	if !res.OK || res.Error != "" || len(res.Data) != 0 {
		t.Fatalf("result = %+v, want empty ok", res)
	}
	if got := atomic.LoadInt32(s.calls); got != 0 {
		t.Fatalf("request count = %d, want 0", got)
	}
}
