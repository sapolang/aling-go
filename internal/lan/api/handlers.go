package api

import (
	"io"
	"math"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"aling-go/internal/content"
	"aling-go/internal/study"
	"aling-go/internal/tts"
)

// 只允许代理应用自己写入的封面图床，避免把接口变成任意 URL 代理。
var coverImageHosts = []string{
	"hdslb.com",
	"biliimg.com",
	"ytimg.com",
	"spotifycdn.com",
}

// coverImageAllowed 校验封面 URL 是否允许代理：仅 https、无 userinfo/显式端口、
// 主机名命中已知图床域名（含子域）。
func coverImageAllowed(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, suffix := range coverImageHosts {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

// Register 注册手机端白名单接口。除 /api/auth、/api/logout、/api/auth/status 外全部经过认证中间件。
func (s *Server) Register(mux *http.ServeMux) {
	mux.HandleFunc("/api/auth", s.HandleAuth)
	mux.HandleFunc("/api/logout", s.HandleLogout)
	mux.HandleFunc("/api/auth/status", s.HandleAuthStatus)

	routes := map[string]http.HandlerFunc{
		"/api/library":             s.handleLibrary,
		"/api/subtitles":           s.handleSubtitles,
		"/api/words":               s.handleWords,
		"/api/words/add":           s.handleWordsAdd,
		"/api/words/delete":        s.handleWordsDelete,
		"/api/review":              s.handleReview,
		"/api/dict/lookup":         s.handleDictLookup,
		"/api/dict/tags":           s.handleDictTags,
		"/api/dict/words":          s.handleDictWords,
		"/api/dict/progress":       s.handleDictProgress,
		"/api/dict/add":            s.handleDictAdd,
		"/api/articles/categories": s.handleArticleCategories,
		"/api/articles":            s.handleArticleList,
		"/api/article":             s.handleArticleDetail,
		"/api/article/progress":    s.handleArticleProgress,
		"/api/history":             s.handleHistory,
		"/api/favorites":           s.handleFavorites,
		"/api/tts":                 s.handleTTS,
		"/api/feeds":               s.handleFeeds,
		"/api/feed/episodes":       s.handleFeedEpisodes,
		"/api/bili-stream":         s.handleFeedBiliStream,
		"/api/bili-info":           s.handleFeedBiliInfo,
		"/api/feed-image":          s.handleFeedImage,
		"/api/read":                s.handleRead,
		"/api/transcribe":          s.handleTranscribe,
		"/api/transcribe/status":   s.handleTranscribeStatus,
	}
	for path, handler := range routes {
		mux.Handle(path, s.AuthMiddleware(http.HandlerFunc(handler)))
	}
	mux.Handle("/api/review/", s.AuthMiddleware(http.HandlerFunc(s.handleReviewSubmit)))
	mux.Handle("/api/history/", s.AuthMiddleware(http.HandlerFunc(s.handleHistoryKey)))
}

func (s *Server) handleLibrary(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Library.LibraryList())
}

func (s *Server) handleSubtitles(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	raw := r.URL.Query().Get("path")
	if raw == "" {
		http.Error(w, "missing path", http.StatusBadRequest)
		return
	}
	if decoded, err := url.QueryUnescape(raw); err == nil {
		raw = decoded
	}
	if _, status := s.deps.Media.AuthorizeMediaPath(raw); status != 0 {
		http.Error(w, http.StatusText(status), status)
		return
	}
	subs := s.deps.Library.GetCachedSubtitles(raw)
	if subs == nil {
		subs = []content.SubtitleItem{}
	}
	s.writeJSON(w, http.StatusOK, subs)
}

func (s *Server) handleWords(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.writeJSON(w, http.StatusOK, s.enrichPhonetics(s.deps.Words.DbWordsList()))
}

func (s *Server) handleReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.writeJSON(w, http.StatusOK, s.enrichPhonetics(s.deps.Words.DbWordsGetReview()))
}

// handleFeeds 返回订阅源列表（只读，不含添加/刷新/删除等管理操作）。
func (s *Server) handleFeeds(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.deps.Feed == nil {
		s.writeJSON(w, http.StatusOK, content.FeedListResult{Feeds: []content.Feed{}})
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Feed.FeedList())
}

// handleFeedEpisodes 返回某订阅源的剧集列表（只读），limit 上限 100。
func (s *Server) handleFeedEpisodes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	feedID, err := strconv.ParseInt(r.URL.Query().Get("feedId"), 10, 64)
	if err != nil || feedID <= 0 {
		http.Error(w, "invalid feedId", http.StatusBadRequest)
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 {
		offset = 0
	}
	if s.deps.Feed == nil {
		s.writeJSON(w, http.StatusOK, content.FeedEpisodesResult{Episodes: []content.FeedEpisode{}})
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Feed.FeedEpisodes(feedID, limit, offset))
}

