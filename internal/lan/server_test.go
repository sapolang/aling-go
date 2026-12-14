package lan

import (
	"io"
	"log/slog"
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

func TestHTTPModeEndToEnd(t *testing.T) {
	if _, err := firstLANIPv4(); err != nil {
		t.Skipf("无可用内网 IPv4，跳过端到端测试: %v", err)
	}
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := config.New(dir, logger)
	if err := store.UpdateSecrets(func(se *config.Secrets) {
		se.LANAccessCode = "ABC23456"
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

// 运行中改端口应自动重启到新端口；新端口被占用时回滚到旧端口并保持服务可用。
func TestSetPortRestartsRunningService(t *testing.T) {
	if _, err := firstLANIPv4(); err != nil {
		t.Skipf("无可用内网 IPv4，跳过: %v", err)
	}
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := config.New(dir, logger)

	freePort := func() int {
		t.Helper()
		probe, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := probe.Addr().(*net.TCPAddr).Port
		_ = probe.Close()
		return port
	}
	port1 := freePort()
	port2 := freePort()
	if err := store.UpdateSettings(func(st *config.Settings) { st.LANPort = port1 }); err != nil {
		t.Fatal(err)
	}
	s := NewService(logger, dir, store, nil, Deps{})
	if r := s.SetEnabled(true); !r.OK {
		t.Fatalf("开启服务失败: %s", r.Error)
	}
	defer s.stop()

	// 运行中改到空闲端口：应自动重启，地址切到新端口
	if r := s.SetPort(port2); !r.OK {
		t.Fatalf("运行中修改端口失败: %s", r.Error)
	}
	st := s.Status()
	if !st.Running || st.Port != port2 || st.LocalAddress != "http://"+s.addr {
		t.Fatalf("改端口后状态不对: %+v", st)
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port2)), time.Second)
	if err != nil {
		t.Fatalf("新端口未监听: %v", err)
	}
	_ = conn.Close()

	// 新端口被占用：应回滚到 port2 且服务仍在 port2 上可用
	blocker, err := net.Listen("tcp", net.JoinHostPort("0.0.0.0", strconv.Itoa(port1)))
	if err != nil {
		t.Fatal(err)
	}
	defer blocker.Close()
	if r := s.SetPort(port1); r.OK {
		t.Fatalf("端口被占用时应失败，实际: %+v", r)
	}
	st = s.Status()
	if !st.Running || st.Port != port2 {
		t.Fatalf("失败后未回滚到原端口: %+v", st)
	}
	conn, err = net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port2)), time.Second)
	if err != nil {
		t.Fatalf("回滚后旧端口未监听: %v", err)
	}
	_ = conn.Close()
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
