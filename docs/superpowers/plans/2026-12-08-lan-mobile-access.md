# 手机访问 PWA Implementation Plan（A 记录直连 + Cloudflare DNS-01 版）

**Goal:** 用户自购域名（托管在 Cloudflare）的子域名 A 记录指向桌面机内网 IP，桌面服务自己起 HTTPS（Let's Encrypt DNS-01 证书，acme.sh 自动续期）。手机与桌面同一 WiFi 时访问 `https://aling.<域名>:<端口>` 并安装为 PWA，像 App 一样全屏播放媒体库音视频（带字幕）、查看并复习生词。数据仍存桌面本机，不引入云端存储、不经过第三方中转。

**Architecture:** 桌面应用把现有 `MediaService` 的本地 HTTP 服务升级为可配置监听的 HTTPS 服务，挂载白名单 JSON API（复用现有 Go service，不新增业务逻辑）；证书由用户侧 acme.sh + Cloudflare DNS-01 申请并自动续期，应用只从固定目录读 PEM（不申请、不续期、不管理 DNS）。PWA 走真实 HTTPS 域名，Service Worker / 安装横幅 / 离线外壳全部可用。

**Tech Stack:** Go 标准库 `net/http` + `crypto/tls`、现有 Wails service、React 18 + Vite 多入口、PWA manifest + 手写 Service Worker、qrcode.react（已在依赖中）。不新增 Go 依赖，不引入 workbox。

## 方案选型（已定：A 记录直连）

| 方案 | TLS 终止方 | 公网可达 | 媒体流 | 外部依赖 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **A 记录 → 内网 IP**（本方案） | 桌面服务自己（LE 证书） | 否 | 直连，Range 最稳 | Cloudflare DNS + acme.sh | ✅ 采用 |
| 公网 IP + 端口转发 | 桌面服务自己 | 是 | 直连 | 公网 IP + 路由器 | 否，无公网 IP |
| 内网穿透隧道 | 云端平台 | 是 | 第三方中转 | 隧道客户端 | 否，用户改选直连 |

## 现状约束（读代码得到，方案必须遵守）

1. 所有业务能力都是 Wails IPC binding，统一从 `frontend/src/api/bridge.ts` 的 `initBridge()` 注入 `window.api`（`types/api.d.ts`，442 行）。手机浏览器没有 Wails runtime，这套 binding 不可用。
2. `internal/content/media_service.go` 已在 `127.0.0.1:随机端口` 起了 HTTP 服务，只有 5 个路由：`/media/`、`/thumb`、`/podcast-stream`、`/yt-embed`、`/bili-stream`。`authorizeMediaPath` 有严格路径白名单（媒体库登记文件 + `transcoded`/`podcasts` 自管目录 + 符号链接解析），**不能放松**。
3. 媒体 URL 在前端硬编码为 `http://127.0.0.1:${mediaPort}/...`，共 5 处：`Player.tsx`、`Favorites.tsx`、`Home.tsx`（缩略图）、`hooks/useYouTubeEngine.ts`、`types/api.d.ts:294`。PWA 端必须改。
4. 桌面 SPA 强依赖 Wails runtime：`App.tsx` 调 `Window.Size()/SetSize()/GetScreen()`，`bridge.ts` 订阅 `Events`，还有 `OpenFile/SaveFile` 等。整体搬到浏览器改造面过大。
5. 前端 `dist` 与 `bindings` 均被 gitignore，产物靠 `//go:embed frontend/dist` 嵌入（`main.go`）。干净 checkout 下 Go 检查需要占位目录。
6. `config.Store` 分 `settings.json`（0644）与 `secrets.json`（0600），原子写入。访问码、签名密钥属于敏感值，应放 `Secrets`。证书私钥不是应用配置，放独立目录并设 0600。
7. 窗口关闭只是隐藏到托盘（`bootstrap.go` 的 `WindowClosing` hook），应用常驻，HTTPS 服务生命周期跟应用走。
8. **证书是用户侧外部流程**：acme.sh 在桌面机上运行，用 Cloudflare API Token 完成 DNS-01 验证，续期后覆盖同一路径的 PEM。应用不执行 acme.sh、不持有 API Token、不修改 DNS。
9. **Cloudflare 必须灰云**：A 记录要设为 "DNS only"（灰云），不能开代理（橙云）；CF 代理不会回源到私有 IP，开了手机就连不上。
10. **端口与证书**：证书绑定域名而非端口，手机访问 `https://aling.<域名>:8787`。非 443 端口浏览器地址栏会带端口，但 PWA 安装与 SW 不受影响。

