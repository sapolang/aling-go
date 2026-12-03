package content

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"aling-go/internal/proc"
	"aling-go/internal/tools"
)

func findFFmpeg(dataDir string, logger *slog.Logger) string {
	p := tools.FindFFmpeg(dataDir)
	if p != "" {
		logger.Debug("findFFmpeg found", "path", p)
	} else {
		logger.Debug("findFFmpeg not found")
	}
	return p
}

func extractAudio(ctx context.Context, dataDir string, logger *slog.Logger, filePath string) string {
	logger.Debug("extractAudio start", "filePath", filePath)
	audioDir := filepath.Join(dataDir, "aling", "temp-audio")
	_ = os.MkdirAll(audioDir, 0755)
	outPath := filepath.Join(audioDir, md5Hash(filePath)+".wav")

	ffmpeg := findFFmpeg(dataDir, logger)
	if ffmpeg == "" {
		logger.Info("extractAudio failed: ffmpeg not found")
		return ""
	}

	if fi, err := os.Stat(outPath); err == nil && fi.Size() > 0 {
		logger.Debug("extractAudio cached, returning", "outPath", outPath)
		return outPath
	}

	cmd := proc.CommandContext(ctx, ffmpeg, "-i", filePath, "-ar", "16000", "-ac", "1", "-sample_fmt", "s16", outPath)
	logger.Debug("extractAudio running", "cmd", cmd.String())
	out, err := cmd.CombinedOutput()
	logger.Debug("extractAudio output", "output", string(out))
	if err != nil {
		logger.Debug("extractAudio error", "error", err)
		_ = os.Remove(outPath)
		return ""
	}

	fi, _ := os.Stat(outPath)
	if fi == nil || fi.Size() == 0 {
		logger.Debug("extractAudio output file is empty after success")
		_ = os.Remove(outPath)
		return ""
	}
	return outPath
}

// audioWindow 描述一个待识别的音频窗口，StartTime 为媒体中的绝对秒数。
type audioWindow struct {
	StartTime float64
	Duration  float64
}

// extractAudioWindow 按时间窗口从本地媒体提取 16kHz 单声道 WAV，供分段识别使用。
// 与 extractAudio 的整份解码不同，这里用 -ss 定位到窗口起点，首段准备完即可交给 Whisper，
// 不必等整份文件解码结束。输出写入 windows 子目录，识别完由调用方清理。
func extractAudioWindow(ctx context.Context, dataDir string, logger *slog.Logger, filePath string, win audioWindow) (string, error) {
	ffmpeg := findFFmpeg(dataDir, logger)
	if ffmpeg == "" {
		return "", fmt.Errorf("缺少 ffmpeg，无法准备音频窗口")
	}

	dir := audioWindowDir(dataDir)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", fmt.Errorf("创建音频窗口目录失败: %w", err)
	}
	// 同一文件、同一起点与时长复用同一路径，避免并发识别互相覆盖
	name := fmt.Sprintf("%s-%d-%d.wav", md5Hash(filePath), int64(win.StartTime*1000), int64(win.Duration*1000))
	outPath := filepath.Join(dir, name)

	cmd := proc.CommandContext(ctx, ffmpeg,
		"-y", "-ss", fmt.Sprintf("%.3f", win.StartTime), "-t", fmt.Sprintf("%.3f", win.Duration),
		"-i", filePath, "-ar", "16000", "-ac", "1", "-sample_fmt", "s16", outPath)
	logger.Debug("extractAudioWindow running", "cmd", cmd.String())
	out, err := cmd.CombinedOutput()
	if err != nil {
		_ = os.Remove(outPath)
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("提取音频窗口失败（%.1fs）: %s", win.StartTime, summarizeStderr(string(out)))
	}
	fi, statErr := os.Stat(outPath)
	if statErr != nil || fi.Size() == 0 {
		_ = os.Remove(outPath)
		return "", fmt.Errorf("音频窗口为空（%.1fs）", win.StartTime)
	}
	return outPath, nil
}

func audioWindowDir(dataDir string) string {
	return filepath.Join(dataDir, "aling", "temp-audio", "windows")
}

// cleanAudioWindows 清理某个媒体已提取的窗口文件。窗口按 <md5(filePath)>- 前缀命名。
func cleanAudioWindows(dataDir, filePath string) {
	matches, _ := filepath.Glob(filepath.Join(audioWindowDir(dataDir), md5Hash(filePath)+"-*.wav"))
	for _, path := range matches {
		_ = os.Remove(path)
	}
}

// parseFFmpegDuration 从 ffmpeg -i 的标准错误中提取 Duration: hh:mm:ss.ss。
// ffmpeg 只读取头部就会输出该字段，不需要解码整份媒体。
func parseFFmpegDuration(text string) (float64, bool) {
	const marker = "Duration: "
	idx := strings.Index(text, marker)
	if idx < 0 {
		return 0, false
	}
	field := strings.TrimSpace(strings.SplitN(text[idx+len(marker):], ",", 2)[0])
	parts := strings.Split(field, ":")
	if len(parts) != 3 {
		return 0, false
	}
	h, errH := strconv.Atoi(parts[0])
	m, errM := strconv.Atoi(parts[1])
	sec, errS := strconv.ParseFloat(parts[2], 64)
	if errH != nil || errM != nil || errS != nil || m < 0 || m >= 60 || sec < 0 || sec >= 60 {
		return 0, false
	}
	return float64(h)*3600 + float64(m)*60 + sec, true
}

// probeMediaDuration 读取媒体时长；失败时返回 false，调用方回退到整文件转录。
func probeMediaDuration(ctx context.Context, dataDir string, logger *slog.Logger, filePath string) (float64, bool) {
	ffmpeg := findFFmpeg(dataDir, logger)
	if ffmpeg == "" {
		return 0, false
	}
	cmd := proc.CommandContext(ctx, ffmpeg, "-hide_banner", "-i", filePath)
	out, err := cmd.CombinedOutput()
	duration, ok := parseFFmpegDuration(string(out))
	if ok {
		return duration, true
	}
	if ctx.Err() != nil {
		logger.Debug("probeMediaDuration canceled", "file", filePath)
	} else if err != nil {
		logger.Warn("probeMediaDuration failed, fallback to whole-file transcription",
			"error", err, "file", filePath)
	}
	return 0, false
}
