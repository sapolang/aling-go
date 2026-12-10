package lan

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
)

// devServerEnv 是 wails dev 启动后端时注入的前端开发服务器地址，与 Wails 内部
// 判定开发模式用的是同一个变量。生产构建不会设置它，所以这里不需要按 build tag 区分。
const devServerEnv = "FRONTEND_DEVSERVER_URL"

// newDevProxy 把静态资源请求转发给 Vite 开发服务器。
//
// 开发模式下前端由 Vite 提供，`frontend/dist` 不会更新，手机端若继续读内嵌产物就永远
// 只能看到上次构建的结果；转发后手机和桌面用同一份代码，改动即时可见。
// 未处于开发模式时返回 nil，调用方继续使用内嵌的 dist。
func newDevProxy() (http.Handler, error) {
	raw := os.Getenv(devServerEnv)
	if raw == "" {
		return nil, nil
	}
	target, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("解析 %s: %w", devServerEnv, err)
	}

	// 手写 ReverseProxy 而不复用 NewSingleHostReverseProxy：后者会设上已弃用的 Director，
	// 与 Rewrite 互斥。这里需要改 Host，Vite 会按 Host 头校验来源，经局域网 IP 或公网
	// 域名访问手机端时，原始 Host 会被拒绝。
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Host = target.Host
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "前端开发服务器不可用: "+err.Error(), http.StatusBadGateway)
		},
	}

	return routeDevProxy(proxy), nil
}

// routeDevProxy 抹平开发服务器与 PWA 入口的差异：Vite 在 / 上返回桌面版 index.html，
// 而手机端只应拿到 mobile.html，也不应暴露桌面入口。
func routeDevProxy(proxy http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "", "/":
			// HMR 的 WebSocket 握手也走根路径，改写路径会让 Vite 认不出升级请求。
			if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
				r.URL.Path = "/mobile.html"
			}
		case "/index.html":
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}