## 关键决策（已按推荐值定，可调整）

1. **做完整 PWA，只对应用外壳和元数据做离线，不缓存媒体**：HTTPS 域名使 SW 可用。precache `mobile.html`、JS/CSS、图标、manifest；API（素材列表、字幕、生词）用 network-first + 缓存兜底；`/media/` 流不缓存（体积大且 Range 语义复杂）。离线时能看到上次缓存的素材列表、字幕、生词，媒体不可播。
2. **桌面服务自己终止 TLS，应用只读证书文件**：用 `http.ListenAndServeTLS(addr, certFile, keyFile, handler)`；证书路径由配置指定（默认 dataDir 下 `certs/fullchain.pem`、`certs/privkey.pem`）。`tls.Config.GetCertificate` 回调在每次握手时检查文件 mtime，续期覆盖后自动生效，无需重启应用。证书文件缺失/过期时服务降级为不启动并记录日志，不影响桌面应用。
3. **证书申请与续期完全在应用外**：用户侧 acme.sh + CF Token 配置一次，之后自动续期。设置页提供操作指引和证书文件状态（存在/过期时间），但不集成申请流程。
4. **只绑局域网 IP，不绑 `0.0.0.0`**：用 `net.Interfaces()` 找首个非回环 IPv4 并监听该 IP；避免把服务暴露到所有网卡。端口默认 `8787`，可配置。
5. **认证仍要做，但按内网标准**：域名虽公网可解析，但 A 记录指向内网 IP、公网无法回连，威胁模型是「同一 WiFi 下的其他设备」。访问码用 `crypto/rand` 生成 12 位字母数字，存 `secrets.json`；Cookie 仍用 HMAC 签名 + `HttpOnly`/`Secure`/`SameSite=Strict`/`Path=/`/`MaxAge=30d`（HTTPS 下 Secure 正常生效）；重新生成访问码时轮换签名密钥使旧 Cookie 失效。失败限流做基础版（同 IP 连续失败 5 次锁 15 分钟）即可。
6. **API 白名单，写操作最小化**：只暴露手机刚需的只读接口 + 2 个窄写接口（复习打卡、播放进度）。文件导入/导出、设置修改、AI Key、更新、备份等管理类能力一律不暴露。
7. **媒体 URL 用相对路径**：PWA 端一律 `location.origin + '/media/...'`，不出现 `127.0.0.1`；桌面端保留原逻辑，用 `mediaURL(path)` 工具统一生成，消除 5 处硬编码。
8. **独立子域名**：用 `aling.<域名>`；`manifest.start_url`/`scope` 用 `.`，SW 注册在根路径。若用子路径需另行调整。

## 非目标

- 不做外网访问（A 记录指向内网 IP，公网无法回连）；不做隧道、不做端口转发、不做账号体系。
- 不把桌面全部功能搬到手机；不暴露任何管理/敏感配置接口。
- 不改变桌面播放器、字幕、AI、订阅等现有行为。
- 不修改 `words`/`library` 等数据库 schema，不写迁移。
- 不新增 Go 依赖；不引入新的前端组件库或 PWA 工具库。
- 不集成证书申请/续期/DNS 修改；不存储 Cloudflare API Token；不打包 acme.sh。
- 不缓存媒体文件到 Service Worker；不做离线写操作的同步队列。

## Global Constraints

- 沿用 `authorizeMediaPath` 路径白名单与符号链接校验，手机请求同等待遇，不放宽、不新增绕过路径。
- 新增 service 遵循 `application.Service` 生命周期（`ServiceStartup`/`ServiceShutdown`），在 `bootstrap.registerServices` 组装依赖并注册；服务关闭时必须 `Close()` listener/server，不留下端口占用。
- JSON API 用标准库 `encoding/json`，参数化查询沿用现有 sqlc 查询；不拼接 SQL。
- 所有新增 handler 设置超时/取消，媒体流用 `http.ServeContent` 支持 Range，不手写 Range 解析；保留 `Accept-Ranges`/`Content-Range`/`ETag` 响应头。
- 证书私钥文件权限 0600，目录 0700；不写入日志、不进 git、不进备份导出。
- 认证失败返回 401（限流触发返回 429），不泄漏资源是否存在；不设 `Access-Control-Allow-Origin: *`。
- 用户可见文案中文，沿用现有主题变量与样式类；PWA 图标复用 `build/appicon.png` 缩放，不另做设计。
- 新增业务逻辑配测试；媒体路径鉴权、HTTPS 启动/证书热加载、认证限流、URL 生成、PWA 静态资源与 SW 响应是必测点。

