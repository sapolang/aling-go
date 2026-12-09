package api

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"aling-go/internal/content"
	"aling-go/internal/core"
	"aling-go/internal/store"
	"aling-go/internal/study"
)

// setupAPITestService 构造独立的 api.Server 与已注册路由的 mux，不依赖 lan 服务生命周期。
func setupAPITestService(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "userData.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(store.Schema); err != nil {
		t.Fatal(err)
	}
	old := core.DB
	core.DB = db
	t.Cleanup(func() {
		core.DB = old
		_ = db.Close()
	})

	dataDir := t.TempDir()
	media := content.NewMediaService(nil, dataDir)
	library := content.NewLibraryService(nil, dataDir)
	s := New(Deps{
		Media:     media,
		Library:   library,
		History:   content.NewHistoryService(nil),
		Words:     study.NewWordService(nil),
		Favorites: study.NewFavoriteService(nil),
		LookupPhonetic: func(word string) string {
			if strings.EqualFold(word, "flimsy") {
				return "'flimzi"
			}
			return ""
		},
	}, nil)
	s.SetCredentials("ABC23456", "dGVzdC1zaWduaW5nLWtleQ")
	mux := http.NewServeMux()
	s.Register(mux)
	return s, mux
}

func TestAPIRequiresAuth(t *testing.T) {
	_, handler := setupAPITestService(t)
	for _, path := range []string{"/api/library", "/api/words", "/api/review", "/api/history", "/api/favorites", "/api/bili-info?bvid=BV1BWsm6bEy1"} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s without auth = %d, want 401", path, rec.Code)
		}
	}
}

func TestAPIBiliInfoValidatesBVID(t *testing.T) {
	s, handler := setupAPITestService(t)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/bili-info?bvid=BV1BWsm6bEy1", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: s.IssueToken()})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /api/bili-info = %d, want 405", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/bili-info?bvid=not-a-bvid", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: s.IssueToken()})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法 bvid = %d, want 400", rec.Code)
	}
}

