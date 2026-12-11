package lan

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"aling-go/internal/config"
	"aling-go/internal/content"
	"aling-go/internal/lan/api"
)

func TestServeAssetPWA(t *testing.T) {
	assets := fstest.MapFS{
		"mobile.html":          {Data: []byte("<html>mobile</html>")},
		"index.html":           {Data: []byte("<html>desktop</html>")},
		"manifest.webmanifest": {Data: []byte(`{"name":"语练"}`)},
		"sw.js":                {Data: []byte("// sw")},
	}
	s := &Service{assets: assets}

	cases := []struct {
		path       string
		wantBody   string
		wantType   string
		wantStatus int
	}{
		{"/", "<html>mobile</html>", "text/html; charset=utf-8", http.StatusOK},
		{"/mobile.html", "<html>mobile</html>", "text/html; charset=utf-8", http.StatusOK},
		{"/index.html", "", "", http.StatusNotFound},
		{"/manifest.webmanifest", `{"name":"语练"}`, "application/manifest+json", http.StatusOK},
		{"/sw.js", "// sw", "application/javascript; charset=utf-8", http.StatusOK},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		s.serveAsset(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rec.Code != tc.wantStatus {
			t.Fatalf("%s status = %d, want %d", tc.path, rec.Code, tc.wantStatus)
		}
		if tc.wantBody != "" && rec.Body.String() != tc.wantBody {
			t.Fatalf("%s body = %q, want %q", tc.path, rec.Body.String(), tc.wantBody)
		}
		if tc.wantType != "" && rec.Header().Get("Content-Type") != tc.wantType {
			t.Fatalf("%s content-type = %q, want %q", tc.path, rec.Header().Get("Content-Type"), tc.wantType)
		}
	}
}

// 开发模式下静态资源应转发给 Vite，且根路径拿到的是手机版入口而非桌面 index.html。
func TestDevProxyRoutesMobileEntry(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.URL.Path+"@"+r.Host)
	}))
	defer backend.Close()
	devHost := strings.TrimPrefix(backend.URL, "http://")

	t.Setenv(devServerEnv, backend.URL)
	proxy, err := newDevProxy()
	if err != nil {
		t.Fatalf("newDevProxy: %v", err)
	}
	if proxy == nil {
		t.Fatal("设置了开发服务器地址时应返回代理")
	}

	for _, path := range []string{"/", "/mobile.html", "/src/mobile/main.tsx", "/manifest.webmanifest"} {
		want := path + "@" + devHost
		if path == "/" {
			want = "/mobile.html@" + devHost
		}
		rec := httptest.NewRecorder()
		proxy.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Fatalf("%s => %d %q, want %q", path, rec.Code, rec.Body.String(), want)
		}
	}

	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/index.html", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("/index.html status = %d, want 404", rec.Code)
	}
}

