// Package lan 提供手机通过 HTTPS 访问桌面内容的独立服务。
// 它复用 content/study 的现有 service，只暴露白名单 API；TLS 证书由用户侧
// acme.sh 申请并自动续期，本包只读取 PEM 文件并在续期后热加载。
package lan

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"aling-go/internal/config"
	"aling-go/internal/content"
	"aling-go/internal/lan/api"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	defaultPort        = 8787
	defaultCertDirName = "certs"
	defaultCertName    = "fullchain.pem"
	defaultKeyName     = "privkey.pem"
)

// Deps 是内网服务复用的现有业务 service，转交给 api 子包。
type Deps = api.Deps

// Service 管理内网服务的生命周期与配置。
// 它不是桌面 UI 的数据源，只把已注册 service 的能力以白名单方式暴露给手机；
// 具体接口与认证由 api 子包实现，本包负责监听、TLS、静态资源与设置页调用。
type Service struct {
	logger  *slog.Logger
	dataDir string
	store   *config.Store
	assets  fs.FS
	apiSvc  *api.Server
	media   *content.MediaService

	mu       sync.RWMutex
	server   *http.Server
	listener net.Listener
	addr     string

	certLoader *certLoader
}

// Result 是设置页调用的通用返回结果。
type Result struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// LANStatus 是设置页展示的当前状态。
type LANStatus struct {
	Enabled       bool   `json:"enabled"`
	UseHTTPS      bool   `json:"useHttps"`
	Port          int    `json:"port"`
	PublicURL     string `json:"publicUrl"`
	LocalAddress  string `json:"localAddress"`
	CertFile      string `json:"certFile"`
	KeyFile       string `json:"keyFile"`
	CertExists    bool   `json:"certExists"`
	CertExpiry    string `json:"certExpiry,omitempty"`
	AccessCodeSet bool   `json:"accessCodeSet"`
	Running       bool   `json:"running"`
}

func NewService(logger *slog.Logger, dataDir string, store *config.Store, assets fs.FS, deps Deps) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	secrets := store.Secrets()
	s := &Service{
		logger:  logger,
		dataDir: dataDir,
		store:   store,
		assets:  assets,
		media:   deps.Media,
		apiSvc: api.New(deps, func() bool {
			return store.Settings().LANUseHTTPS
		}),
	}
	// SetCredentials 内部完成签名密钥解码并清空失败计数；访问码留空为免认证，
	// 访问码非空但密钥缺失/损坏时才 fail-closed 清空，这里提示用户重新生成。
	s.apiSvc.SetCredentials(secrets.LANAccessCode, secrets.LANSigningKey)
	if secrets.LANAccessCode != "" && s.apiSvc.CurrentCode() == "" {
		logger.Warn("LAN 访问码已失效：签名密钥缺失或损坏，请在设置页重新生成访问码")
	}
	s.certLoader = newCertLoader(s.certPaths())
	return s
}

func (s *Service) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	if s.store.Settings().LANEnabled {
		if err := s.start(); err != nil {
			// 证书缺失/端口占用不应阻止桌面应用启动
			s.logger.Warn("lan service not started", "error", err)
		}
	}
	return nil
}

func (s *Service) ServiceShutdown() error {
	s.stop()
	return nil
}

func (s *Service) certPaths() (string, string) {
	st := s.store.Settings()
	certFile, keyFile := st.LANCertFile, st.LANKeyFile
	if certFile == "" {
		certFile = filepath.Join(s.dataDir, defaultCertDirName, defaultCertName)
	}
	if keyFile == "" {
		keyFile = filepath.Join(s.dataDir, defaultCertDirName, defaultKeyName)
	}
	return certFile, keyFile
}

