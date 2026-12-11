// Package api 实现局域网服务的白名单 HTTP 接口与访问码认证。
// 它只依赖 content/study/tts 等业务 service，不依赖上层 lan 包的服务生命周期，
// 由 lan.Service 构造后作为 http.Handler 挂载。
package api

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"aling-go/internal/content"
	"aling-go/internal/dict"
	"aling-go/internal/study"
	"aling-go/internal/tts"
)

const (
	// AuthCookieName 是登录 Cookie 名，供上层端到端测试校验属性。
	AuthCookieName = "aling_lan"
	authMaxAge     = 30 * 24 * 60 * 60 // 30 天
	authFailLimit  = 5
	// AuthLockDuration 是连续输错后的锁定时长。
	AuthLockDuration = 15 * time.Minute
	authCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

// Deps 是接口复用的现有业务 service。
type Deps struct {
	Media      *content.MediaService
	Library    *content.LibraryService
	History    *content.HistoryService
	Words      *study.WordService
	Favorites  *study.FavoriteService
	TTS        *tts.Service
	Feed       *content.FeedService
	PDF        *content.PDFService
	WebArticle *content.WebArticleService
	// Transcriber 提供本地媒体转录能力，复用桌面端的 WhisperService。
	// 为 nil 时不提供转录接口。
	Transcriber Transcriber
	// LookupPhonetic 从词库查单词音标，用于补全生词表里缺失的 phonetic。
	// 为 nil 时不补全。
	LookupPhonetic func(word string) string
	// Dict 提供分级词书能力，复用桌面端的 DictService。为 nil 时相关接口返回 503。
	Dict DictSource
	// Article 提供新概念文章能力，复用桌面端的 ArticleService。为 nil 时相关接口返回 503。
	Article ArticleSource
}

// ArticleSource 是文章阅读的窄接口，只暴露手机端需要的方法。
// 用接口而非具体 service，便于测试时注入假实现。
type ArticleSource interface {
	GetCategories() []content.ArticleCategory
	GetArticles(categoryEnName string) []content.ArticleItem
	GetArticle(id int) *content.ArticleItem
	GetTypingProgress(articleID int, mode string) *content.TypingProgress
	SaveTypingProgress(progress content.TypingProgress)
}

// DictSource 是分级词书的窄接口，只暴露手机端需要的方法。
// 用接口而非具体 service，便于测试时注入假实现。
type DictSource interface {
	DbDictLookup(word string) *dict.DictWord
	DbDictTags() []dict.DictTag
	DbDictWords(tag string) []dict.DictWord
	DbDictGetProgress(tag string) int
	DbDictSaveProgress(tag string, index int)
	DbDictAddToWordList(words []dict.DictWord) study.DictAddResult
}

// Transcriber 是转录能力的窄接口，让手机端接口只依赖需要的方法，
// 也便于测试时注入假实现。
type Transcriber interface {
	TranscribeAt(filePath string, playPosition float64) ([]content.SubtitleItem, error)
}

type failState struct {
	count   int
	blocked time.Time
}

// Server 持有白名单接口的依赖与认证状态，与 lan.Service 的生命周期解耦。
type Server struct {
	deps Deps

	// useHTTPS 由上层注入，决定登录 Cookie 是否带 Secure。
	useHTTPS func() bool

	authMu     sync.RWMutex
	code       string
	signingKey []byte
	// authDisabled 表示用户主动留空访问码，手机端无需登录即可访问。
	// 它与 fail-closed（密钥损坏导致 code 被清空）互斥：后者保留认证要求，拒绝所有请求。
	authDisabled bool
	fails        map[string]*failState

	// transcribeMu 保护 transcribeJobs：手机端触发的异步转录状态，按媒体路径索引。
	transcribeMu   sync.RWMutex
	transcribeJobs map[string]*transcribeJob
}

// transcribeJob 记录一次异步转录的状态，供手机端轮询。
type transcribeJob struct {
	Status string `json:"status"` // running / done / failed
	Error  string `json:"error,omitempty"`
	Count  int    `json:"count,omitempty"`
}

// New 创建白名单接口服务。useHTTPS 为 nil 时按 HTTP 处理。
func New(deps Deps, useHTTPS func() bool) *Server {
	if useHTTPS == nil {
		useHTTPS = func() bool { return false }
	}
	return &Server{
		deps: deps, useHTTPS: useHTTPS,
		fails:          make(map[string]*failState),
		transcribeJobs: make(map[string]*transcribeJob),
	}
}

// SetCredentials 更新访问码与签名密钥，轮换后旧 Cookie 全部失效，并清空失败计数。
// encodedKey 为 base64.RawStdEncoding 编码的签名密钥。
//
// code 为空表示用户主动留空访问码（免认证模式）：手机端无需登录即可访问，
// 是否放行的判断依据是 authDisabled，而不是清空后的 code。
// 密钥缺失/损坏时：若访问码非空则 fail-closed（清空访问码、保留认证要求，
// 让登录与 token 校验全部失败，避免用空密钥签出的 token 绕过认证与限流），
// 用户需在桌面设置页重新生成；若访问码本就为空，免认证不依赖 token，不受影响。
func (s *Server) SetCredentials(code, encodedKey string) {
	key, ok := decodeSigningKey(encodedKey)
	authDisabled := code == ""
	if !ok && !authDisabled {
		code = ""
		key = nil
	}
	s.authMu.Lock()
	defer s.authMu.Unlock()
	s.code = code
	s.signingKey = key
	s.authDisabled = authDisabled
	s.fails = make(map[string]*failState)
}

// AuthDisabled 返回当前是否为免认证模式（访问码为空且由用户主动设置）。
func (s *Server) AuthDisabled() bool {
	s.authMu.RLock()
	defer s.authMu.RUnlock()
	return s.authDisabled
}

// CurrentCode 返回当前访问码，仅供桌面端设置页显示，不经过 HTTP 暴露。
func (s *Server) CurrentCode() string {
	s.authMu.RLock()
	defer s.authMu.RUnlock()
	return s.code
}

// RandomCode 生成不含易混字符的访问码，供上层设置页使用。
func RandomCode(n int) (string, error) {
	var b strings.Builder
	max := big.NewInt(int64(len(authCodeAlphabet)))
	for i := 0; i < n; i++ {
		idx, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b.WriteByte(authCodeAlphabet[idx.Int64()])
	}
	return b.String(), nil
}

// RandomKey 生成新的签名密钥，供上层轮换访问码时使用。
func RandomKey() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(buf), nil
}

