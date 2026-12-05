package tts

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	// sherpaVersion 固定引擎版本：Piper 官方 macOS aarch64 包实际是 x86_64 构建，
	// 在未安装 Rosetta 的 Apple Silicon 上无法运行，因此改用 sherpa-onnx 预编译包。
	sherpaVersion     = "v2.0.3"
	sherpaReleaseBase = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
	// sherpaModelsBase 提供与 Piper 兼容的 VITS 模型包，内含 tokens.txt。
	sherpaModelsBase = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"
	// sherpaEnglishLexicon 是英文 VITS 模型必需的发音词典（v2 起不再内置 espeak 前端）。
	sherpaEnglishLexicon = "lexicon-en-us.txt"

	// maxInstallFileSize 限制从压缩包中解压的单个文件，避免压缩炸弹占满磁盘。
	maxInstallFileSize = int64(512 << 20)
)

// voiceDownload 描述一个可安装的本地语音。
// SHA256 填入后，下载完成会校验；留空则跳过（调试期用）。
type voiceDownload struct {
	ID     string
	Name   string
	Path   string
	SHA256 string
}

// localVoiceCatalog 是当前内置的三种英文语音模型，模型 ID 与前端选项保持一致。
// 模型包来自 k2-fsa/sherpa-onnx 的 tts-models，解压后含 .onnx 与 tokens.txt。
var localVoiceCatalog = []voiceDownload{
	{ID: "en_US-lessac-medium", Name: "Lessac · 美式女声（推荐）", Path: "vits-piper-en_US-lessac-medium.tar.bz2"},
	{ID: "en_US-amy-medium", Name: "Amy · 美式女声", Path: "vits-piper-en_US-amy-medium.tar.bz2"},
	{ID: "en_GB-alan-medium", Name: "Alan · 英式男声", Path: "vits-piper-en_GB-alan-medium.tar.bz2"},
}

// sherpaEngineHashes 是 sherpa-onnx 引擎各平台压缩包的 SHA256。
// key 为 sherpaAssetForPlatform 返回的 filename，固定版本后填入即可防下载源被替换。
var sherpaEngineHashes = map[string]string{
	// TODO: 从 GitHub Releases 下载各平台压缩包后运行 shasum -a 256 填入
}

// installLocal 下载 sherpa-onnx 引擎、英文发音词典与指定语音模型。已存在的部分会跳过，
// 因此重复点击安装是安全的。
func (s *Service) installLocal(ctx context.Context, voice string, emit func(InstallProgress)) error {
	spec, ok := findVoiceSpec(voice)
	if !ok {
		return fmt.Errorf("不支持的离线发音：%s", voice)
	}

	if s.local.sherpaBinary() == "" {
		emit(InstallProgress{Progress: 1, Status: "binary", Message: "正在下载离线语音引擎…", Voice: spec.ID})
		assetURL, archiveName, err := sherpaAssetForPlatform()
		if err != nil {
			return err
		}
		wantHash := sherpaEngineHashes[archiveName]
		archivePath := filepath.Join(s.local.ttsDir(), "downloads", archiveName)
		if err := downloadToFile(ctx, assetURL, archivePath, wantHash, func(pct int) {
			emit(InstallProgress{Progress: 1 + pct*34/100, Status: "binary", Message: fmt.Sprintf("离线语音引擎 %d%%", pct), Voice: spec.ID})
		}); err != nil {
			return fmt.Errorf("下载离线语音引擎失败：%w", err)
		}
		defer func() { _ = os.Remove(archivePath) }()
		emit(InstallProgress{Progress: 36, Status: "extract", Message: "正在解压离线语音引擎…", Voice: spec.ID})
		target := filepath.Join(s.local.ttsDir(), "sherpa-dist")
		if err := extractArchive(archivePath, target); err != nil {
			return fmt.Errorf("解压离线语音引擎失败：%w", err)
		}
		binary := s.local.sherpaBinary()
		if binary == "" {
			return fmt.Errorf("解压完成但没有找到 sherpa-onnx-offline-tts 可执行文件")
		}
		if runtime.GOOS != "windows" {
			//nolint:gosec // 安装的语音引擎是可执行文件，必须保留执行权限。
			_ = os.Chmod(binary, 0o755)
		}
	}

	// 英文 VITS 模型必须搭配 lexicon，否则 sherpa 无法把文本转换为音素。
	lexiconPath := filepath.Join(s.local.ttsDir(), sherpaEnglishLexicon)
	if !fileExists(lexiconPath) {
		emit(InstallProgress{Progress: 40, Status: "lexicon", Message: "正在下载发音词典…", Voice: spec.ID})
		if err := downloadToFile(ctx, sherpaModelsBase+sherpaEnglishLexicon, lexiconPath, "", func(pct int) {
			emit(InstallProgress{Progress: 40 + pct*8/100, Status: "lexicon", Message: fmt.Sprintf("发音词典 %d%%", pct), Voice: spec.ID})
		}); err != nil {
			return fmt.Errorf("下载发音词典失败：%w", err)
		}
	}

	if _, ok := s.local.findSherpaModel(spec.ID); !ok {
		emit(InstallProgress{Progress: 50, Status: "model", Message: "正在下载语音模型…", Voice: spec.ID})
		archivePath := filepath.Join(s.local.ttsDir(), "downloads", spec.Path)
		if err := downloadToFile(ctx, sherpaModelsBase+spec.Path, archivePath, spec.SHA256, func(pct int) {
			emit(InstallProgress{Progress: 50 + pct*40/100, Status: "model", Message: fmt.Sprintf("语音模型 %d%%", pct), Voice: spec.ID})
		}); err != nil {
			return fmt.Errorf("下载语音模型失败：%w", err)
		}
		defer func() { _ = os.Remove(archivePath) }()
		emit(InstallProgress{Progress: 92, Status: "extract", Message: "正在解压语音模型…", Voice: spec.ID})
		target := filepath.Join(s.local.ttsDir(), "sherpa-models")
		if err := extractArchive(archivePath, target); err != nil {
			return fmt.Errorf("解压语音模型失败：%w", err)
		}
		if _, ok := s.local.findSherpaModel(spec.ID); !ok {
			return fmt.Errorf("解压完成但没有找到可用的语音模型")
		}
	}

	emit(InstallProgress{Progress: 100, Status: "done", Message: "离线语音已就绪", Voice: spec.ID})
	return nil
}

