package bootstrap

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNewLoggerWritesFile(t *testing.T) {
	dir := t.TempDir()
	logger, closeLog, path := newLogger(dir)
	defer closeLog()

	if path == "" {
		t.Fatal("expected a log file path")
	}
	logger.Info("hello log", "key", "value")
	closeLog()

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read log: %v", err)
	}
	for _, want := range []string{"hello log", "key=value", "level=INFO"} {
		if !strings.Contains(string(data), want) {
			t.Errorf("log missing %q: %s", want, data)
		}
	}
}

func TestNewLoggerRotatesOversizedFile(t *testing.T) {
	dir := t.TempDir()
	logDir := filepath.Join(dir, logDirName)
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(logDir, logFileName)
	if err := os.WriteFile(path, []byte(strings.Repeat("x", maxLogSize+1)), 0o600); err != nil {
		t.Fatal(err)
	}

	_, closeLog, got := newLogger(dir)
	defer closeLog()
	if got != path {
		t.Fatalf("unexpected log path: %q", got)
	}
	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatalf("expected rotated backup: %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read new log: %v", err)
	}
	if len(data) != 0 {
		t.Errorf("new log should start empty, got %d bytes", len(data))
	}
}

func TestNewLoggerFallsBackWhenDirUnavailable(t *testing.T) {
	dir := t.TempDir()
	blocked := filepath.Join(dir, "not-a-dir")
	if err := os.WriteFile(blocked, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	logger, closeLog, path := newLogger(blocked)
	defer closeLog()
	if logger == nil {
		t.Fatal("expected a fallback logger")
	}
	if path != "" {
		t.Errorf("expected no log path on fallback, got %q", path)
	}
}