// lanBVIDRe 校验 B站视频 ID，防止把取值当任意字符串透传给上游取流接口。
var lanBVIDRe = regexp.MustCompile(`^BV[0-9A-Za-z]+$`)

// handleFeedBiliStream 为手机端返回 B站节目的可播放代理地址。
// 桌面端 GetBilibiliStream 返回的是 127.0.0.1:<mediaPort> 的本地地址，手机无法直连；
// 这里只取其中的流 ID，拼成同源相对路径 /bili-stream?id=xxx，
// 该路由由上层挂载且经过认证，由同一台桌面机代理上游 CDN。
func (s *Server) handleFeedBiliStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.deps.Media == nil {
		http.Error(w, "media unavailable", http.StatusServiceUnavailable)
		return
	}
	bvid := strings.TrimSpace(r.URL.Query().Get("bvid"))
	if !lanBVIDRe.MatchString(bvid) {
		http.Error(w, "invalid bvid", http.StatusBadRequest)
		return
	}
	cid, _ := strconv.ParseInt(r.URL.Query().Get("cid"), 10, 64)
	if cid < 0 {
		cid = 0
	}

	result := s.deps.Media.GetBilibiliStream(bvid, cid)
	if !result.OK {
		s.writeJSON(w, http.StatusBadGateway, result)
		return
	}
	parsed, err := url.Parse(result.URL)
	if err != nil || parsed.Path != "/bili-stream" || parsed.Query().Get("id") == "" {
		http.Error(w, "invalid stream url", http.StatusBadGateway)
		return
	}
	result.URL = "/bili-stream?id=" + url.QueryEscape(parsed.Query().Get("id"))
	s.writeJSON(w, http.StatusOK, result)
}

// handleFeedBiliInfo 返回 B站视频的分 P 信息（默认 cid + 列表），不取流。
// 手机端用它与桌面端保持一致的续播 key，并让 iframe 播放正确的分 P。
func (s *Server) handleFeedBiliInfo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.deps.Media == nil {
		http.Error(w, "media unavailable", http.StatusServiceUnavailable)
		return
	}
	bvid := strings.TrimSpace(r.URL.Query().Get("bvid"))
	if !lanBVIDRe.MatchString(bvid) {
		http.Error(w, "invalid bvid", http.StatusBadRequest)
		return
	}

	info := s.deps.Media.GetBilibiliInfo(bvid)
	if !info.OK {
		s.writeJSON(w, http.StatusBadGateway, info)
		return
	}
	s.writeJSON(w, http.StatusOK, info)
}