## Review Focus

- HTTPS 证书有效、浏览器无安全警告；证书续期覆盖文件后，不重启应用新连接也用新证书。
- 证书缺失/过期时服务不启动但桌面应用正常，日志有明确提示；设置页能看到证书状态。
- Cloudflare A 记录为灰云（DNS only）；公网访问该域名不回连到内网服务。
- 未带/带错 Cookie 访问 `/api/` 与 `/media/` 均 401；连续失败触发 429 且响应不区分失败原因。
- 重新生成访问码后，旧设备所有请求立即 401；Cookie 带 `Secure`/`HttpOnly`/`SameSite=Strict`。
- 媒体 URL 不含 `127.0.0.1`；手机直连播放能拖动进度（Range 正常），中文/特殊字符路径可播。
- 隧道/外网断开不适用；但 WiFi 断开时 PWA 仍可从 SW 缓存打开外壳，并展示「当前离线，仅可查看已缓存内容」，不白屏。
- PWA：`/` 返回 `mobile.html` 而非桌面 SPA；manifest MIME 正确、图标可加载；Chrome 出现安装横幅、iOS「添加到主屏幕」全屏启动；从主屏幕打开后登录态仍在。
- 桌面端行为零回归：`go test ./...`、前端 `npm run build`/`lint`/`format:check` 全过。

---

### Task 1: HTTPS 服务骨架与配置

**Files:**
- Create: `internal/lan/server.go`、`internal/lan/server_test.go`
- Modify: `internal/config/config.go`、`internal/config/config_test.go`
- Modify: `internal/bootstrap/bootstrap.go`
- Modify: `internal/content/media_service.go`（暴露 handler，见下）

**Interfaces:**
- Consumes: `MediaService` 的 `mediaMux()`、`config.Store`、embed 的 `frontend/dist`。
- Produces: `lan.Service`，`NewService(dataDir, store, assets, deps...)`；`ServiceStartup`/`ServiceShutdown`；`Status() LANStatus`（含证书状态）、`SetEnabled(bool)`、`SetPort(int)`、`SetCertPaths(cert, key string)`、`SetPublicURL(url string)`。

**Steps:**
1. `Settings` 增加 `LANEnabled bool`、`LANPort int`（默认 `8787`）、`LANPublicURL string`（`https://aling.<域名>:8787`，用于二维码）、`LANCertFile string`、`LANKeyFile string`（默认 dataDir 下 `certs/fullchain.pem`、`certs/privkey.pem`）；`Secrets` 增加 `LANAccessCode string`、`LANSigningKey string`。补 `config_test.go` 读写与默认值测试。
2. `MediaService` 暴露 `Handler() http.Handler` 返回 `mediaMux()`（私有改公有包装，不改路由逻辑）。把 `/media/` 等 5 个路由挂到 LAN mux；`biliStreamURL` 等内部生成的 URL 改为相对路径或基于 `r.Host`，避免桌面端 `127.0.0.1` 地址被 PWA 复用。
3. `lan.Service` 用 `net.Interfaces()` 找首个非回环 IPv4 并监听 `ip:port`；`ServiceStartup` 按 `LANEnabled` 决定是否启动 HTTPS 服务，`ServiceShutdown` 关闭 server/listener。端口占用或证书文件缺失时记录日志并降级为不启动，不影响桌面应用。
4. TLS：`tls.Config.GetCertificate` 回调缓存证书 + mtime 检查，文件变化时重新加载；`http.Server{Handler: mux, TLSConfig: tlsCfg}` 配 `ListenAndServeTLS(cert, key)`。私钥/证书路径来自配置，不硬编码。测试用 `httptest.NewTLSServer` 或临时自签证书覆盖启动与热加载。
5. 静态资源：embed FS 用 `fs.Sub` 取 `frontend/dist`；`/` 与 `/mobile.html` 返回 `mobile.html`，其余走 `http.FileServer`；`.webmanifest` 设 `Content-Type: application/manifest+json`，SW 脚本设 `application/javascript`，图标按扩展名设 MIME。不要 serve `index.html`。
6. `bootstrap.registerServices` 注入依赖并注册；`ServiceShutdown` 后确认端口释放（测试用 `net.Listen` 复核）。
7. 测试：监听/关闭、端口占用降级、证书缺失降级、证书热加载、局域网 IP 枚举（mock interface 列表）、配置默认值、`/` 返回 PWA 页面、manifest/SW MIME 正确。跑 `go test ./internal/lan/ ./internal/config/`。

