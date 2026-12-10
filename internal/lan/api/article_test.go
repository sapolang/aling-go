package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"aling-go/internal/content"
)

// fakeArticleSource 记录调用参数，避免依赖真实 articles.db 的状态。
type fakeArticleSource struct {
	categories []content.ArticleCategory
	articles   []content.ArticleItem
	article    *content.ArticleItem
	progress   *content.TypingProgress
	saved      *content.TypingProgress
	gotID      int
}

func (f *fakeArticleSource) GetCategories() []content.ArticleCategory { return f.categories }
func (f *fakeArticleSource) GetArticles(categoryEnName string) []content.ArticleItem {
	f.gotID = 0
	return f.articles
}
func (f *fakeArticleSource) GetArticle(id int) *content.ArticleItem {
	f.gotID = id
	return f.article
}
func (f *fakeArticleSource) GetTypingProgress(articleID int, mode string) *content.TypingProgress {
	f.gotID = articleID
	return f.progress
}
func (f *fakeArticleSource) SaveTypingProgress(p content.TypingProgress) {
	saved := p
	f.saved = &saved
}

func newArticleAPITest(t *testing.T, fake *fakeArticleSource) (*Server, http.Handler) {
	t.Helper()
	s, mux := setupAPITestService(t)
	s.deps.Article = fake
	return s, mux
}

func TestAPIArticleCategories(t *testing.T) {
	fake := &fakeArticleSource{categories: []content.ArticleCategory{
		{ID: 246, EnName: "nce1", Name: "新概念英语1", Length: 72},
	}}
	s, h := newArticleAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/articles/categories", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	var cats []content.ArticleCategory
	if err := json.Unmarshal(w.Body.Bytes(), &cats); err != nil {
		t.Fatal(err)
	}
	if len(cats) != 1 || cats[0].EnName != "nce1" {
		t.Fatalf("categories = %+v", cats)
	}
}

func TestAPIArticleListOmitsText(t *testing.T) {
	fake := &fakeArticleSource{articles: []content.ArticleItem{
		{ID: 553, Title: "Excuse me!", TitleTranslate: "对不起！", Text: "很长的正文", IndexOrder: 1},
	}}
	s, h := newArticleAPITest(t, fake)

	if w := dictRequest(s, h, http.MethodGet, "/api/articles", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("missing category status = %d, want 400", w.Code)
	}
	w := dictRequest(s, h, http.MethodGet, "/api/articles?category=nce1", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	// 列表项不应包含正文字段，避免接口体积过大。
	if strings.Contains(w.Body.String(), "很长的正文") {
		t.Fatalf("list should omit text, got %s", w.Body.String())
	}
	var items []struct {
		ID    int    `json:"id"`
		Title string `json:"title"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &items); err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ID != 553 || items[0].Title != "Excuse me!" {
		t.Fatalf("items = %+v", items)
	}
}

func TestAPIArticleDetail(t *testing.T) {
	fake := &fakeArticleSource{article: &content.ArticleItem{ID: 553, Title: "Excuse me!", Text: "Excuse me!"}}
	s, h := newArticleAPITest(t, fake)

	if w := dictRequest(s, h, http.MethodGet, "/api/article?id=abc", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid id status = %d, want 400", w.Code)
	}
	w := dictRequest(s, h, http.MethodGet, "/api/article?id=553", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if fake.gotID != 553 {
		t.Fatalf("got id = %d, want 553", fake.gotID)
	}
	var article content.ArticleItem
	if err := json.Unmarshal(w.Body.Bytes(), &article); err != nil {
		t.Fatal(err)
	}
	if article.Text != "Excuse me!" {
		t.Fatalf("article = %+v", article)
	}
}

func TestAPIArticleProgressGetAndSave(t *testing.T) {
	fake := &fakeArticleSource{progress: &content.TypingProgress{
		ArticleID: 553, Mode: articleReadMode, Position: 12, Completed: false,
	}}
	s, h := newArticleAPITest(t, fake)

	w := dictRequest(s, h, http.MethodGet, "/api/article/progress?id=553", "")
	if w.Code != http.StatusOK {
		t.Fatalf("get status = %d, want 200", w.Code)
	}
	var got content.TypingProgress
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Position != 12 || got.Mode != articleReadMode {
		t.Fatalf("progress = %+v", got)
	}

	w = dictRequest(s, h, http.MethodPost, "/api/article/progress?id=553", `{"position":30,"completed":true}`)
	if w.Code != http.StatusOK {
		t.Fatalf("save status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if fake.saved == nil || fake.saved.ArticleID != 553 || fake.saved.Position != 30 || !fake.saved.Completed {
		t.Fatalf("saved = %+v", fake.saved)
	}
	// 阅读进度必须用 mode=read，不能污染桌面端跟打进度。
	if fake.saved.Mode != articleReadMode {
		t.Fatalf("saved mode = %s, want %s", fake.saved.Mode, articleReadMode)
	}
}