// handleFeedImage 由桌面端代拉订阅封面后回传手机。
// 浏览器直连图床会带局域网 Referer，B站图床因此返回 403；ytimg 还需要代理。
// 这里复用订阅源的 HTTP 客户端（跟随系统代理），且不发送 Referer。
func (s *Server) handleFeedImage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	raw := r.URL.Query().Get("url")
	if !coverImageAllowed(raw) {
		http.Error(w, "invalid image url", http.StatusBadRequest)
		return
	}
	if s.deps.Feed == nil {
		http.Error(w, "feed unavailable", http.StatusServiceUnavailable)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, raw, nil) //nolint:gosec // URL 已经过 coverImageAllowed 白名单校验
	if err != nil {
		http.Error(w, "invalid image url", http.StatusBadRequest)
		return
	}
	resp, err := s.deps.Feed.HTTPClient().Do(req) //nolint:gosec // 目标域名已限制为封面图床白名单
	if err != nil {
		http.Error(w, "upstream image request failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		http.Error(w, "upstream image status", http.StatusBadGateway)
		return
	}
	contentType := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(contentType, "image/") {
		http.Error(w, "upstream is not an image", http.StatusBadGateway)
		return
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		http.Error(w, "read image failed", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_, _ = w.Write(data)
}

// readBlock 是阅读模式的一个段落/标题，kind 用于区分排版，page 仅 PDF 有值。
type readBlock struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
	Page int    `json:"page,omitempty"`
}

// readResult 是手机端只读正文的响应；不提供 TTS/AI/进度写入等能力。
type readResult struct {
	OK        bool        `json:"ok"`
	Kind      string      `json:"kind"`
	Title     string      `json:"title"`
	SourceURL string      `json:"sourceUrl,omitempty"`
	Blocks    []readBlock `json:"blocks"`
	Error     string      `json:"error,omitempty"`
}

// handleRead 为素材库里的 PDF 与网页文章返回纯正文，供手机端阅读，不做播放。
// 只接受 material 类型白名单；PDF 正文来自已索引的句子，网页来自本地序列化文件。
func (s *Server) handleRead(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	path := strings.TrimSpace(r.URL.Query().Get("path"))
	if path == "" {
		http.Error(w, "invalid path", http.StatusBadRequest)
		return
	}
	// 只允许素材库里登记过的条目，避免任意路径读取。
	allowed := false
	for _, f := range s.deps.Library.LibraryList().Files {
		if f.Path == path && (f.Type == "pdf" || f.Type == "web") {
			allowed = true
			break
		}
	}
	if !allowed {
		http.Error(w, "path not in library", http.StatusForbidden)
		return
	}
	result := s.loadReadResult(path)
	if result.Error != "" {
		s.writeJSON(w, http.StatusBadGateway, result)
		return
	}
	s.writeJSON(w, http.StatusOK, result)
}

func (s *Server) loadReadResult(path string) readResult {
	if strings.EqualFold(filepath.Ext(path), ".pdf") {
		if s.deps.PDF == nil {
			return readResult{Error: "PDF 服务不可用"}
		}
		loaded := s.deps.PDF.PDFLoad(path)
		if !loaded.OK {
			return readResult{Error: loaded.Error}
		}
		doc := loaded.Document
		blocks := make([]readBlock, 0, len(doc.Sentences))
		// 按页+段落合并成整段，避免逐句碎片化。
		lastKey := ""
		for _, sentence := range doc.Sentences {
			key := strconv.Itoa(sentence.Page) + ":" + strconv.Itoa(sentence.Paragraph)
			if key == lastKey && len(blocks) > 0 {
				blocks[len(blocks)-1].Text += " " + sentence.Text
				continue
			}
			lastKey = key
			blocks = append(blocks, readBlock{
				Kind: "p",
				Text: sentence.Text,
				Page: sentence.Page,
			})
		}
		return readResult{OK: true, Kind: "pdf", Title: doc.Title, Blocks: blocks}
	}

	if s.deps.WebArticle == nil {
		return readResult{Error: "网页文章服务不可用"}
	}
	article := s.deps.WebArticle.WebArticleLoadFile(path)
	if !article.OK {
		return readResult{Error: article.Error}
	}
	blocks := make([]readBlock, 0, len(article.Blocks))
	for _, block := range article.Blocks {
		if block.Kind == "img" {
			continue
		}
		blocks = append(blocks, readBlock{Kind: block.Kind, Text: block.Text})
	}
	return readResult{
		OK: true, Kind: "web", Title: article.Title,
		SourceURL: article.SourceURL, Blocks: blocks,
	}
}

// enrichPhonetics 对生词表里缺失音标的词，从词库实时补全，不改动用户数据。
func (s *Server) enrichPhonetics(words []study.Word) []study.Word {
	if s.deps.LookupPhonetic == nil {
		return words
	}
	for i := range words {
		if words[i].Phonetic != "" {
			continue
		}
		if entry := s.deps.LookupPhonetic(words[i].Word); entry != "" {
			words[i].Phonetic = entry
		}
	}
	return words
}

// handleReviewSubmit 只接受 POST /api/review/{id}，body 为 { "quality": 0..5 }。
func (s *Server) handleReviewSubmit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	id, err := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/api/review/"))
	if err != nil || id <= 0 {
		http.Error(w, "invalid id", http.StatusBadRequest)
		return
	}
	var body struct {
		Quality int `json:"quality"`
	}
	if err := decodeJSONBody(r, &body); err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	if body.Quality < 0 || body.Quality > 5 {
		http.Error(w, "quality must be 0..5", http.StatusBadRequest)
		return
	}
	if !s.deps.Words.GradeWord(id, body.Quality) {
		http.Error(w, "word not found", http.StatusNotFound)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		s.handleHistoryList(w, r)
	case http.MethodPost:
		s.handleHistoryUpsert(w, r)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleHistoryList(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 {
		offset = 0
	}
	s.writeJSON(w, http.StatusOK, s.deps.History.List("", limit, offset))
}

// historyUpsertRequest 是手机端开始播放时写入历史的窄入参。
// 只接受播放需要的元信息，不暴露 play_count、last_played_at 等后端维护字段。
type historyUpsertRequest struct {
	MediaKey    string  `json:"mediaKey"`
	Kind        string  `json:"kind"`
	MediaKind   string  `json:"mediaKind"`
	PreferProxy bool    `json:"preferProxy"`
	Title       string  `json:"title"`
	Cover       string  `json:"cover"`
	SourceURL   string  `json:"sourceUrl"`
	EpisodeID   int64   `json:"episodeId"`
	Position    float64 `json:"position"`
	Duration    float64 `json:"duration"`
}

var historyKinds = map[string]bool{
	content.HistoryKindLocal:    true,
	content.HistoryKindPodcast:  true,
	content.HistoryKindBilibili: true,
	content.HistoryKindYouTube:  true,
	content.HistoryKindWeb:      true,
}

func (s *Server) handleHistoryUpsert(w http.ResponseWriter, r *http.Request) {
	if s.deps.History == nil {
		http.Error(w, "history unavailable", http.StatusServiceUnavailable)
		return
	}
	var body historyUpsertRequest
	if err := decodeJSONBody(r, &body); err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	body.MediaKey = strings.TrimSpace(body.MediaKey)
	body.Kind = strings.TrimSpace(body.Kind)
	body.MediaKind = strings.TrimSpace(body.MediaKind)
	if body.MediaKey == "" || len(body.MediaKey) > 4096 {
		http.Error(w, "invalid mediaKey", http.StatusBadRequest)
		return
	}
	if body.Kind != "" && !historyKinds[body.Kind] {
		http.Error(w, "invalid kind", http.StatusBadRequest)
		return
	}
	if body.MediaKind != "" && body.MediaKind != "audio" && body.MediaKind != "video" {
		http.Error(w, "invalid mediaKind", http.StatusBadRequest)
		return
	}
	if body.EpisodeID < 0 || len(body.Title) > 4096 || len(body.Cover) > 4096 || len(body.SourceURL) > 4096 {
		http.Error(w, "invalid fields", http.StatusBadRequest)
		return
	}
	if body.Position < 0 || body.Duration < 0 ||
		math.IsNaN(body.Position) || math.IsInf(body.Position, 0) ||
		math.IsNaN(body.Duration) || math.IsInf(body.Duration, 0) {
		http.Error(w, "invalid position", http.StatusBadRequest)
		return
	}
	s.deps.History.Upsert(content.HistoryUpsertInput{
		MediaKey:    body.MediaKey,
		Kind:        body.Kind,
		MediaKind:   body.MediaKind,
		PreferProxy: body.PreferProxy,
		Title:       body.Title,
		Cover:       body.Cover,
		SourceURL:   body.SourceURL,
		EpisodeID:   body.EpisodeID,
		Position:    body.Position,
		Duration:    body.Duration,
	})
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleHistoryKey 处理单条历史：GET 读取续播进度，POST 更新进度。
func (s *Server) handleHistoryKey(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		s.handleHistoryGet(w, r)
	case http.MethodPost:
		s.handleHistorySubmit(w, r)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleHistoryGet(w http.ResponseWriter, r *http.Request) {
	key, err := url.PathUnescape(strings.TrimPrefix(r.URL.Path, "/api/history/"))
	if err != nil || key == "" {
		http.Error(w, "invalid key", http.StatusBadRequest)
		return
	}
	if s.deps.History == nil {
		http.Error(w, "history unavailable", http.StatusServiceUnavailable)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.History.Get(key))
}

// handleHistorySubmit 只接受 POST /api/history/{key}，body 为 { "position": n, "duration": n }。
func (s *Server) handleHistorySubmit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	key, err := url.PathUnescape(strings.TrimPrefix(r.URL.Path, "/api/history/"))
	if err != nil || key == "" {
		http.Error(w, "invalid key", http.StatusBadRequest)
		return
	}
	var body struct {
		Position float64 `json:"position"`
		Duration float64 `json:"duration"`
	}
	if err := decodeJSONBody(r, &body); err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	if body.Position < 0 || body.Duration < 0 {
		http.Error(w, "invalid position", http.StatusBadRequest)
		return
	}
	s.deps.History.UpdatePosition(key, body.Position, body.Duration)
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleFavorites(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.Favorites.FavoriteList(0))
}

// handleTTS 复用桌面端同一套 TTS 引擎朗读单词/句子。
// text 最长 200 个 rune，避免被用作免费的长文本合成代理；
// 引擎不可用时返回 fallback，由手机端回退到浏览器语音。
// 仅暴露朗读能力，不开放词典/设置等管理服务。
func (s *Server) handleTTS(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.deps.TTS == nil {
		http.Error(w, "tts unavailable", http.StatusServiceUnavailable)
		return
	}
	text := strings.TrimSpace(r.URL.Query().Get("text"))
	if text == "" || utf8.RuneCountInString(text) > 200 {
		http.Error(w, "invalid text", http.StatusBadRequest)
		return
	}
	voice := strings.TrimSpace(r.URL.Query().Get("voice"))
	if voice == "" {
		voice = tts.DefaultEdgeVoice
	}
	if utf8.RuneCountInString(voice) > 64 {
		http.Error(w, "invalid voice", http.StatusBadRequest)
		return
	}
	s.writeJSON(w, http.StatusOK, s.deps.TTS.SynthesizeSentence(text, voice))
}