func TestAPILibraryAndWords(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/library", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("library status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var lib struct {
		Files []any `json:"files"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &lib); err != nil {
		t.Fatalf("library JSON: %v, body = %s", err, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/words", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("words status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestAPISubtitlesPathValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()

	// 不在媒体库登记且不在自管目录的路径应被拒绝
	outside := filepath.Join(t.TempDir(), "outside.srt")
	if err := os.WriteFile(outside, []byte("1\n00:00:00,000 --> 00:00:01,000\nhi"), 0600); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/subtitles?path="+url.QueryEscape(outside), nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden && rec.Code != http.StatusNotFound {
		t.Fatalf("outside path status = %d, want 403/404", rec.Code)
	}

	// 缺失参数
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/subtitles", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing path status = %d, want 400", rec.Code)
	}
}

func TestAPIFeedValidation(t *testing.T) {
	s, handler := setupAPITestService(t) // 未注入 Feed，应返回空列表而非 panic
	token := s.IssueToken()
	call := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec
	}
	if rec := call("/api/feeds"); rec.Code != http.StatusOK {
		t.Fatalf("feeds status = %d, body = %s", rec.Code, rec.Body.String())
	}
	for _, path := range []string{
		"/api/feed/episodes",          // 缺 feedId
		"/api/feed/episodes?feedId=x", // 非数字
	} {
		if rec := call(path); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s status = %d, want 400", path, rec.Code)
		}
	}
	if rec := call("/api/feed/episodes?feedId=1"); rec.Code != http.StatusOK {
		t.Fatalf("valid feedId status = %d, want 200", rec.Code)
	}
	// 未认证仍 401
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/feeds", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("feeds without auth = %d, want 401", rec.Code)
	}
}

func TestAPIBiliStreamValidation(t *testing.T) {
	s, handler := setupAPITestService(t) // 未注入 remoteClientFn，取流会失败，但参数校验先行
	token := s.IssueToken()
	call := func(path string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	for _, path := range []string{
		"/api/bili-stream",                                  // 缺 bvid
		"/api/bili-stream?bvid=not-a-bvid",                  // 非法格式
		"/api/bili-stream?bvid=" + url.QueryEscape("BV1 x"), // 含空格
	} {
		if got := call(path); got != http.StatusBadRequest {
			t.Fatalf("%s status = %d, want 400", path, got)
		}
	}
	if got := call("/api/bili-stream?bvid=BV1NhUqBqErW"); got != http.StatusBadGateway {
		t.Fatalf("valid bvid without upstream status = %d, want 502", got)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/bili-stream?bvid=BV1NhUqBqErW", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bili-stream without auth = %d, want 401", rec.Code)
	}
}

func TestEnrichPhonetics(t *testing.T) {
	words := []study.Word{
		{Word: "flimsy", Phonetic: ""},    // 词库命中，应补全
		{Word: "unknown", Phonetic: ""},   // 词库未命中，保持空
		{Word: "flimsy", Phonetic: "/x/"}, // 已有音标，不被覆盖
	}
	s := New(Deps{
		LookupPhonetic: func(word string) string {
			if strings.EqualFold(word, "flimsy") {
				return "'flimzi"
			}
			return ""
		},
	}, nil)
	got := s.enrichPhonetics(words)
	if got[0].Phonetic != "'flimzi" {
		t.Fatalf("missing phonetic not enriched: %q", got[0].Phonetic)
	}
	if got[1].Phonetic != "" {
		t.Fatalf("unknown word should stay empty: %q", got[1].Phonetic)
	}
	if got[2].Phonetic != "/x/" {
		t.Fatalf("existing phonetic overwritten: %q", got[2].Phonetic)
	}
}

func TestAPITTSValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	// setupAPITestService 未注入 TTS，应返回 503 而不是 panic。
	token := s.IssueToken()
	call := func(path string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if got := call("/api/tts?text=hello"); got != http.StatusServiceUnavailable {
		t.Fatalf("tts without engine = %d, want 503", got)
	}
	// 未认证仍应 401
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/tts?text=hello", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("tts without auth = %d, want 401", rec.Code)
	}
}

func TestAPIReviewSubmitValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()

	cases := []struct {
		path string
		body string
		want int
	}{
		{"/api/review/abc", `{"quality":3}`, http.StatusBadRequest},
		{"/api/review/1", `{"quality":9}`, http.StatusBadRequest},
		{"/api/review/1", `not-json`, http.StatusBadRequest},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s status = %d, want %d", tc.path, rec.Code, tc.want)
		}
	}
}

func TestAPIHistorySubmitValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/history/", strings.NewReader(`{"position":1}`))
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty key status = %d, want 400", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/history/"+url.QueryEscape("中文路径.mp3"), strings.NewReader(`{"position":-1}`))
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("negative position status = %d, want 400", rec.Code)
	}
}

func TestCoverImageAllowed(t *testing.T) {
	tests := []struct {
		raw  string
		want bool
	}{
		{"https://i0.hdslb.com/bfs/face/x.jpg", true},
		{"https://archive.biliimg.com/bfs/face/x.jpg", true},
		{"https://i1.ytimg.com/vi/D2DGIf71p_4/hqdefault.jpg", true},
		{"https://megaphone-images.spotifycdn.com/podcasts/x.jpg", true},
		{"http://i0.hdslb.com/x.jpg", false},
		{"https://evil.com/x.jpg", false},
		{"https://i0.hdslb.com.evil.com/x.jpg", false},
		{"https://user@i0.hdslb.com/x.jpg", false},
		{"https://i0.hdslb.com:8443/x.jpg", false},
		{"", false},
		{"://bad", false},
	}
	for _, tc := range tests {
		if got := coverImageAllowed(tc.raw); got != tc.want {
			t.Errorf("coverImageAllowed(%q) = %v, want %v", tc.raw, got, tc.want)
		}
	}
}

func TestAPIFeedImageValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()
	call := func(path string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if got := call("/api/feed-image"); got != http.StatusBadRequest {
		t.Fatalf("missing url status = %d, want 400", got)
	}
	if got := call("/api/feed-image?url=" + url.QueryEscape("https://evil.com/x.jpg")); got != http.StatusBadRequest {
		t.Fatalf("disallowed host status = %d, want 400", got)
	}
	// setupAPITestService 未注入 Feed，合法 URL 应走到 503
	if got := call("/api/feed-image?url=" + url.QueryEscape("https://i0.hdslb.com/x.jpg")); got != http.StatusServiceUnavailable {
		t.Fatalf("valid url without feed service status = %d, want 503", got)
	}
}

// 手机端评分必须真正应用 SM-2 排期，而不只是写一条 review_logs。
func TestAPIReviewSubmitAppliesSRS(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()
	words := study.NewWordService(nil)
	id := words.DbWordsAdd(study.Word{Word: "dueword", NextReview: "2000-01-01", EFactor: 2.5})
	if id == 0 {
		t.Fatal("DbWordsAdd returned 0")
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/review/%d", id), strings.NewReader(`{"quality":4}`))
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("review status = %d, body = %s", rec.Code, rec.Body.String())
	}

	got := words.DbWordsList()
	if len(got) != 1 {
		t.Fatalf("words len = %d, want 1", len(got))
	}
	if got[0].Repetitions != 1 || got[0].Interval != 1 || got[0].Level != 3 || got[0].NextReview == "2000-01-01" {
		t.Fatalf("评分后 SRS 字段未更新: %+v", got[0])
	}

	// 不存在的词返回 404，而不是静默成功。
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/review/999999", strings.NewReader(`{"quality":4}`))
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing word status = %d, want 404", rec.Code)
	}
}

// 手机端播放需要能创建历史记录；原有的 POST /api/history/{key} 只更新已有行。
func TestAPIHistoryUpsertAndProgress(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()
	call := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec
	}

	rec := call(http.MethodPost, "/api/history", `{"mediaKey":"/tmp/mobile.mp3","kind":"local","mediaKind":"audio","title":"手机播放","position":12,"duration":100}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("history upsert status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var entries []content.HistoryEntry
	rec = call(http.MethodGet, "/api/history", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("history list status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &entries); err != nil {
		t.Fatalf("history JSON: %v, body = %s", err, rec.Body.String())
	}
	if len(entries) != 1 || entries[0].MediaKey != "/tmp/mobile.mp3" || entries[0].Title != "手机播放" || entries[0].Position != 12 {
		t.Fatalf("upserted history = %+v", entries)
	}

	rec = call(http.MethodPost, "/api/history/"+url.QueryEscape("/tmp/mobile.mp3"), `{"position":42,"duration":100}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("progress status = %d, body = %s", rec.Code, rec.Body.String())
	}
	rec = call(http.MethodGet, "/api/history", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &entries); err != nil {
		t.Fatalf("history JSON: %v", err)
	}
	if len(entries) != 1 || entries[0].Position != 42 {
		t.Fatalf("updated position = %+v", entries)
	}

	// 手机端续播需要按 mediaKey 读取单条进度。
	var one content.HistoryEntry
	rec = call(http.MethodGet, "/api/history/"+url.QueryEscape("/tmp/mobile.mp3"), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("history get status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &one); err != nil {
		t.Fatalf("history get JSON: %v", err)
	}
	if one.MediaKey != "/tmp/mobile.mp3" || one.Position != 42 || one.Duration != 100 {
		t.Fatalf("history get = %+v", one)
	}
	// 不存在的条目返回空结构（position 为 0），不报错。
	rec = call(http.MethodGet, "/api/history/"+url.QueryEscape("/tmp/missing.mp3"), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("missing history get status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &one); err != nil {
		t.Fatalf("missing history get JSON: %v", err)
	}
	if one.Position != 0 {
		t.Fatalf("missing history position = %v, want 0", one.Position)
	}

	for _, body := range []string{
		`{"mediaKey":"","kind":"local"}`,
		`{"mediaKey":"/tmp/x","kind":"unknown"}`,
		`{"mediaKey":"/tmp/x","kind":"local","position":-1}`,
	} {
		if rec := call(http.MethodPost, "/api/history", body); rec.Code != http.StatusBadRequest {
			t.Fatalf("body %s status = %d, want 400", body, rec.Code)
		}
	}
}

func TestAPIReadValidation(t *testing.T) {
	s, handler := setupAPITestService(t)
	token := s.IssueToken()
	call := func(path string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: token})
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if got := call("/api/read"); got != http.StatusBadRequest {
		t.Fatalf("empty path status = %d, want 400", got)
	}
	// 未登记到素材库的路径必须拒绝，避免任意文件读取
	if got := call("/api/read?path=" + url.QueryEscape("/etc/passwd")); got != http.StatusForbidden {
		t.Fatalf("outside path status = %d, want 403", got)
	}
}