// start 按当前协议启动服务：默认 HTTPS，需要有效证书；用户显式选择
// 不安全模式时才以明文 HTTP 监听。
func (s *Service) start() error {
	st := s.store.Settings()
	port := st.LANPort
	if port <= 0 || port > 65535 {
		port = defaultPort
	}

	ip, err := firstLANIPv4()
	if err != nil {
		return fmt.Errorf("获取局域网地址: %w", err)
	}
	addr := net.JoinHostPort(ip, strconv.Itoa(port))
	// 监听所有网卡（含回环地址），本机进程（如 cloudflared）才能通过 localhost 转发。
	// addr 仍记录局域网地址，供设置页展示手机可访问的地址。
	listenAddr := net.JoinHostPort("0.0.0.0", strconv.Itoa(port))
	listener, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return fmt.Errorf("监听 %s: %w", listenAddr, err)
	}

	server := &http.Server{
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	if st.LANUseHTTPS {
		certFile, keyFile := s.certPaths()
		if _, err := os.Stat(certFile); err != nil {
			_ = listener.Close()
			return fmt.Errorf("证书文件不存在: %s", certFile)
		}
		if _, err := os.Stat(keyFile); err != nil {
			_ = listener.Close()
			return fmt.Errorf("私钥文件不存在: %s", keyFile)
		}
		loader := newCertLoader(certFile, keyFile)
		if _, err := loader.certificate(nil); err != nil {
			_ = listener.Close()
			return fmt.Errorf("加载证书: %w", err)
		}
		tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: loader.GetCertificate}
		server.TLSConfig = tlsCfg

		s.mu.Lock()
		s.server = server
		s.listener = listener
		s.addr = addr
		s.certLoader = loader
		s.mu.Unlock()

		go func() {
			if err := server.Serve(tls.NewListener(listener, tlsCfg)); err != nil && !errors.Is(err, http.ErrServerClosed) {
				s.logger.Error("lan server stopped", "error", err)
			}
		}()
	} else {
		s.mu.Lock()
		s.server = server
		s.listener = listener
		s.addr = addr
		s.certLoader = nil
		s.mu.Unlock()

		go func() {
			if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				s.logger.Error("lan server stopped", "error", err)
			}
		}()
		s.logger.Warn("lan service running without HTTPS: access code and media are unencrypted", "addr", addr)
	}
	s.logger.Info("lan service started", "addr", addr, "https", st.LANUseHTTPS)
	return nil
}

func (s *Service) stop() {
	s.mu.Lock()
	server := s.server
	listener := s.listener
	s.server = nil
	s.listener = nil
	s.addr = ""
	s.mu.Unlock()
	if server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
	}
	if listener != nil {
		_ = listener.Close()
	}
}

// handler 组装 api 子包路由、媒体流与前端静态资源，网页阅读页可跳转原网页。
func (s *Service) handler() http.Handler {
	mux := http.NewServeMux()
	s.apiSvc.Register(mux)

	// 媒体路由复用现有 MediaService，不改其内部鉴权逻辑。
	// /bili-stream 与 /podcast-stream 供订阅节目播放：前者由 /api/bili-stream 取流后给出的流 ID 访问，
	// 后者直接按数据库节目 ID 代理上游音频/视频。
	media := s.media.Handler()
	for _, prefix := range []string{"/media/", "/thumb", "/podcast-stream", "/yt-embed", "/bili-stream"} {
		mux.Handle(prefix, s.apiSvc.AuthMiddleware(media))
	}

	mux.Handle("/", s.staticHandler())
	return mux
}

// staticHandler 决定 PWA 静态资源来源：开发模式交给 Vite，其余情况读内嵌 dist。
func (s *Service) staticHandler() http.Handler {
	proxy, err := newDevProxy()
	if err != nil {
		s.logger.Error("lan dev proxy disabled", "error", err)
	}
	if proxy != nil {
		s.logger.Info("lan service serving frontend from dev server, changes apply without rebuild")
		return proxy
	}
	return http.HandlerFunc(s.serveAsset)
}

// serveAsset 从 embed 的 dist 提供 PWA 页面，不暴露桌面 SPA 的 index.html。
func (s *Service) serveAsset(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" || name == "mobile.html" {
		name = "mobile.html"
	}
	if name == "index.html" {
		http.NotFound(w, r)
		return
	}

	f, err := s.assets.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer func() { _ = f.Close() }()
	stat, err := f.Stat()
	if err != nil || stat.IsDir() {
		http.NotFound(w, r)
		return
	}

	switch {
	case strings.HasSuffix(name, ".webmanifest"):
		w.Header().Set("Content-Type", "application/manifest+json")
	case name == "sw.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case strings.HasSuffix(name, ".js"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case strings.HasSuffix(name, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(name, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	case strings.HasSuffix(name, ".png"):
		w.Header().Set("Content-Type", "image/png")
	}
	w.Header().Set("Cache-Control", "no-cache")
	if seeker, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, name, stat.ModTime(), seeker)
		return
	}
	data, err := io.ReadAll(f)
	if err != nil {
		http.Error(w, "read failed", http.StatusInternalServerError)
		return
	}
	_, _ = w.Write(data)
}

