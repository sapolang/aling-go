package system

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

const (
	updateRepo       = "sapolang/aling-go"
	updateReleaseURL = "https://github.com/" + updateRepo + "/releases/tag/v"
	// updateIdleTimeout is an inactivity timeout, not an overall download
	// deadline: a slow link may take minutes for the full 15MB asset.
	updateIdleTimeout = 60 * time.Second
)

// updateCacheSubdir is where partial downloads live so they survive restarts.
const updateCacheSubdir = "aling-go/updates"

// newUpdateProvider wires the GitHub provider to a client that can survive
// slow links and wraps it with resumable downloads.
func newUpdateProvider(client *http.Client, cacheDir string) (updater.Provider, error) {
	base, err := github.New(github.Config{
		Repository:    updateRepo,
		ChecksumAsset: "SHA256SUMS",
		HTTPClient:    client,
	})
	if err != nil {
		return nil, err
	}
	return newResilientProvider(base, client, cacheDir), nil
}

// UpdateInfo 是检查更新后回传给前端的结果。
type UpdateInfo struct {
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	HasUpdate      bool   `json:"hasUpdate"`
	Notes          string `json:"notes"`
	PublishedAt    string `json:"publishedAt"`
	ReleaseURL     string `json:"releaseUrl"`
	AssetName      string `json:"assetName"`
	AssetSize      int64  `json:"assetSize"`
	Error          string `json:"error,omitempty"`
}

// UpdateResult 是下载 / 重启操作的结果。
type UpdateResult struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// UpdateState 是后端真实的更新阶段快照，用于前端页面重建后与后端对齐。
type UpdateState struct {
	State          string `json:"state"`
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
}

// UpdateService 基于 Wails v3 内置 updater + GitHub Releases 提供应用内更新。
// 下载完成后由 updater helper 替换 .app bundle 并自动重启。
type UpdateService struct {
	app     *application.App
	version string
	initErr error

	mu            sync.RWMutex
	latestVersion string
}

func NewUpdateService(app *application.App, version string) *UpdateService {
	svc := &UpdateService{app: app, version: version}

	client := newUpdateHTTPClient(updateIdleTimeout)
	cacheDir, err := os.UserCacheDir()
	if err == nil {
		cacheDir = filepath.Join(cacheDir, updateCacheSubdir)
	}
	provider, err := newUpdateProvider(client, cacheDir)
	if err != nil {
		svc.initErr = err
		return svc
	}

	// 开发构建没有正式版本号，用 0.0.0 让检查逻辑仍可工作（自动检查会跳过）
	current := version
	if !isReleaseVersion(current) {
		current = "0.0.0"
	}
	svc.initErr = app.Updater.Init(updater.Config{
		CurrentVersion: current,
		Providers:      []updater.Provider{provider},
		// 更新流程由应用内提示框驱动，updater 只负责检查、下载、换包与重启
		Window: updater.WindowNone,
	})

	return svc
}

// CheckForUpdate 查询 GitHub 最新正式版本；失败时把错误放在返回值里，避免前端收到 rejected promise。
func (s *UpdateService) CheckForUpdate() UpdateInfo {
	info, err := s.check()
	if err != nil {
		return UpdateInfo{CurrentVersion: s.version, Error: err.Error()}
	}
	return *info
}

// DownloadLatest 下载并校验当前平台的更新包，等待用户重启应用完成安装。
// 重复调用不会重新下载：下载中直接拒绝，已就绪则直接返回成功。
func (s *UpdateService) DownloadLatest() UpdateResult {
	if s.initErr != nil {
		return UpdateResult{Error: s.initErr.Error()}
	}
	// 查到新版后到真正启动下载之间有个空档：若此时后台 Check 抢先跑了，
	// pending 可能已变化。下载已在进行/已就绪时都视为成功，让前端维持现状。
	switch s.app.Updater.State() {
	case updater.StateDownloading, updater.StateVerifying, updater.StateInstalling,
		updater.StateReady:
		return UpdateResult{OK: true}
	}
	if err := s.app.Updater.DownloadAndInstall(context.Background()); err != nil {
		if errors.Is(err, updater.ErrDownloadInProgress) {
			return UpdateResult{OK: true}
		}
		return UpdateResult{Error: err.Error()}
	}
	return UpdateResult{OK: true}
}