// decodeSigningKey 解码签名密钥；空值或非法 base64 返回 ok=false，
// 调用方必须据此 fail-closed，不能退回空密钥。
func decodeSigningKey(encoded string) ([]byte, bool) {
	if encoded == "" {
		return nil, false
	}
	key, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil || len(key) == 0 {
		return nil, false
	}
	return key, true
}

// token 格式：<签发时间 Unix>.<HMAC-SHA256(密钥, 时间 + "." + 码 hash)>
func (s *Server) issueToken() string {
	s.authMu.RLock()
	key := append([]byte(nil), s.signingKey...)
	code := s.code
	s.authMu.RUnlock()
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(ts))
	_, _ = mac.Write([]byte("."))
	_, _ = mac.Write([]byte(codeHash(code)))
	return ts + "." + hex.EncodeToString(mac.Sum(nil))
}

// IssueToken 供上层测试构造已登录请求。
func (s *Server) IssueToken() string { return s.issueToken() }

func codeHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

func (s *Server) verifyToken(token string) bool {
	parts := strings.SplitN(token, ".", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return false
	}
	issuedUnix, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		return false
	}
	issued := time.Unix(issuedUnix, 0)
	if time.Since(issued) > authMaxAge*time.Second || issued.After(time.Now().Add(time.Minute)) {
		return false
	}
	s.authMu.RLock()
	key := append([]byte(nil), s.signingKey...)
	code := s.code
	s.authMu.RUnlock()
	// 未配置访问码或密钥时任何 token 都不合法：空密钥的 HMAC 仍可被离线计算。
	if code == "" || len(key) == 0 {
		return false
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(parts[0]))
	_, _ = mac.Write([]byte("."))
	_, _ = mac.Write([]byte(codeHash(code)))
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(parts[1]), []byte(expected))
}