### Task 2: 访问码认证与设置页入口

**Files:**
- Create: `internal/lan/auth.go`、`internal/lan/auth_test.go`
- Modify: `frontend/src/pages/settings/General.tsx`（或新增 `LAN.tsx` 挂到 `Settings.tsx` 路由）
- Modify: `frontend/src/api/bridge.ts`、`frontend/src/types/api.d.ts`、`frontend/src/App.tsx`（路由）

**Interfaces:**
- Produces: `POST /api/auth`、`lanAuthMiddleware(next http.Handler) http.Handler`；`lanGetStatus()`、`lanSetEnabled(bool)`、`lanSetPort(int)`、`lanSetPublicURL(string)`、`lanSetCertPaths(cert, key string)`、`lanRegenerateCode()` bindings。

**Steps:**
1. `crypto/rand` 生成 12 位访问码（字符集避开易混字符）；token = HMAC-SHA256(`LANSigningKey`, 访问码 hash + 签发时间)，Cookie 值 Base64URL 编码。校验时验签 + 检查有效期（30 天），重新生成时轮换 `LANSigningKey` 使旧 Cookie 全失效。
2. `POST /api/auth` 不经过认证中间件；同一 IP 失败 5 次锁 15 分钟，内存 `map[string]*failState` + mutex 保护，定时清理过期条目。429/401 响应体统一，不提示具体原因。
3. 认证中间件包住其余所有 `/api/` 与媒体路由；Cookie 设 `HttpOnly`/`Secure`/`SameSite=Strict`/`Path=/`/`MaxAge`。HTTPS 域名下 Secure Cookie 正常生效。
4. 设置页新增「手机访问」区块：开关、端口、域名/访问地址输入框、二维码（qrcode.react，指向 `LANPublicURL`）、显示/重新生成访问码、证书状态（文件路径、到期时间或缺失提示）。附 acme.sh + Cloudflare DNS-01 配置指引（链接到 acme.sh 文档，不展开长篇步骤），并强调 A 记录必须灰云。
5. `make bindings`，确认 `frontend/bindings/...` 出现新 service 方法，前端调用方类型对齐。
6. 测试：无 Cookie 401、错误 Cookie 401、正确 Cookie 放行、重新生成后旧 Cookie 失效、5 次失败 429、解锁后恢复、401/429 响应不区分原因、Cookie 属性正确。

### Task 3: 白名单 JSON API

**Files:**
- Create: `internal/lan/api.go`、`internal/lan/api_test.go`
- Modify: `internal/lan/server.go`（挂载路由）

**Interfaces:**
- Consumes: `LibraryService.LibraryList()`、`HistoryService.List()`、`WordService.DbWordsList()/DbWordsGetReview()/LogReview()`、`FavoriteService.FavoriteList()`、`CacheService` 字幕读取。
- Produces: `GET /api/library`、`GET /api/subtitles?path=`、`GET /api/words`、`GET /api/review`、`GET /api/history`、`GET /api/favorites`、`POST /api/review/{id}`、`POST /api/history/{key}`。

**Steps:**
1. 除 `/api/auth` 外全部经认证中间件。每个路由单独 handler，复用现有 service 方法，不写新 SQL；字段直接 JSON 序列化现有 model。
2. 字幕/媒体路径参数走 `authorizeMediaPath` 同款校验，非法路径 403；`path` 特殊字符用 `url.QueryUnescape` 后再校验。
3. 写接口用窄入参结构体校验（id 正、quality 范围、position 非负），不暴露整对象写入。
4. 测试：各路由正常返回、路径穿越 403、非法入参 400、认证中间件包裹生效、中文路径正确。
5. 跑 `go test ./internal/lan/`、`go vet ./...`。

### Task 4: 手机端完整 PWA

**Files:**
- Modify: `frontend/vite.config.ts`（多入口 `mobile.html`）
- Create: `mobile.html`、`frontend/public/manifest.webmanifest`、`frontend/public/icons/icon-192.png`、`frontend/public/icons/icon-512.png`、`frontend/public/sw.js`、`frontend/src/mobile/main.tsx`、`frontend/src/mobile/App.tsx`、`frontend/src/mobile/api.ts`、`frontend/src/mobile/*.css`
- Modify: `Makefile` / `Taskfile.yml`（构建与 embed 产物包含 PWA 页面与 manifest/icons/sw）

