package bootstrap

import (
	"log/slog"
	"os"
	"path/filepath"
)

const (
	logDirName  = "logs"
	logFileName = "app.log"
	// maxLogSize 超过该大小时在下次启动轮转为 app.log.1，避免日志无限增长。
	maxLogSize = 5 << 20
)

// newLogger 把应用日志写入数据目录，供桌面端排查问题。
// 返回 logger、关闭函数和日志文件路径；路径只在成功落盘时返回。
// 日志文件无法创建时降级到 stderr，不影响应用启动。
func newLogger(dataDir string) (*slog.Logger, func(), string) {
	dir := filepath.Join(dataDir, logDirName)
	path := filepath.Join(dir, logFileName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fallbackLogger("create log dir", err), func() {}, ""
	}

	rotateLog(path)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return fallbackLogger("open log file", err), func() {}, ""
	}

	logger := slog.New(slog.NewTextHandler(file, &slog.HandlerOptions{Level: slog.LevelDebug}))
	return logger, func() { _ = file.Close() }, path
}

// rotateLog 在启动时把超限的日志备份为 .1，只保留最近两份。
func rotateLog(path string) {
	info, err := os.Stat(path)
	if err != nil || info.Size() <= maxLogSize {
		return
	}
	backup := path + ".1"
	_ = os.Remove(backup)
	_ = os.Rename(path, backup)
}

func fallbackLogger(what string, err error) *slog.Logger {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug}))
	logger.Warn("logging to stderr", "reason", what, "error", err)
	return logger
}
