# Changelog

本项目的所有重要变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- 设置持久化统一为 `internal/config`：`settings.json` 存普通设置，`secrets.json`（0600）存 API Key / Cookie，启动时自动迁移旧的 txt / json 配置
- 基础设施：golangci-lint v2 接入（gosec / revive / gocyclo / misspell）
- 基础设施：前端 ESLint + Prettier
- 基础设施：lefthook pre-commit 钩子
- 基础设施：CI 加固（govulncheck、npm audit、frontend lint、prettier check）
- 基础设施：`.editorconfig`
- 基础设施：SECURITY.md / CHANGELOG.md / Issue 模板
- 新增 `aling-go tool` 子命令，可直接调用内置 ffmpeg / yt-dlp / whisper-sidecar；macOS 支持 `install-cli` / `uninstall-cli` 注册命令
- 手机局域网访问 PWA：同一 WiFi 下用手机访问桌面媒体库、字幕与生词，支持安装为 PWA；设置页提供访问码、端口、访问地址、二维码与证书状态
- 手机端分级词书背诵（中考 / 高考 / CET / 考研等），进度本地保存；收藏生词支持极简翻卡复习
- 手机端新概念文章：四册列表、原文/译文对照、整篇音频（播放/暂停）与逐句朗读、标记读完
- 手机端长按字幕/文章单词查词（释义、音标、例句）并可收藏；B 站视频分 P 选集与切换
- 手机端 PDF 用 pdf.js 渲染原版页面（含中文 CMap 与标准字体）并支持下载；新增在线字幕转录按钮与异步接口
- 手机端订阅源区分 B站 / YouTube / 播客·RSS

### Changed
- bundle identifier 统一为 `com.aling-go`，CFBundleName 统一为 `aling-go`，用户数据目录同步改名，升级用户首次启动自动迁移旧的 `aling-go/` 目录
- `make test` 现运行 typecheck + eslint，原 typecheck 拆为 `make typecheck`
- 升级 Vite 5 → 8、@vitejs/plugin-react 4 → 6，清除 esbuild/vite 的 high 级漏洞
- CI / Release 的 Node 版本由 20 提至 26（LTS，满足 Vite 8 引擎要求）
- ESLint 固定为 9.x（`eslint-plugin-react` 尚未支持 ESLint 10），保证 `npm ci` 无 peer 冲突
- PWA 接口缓存改为缓存优先 + 后台刷新：有缓存立即渲染，网络请求在后台更新缓存；HTML 外壳仍为 network-first
- 手机端生词页改为固定工具栏、仅列表滚动；播放器字幕聚焦自动跟随
- 移除 PWA manifest 的 `orientation`，改为跟随系统旋转锁定

### Fixed
- 应用内更新不再受 30 秒下载总超时限制，支持慢速网络下的 Range 断点续传与重试
- 修复手机端滑动页面误触发单词查词；修复文章整篇音频无暂停
- 修复手机端子幕时间戳丢失与双语显示、PDF 固定 2 倍缩放导致的发虚
- 局域网服务监听 `0.0.0.0`，本机进程可通过 localhost 转发
- 订阅平台改按解析后的 URL hostname 判断，修复 CodeQL「不完整 URL 子串校验」告警

## [0.1.0] - 2026-07-28

- 初始版本
