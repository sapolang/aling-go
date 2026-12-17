package system

import (
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

func TestNewUpdateProviderWrapsGitHub(t *testing.T) {
	p, err := newUpdateProvider(newUpdateHTTPClient(time.Second), "")
	if err != nil {
		t.Fatalf("newUpdateProvider() error = %v", err)
	}
	if p.Name() != "github" {
		t.Fatalf("Name() = %q, want github", p.Name())
	}
	if _, ok := p.(*resilientProvider); !ok {
		t.Fatalf("provider type = %T, want *resilientProvider", p)
	}
}

func TestUpdateInFlightBlocksCheckDuringDownload(t *testing.T) {
	// 下载 / 校验 / 安装 / 检查中 / 已就绪阶段都必须挡住 Check，
	// 否则 Updater.Check 会把 downloading 状态覆盖，下载按钮被重新画出来。
	blocked := []updater.State{
		updater.StateChecking,
		updater.StateDownloading,
		updater.StateVerifying,
		updater.StateInstalling,
		updater.StateReady,
	}
	for _, state := range blocked {
		if !updateInFlight(state) {
			t.Errorf("updateInFlight(%q) = false; want true", state)
		}
	}

	allowed := []updater.State{
		updater.StateIdle,
		updater.StateUnconfigured,
		updater.StateAvailable,
		updater.StateUpToDate,
		updater.StateError,
	}
	for _, state := range allowed {
		if updateInFlight(state) {
			t.Errorf("updateInFlight(%q) = true; want false", state)
		}
	}
}

func TestBusyUpdateInfoKeepsKnownVersion(t *testing.T) {
	s := &UpdateService{version: "1.0.0", latestVersion: "1.1.0"}
	info := s.busyUpdateInfo()
	if !info.HasUpdate {
		t.Error("HasUpdate = false; want true so the frontend keeps the available state")
	}
	if info.LatestVersion != "1.1.0" {
		t.Errorf("LatestVersion = %q; want 1.1.0", info.LatestVersion)
	}
	if info.CurrentVersion != "1.0.0" {
		t.Errorf("CurrentVersion = %q; want 1.0.0", info.CurrentVersion)
	}
	if info.ReleaseURL != updateReleaseURL+"1.1.0" {
		t.Errorf("ReleaseURL = %q; want %q", info.ReleaseURL, updateReleaseURL+"1.1.0")
	}
}

func TestBusyUpdateInfoFallsBackToCurrentVersion(t *testing.T) {
	s := &UpdateService{version: "1.0.0"}
	info := s.busyUpdateInfo()
	if info.LatestVersion != "1.0.0" {
		t.Errorf("LatestVersion = %q; want current version 1.0.0", info.LatestVersion)
	}
}