**Interfaces:**
- Consumes: Task 3 的 JSON API、`/media/` 流；访问码来自首次输入，凭证由 HttpOnly + Secure Cookie 携带。
- Produces: 可安装、可离线打开外壳的 PWA，含访问码输入、素材列表（音频/视频）、播放器（字幕随播）、生词/复习四个视图。

**Steps:**
1. `mobile.html` 作为第二入口，与桌面 `index.html` 共用 Vite 依赖与 Tailwind；独立组件树，不 import `App.tsx`、不调 `initBridge()`。
2. `manifest.webmanifest`：`name`/`short_name` 用「语练」、`start_url: "."`、`scope: "."`、`display: "standalone"`、`orientation: "any"`、`theme_color`/`background_color` 沿用现有主题变量对应色值；`icons` 提供 192/512 PNG（含 `purpose: "any maskable"`），由 `build/appicon.png` 缩放生成。`mobile.html` 引用 manifest、`apple-touch-icon`、`apple-mobile-web-app-capable`、`theme-color`。
3. `api.ts` 封装 `fetch(base + path)`，`credentials: 'include'` 携带 Cookie；401 跳回访问码输入，其他错误统一提示。媒体 URL 由 `location.origin + '/media/'` 相对生成，无 `127.0.0.1`。
4. 素材页调 `/api/library`；播放器用 `<audio>/<video>` + 原生 Range 播放，字幕从 `/api/subtitles` 拉取并按时间轴高亮；生词页调 `/api/words`、`/api/review` 并 POST 打卡，进度 POST `/api/history`。
5. `sw.js` 手写，不引入 workbox：
   - install：`cache.addAll` 应用外壳（`mobile.html`、构建产物 JS/CSS、图标、manifest）。
   - activate：清理旧版本 cache。
   - fetch：导航与静态资源用 stale-while-revalidate；`/api/*` GET 用 network-first，成功时写 cache、失败时读 cache；`/api/auth` 与所有 POST **不缓存**；`/media/`、`/thumb`、`/podcast-stream` **不拦截**（直接 `fetch` 走网络，避免破坏 Range）。
   - 离线时 API 无缓存数据的视图展示明确提示，不显示空白。
6. `main.tsx` 注册 SW：仅 `navigator.serviceWorker` 存在时注册 `/sw.js`；注册失败不影响页面使用。
7. 处理加载中、空数据、错误、401、重复提交与组件卸载；窄屏布局不溢出。
8. `npm run build` 确认产出 `mobile.html` + manifest + icons + `sw.js`，embed 后手机访问 `/` 返回该页面。

### Task 5: 端到端验证与回归

**Steps:**
1. 用户侧准备：Cloudflare 加子域名 A 记录指向内网 IP（灰云）；acme.sh + CF Token 申请 `aling.<域名>` 的证书并部署到配置路径；桌面端开启服务。
2. 手机同 WiFi 走一遍：输入 `https://aling.<域名>:8787` → 无安全警告 → 输访问码 → 出现安装横幅 → 安装后全屏启动（确认无地址栏、登录态仍在）→ 看素材 → 播放带字幕并拖动进度 → 复习打卡 → 桌面端验证数据。
3. 离线验证：关 WiFi/关桌面服务，PWA 仍可打开外壳并展示缓存数据，媒体不可播且有提示。
4. 安全验证：无 Cookie/错 Cookie 401、连续失败 429、重新生成访问码后旧设备被踢、路径穿越被拒、未登录直接访问媒体 URL 被拒；公网访问域名不回连。
5. 证书验证：acme.sh 续期覆盖 PEM 后，应用不重启、新连接用新证书；证书缺失时服务降级、桌面应用正常。
6. 回归：`go test ./...`、`go vet ./...`、`make lint`、`make bindings`、前端 `npm run build`/`npm run lint`/`npm run format:check`；若 `govulncheck`/Wails CLI 受环境限制，说明原因。
7. `git diff` 检查：无生成物误提交、无证书/私钥/Token 入库、无无关格式化。

## 待确认（不影响先开工，但影响配置与 Task 4）

- 域名是否已有、是否已经托管在 Cloudflare？如已在别处，需先把 Nameserver 迁到 CF 才能用 DNS-01。
- 子域名用 `aling.<域名>` 还是别的？端口 `8787` 是否可接受（非 443 会在地址栏显示端口）？
- 是否接受「仅同 WiFi 可用」？若以后要外网访问，可再叠加隧道，两者不冲突。
- 会话有效期 30 天是否可接受？是否要做「每台设备单独授权/可吊销列表」？
