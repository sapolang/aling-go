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

// 正常批量抽取：模型返回扁平候选数组，等级和例句下标解析正确。
func TestExtractVocabParsesBatch(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab", `[{"term":"obstacle","pos":"n.","meaning":"障碍","category":"general","level":"B1","sentenceIndex":0,"example":"It is an obstacle."},{"term":"give up","pos":"phrase","meaning":"放弃","category":"phrase","level":"","sentenceIndex":0,"example":"Don't give up."}]`)

	res := s.service.ExtractVocab([]string{"It is an obstacle. Don't give up."})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok", res)
	}
	if len(res.Data) != 2 {
		t.Fatalf("data = %+v, want 2 items", res.Data)
	}
	item := res.Data[0]
	if item.Word != "obstacle" || item.Pos != "n." || item.Meaning != "障碍" || item.Category != "general" || item.Level != "B1" || item.Example != "It is an obstacle." || item.SentenceIndex != 0 {
		t.Fatalf("item = %+v, want parsed general word", item)
	}
	phrase := res.Data[1]
	if phrase.Word != "give up" || phrase.Pos != "phrase" || phrase.Category != "phrase" || phrase.Level != "" {
		t.Fatalf("phrase = %+v, want parsed phrase without level", phrase)
	}
	if got := atomic.LoadInt32(s.calls); got != 1 {
		t.Fatalf("request count = %d, want 1", got)
	}
}

// 越界的例句下标会被修正，避免前端拿不到例句。
func TestExtractVocabClampsSentenceIndex(t *testing.T) {
	setupAITestDB(t)
	s := newTestAIServiceFor(t, "model-vocab-index", `[{"term":"give up","type":"phrase","level":"b1","sentenceIndex":99,"example":"Don't give up."}]`)

	res := s.service.ExtractVocab([]string{"Don't give up."})
	if !res.OK || len(res.Data) != 1 {
		t.Fatalf("result = %+v, want ok with one item", res)
	}
	if res.Data[0].SentenceIndex != 0 || res.Data[0].Level != "B1" {
		t.Fatalf("item = %+v, want clamped index and normalized level", res.Data[0])
	}
}

// 三分类归一化：domain/phrase 不分级，general 只保留 B1/B2/C1/C2。
func TestExtractVocabNormalizesCategoriesAndLevels(t *testing.T) {
	setupAITestDB(t)
	content := `[` +
		`{"term":"Federal Reserve","pos":"n.","meaning":"美联储","category":"domain","level":"C1","sentenceIndex":0,"example":"The Federal Reserve raised rates."},` +
		`{"term":"make ends meet","pos":"phrase","meaning":"维持收支平衡","category":"phrase","level":"B2","sentenceIndex":0,"example":"They struggle to make ends meet."},` +
		`{"term":"hardship","pos":"n.","meaning":"艰难","category":"general","level":"c1","sentenceIndex":0,"example":"The hardship was real."},` +
		`{"term":"basic","pos":"adj.","meaning":"基础","category":"general","level":"A1","sentenceIndex":0,"example":"A basic idea."},` +
		`{"term":"misc","pos":"n.","meaning":"杂项","sentenceIndex":0,"example":"misc"}]`
	s := newTestAIServiceFor(t, "model-vocab-categories", content)

	res := s.service.ExtractVocab([]string{"The Federal Reserve raised rates."})
	if !res.OK || len(res.Data) != 5 {
		t.Fatalf("result = %+v, want 5 items", res)
	}
	checks := []struct {
		word     string
		category string
		level    string
	}{
		{"Federal Reserve", "domain", ""},
		{"make ends meet", "phrase", ""},
		{"hardship", "general", "C1"},
		{"basic", "general", ""},
		{"misc", "general", ""},
	}
	for i, want := range checks {
		got := res.Data[i]
		if got.Word != want.word || got.Category != want.category || got.Level != want.level {
			t.Errorf("item %d = %+v, want word=%s category=%s level=%s", i, got, want.word, want.category, want.level)
		}
	}
}