func findVoiceSpec(id string) (voiceDownload, bool) {
	if id == "" {
		id = DefaultLocalVoice
	}
	for _, spec := range localVoiceCatalog {
		if spec.ID == id {
			return spec, true
		}
	}
	return voiceDownload{}, false
}

// sherpaAssetForPlatform 返回当前平台对应的 sherpa-onnx 预编译包。
func sherpaAssetForPlatform() (url, filename string, err error) {
	var asset string
	switch runtime.GOOS {
	case "darwin":
		switch runtime.GOARCH {
		case "arm64":
			asset = "osx-arm64-shared"
		case "amd64":
			asset = "osx-x64-shared"
		}
	case "windows":
		switch runtime.GOARCH {
		case "arm64":
			asset = "win-arm64-shared-MD-Release"
		case "amd64":
			asset = "win-x64-shared-MD-Release"
		}
	case "linux":
		switch runtime.GOARCH {
		case "amd64":
			asset = "linux-x64-shared"
		case "arm64":
			asset = "linux-aarch64-shared-cpu"
		}
	}
	if asset == "" {
		return "", "", fmt.Errorf("当前平台 %s/%s 暂不提供自动安装的离线语音引擎", runtime.GOOS, runtime.GOARCH)
	}
	filename = fmt.Sprintf("sherpa-onnx-%s-%s.tar.bz2", sherpaVersion, asset)
	return sherpaReleaseBase + sherpaVersion + "/" + filename, filename, nil
}

// downloadToFile 先写临时文件再原子改名，失败时不会留下半截模型。
// 支持 HuggingFace → hf-mirror 与 GitHub → ghproxy 两级镜像回退。
// wantHash 非空时，下载完成会计算 SHA256 与期望值比对，防止供应链污染；
// 空字符串则跳过校验。
func downloadToFile(ctx context.Context, url, dst, wantHash string, onProgress func(int)) error {
	err := downloadOnce(ctx, url, dst, wantHash, onProgress)
	if err == nil {
		return nil
	}
	// HuggingFace 失败切 hf-mirror
	if strings.HasPrefix(url, "https://huggingface.co/") {
		mirror := strings.Replace(url, "https://huggingface.co/", "https://hf-mirror.com/", 1)
		if mirrorErr := downloadOnce(ctx, mirror, dst, wantHash, onProgress); mirrorErr == nil {
			return nil
		}
	}
	// GitHub Releases 失败切 ghproxy
	if strings.HasPrefix(url, "https://github.com/") {
		mirror := "https://ghproxy.com/" + url
		if mirrorErr := downloadOnce(ctx, mirror, dst, wantHash, onProgress); mirrorErr == nil {
			return nil
		}
	}
	return err
}