// --- 设置页 API ---

func (s *Service) Status() LANStatus {
	st := s.store.Settings()
	certFile, keyFile := s.certPaths()
	status := LANStatus{
		Enabled:       st.LANEnabled,
		UseHTTPS:      st.LANUseHTTPS,
		Port:          st.LANPort,
		PublicURL:     st.LANPublicURL,
		CertFile:      certFile,
		KeyFile:       keyFile,
		AccessCodeSet: s.currentCode() != "",
	}
	if status.Port <= 0 {
		status.Port = defaultPort
	}
	scheme := "http://"
	if status.UseHTTPS {
		scheme = "https://"
	}
	if ip, err := firstLANIPv4(); err == nil {
		status.LocalAddress = scheme + net.JoinHostPort(ip, strconv.Itoa(status.Port))
	}
	if info, err := os.Stat(certFile); err == nil {
		status.CertExists = true
		status.CertExpiry = info.ModTime().Format(time.RFC3339)
	}
	s.mu.RLock()
	status.Running = s.server != nil
	if s.addr != "" {
		status.LocalAddress = scheme + s.addr
	}
	s.mu.RUnlock()
	return status
}

func (s *Service) SetEnabled(enabled bool) Result {
	// 访问码可留空表示免认证，允许直接开启。
	// 只有「曾设置过访问码但签名密钥损坏」的 fail-closed 状态才阻止，避免
	// 用户以为服务正常开启、手机端却始终 401。
	secrets := s.store.Secrets()
	if enabled && secrets.LANAccessCode != "" && s.apiSvc.CurrentCode() == "" {
		return Result{Error: "访问码已失效，请在设置页重新生成"}
	}
	if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANEnabled = enabled }); err != nil {
		return Result{Error: err.Error()}
	}
	if enabled {
		s.mu.RLock()
		running := s.server != nil
		s.mu.RUnlock()
		if !running {
			if err := s.start(); err != nil {
				return Result{Error: err.Error()}
			}
		}
	} else {
		s.stop()
	}
	return Result{OK: true}
}

func (s *Service) SetPort(port int) Result {
	if port <= 0 || port > 65535 {
		return Result{Error: "端口必须在 1-65535 之间"}
	}
	s.mu.RLock()
	running := s.server != nil
	s.mu.RUnlock()
	if running {
		return Result{Error: "请先关闭服务再修改端口"}
	}
	if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANPort = port }); err != nil {
		return Result{Error: err.Error()}
	}
	return Result{OK: true}
}

func (s *Service) SetPublicURL(url string) Result {
	url = strings.TrimSpace(url)
	if url != "" && !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return Result{Error: "访问地址必须以 http:// 或 https:// 开头"}
	}
	if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANPublicURL = url }); err != nil {
		return Result{Error: err.Error()}
	}
	return Result{OK: true}
}

// SetUseHTTPS 切换访问协议。默认使用 HTTPS；切到 HTTP 属于显式的
// 「不安全模式」，访问码与媒体会明文传输且浏览器不注册 Service Worker，
// PWA 安装不可用。运行中的切换需先关闭服务，避免 Cookie 的 Secure
// 属性与当前协议不一致导致登录失效。
func (s *Service) SetUseHTTPS(use bool) Result {
	s.mu.RLock()
	running := s.server != nil
	s.mu.RUnlock()
	if running {
		return Result{Error: "请先关闭服务再切换协议"}
	}
	if use {
		certFile, keyFile := s.certPaths()
		if _, err := os.Stat(certFile); err != nil {
			return Result{Error: "HTTPS 需要证书，请先放置 fullchain.pem"}
		}
		if _, err := os.Stat(keyFile); err != nil {
			return Result{Error: "HTTPS 需要私钥，请先放置 privkey.pem"}
		}
	}
	if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANUseHTTPS = use }); err != nil {
		return Result{Error: err.Error()}
	}
	return Result{OK: true}
}

func (s *Service) SetCertPaths(certFile, keyFile string) Result {
	certFile = strings.TrimSpace(certFile)
	keyFile = strings.TrimSpace(keyFile)
	if err := s.store.UpdateSettings(func(st *config.Settings) {
		st.LANCertFile = certFile
		st.LANKeyFile = keyFile
	}); err != nil {
		return Result{Error: err.Error()}
	}
	return Result{OK: true}
}