// 整批 JSON 解析失败时按句回退，不让一句坏数据拖垮整批。
func TestExtractVocabFallsBackOnMalformedBatch(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		content := "not json"
		if !strings.Contains(string(body), "two") {
			content = `[{"term":"one","meaning":"一","type":"word","level":"A1","sentenceIndex":0,"example":"one"}]`
		} else if !strings.Contains(string(body), "one") {
			content = `[{"term":"two","meaning":"二","type":"word","level":"A2","sentenceIndex":0,"example":"two"}]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-malformed-batch", APIKey: "test-key"}}

	res := s.ExtractVocab([]string{"one", "two"})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok after per-sentence fallback", res)
	}
	if len(res.Data) != 2 || res.Data[0].Word != "one" || res.Data[1].Word != "two" {
		t.Fatalf("data = %+v, want one and two", res.Data)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 malformed batch + 2 singles)", got)
	}
}

// 逐句兜底仍失败时返回空候选，不让整批失败。
func TestExtractVocabFallbackKeepsEmptyOnFailure(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		content := "not json"
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-empty", APIKey: "test-key"}}

	res := s.ExtractVocab([]string{"one", "two"})
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok with empty candidates", res)
	}
	if len(res.Data) != 0 {
		t.Fatalf("data = %+v, want no candidates", res.Data)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 batch + 2 singles)", got)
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
	s := newTestAIServiceFor(t, "model-vocab-cache", `[{"term":"cache","meaning":"缓存","type":"word","level":"B1","sentenceIndex":0,"example":"cache me"}]`)
	texts := []string{"cache me"}

	for i := 0; i < 2; i++ {
		res := s.service.ExtractVocab(texts)
		if !res.OK {
			t.Fatalf("call %d: %+v", i+1, res)
		}
		if len(res.Data) != 1 || res.Data[0].Word != "cache" {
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

// 兜底拼出的整批结果也要写缓存，二次调用不再请求模型。
func TestExtractVocabCachesFallbackBatch(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		content := "not json"
		if !strings.Contains(string(body), "two") {
			content = `[{"term":"one","meaning":"一","type":"word","level":"A1","sentenceIndex":0,"example":"one"}]`
		} else if !strings.Contains(string(body), "one") {
			content = `[{"term":"two","meaning":"二","type":"word","level":"A2","sentenceIndex":0,"example":"two"}]`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-fallback-cache", APIKey: "test-key"}}

	for i := 0; i < 2; i++ {
		res := s.ExtractVocab([]string{"one", "two"})
		if !res.OK || len(res.Data) != 2 || res.Data[0].Word != "one" || res.Data[1].Word != "two" {
			t.Fatalf("call %d result = %+v, want fallback data", i+1, res)
		}
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (batch + 2 singles, second call hits cache)", got)
	}
}

// 大块 JSON 解析失败时按小块重试，而不是直接退化成几十次单句请求。
func TestExtractVocabRetriesLongBatchInChunks(t *testing.T) {
	setupAITestDB(t)
	var calls int32
	chunkJSON := func(start int) string {
		parts := make([]string, 0, vocabFallbackChunkSize)
		for i := start; i < start+vocabFallbackChunkSize; i++ {
			term := fmt.Sprintf("s%d", i)
			parts = append(parts, fmt.Sprintf(`{"term":"%s","meaning":"释义","type":"word","level":"B1","sentenceIndex":%d,"example":"%s"}`, term, i-start, term))
		}
		return "[" + strings.Join(parts, ",") + "]"
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		body, _ := io.ReadAll(r.Body)
		raw := string(body)
		content := "not json"
		switch {
		case strings.Contains(raw, "s0") && strings.Contains(raw, "s9"):
			// 整批 10 句 JSON 解析失败，触发小块重试
			content = "not json"
		case strings.Contains(raw, "s0"):
			content = chunkJSON(0)
		case strings.Contains(raw, "s5"):
			content = chunkJSON(5)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, chatCompletionBody(content))
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-chunks", APIKey: "test-key"}}

	texts := make([]string, 10)
	for i := range texts {
		texts[i] = fmt.Sprintf("s%d", i)
	}
	res := s.ExtractVocab(texts)
	if !res.OK || res.Error != "" {
		t.Fatalf("result = %+v, want ok after chunk retry", res)
	}
	if len(res.Data) != 10 || res.Data[0].Word != "s0" || res.Data[9].Word != "s9" || res.Data[9].SentenceIndex != 9 {
		t.Fatalf("data = %+v, want 10 ordered candidates", res.Data)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("request count = %d, want 3 (1 batch + 2 chunks)", got)
	}
}

// 模型请求本身失败（非解析问题）时返回错误，不逐句重试。
func TestExtractVocabReportsRequestError(t *testing.T) {
	setupAITestDB(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "upstream down", http.StatusInternalServerError)
	}))
	defer srv.Close()
	s := &AIService{cfg: AIConfig{BaseURL: srv.URL, Model: "model-vocab-http-error", APIKey: "test-key"}}

	res := s.ExtractVocab([]string{"one", "two"})
	if res.OK || res.Error == "" {
		t.Fatalf("result = %+v, want request error", res)
	}
}
