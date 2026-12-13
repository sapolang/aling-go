package api

import (
	"net/http"
	"strconv"
	"strings"

	"aling-go/internal/content"
	"aling-go/internal/study"
)

// 新概念文章接口：手机端复用桌面端的 articles.db（分类、文章、阅读进度）。
// 阅读进度用 mode=read 存进 typing_progress，与跟打/默写进度隔离。

const articleReadMode = "read"

func (s *Server) articleUnavailable(w http.ResponseWriter) bool {
	if s.deps.Article == nil {
		http.Error(w, "article unavailable", http.StatusServiceUnavailable)
		return true
	}
	return false
}

// handleArticleCategories 返回全部文章分类（新概念一～四册等）。
func (s *Server) handleArticleCategories(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.articleUnavailable(w) {
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Article.GetCategories())
}

// handleArticleList 返回某分类下的文章列表，去掉正文以减小体积；正文由 /api/article 单篇获取。
func (s *Server) handleArticleList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.articleUnavailable(w) {
		return
	}
	category := strings.TrimSpace(r.URL.Query().Get("category"))
	if category == "" {
		http.Error(w, "category required", http.StatusBadRequest)
		return
	}
	items := s.deps.Article.GetArticles(category)
	// 列表只需要标题/译文/序号，正文可能很长，不在这里返回。
	type listItem struct {
		ID             int    `json:"id"`
		Title          string `json:"title"`
		TitleTranslate string `json:"titleTranslate"`
		AudioSrc       string `json:"audioSrc"`
		IndexOrder     int    `json:"indexOrder"`
	}
	out := make([]listItem, 0, len(items))
	for _, a := range items {
		out = append(out, listItem{
			ID:             a.ID,
			Title:          a.Title,
			TitleTranslate: a.TitleTranslate,
			AudioSrc:       a.AudioSrc,
			IndexOrder:     a.IndexOrder,
		})
	}
	s.writeJSON(w, http.StatusOK, out)
}

// handleArticleDetail 返回单篇文章全文（原文 + 译文 + 音频路径）。
func (s *Server) handleArticleDetail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.articleUnavailable(w) {
		return
	}
	id, err := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("id")))
	if err != nil || id <= 0 {
		http.Error(w, "invalid id", http.StatusBadRequest)
		return
	}
	article := s.deps.Article.GetArticle(id)
	if article == nil {
		http.Error(w, "article not found", http.StatusNotFound)
		return
	}
	s.writeJSON(w, http.StatusOK, article)
}

// handleArticleProgress 读写某篇文章的阅读进度（mode=read，与跟打进度隔离）。
func (s *Server) handleArticleProgress(w http.ResponseWriter, r *http.Request) {
	if s.articleUnavailable(w) {
		return
	}
	id, err := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("id")))
	if err != nil || id <= 0 {
		http.Error(w, "invalid id", http.StatusBadRequest)
		return
	}
	switch r.Method {
	case http.MethodGet:
		p := s.deps.Article.GetTypingProgress(id, articleReadMode)
		if p == nil {
			p = &content.TypingProgress{ArticleID: id, Mode: articleReadMode}
		}
		s.writeJSON(w, http.StatusOK, p)
	case http.MethodPost:
		var body struct {
			Position  int  `json:"position"`
			Completed bool `json:"completed"`
		}
		if err := decodeJSONBody(r, &body); err != nil {
			http.Error(w, "invalid body", http.StatusBadRequest)
			return
		}
		if body.Position < 0 {
			http.Error(w, "invalid position", http.StatusBadRequest)
			return
		}
		s.deps.Article.SaveTypingProgress(content.TypingProgress{
			ArticleID: id,
			Mode:      articleReadMode,
			Position:  body.Position,
			Completed: body.Completed,
		})
		s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// handleWordsAdd 批量加入生词本，供文章阅读页点词收藏使用。
// 词/释义/音标由前端从文章原文与词库带出，重复词由数据层去重。
func (s *Server) handleWordsAdd(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Words []study.Word `json:"words"`
	}
	if err := decodeJSONBody(r, &body); err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	if len(body.Words) == 0 {
		http.Error(w, "words required", http.StatusBadRequest)
		return
	}
	// 只接受非空单词，避免空记录进库。
	words := make([]study.Word, 0, len(body.Words))
	for _, item := range body.Words {
		if strings.TrimSpace(item.Word) != "" {
			words = append(words, item)
		}
	}
	if len(words) == 0 {
		http.Error(w, "words required", http.StatusBadRequest)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]int{"added": s.deps.Words.AddWordsBatch(words)})
}

// handleWordsDelete 按 id 从生词本移除一个词，供查词卡片再次点击取消收藏使用。
func (s *Server) handleWordsDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		ID int `json:"id"`
	}
	if err := decodeJSONBody(r, &body); err != nil || body.ID <= 0 {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	s.deps.Words.DbWordsDelete(body.ID)
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