// VerifyToken 供上层测试校验访问码轮换后旧 token 失效。
func (s *Server) VerifyToken(token string) bool { return s.verifyToken(token) }

// clientIP 取远端 IP，不信任 X-Forwarded-For。
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Server) isBlocked(ip string) bool {
	s.authMu.RLock()
	defer s.authMu.RUnlock()
	state, ok := s.fails[ip]
	return ok && state.blocked.After(time.Now())
}

func (s *Server) recordFail(ip string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	now := time.Now()
	state := s.fails[ip]
	// 零值 blocked 表示从未锁定，不能当作「已过期」而重置计数
	if state == nil || (!state.blocked.IsZero() && now.After(state.blocked)) {
		state = &failState{}
	}
	state.count++
	if state.count >= authFailLimit {
		state.blocked = now.Add(AuthLockDuration)
		state.count = 0
	}
	s.fails[ip] = state
	// 清理锁定早已过期的条目，避免长期运行后无界增长
	for key, st := range s.fails {
		if !st.blocked.IsZero() && now.After(st.blocked.Add(AuthLockDuration)) {
			delete(s.fails, key)
		}
	}
}

func (s *Server) clearFails(ip string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	delete(s.fails, ip)
}

// HandleAuth 处理访问码提交：不经过认证中间件，成功时写 HttpOnly Cookie。
func (s *Server) HandleAuth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	// 免认证模式：无需访问码，任何 POST 都成功。不签发 Cookie——
	// 此时签名密钥可能为空，签出的 token 无意义且 AuthMiddleware 已直接放行。
	if s.AuthDisabled() {
		s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	ip := clientIP(r)
	if s.isBlocked(ip) {
		s.writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "请求过于频繁"})
		return
	}

	code := strings.TrimSpace(r.FormValue("code"))
	if code == "" {
		var body struct {
			Code string `json:"code"`
		}
		if r.Body != nil {
			_ = decodeJSONBody(r, &body)
			code = strings.TrimSpace(body.Code)
		}
	}
	s.authMu.RLock()
	expected := s.code
	s.authMu.RUnlock()
	if code == "" || expected == "" || !hmac.Equal([]byte(code), []byte(expected)) {
		s.recordFail(ip)
		s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "访问码错误"})
		return
	}

	s.clearFails(ip)
	// Secure 只在 HTTPS 模式设置；HTTP 下带 Secure 的 Cookie 会被浏览器丢弃，
	// 导致访问码登录始终不生效。SameSite=Strict 在两种模式下都保留。
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // HTTP 内网模式必须 Secure=false，Cookie 仍为 HttpOnly + SameSite=Strict
		Name:     AuthCookieName,
		Value:    s.issueToken(),
		Path:     "/",
		HttpOnly: true,
		Secure:   s.useHTTPS(),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   authMaxAge,
	})
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// HandleLogout 清除登录 Cookie。不经过认证中间件：即便 token 已过期或无效，
// 也应允许手机端主动退出并清掉本地残留 Cookie。
func (s *Server) HandleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // 仅用于清除客户端 Cookie，Secure 与写入时保持一致
		Name:     AuthCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   s.useHTTPS(),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
	})
	s.writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// HandleAuthStatus 返回是否需要访问码，供手机端启动时决定是否直接进入。
// 该接口不经过认证中间件；只暴露布尔状态，不泄露访问码本身。
func (s *Server) HandleAuthStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]bool{"authRequired": !s.AuthDisabled()})
}

func (s *Server) AuthMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 免认证模式：访问码为空，所有请求直接放行。
		if s.AuthDisabled() {
			next.ServeHTTP(w, r)
			return
		}
		cookie, err := r.Cookie(AuthCookieName)
		if err != nil || !s.verifyToken(cookie.Value) {
			s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decodeJSONBody(r *http.Request, dst any) error {
	return json.NewDecoder(r.Body).Decode(dst)
}