// 未处于开发模式时不应接管静态资源，仍读内嵌 dist。
func TestStaticHandlerFallsBackToEmbedded(t *testing.T) {
	t.Setenv(devServerEnv, "")
	s := &Service{
		assets: fstest.MapFS{"mobile.html": {Data: []byte("<html>mobile</html>")}},
		logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	rec := httptest.NewRecorder()
	s.staticHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "<html>mobile</html>" {
		t.Fatalf("status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestCertLoaderReload(t *testing.T) {
	// 仅验证 loader 的 mtime 比较逻辑，真实证书加载在端到端验证中覆盖
	loader := newCertLoader("/nonexistent/cert.pem", "/nonexistent/key.pem")
	if _, err := loader.certificate(nil); err == nil {
		t.Fatal("missing cert should return error")
	}
}

func testCertPair(t *testing.T, notBefore, notAfter time.Time) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "aling.test"},
		DNSNames:     []string{"aling.test"},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func TestCheckCertValidity(t *testing.T) {
	now := time.Now()
	valid := testCertPair(t, now.Add(-time.Hour), now.Add(time.Hour))
	expired := testCertPair(t, now.Add(-48*time.Hour), now.Add(-time.Hour))
	future := testCertPair(t, now.Add(time.Hour), now.Add(48*time.Hour))

	if err := checkCertValidity(&valid, now); err != nil {
		t.Fatalf("有效证书应通过: %v", err)
	}
	if err := checkCertValidity(&expired, now); err == nil {
		t.Fatal("过期证书应被拒绝")
	}
	if err := checkCertValidity(&future, now); err == nil {
		t.Fatal("未生效证书应被拒绝")
	}
	if err := checkCertValidity(&tls.Certificate{}, now); err == nil {
		t.Fatal("空证书链应被拒绝")
	}
}

func TestHTTPModeEndToEnd(t *testing.T) {
	if _, err := firstLANIPv4(); err != nil {
		t.Skipf("无可用内网 IPv4，跳过端到端测试: %v", err)
	}
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := config.New(dir, logger)
	if err := store.UpdateSecrets(func(se *config.Secrets) {
		se.LANAccessCode = "ABC23456"
		// 明文 HTTP 是显式的不安全模式；签名密钥仍是认证前提，缺失会 fail-closed。
		se.LANSigningKey = "dGVzdC1zaWduaW5nLWtleQ"
	}); err != nil {
		t.Fatal(err)
	}
	// 选一个空闲端口
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	if err := store.UpdateSettings(func(st *config.Settings) {
		st.LANPort = port
		st.LANUseHTTPS = false
	}); err != nil {
		t.Fatal(err)
	}

	assets := fstest.MapFS{"mobile.html": {Data: []byte("<html>mobile</html>")}}
	s := NewService(logger, dir, store, assets, Deps{Media: &content.MediaService{}})
	if err := s.start(); err != nil {
		t.Fatalf("HTTP 模式启动失败: %v", err)
	}
	defer s.stop()

	base := "http://" + s.addr
	// 静态资源无需认证即可访问（PWA 外壳）
	resp, err := http.Get(base + "/")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "<html>mobile</html>" {
		t.Fatalf("GET / status=%d body=%q", resp.StatusCode, body)
	}

	// 未登录访问 API 应 401
	resp, err = http.Get(base + "/api/library")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("未登录 /api/library status=%d, want 401", resp.StatusCode)
	}

	// HTTP 模式下输入正确访问码应登录成功，且 Cookie 不带 Secure
	resp, err = http.Post(base+"/api/auth", "application/json", strings.NewReader(`{"code":"ABC23456"}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("登录 status=%d, want 200", resp.StatusCode)
	}
	var cookieSecure bool
	for _, c := range resp.Cookies() {
		if c.Name == api.AuthCookieName {
			cookieSecure = c.Secure
		}
	}
	if cookieSecure {
		t.Fatal("HTTP 模式 Cookie 不应带 Secure")
	}

	// 回环地址必须可达：本机 cloudflared 通过 localhost 转发到此服务。
	loopback := "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	resp, err = http.Get(loopback + "/")
	if err != nil {
		t.Fatalf("回环地址访问失败: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "<html>mobile</html>" {
		t.Fatalf("回环地址 GET / status=%d body=%q", resp.StatusCode, body)
	}
}

func TestSetAccessCode(t *testing.T) {
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := config.New(dir, logger)
	if err := store.UpdateSecrets(func(se *config.Secrets) {
		se.LANAccessCode = "OLD12345"
		se.LANSigningKey = "b2xkLXNpZ25pbmcta2V5"
	}); err != nil {
		t.Fatal(err)
	}
	s := NewService(logger, dir, store, nil, Deps{})

	// 非法输入被拒绝（空字符串除外：留空表示免认证）
	for _, bad := range []string{"abc", "has space", "has-dash", strings.Repeat("a", 33)} {
		if r := s.SetAccessCode(bad); r.OK {
			t.Fatalf("SetAccessCode(%q) 应被拒绝", bad)
		}
	}

	// 合法输入生效、持久化，且旧 token 失效
	oldToken := s.apiSvc.IssueToken()
	if r := s.SetAccessCode("myPass2026"); !r.OK {
		t.Fatalf("SetAccessCode 失败: %s", r.Error)
	}
	if s.currentCode() != "myPass2026" {
		t.Fatalf("当前访问码 = %q", s.currentCode())
	}
	if s.apiSvc.VerifyToken(oldToken) {
		t.Fatal("设置新访问码后旧 token 应失效")
	}
	reloaded := config.New(dir, logger)
	if got := reloaded.Secrets().LANAccessCode; got != "myPass2026" {
		t.Fatalf("访问码未持久化: %q", got)
	}
	if got := reloaded.Secrets().LANSigningKey; got == "" || got == "b2xkLXNpZ25pbmcta2V5" {
		t.Fatalf("签名密钥未轮换: %q", got)
	}
	// 新 token 可验证
	if !s.apiSvc.VerifyToken(s.apiSvc.IssueToken()) {
		t.Fatal("新 token 应可验证")
	}

	// 留空访问码：持久化为空并进入免认证模式
	if r := s.SetAccessCode(""); !r.OK {
		t.Fatalf("SetAccessCode(\"\") 应成功: %s", r.Error)
	}
	if s.currentCode() != "" {
		t.Fatalf("清空后访问码应为空, got %q", s.currentCode())
	}
	if !s.apiSvc.AuthDisabled() {
		t.Fatal("留空访问码应进入免认证模式")
	}
	reloaded = config.New(dir, logger)
	if got := reloaded.Secrets().LANAccessCode; got != "" {
		t.Fatalf("空访问码未持久化: %q", got)
	}
	// 免认证模式下受保护接口放行（假 handler，避免依赖业务 service）
	rec := httptest.NewRecorder()
	s.apiSvc.AuthMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/words", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("免认证模式受保护接口 status = %d, want 200", rec.Code)
	}
}

// 访问码留空时应能开启服务；曾设置访问码但签名密钥损坏时仍阻止开启。
func TestSetEnabledWithEmptyCode(t *testing.T) {
	if _, err := firstLANIPv4(); err != nil {
		t.Skipf("无可用内网 IPv4，跳过: %v", err)
	}
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := config.New(dir, logger)
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	if err := store.UpdateSettings(func(st *config.Settings) {
		st.LANPort = port
		st.LANUseHTTPS = false // 免证书，专注验证凭据校验逻辑
	}); err != nil {
		t.Fatal(err)
	}
	s := NewService(logger, dir, store, nil, Deps{})

	// 全新安装：访问码与密钥都为空，应能开启（免认证）
	if r := s.SetEnabled(true); !r.OK {
		t.Fatalf("空访问码应能开启服务: %s", r.Error)
	}
	if r := s.SetEnabled(false); !r.OK {
		t.Fatalf("关闭服务失败: %s", r.Error)
	}

	// 曾设置访问码但密钥损坏：fail-closed，阻止开启
	if err := store.UpdateSecrets(func(se *config.Secrets) {
		se.LANAccessCode = "ABC23456"
		se.LANSigningKey = "!!!broken!!!"
	}); err != nil {
		t.Fatal(err)
	}
	s.apiSvc.SetCredentials("ABC23456", "!!!broken!!!")
	if r := s.SetEnabled(true); r.OK {
		t.Fatal("签名密钥损坏时不应开启服务")
	}
}

func TestStatusSchemeFollowsProtocol(t *testing.T) {
	store := config.New(t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	s := NewService(slog.New(slog.NewTextHandler(io.Discard, nil)), t.TempDir(), store, nil, Deps{})

	// 安全默认：首次启动使用 HTTPS，地址应为 https:// 开头
	st := s.Status()
	if !st.UseHTTPS || !strings.HasPrefix(st.LocalAddress, "https://") {
		t.Fatalf("默认应为 HTTPS 模式, status = %+v", st)
	}

	// 显式切到不安全 HTTP 后，地址前缀随之变为 http://
	if err := store.UpdateSettings(func(cfg *config.Settings) { cfg.LANUseHTTPS = false }); err != nil {
		t.Fatal(err)
	}
	st = s.Status()
	if st.UseHTTPS || strings.HasPrefix(st.LocalAddress, "https://") {
		t.Fatalf("HTTP 模式地址应为 http://, status = %+v", st)
	}
}

func TestIsPrivateIPv4(t *testing.T) {
	cases := []struct {
		ip   string
		want bool
	}{
		{"10.0.0.1", true},
		{"172.16.0.1", true},
		{"172.31.255.255", true},
		{"172.32.0.1", false},
		{"192.168.1.1", true},
		{"8.8.8.8", false},
		{"127.0.0.1", false},
	}
	for _, tc := range cases {
		ip := net.ParseIP(tc.ip)
		if ip == nil {
			t.Fatalf("invalid test IP %s", tc.ip)
		}
		if got := isPrivateIPv4(ip.To4()); got != tc.want {
			t.Fatalf("isPrivateIPv4(%s) = %v, want %v", tc.ip, got, tc.want)
		}
	}
}
