package api

import (
	"net/http"
	"strings"

	"aling-go/internal/dict"
)

// 分级词书接口：手机端复用桌面端的 dict 数据库（词书、学习进度、加入生词本）。
// 与桌面端共用同一份数据，因此在手机上背到第 N 个词，桌面端打开也是同一进度。

func (s *Server) dictUnavailable(w http.ResponseWriter) bool {
	if s.deps.Dict == nil {
		http.Error(w, "dict unavailable", http.StatusServiceUnavailable)
		return true
	}
	return false
}

// handleDictLookup 查询单个单词的词典详情，未收录返回 JSON null。
// 供手机端长按查词卡片使用，与桌面端 WordHoverCard 共用同一份词典数据。
func (s *Server) handleDictLookup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.dictUnavailable(w) {
		return
	}
	word := strings.TrimSpace(r.URL.Query().Get("word"))
	if word == "" {
		http.Error(w, "word required", http.StatusBadRequest)
		return
	}
	entry := s.deps.Dict.DbDictLookup(word)
	if entry == nil {
		s.writeJSON(w, http.StatusOK, nil)
		return
	}
	s.writeJSON(w, http.StatusOK, entry)
}

// handleDictTags 返回全部分级词书（如中考/高考/CET-4）及词数。
func (s *Server) handleDictTags(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.dictUnavailable(w) {
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Dict.DbDictTags())
}

// handleDictWords 返回某个词书的全部词条；tag 必填。
func (s *Server) handleDictWords(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.dictUnavailable(w) {
		return
	}
	tag := strings.TrimSpace(r.URL.Query().Get("tag"))
	if tag == "" {
		http.Error(w, "tag required", http.StatusBadRequest)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Dict.DbDictWords(tag))
}

// handleDictProgress 读写某词书的学习进度（当前词条索引）。
func (s *Server) handleDictProgress(w http.ResponseWriter, r *http.Request) {
	if s.dictUnavailable(w) {
		return
	}
	tag := strings.TrimSpace(r.URL.Query().Get("tag"))
	switch r.Method {
	case http.MethodGet:
		if tag == "" {
			http.Error(w, "tag required", http.StatusBadRequest)
			return
		}
		s.writeJSON(w, http.StatusOK, map[string]int{"index": s.deps.Dict.DbDictGetProgress(tag)})
	case http.MethodPost:
		var body struct {
			Tag   string `json:"tag"`
			Index int    `json:"index"`
		}
		if err := decodeJSONBody(r, &body); err != nil {
			http.Error(w, "invalid body", http.StatusBadRequest)
			return
		}
		body.Tag = strings.TrimSpace(body.Tag)
		if body.Tag == "" || body.Index < 0 {
			http.Error(w, "invalid tag or index", http.StatusBadRequest)
			return
		}
		s.deps.Dict.DbDictSaveProgress(body.Tag, body.Index)
		s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// handleDictAdd 把背诵中不认识的词批量加入生词本。词条由前端从 /api/dict/words 原样回传。
func (s *Server) handleDictAdd(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.dictUnavailable(w) {
		return
	}
	var body struct {
		Words []dict.DictWord `json:"words"`
	}
	if err := decodeJSONBody(r, &body); err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	if len(body.Words) == 0 {
		http.Error(w, "words required", http.StatusBadRequest)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Dict.DbDictAddToWordList(body.Words))
}