// GetUpdateState 返回后端真实的更新阶段，供前端在页面重建后恢复「下载中 / 已就绪」等状态。
func (s *UpdateService) GetUpdateState() UpdateState {
	state := UpdateState{State: string(updater.StateUnconfigured), CurrentVersion: s.version}
	if s.initErr != nil {
		return state
	}
	state.State = string(s.app.Updater.State())
	s.mu.RLock()
	state.LatestVersion = s.latestVersion
	s.mu.RUnlock()
	return state
}

// ApplyUpdate 启动 helper 替换 .app bundle 并重启应用；调用后当前进程会退出。
func (s *UpdateService) ApplyUpdate() UpdateResult {
	if s.initErr != nil {
		return UpdateResult{Error: s.initErr.Error()}
	}
	if err := s.app.Updater.Restart(context.Background()); err != nil {
		return UpdateResult{Error: err.Error()}
	}
	return UpdateResult{OK: true}
}

// updateInFlight 的状态下不能再调用 Updater.Check：Wails 的 Check 会无条件
// transition(StateChecking) 并在查到新版时设为 StateAvailable，覆盖正在进行的
// downloading/verifying/installing，让前端误以为下载被打断、重新显示下载按钮。
// StateReady 同样要挡住：更新已暂存待重启，重复 Check 不会带来任何好处。
func updateInFlight(state updater.State) bool {
	switch state {
	case updater.StateChecking, updater.StateDownloading, updater.StateVerifying,
		updater.StateInstalling, updater.StateReady:
		return true
	default:
		return false
	}
}

// busyUpdateInfo 在检查被跳过时返回已知状态，让前端维持当前展示而不是报错。
func (s *UpdateService) busyUpdateInfo() *UpdateInfo {
	s.mu.RLock()
	latest := s.latestVersion
	s.mu.RUnlock()
	if latest == "" {
		latest = s.version
	}
	return &UpdateInfo{
		CurrentVersion: s.version,
		LatestVersion:  latest,
		HasUpdate:      true,
		ReleaseURL:     updateReleaseURL + latest,
	}
}

func (s *UpdateService) check() (*UpdateInfo, error) {
	if s.initErr != nil {
		return nil, s.initErr
	}
	// 后台定时检查 / 窗口聚焦检查可能在下载途中打到这里，必须在调用
	// Updater.Check 之前挡住，否则会踩踏下载中的状态机。
	if updateInFlight(s.app.Updater.State()) {
		return s.busyUpdateInfo(), nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	rel, err := s.app.Updater.Check(ctx)
	if err != nil {
		return nil, fmt.Errorf("检查更新失败：%w", err)
	}
	info := &UpdateInfo{CurrentVersion: s.version}
	if rel == nil {
		info.LatestVersion = s.version
		return info, nil
	}

	info.LatestVersion = strings.TrimPrefix(rel.Version, "v")
	if info.LatestVersion == "" {
		info.LatestVersion = s.version
	}
	s.mu.Lock()
	s.latestVersion = info.LatestVersion
	s.mu.Unlock()
	info.HasUpdate = true
	info.Notes = rel.Notes
	if !rel.PublishedAt.IsZero() {
		info.PublishedAt = rel.PublishedAt.Format(time.RFC3339)
	}
	info.ReleaseURL = updateReleaseURL + info.LatestVersion
	info.AssetName = rel.Artifact.Filename
	info.AssetSize = rel.Artifact.Size
	return info, nil
}

func isReleaseVersion(version string) bool {
	v := strings.TrimPrefix(strings.TrimSpace(version), "v")
	if v == "" {
		return false
	}
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		v = v[:i]
	}
	for _, field := range strings.Split(v, ".") {
		if field == "" {
			return false
		}
		for _, r := range field {
			if r < '0' || r > '9' {
				return false
			}
		}
	}
	return true
}
