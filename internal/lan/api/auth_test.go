package api

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testSigningKey = "dGVzdC1zaWduaW5nLWtleS1ub3QtZm9yLXByb2R1Y3Rpb24"

func newTestService(t *testing.T) *Server {
	t.Helper()
	s := New(Deps{}, nil)
	s.SetCredentials("ABC23456", testSigningKey)
	return s
}

func newTestServiceWithHTTPS(t *testing.T) *Server {
	t.Helper()
	s := New(Deps{}, func() bool { return true })
	s.SetCredentials("ABC23456", testSigningKey)
	return s
}

func TestRandomCode(t *testing.T) {
	code, err := RandomCode(12)
	if err != nil {
		t.Fatal(err)
	}
	if len(code) != 12 {
		t.Fatalf("code length = %d, want 12", len(code))
	}
	for _, c := range code {
		if !strings.ContainsRune(authCodeAlphabet, c) {
			t.Fatalf("code contains invalid char %q", c)
		}
	}
}

// 签名密钥缺失或损坏时必须 fail-closed：清空访问码，且用空密钥签出的
// token 不能通过校验（HMAC 用 nil key 仍可计算出确定值，否则可离线伪造）。
func TestInvalidSigningKeyFailsClosed(t *testing.T) {
	cases := []struct {
		name string
		key  string
	}{
		{"empty key", ""},
		{"invalid base64", "!!!not-base64!!!"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := New(Deps{}, nil)
			s.SetCredentials("ABC23456", tc.key)
			if got := s.CurrentCode(); got != "" {
				t.Fatalf("无效签名密钥时访问码应被清空, got %q", got)
			}
			if s.VerifyToken(s.IssueToken()) {
				t.Fatal("无效签名密钥时任何 token 都不应通过校验")
			}
		})
	}

	// 没有访问码时，空密钥签出的 token 也不能通过。
	s := New(Deps{}, nil)
	s.SetCredentials("", "")
	if s.VerifyToken(s.IssueToken()) {
		t.Fatal("未配置访问码时 token 不应通过校验")
	}
}

func TestTokenIssueAndVerify(t *testing.T) {
	s := newTestService(t)
	token := s.IssueToken()
	if !s.VerifyToken(token) {
		t.Fatal("issued token should verify")
	}
	if s.VerifyToken(token + "x") {
		t.Fatal("tampered token should not verify")
	}
	if s.VerifyToken("garbage") {
		t.Fatal("malformed token should not verify")
	}
}

func TestTokenInvalidAfterCodeRotation(t *testing.T) {
	s := newTestService(t)
	token := s.IssueToken()
	s.SetCredentials("NEW23456", base64.RawStdEncoding.EncodeToString([]byte("rotated-key")))
	if s.VerifyToken(token) {
		t.Fatal("old token should be invalid after code rotation")
	}
}

func TestAuthHandlerSuccessAndCookie(t *testing.T) {
	s := newTestService(t)
	body := strings.NewReader(`{"code":"ABC23456"}`)
	req := httptest.NewRequest(http.MethodPost, "/api/auth", body)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.HandleAuth(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var found bool
	for _, c := range rec.Result().Cookies() {
		if c.Name == AuthCookieName {
			found = true
			// 默认 HTTP 模式：Secure 必须为 false，否则浏览器会丢弃 Cookie。
			if !c.HttpOnly || c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" {
				t.Fatalf("cookie attributes wrong: %+v", c)
			}
		}
	}
	if !found {
		t.Fatal("auth cookie not set")
	}
}

func TestAuthHandlerCookieSecureInHTTPSMode(t *testing.T) {
	s := newTestServiceWithHTTPS(t)
	req := httptest.NewRequest(http.MethodPost, "/api/auth", strings.NewReader(`{"code":"ABC23456"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.HandleAuth(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var found bool
	for _, c := range rec.Result().Cookies() {
		if c.Name == AuthCookieName {
			found = true
			if !c.Secure || !c.HttpOnly {
				t.Fatalf("HTTPS 模式 Cookie 应带 Secure+HttpOnly: %+v", c)
			}
		}
	}
	if !found {
		t.Fatal("auth cookie not set")
	}
}

func TestAuthHandlerRejectsWrongCodeAndLocks(t *testing.T) {
	s := newTestService(t)
	for i := 0; i < authFailLimit; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/auth", strings.NewReader(`{"code":"wrong"}`))
		req.RemoteAddr = "192.168.1.10:1234"
		rec := httptest.NewRecorder()
		s.HandleAuth(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i, rec.Code)
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/api/auth", strings.NewReader(`{"code":"ABC23456"}`))
	req.RemoteAddr = "192.168.1.10:1234"
	rec := httptest.NewRecorder()
	s.HandleAuth(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("locked status = %d, want 429", rec.Code)
	}
}

func TestAuthHandlerLogoutClearsCookie(t *testing.T) {
	s := newTestServiceWithHTTPS(t)
	req := httptest.NewRequest(http.MethodPost, "/api/logout", nil)
	rec := httptest.NewRecorder()
	s.HandleLogout(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var found bool
	for _, c := range rec.Result().Cookies() {
		if c.Name == AuthCookieName {
			found = true
			if c.MaxAge >= 0 || c.Value != "" {
				t.Fatalf("logout cookie 应清除: %+v", c)
			}
			if !c.HttpOnly || !c.Secure || c.Path != "/" || c.SameSite != http.SameSiteStrictMode {
				t.Fatalf("logout cookie 属性不对: %+v", c)
			}
		}
	}
	if !found {
		t.Fatal("logout 未返回清除 Cookie")
	}

	req = httptest.NewRequest(http.MethodGet, "/api/logout", nil)
	rec = httptest.NewRecorder()
	s.HandleLogout(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET logout status = %d, want 405", rec.Code)
	}

	// 退出接口必须挂在认证中间件之外：没有 Cookie 也应能调用。
	mux := http.NewServeMux()
	s.Register(mux)
	req = httptest.NewRequest(http.MethodPost, "/api/logout", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("registered logout status = %d, want 200", rec.Code)
	}
}

func TestAuthMiddleware(t *testing.T) {
	s := newTestService(t)
	ok := false
	handler := s.AuthMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { ok = true }))

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/words", nil))
	if rec.Code != http.StatusUnauthorized || ok {
		t.Fatal("request without cookie should be rejected")
	}

	req := httptest.NewRequest(http.MethodGet, "/api/words", nil)
	req.AddCookie(&http.Cookie{Name: AuthCookieName, Value: s.IssueToken()})
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if !ok || rec.Code != http.StatusOK {
		t.Fatal("request with valid cookie should pass")
	}
}

func TestFailStateExpires(t *testing.T) {
	s := newTestService(t)
	ip := "192.168.1.20"
	s.fails[ip] = &failState{count: authFailLimit, blocked: time.Now().Add(-time.Second)}
	if s.isBlocked(ip) {
		t.Fatal("expired block should not apply")
	}
}