// RegenerateCode 生成新的 12 位访问码并轮换签名密钥，使所有旧 Cookie 失效。
func (s *Service) RegenerateCode() Result {
	code, err := api.RandomCode(12)
	if err != nil {
		return Result{Error: err.Error()}
	}
	return s.applyCode(code)
}

// SetAccessCode 手动设置访问码。与 RegenerateCode 一样轮换签名密钥，
// 使所有旧设备立即失效。访问码只用于手机登录，非空时限制为 4-32 位字母数字，
// 避免空格/特殊字符在 JSON 与输入框里造成歧义。
// 留空表示关闭访问码校验：同一 WiFi 下的任何设备都可访问，仅适合可信网络。
func (s *Service) SetAccessCode(code string) Result {
	code = strings.TrimSpace(code)
	if code != "" {
		if len(code) < 4 || len(code) > 32 {
			return Result{Error: "访问码长度需为 4-32 位，留空则不校验访问码"}
		}
		for _, r := range code {
			if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') {
				return Result{Error: "访问码只能包含字母和数字"}
			}
		}
	}
	return s.applyCode(code)
}

// applyCode 写入访问码并轮换签名密钥，调用方需先校验 code。
func (s *Service) applyCode(code string) Result {
	key, err := api.RandomKey()
	if err != nil {
		return Result{Error: err.Error()}
	}
	if err := s.store.UpdateSecrets(func(se *config.Secrets) {
		se.LANAccessCode = code
		se.LANSigningKey = key
	}); err != nil {
		return Result{Error: err.Error()}
	}
	// 同步新凭据到 api 子包，轮换密钥后旧 Cookie 立即失效。
	s.apiSvc.SetCredentials(code, key)
	return Result{OK: true}
}

// GetAccessCode 返回当前访问码，仅供桌面端设置页显示，不经过 HTTP 暴露。
func (s *Service) GetAccessCode() string {
	return s.apiSvc.CurrentCode()
}

func (s *Service) currentCode() string {
	return s.apiSvc.CurrentCode()
}

func firstLANIPv4() (string, error) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "", err
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() {
				continue
			}
			if v4 := ip.To4(); v4 != nil && isPrivateIPv4(v4) {
				return v4.String(), nil
			}
		}
	}
	return "", errors.New("未找到局域网 IPv4 地址")
}

func isPrivateIPv4(ip net.IP) bool {
	return ip[0] == 10 || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) ||
		(ip[0] == 192 && ip[1] == 168)
}

// certLoader 在每次握手时检查证书文件 mtime，续期覆盖后自动生效，无需重启。
type certLoader struct {
	mu       sync.Mutex
	certFile string
	keyFile  string
	modTime  time.Time
	pair     *tls.Certificate
}

func newCertLoader(certFile, keyFile string) *certLoader {
	return &certLoader{certFile: certFile, keyFile: keyFile}
}

func (l *certLoader) certificate(_ *tls.ClientHelloInfo) (*tls.Certificate, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	certStat, err := os.Stat(l.certFile)
	if err != nil {
		return nil, err
	}
	keyStat, err := os.Stat(l.keyFile)
	if err != nil {
		return nil, err
	}
	mod := certStat.ModTime()
	if keyStat.ModTime().After(mod) {
		mod = keyStat.ModTime()
	}
	if l.pair != nil && mod.Equal(l.modTime) {
		return l.pair, nil
	}
	pair, err := tls.LoadX509KeyPair(l.certFile, l.keyFile)
	if err != nil {
		return nil, err
	}
	if err := checkCertValidity(&pair, time.Now()); err != nil {
		return nil, err
	}
	l.pair = &pair
	l.modTime = mod
	return l.pair, nil
}

func (l *certLoader) GetCertificate(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
	return l.certificate(hello)
}

// checkCertValidity 拒绝尚未生效或已过期的证书。acme.sh 续期失败时，
// 宁可让服务不启动，也不要让手机拿到浏览器会报安全警告的过期证书。
func checkCertValidity(pair *tls.Certificate, now time.Time) error {
	if len(pair.Certificate) == 0 {
		return errors.New("证书链为空")
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return fmt.Errorf("解析证书: %w", err)
	}
	if now.Before(leaf.NotBefore) {
		return fmt.Errorf("证书尚未生效: %s", leaf.NotBefore.Format(time.RFC3339))
	}
	if now.After(leaf.NotAfter) {
		return fmt.Errorf("证书已过期: %s", leaf.NotAfter.Format(time.RFC3339))
	}
	return nil
}
