package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"aling-go/internal/dict"
	"aling-go/internal/study"
)

// fakeDictSource 记录调用参数，避免依赖真实字典库初始化的状态。
type fakeDictSource struct {
	tags         []dict.DictTag
	words        []dict.DictWord
	lookupWord   string
	lookupResult *dict.DictWord
	progress     int
	savedTag     string
	savedIndex   int
	addedWords   []dict.DictWord
}

func (f *fakeDictSource) DbDictLookup(word string) *dict.DictWord {
	f.lookupWord = word
	return f.lookupResult
}
func (f *fakeDictSource) DbDictTags() []dict.DictTag { return f.tags }
func (f *fakeDictSource) DbDictWords(tag string) []dict.DictWord {
	return f.words
}
func (f *fakeDictSource) DbDictGetProgress(tag string) int { return f.progress }
func (f *fakeDictSource) DbDictSaveProgress(tag string, index int) {
	f.savedTag, f.savedIndex = tag, index
}
func (f *fakeDictSource) DbDictAddToWordList(words []dict.DictWord) study.DictAddResult {
	f.addedWords = words
	return study.DictAddResult{Added: len(words)}
}

func newDictAPITest(t *testing.T, fake *fakeDictSource) (*Server, http.Handler) {
	t.Helper()
	s, mux := setupAPITestService(t)
	s.deps.Dict = fake
	return s, mux
}

func dictRequest(s *Server, h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.AddCookie(&http.Cookie{Name: AuthCookieName, Value: s.IssueToken()})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestAPIDictTags(t *testing.T) {
	fake := &fakeDictSource{tags: []dict.DictTag{{Tag: "cet4", Count: 100}}}
	s, h := newDictAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/dict/tags", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	var tags []dict.DictTag
	if err := json.Unmarshal(w.Body.Bytes(), &tags); err != nil {
		t.Fatal(err)
	}
	if len(tags) != 1 || tags[0].Tag != "cet4" || tags[0].Count != 100 {
		t.Fatalf("tags = %+v", tags)
	}
}

func TestAPIDictWordsRequiresTag(t *testing.T) {
	fake := &fakeDictSource{words: []dict.DictWord{{Word: "apple"}}}
	s, h := newDictAPITest(t, fake)

	if w := dictRequest(s, h, http.MethodGet, "/api/dict/words", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("missing tag status = %d, want 400", w.Code)
	}
	w := dictRequest(s, h, http.MethodGet, "/api/dict/words?tag=cet4", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	var words []dict.DictWord
	if err := json.Unmarshal(w.Body.Bytes(), &words); err != nil {
		t.Fatal(err)
	}
	if len(words) != 1 || words[0].Word != "apple" {
		t.Fatalf("words = %+v", words)
	}
}

func TestAPIDictProgressGetAndSave(t *testing.T) {
	fake := &fakeDictSource{progress: 7}
	s, h := newDictAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/dict/progress?tag=ky", "")
	if w.Code != http.StatusOK {
		t.Fatalf("get status = %d, want 200", w.Code)
	}
	var got struct {
		Index int `json:"index"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Index != 7 {
		t.Fatalf("index = %d, want 7", got.Index)
	}

	w = dictRequest(s, h, http.MethodPost, "/api/dict/progress", `{"tag":"ky","index":12}`)
	if w.Code != http.StatusOK {
		t.Fatalf("save status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if fake.savedTag != "ky" || fake.savedIndex != 12 {
		t.Fatalf("saved = %s/%d, want ky/12", fake.savedTag, fake.savedIndex)
	}
	if w := dictRequest(s, h, http.MethodPost, "/api/dict/progress", `{"tag":"","index":1}`); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid save status = %d, want 400", w.Code)
	}
}

func TestAPIDictAdd(t *testing.T) {
	fake := &fakeDictSource{}
	s, h := newDictAPITest(t, fake)

	body := `{"words":[{"word":"apple","translation":"苹果","tag":"cet4"}]}`
	w := dictRequest(s, h, http.MethodPost, "/api/dict/add", body)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if len(fake.addedWords) != 1 || fake.addedWords[0].Word != "apple" {
		t.Fatalf("added = %+v", fake.addedWords)
	}
	var result study.DictAddResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Added != 1 {
		t.Fatalf("added = %d, want 1", result.Added)
	}
	if w := dictRequest(s, h, http.MethodPost, "/api/dict/add", `{"words":[]}`); w.Code != http.StatusBadRequest {
		t.Fatalf("empty words status = %d, want 400", w.Code)
	}
}

func TestAPIDictLookup(t *testing.T) {
	entry := &dict.DictWord{
		Word: "apple", Phonetic: "/ˈæpl/", Translation: "n. 苹果",
		Definition: "a round fruit", Pos: "n.", Tag: "cet4 zk",
	}
	fake := &fakeDictSource{lookupResult: entry}
	s, h := newDictAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/dict/lookup?word=Apple", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	var got dict.DictWord
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if fake.lookupWord != "Apple" {
		t.Fatalf("lookupWord = %q, want Apple", fake.lookupWord)
	}
	if got.Phonetic != entry.Phonetic || got.Translation != entry.Translation || got.Definition != entry.Definition {
		t.Fatalf("entry = %+v, want %+v", got, *entry)
	}
}

func TestAPIDictLookupMissingWord(t *testing.T) {
	fake := &fakeDictSource{}
	s, h := newDictAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/dict/lookup", "")
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", w.Code, w.Body.String())
	}
}

func TestAPIDictLookupNotFound(t *testing.T) {
	fake := &fakeDictSource{}
	s, h := newDictAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/dict/lookup?word=unknown", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if body := strings.TrimSpace(w.Body.String()); body != "null" {
		t.Fatalf("body = %q, want null", body)
	}
}
