// Package lan 提供手机通过内网 HTTP 访问桌面内容的独立服务。
// 它复用 content/study 的现有 service，只暴露白名单 API。
package lan

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"aling-go/internal/config"
	"aling-go/internal/content"
	"aling-go/internal/lan/api"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const defaultPort = 8787

// Deps 是内网服务复用的现有业务 service，转交给 api 子包。
type Deps = api.Deps

// Service 管理内网服务的生命周期与配置。
// 它不是桌面 UI 的数据源，只把已注册 service 的能力以白名单方式暴露给手机；
// 具体接口与认证由 api 子包实现，本包负责监听、静态资源与设置页调用。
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
}

// Result 是设置页调用的通用返回结果。
type Result struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// LANStatus 是设置页展示的当前状态。
type LANStatus struct {
	Enabled       bool   `json:"enabled"`
	Port          int    `json:"port"`
	LocalAddress  string `json:"localAddress"`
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
		apiSvc:  api.New(deps),
	}
	// SetCredentials 内部完成签名密钥解码并清空失败计数；访问码留空为免认证，
	// 访问码非空但密钥缺失/损坏时才 fail-closed 清空，这里提示用户重新生成。
	s.apiSvc.SetCredentials(secrets.LANAccessCode, secrets.LANSigningKey)
	if secrets.LANAccessCode != "" && s.apiSvc.CurrentCode() == "" {
		logger.Warn("LAN 访问码已失效：签名密钥缺失或损坏，请在设置页重新生成访问码")
	}
	return s
}

func (s *Service) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	if s.store.Settings().LANEnabled {
		if err := s.start(); err != nil {
			// 端口占用等不应阻止桌面应用启动
			s.logger.Warn("lan service not started", "error", err)
		}
	}
	return nil
}

func (s *Service) ServiceShutdown() error {
	s.stop()
	return nil
}

// start 以明文 HTTP 启动内网服务。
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

	s.mu.Lock()
	s.server = server
	s.listener = listener
	s.addr = addr
	s.mu.Unlock()

	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			s.logger.Error("lan server stopped", "error", err)
		}
	}()
	s.logger.Warn("lan service running over HTTP: access code and media are unencrypted", "addr", addr)
	s.logger.Info("lan service started", "addr", addr)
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
	status := LANStatus{
		Enabled:       st.LANEnabled,
		Port:          st.LANPort,
		AccessCodeSet: s.currentCode() != "",
	}
	if status.Port <= 0 {
		status.Port = defaultPort
	}
	if ip, err := firstLANIPv4(); err == nil {
		status.LocalAddress = "http://" + net.JoinHostPort(ip, strconv.Itoa(status.Port))
	}
	s.mu.RLock()
	status.Running = s.server != nil
	if s.addr != "" {
		status.LocalAddress = "http://" + s.addr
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
	oldPort := s.store.Settings().LANPort
	s.mu.RLock()
	running := s.server != nil
	s.mu.RUnlock()

	if !running {
		if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANPort = port }); err != nil {
			return Result{Error: err.Error()}
		}
		return Result{OK: true}
	}

	// 运行中：停掉旧服务，用新端口重启。新端口若被占用则回滚到旧端口并恢复服务，
	// 避免"配置已改但服务停在旧端口"导致二维码指向错地址。
	s.stop()
	if err := s.store.UpdateSettings(func(st *config.Settings) { st.LANPort = port }); err != nil {
		_ = s.start()
		return Result{Error: err.Error()}
	}
	if err := s.start(); err != nil {
		if rbErr := s.store.UpdateSettings(func(st *config.Settings) { st.LANPort = oldPort }); rbErr != nil {
			s.logger.Error("端口切换失败后回滚配置失败", "error", rbErr)
		}
		if rbErr := s.start(); rbErr != nil {
			s.logger.Error("端口切换失败后恢复旧服务失败", "error", rbErr)
		}
		return Result{Error: fmt.Sprintf("端口 %d 启动失败，已恢复到原端口：%v", port, err)}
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