func downloadOnce(ctx context.Context, url, dst, wantHash string, onProgress func(int)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	client := &http.Client{}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".download-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer func() { _ = os.Remove(tmpPath) }()

	h := sha256.New()
	written := int64(0)
	lastPct := -1
	buf := make([]byte, 128*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := tmp.Write(buf[:n]); err != nil {
				_ = tmp.Close()
				return err
			}
			if _, err := h.Write(buf[:n]); err != nil {
				_ = tmp.Close()
				return err
			}
			written += int64(n)
			if resp.ContentLength > 0 {
				pct := int(written * 100 / resp.ContentLength)
				if pct != lastPct {
					lastPct = pct
					onProgress(pct)
				}
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = tmp.Close()
			return readErr
		}
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if resp.ContentLength > 0 && written != resp.ContentLength {
		return fmt.Errorf("下载不完整：%d/%d 字节", written, resp.ContentLength)
	}
	if wantHash != "" {
		if got := hex.EncodeToString(h.Sum(nil)); got != wantHash {
			return fmt.Errorf("SHA256 校验失败：got %s, want %s", got, wantHash)
		}
	}
	return os.Rename(tmpPath, dst)
}

func extractArchive(archivePath, targetDir string) error {
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return err
	}
	lower := strings.ToLower(archivePath)
	switch {
	case strings.HasSuffix(lower, ".zip"):
		return extractZip(archivePath, targetDir)
	case strings.HasSuffix(lower, ".tar.bz2"), strings.HasSuffix(lower, ".tbz2"):
		return extractTarBz2(archivePath, targetDir)
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return extractTarGz(archivePath, targetDir)
	default:
		return fmt.Errorf("不支持的压缩格式：%s", filepath.Base(archivePath))
	}
}

func extractTarBz2(archivePath, targetDir string) error {
	file, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer file.Close()
	return extractTar(bzip2.NewReader(file), targetDir)
}

func extractTarGz(archivePath, targetDir string) error {
	file, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer file.Close()
	gz, err := gzip.NewReader(file)
	if err != nil {
		return err
	}
	defer func() { _ = gz.Close() }()
	return extractTar(gz, targetDir)
}

func extractTar(reader io.Reader, targetDir string) error {
	tarReader := tar.NewReader(reader)
	for {
		header, err := tarReader.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		target, err := safeArchiveTarget(targetDir, header.Name)
		if err != nil {
			return err
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			mode := os.FileMode(header.Mode & 0o777)
			if mode == 0 {
				mode = 0o644
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			written, err := io.Copy(out, io.LimitReader(tarReader, maxInstallFileSize+1))
			if err != nil {
				_ = out.Close()
				return err
			}
			if written > maxInstallFileSize {
				_ = out.Close()
				return fmt.Errorf("压缩包内文件过大：%s", header.Name)
			}
			if err := out.Close(); err != nil {
				return err
			}
		}
	}
}

func extractZip(archivePath, targetDir string) error {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return err
	}
	defer func() { _ = reader.Close() }()

	for _, entry := range reader.File {
		target, err := safeArchiveTarget(targetDir, entry.Name)
		if err != nil {
			return err
		}
		if entry.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		src, err := entry.Open()
		if err != nil {
			return err
		}
		mode := entry.Mode()
		if mode == 0 {
			mode = 0o644
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
		if err != nil {
			_ = src.Close()
			return err
		}
		written, err := io.Copy(out, io.LimitReader(src, maxInstallFileSize+1))
		if err != nil {
			_ = src.Close()
			_ = out.Close()
			return err
		}
		if written > maxInstallFileSize {
			_ = src.Close()
			_ = out.Close()
			return fmt.Errorf("压缩包内文件过大：%s", entry.Name)
		}
		_ = src.Close()
		if err := out.Close(); err != nil {
			return err
		}
	}
	return nil
}

func safeArchiveTarget(root, name string) (string, error) {
	cleaned := filepath.Clean(strings.ReplaceAll(name, "\\", "/"))
	if cleaned == "." || cleaned == "" {
		return filepath.Clean(root), nil
	}
	if filepath.IsAbs(cleaned) || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("压缩包包含非法路径：%s", name)
	}
	target := filepath.Join(root, cleaned)
	rootClean := filepath.Clean(root) + string(filepath.Separator)
	if !strings.HasPrefix(filepath.Clean(target), rootClean) {
		return "", fmt.Errorf("压缩包包含非法路径：%s", name)
	}
	return target, nil
}
