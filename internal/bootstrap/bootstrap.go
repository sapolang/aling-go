// Package bootstrap 负责应用启动编排：数据目录、数据库、服务注册、窗口与托盘。
// 根目录 main 仅因 //go:embed 不能引用父目录而保留嵌入变量，其余逻辑都在这里。
package bootstrap

import (
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	goRuntime "runtime"

	"aling-go/internal/config"
	"aling-go/internal/content"
	"aling-go/internal/core"
	"aling-go/internal/dict"
	"aling-go/internal/lan"
	"aling-go/internal/study"
	"aling-go/internal/system"
	"aling-go/internal/tts"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const (
	// appDataDirName 与 bundle identifier 保持一致，卸载工具才能把数据目录
	// 正确关联到应用
	appDataDirName = "com.aling-go"
	// legacyAppDataDirName 是旧版本使用的数据目录，首次启动时整体改名迁移
	legacyAppDataDirName = "aling-go"
	// dataDirNameEnv 覆盖数据目录名。dev 用它隔离出独立目录，避免与打包版
	// 共用数据、卸载打包版时被一起清掉。
	dataDirNameEnv = "ALING_DATA_DIR"
)

// Config 是启动应用所需的外部输入（来自根包的 embed 与 ldflags）。
type Config struct {
	Assets     embed.FS // 前端构建产物 frontend/dist
	TrayIcon   []byte   // build/appicon.png
	AppVersion string   // ldflags -X main.appVersion 注入，未注入时为 dev
}

// Run 完成全部启动步骤并阻塞到应用退出。
func Run(cfg Config) {
	dataDir, err := DataDir()
	if err != nil {
		fatal("get config dir: %v", err)
	}

	logger, closeLog, logPath := newLogger(dataDir)
	defer closeLog()
	logger.Info("app starting", "version", cfg.AppVersion, "dataDir", dataDir, "logFile", logPath)

	if err := core.Init(dataDir); err != nil {
		logger.Error("app init failed", "error", err)
		fatal("app init: %v", err)
	}
	defer core.Close()

	app := application.New(newAppOptions(cfg.Assets, logger))
	store := config.New(dataDir, app.Logger)
	registerServices(app, dataDir, store, cfg.AppVersion, cfg.Assets)

	win := newMainWindow(app)
	setupTray(app, win, cfg.TrayIcon)
	logger.Info("app ready")

	if err := app.Run(); err != nil {
		logger.Error("app run failed", "error", err)
		fatal("run: %v", err)
	}
	logger.Info("app exited")
}

// DataDir 返回应用数据目录，供 GUI 启动与 tool 子命令共用。
func DataDir() (string, error) {
	configDir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return effectiveDataDir(configDir), nil
}

// effectiveDataDir 在设置了 ALING_DATA_DIR 时使用该目录名（dev 隔离），
// 且不触发旧目录迁移，避免把正式数据搬进开发目录。
func effectiveDataDir(configDir string) string {
	if name := os.Getenv(dataDirNameEnv); name != "" {
		return filepath.Join(configDir, name)
	}
	return resolveDataDir(configDir)
}

// resolveDataDir 返回应用数据目录。升级用户首次启动时把旧的 aling-go 目录
// 整体改名为 com.aling-go：同一卷内 rename 是原子操作，1.8G 数据可以瞬间完成，
// 不会出现半拷贝状态；迁移发生在 core.Init 打开数据库之前。
func resolveDataDir(configDir string) string {
	newDir := filepath.Join(configDir, appDataDirName)
	oldDir := filepath.Join(configDir, legacyAppDataDirName)

	if _, err := os.Stat(newDir); errors.Is(err, fs.ErrNotExist) {
		if _, err := os.Stat(oldDir); err == nil {
			if err := os.Rename(oldDir, newDir); err != nil {
				// 改名失败（如跨卷、权限不足）时继续使用旧目录，保证数据不丢
				return oldDir
			}
		}
	}
	return newDir
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func newAppOptions(assets embed.FS, logger *slog.Logger) application.Options {
	return application.Options{
		Name:   "语练",
		Logger: logger,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	}
}

func registerServices(app *application.App, dataDir string, store *config.Store, version string, assets embed.FS) {
	librarySvc := content.NewLibraryService(app, dataDir)
	pdfSvc := content.NewPDFService(app, dataDir)
	librarySvc.SetPDFService(pdfSvc) // 移除 PDF 条目时联动清理句子索引。
	historySvc := content.NewHistoryService(app)
	webArticleSvc := content.NewWebArticleService(app, dataDir)
	webArticleSvc.SetLibraryService(librarySvc)
	webArticleSvc.SetHistoryService(historySvc)

	feedSvc := content.NewFeedService(app, dataDir, librarySvc, store)
	whisperSvc := content.NewWhisperService(app, dataDir, store)
	// YouTube 无字幕时复用本地 Whisper 转录音轨
	platformSvc := content.NewPlatformService(app, dataDir, feedSvc, whisperSvc)
	mediaSvc := content.NewMediaService(app, dataDir)
	// B 站 iframe 拿不到 Cookie，由 Go 侧带登录 Cookie 取流再本地代理
	mediaSvc.SetBilibiliAuth(feedSvc.GetBilibiliCookie, feedSvc.HTTPClient)
	// 粘贴频道链接时复用已有的链接转 RSS 能力
	mediaSvc.SetRSSConverter(platformSvc.ConvertToRSS)
	aiSvc := system.NewAIService(app, store)
	// 整份字幕翻译复用 AI 服务与字幕缓存
	subtitleTranslateSvc := content.NewSubtitleTranslateService(librarySvc, platformSvc, aiSvc)
	wordSvc := study.NewWordService(app)
	dictSvc := study.NewDictService(app)
	articleSvc := content.NewArticleService(app)
	favoriteSvc := study.NewFavoriteService(app)
	ttsSvc := tts.NewService(app, dataDir)
	// 手机 PWA 复用现有 service，独立监听 HTTPS 端口
	distFS, err := fs.Sub(assets, "frontend/dist")
	if err != nil {
		fatal("sub frontend dist: %v", err)
	}
	lanSvc := lan.NewService(app.Logger, dataDir, store, distFS, lan.Deps{
		Media:       mediaSvc,
		Library:     librarySvc,
		History:     historySvc,
		Words:       wordSvc,
		Dict:        dictSvc,
		Article:     articleSvc,
		Favorites:   favoriteSvc,
		TTS:         ttsSvc,
		Feed:        feedSvc,
		PDF:         pdfSvc,
		WebArticle:  webArticleSvc,
		Transcriber: whisperSvc,
		LookupPhonetic: func(word string) string {
			if entry := dict.Lookup(word); entry != nil {
				return entry.Phonetic
			}
			return ""
		},
	})
	services := []application.Service{
		application.NewService(wordSvc),
		application.NewService(dictSvc),
		application.NewService(favoriteSvc),
		application.NewService(articleSvc),
		application.NewService(webArticleSvc),
		application.NewService(librarySvc),
		application.NewService(pdfSvc),
		application.NewService(ttsSvc),
		application.NewService(historySvc),
		application.NewService(feedSvc),
		application.NewService(platformSvc),
		application.NewService(mediaSvc),
		application.NewService(whisperSvc),
		application.NewService(content.NewCacheService(app, dataDir, librarySvc)),
		application.NewService(system.NewPlatformService(app, version)),
		application.NewService(system.NewBackupService(app, dataDir)),
		application.NewService(system.NewUpdateService(app, version)),
		application.NewService(aiSvc),
		application.NewService(subtitleTranslateSvc),
		application.NewService(lanSvc),
	}
	for _, svc := range services {
		app.RegisterService(svc)
	}
}

func newMainWindow(app *application.App) *application.WebviewWindow {
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "语练",
		Width:            1200,
		Height:           720,
		StartState:       application.WindowStateMaximised,
		MinWidth:         800,
		MinHeight:        500,
		EnableFileDrop:   true,
		BackgroundColour: application.RGBA{Red: 27, Green: 38, Blue: 54, Alpha: 255},
		Mac: application.MacWindow{
			// 隐藏标题栏但保留红绿灯，内容铺满窗口顶部，避免出现一条灰色标题条
			TitleBar: application.MacTitleBarHidden,
			// 顶部无标题栏区域仍可拖动窗口
			InvisibleTitleBarHeight: 36,
			WebviewPreferences: application.MacWebviewPreferences{
				// WKWebView 默认要求用户手势才能播放有声媒体，打开文件后的
				// 自动播放（canplay 回调里的 play()）会被静默拒绝
				EnableAutoplayWithoutUserAction: application.Enabled,
			},
		},
	})

	// 关闭窗口时仅隐藏到托盘，不退出应用
	win.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		win.Hide()
		event.Cancel()
	})

	return win
}

func setupTray(app *application.App, win *application.WebviewWindow, iconSrc []byte) {
	tray := app.SystemTray.New()
	// 模板图标只在 macOS 生效；Windows/Linux 上 SetTemplateIcon 是空实现，
	// 必须改用原始彩色图标，否则托盘会没有图标。
	if goRuntime.GOOS == "darwin" {
		if icon, err := system.TrayTemplateIcon(iconSrc); err == nil {
			tray.SetTemplateIcon(icon)
		} else {
			fmt.Fprintf(os.Stderr, "tray icon: %v\n", err)
			tray.SetIcon(iconSrc)
		}
	} else {
		tray.SetIcon(iconSrc)
	}
	tray.SetTooltip("语练")

	menu := app.NewMenu()
	menu.Add("显示窗口").OnClick(func(*application.Context) {
		win.Show()
		win.Focus()
	})
	menu.Add("隐藏窗口").OnClick(func(*application.Context) {
		win.Hide()
	})
	menu.AddSeparator()
	menu.Add("退出").OnClick(func(*application.Context) {
		app.Quit()
	})
	tray.SetMenu(menu)
}
