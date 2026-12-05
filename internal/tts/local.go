package tts

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"aling-go/internal/proc"
)

// localEngine 调用应用数据目录中的独立 Piper / Sherpa-ONNX 二进制。
// 主程序不链接任何 TTS 动态库，子进程崩溃不会拖垮 Go 进程。
type localEngine struct {
	dataDir string
}

type piperConfig struct {
	Audio struct {
		SampleRate int `json:"sample_rate"`
		Channels   int `json:"channels"`
	} `json:"audio"`
}

func newLocalEngine(dataDir string) *localEngine {
	return &localEngine{dataDir: dataDir}
}

func (e *localEngine) ttsDir() string {
	return filepath.Join(e.dataDir, "tts")
}

func (e *localEngine) binaryPath() string {
	return firstExisting(e.piperCandidates())
}

func (e *localEngine) piperCandidates() []string {
	names := []string{"piper"}
	if runtime.GOOS == "windows" {
		names = []string{"piper.exe"}
	}
	dirs := []string{
		filepath.Join(e.ttsDir(), "piper-dist"),
		// Piper 官方压缩包内含 piper/ 顶层目录，解压后二进制位于 piper-dist/piper/piper。
		filepath.Join(e.ttsDir(), "piper-dist", "piper"),
		filepath.Join(e.ttsDir(), "piper"),
		e.ttsDir(),
	}
	var out []string
	for _, dir := range dirs {
		for _, name := range names {
			out = append(out, filepath.Join(dir, name))
		}
	}
	return out
}

func (e *localEngine) sherpaDistDir() string {
	return filepath.Join(e.ttsDir(), "sherpa-dist")
}

// sherpaBinary 在 sherpa-dist 的版本目录下查找 sherpa-onnx-offline-tts。
func (e *localEngine) sherpaBinary() string {
	name := "sherpa-onnx-offline-tts"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	fixed := []string{
		filepath.Join(e.ttsDir(), "sherpa", name),
		filepath.Join(e.ttsDir(), "sherpa-onnx", name),
		filepath.Join(e.sherpaDistDir(), "bin", name),
		filepath.Join(e.ttsDir(), name),
	}
	if path := firstExisting(fixed); path != "" {
		return path
	}
	var found string
	_ = filepath.WalkDir(e.sherpaDistDir(), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || found != "" {
			return nil
		}
		if strings.EqualFold(filepath.Base(path), name) {
			found = path
		}
		return nil
	})
	return found
}

// sherpaModel 描述 sherpa 合成所需的模型与 tokens 路径。
type sherpaModel struct {
	model  string
	tokens string
}

func modelInDir(dir, id string) (sherpaModel, bool) {
	model := filepath.Join(dir, id+".onnx")
	if !fileExists(model) {
		return sherpaModel{}, false
	}
	tokens := filepath.Join(dir, "tokens.txt")
	if !fileExists(tokens) {
		return sherpaModel{}, false
	}
	return sherpaModel{model: model, tokens: tokens}, true
}

// findSherpaModel 查找同时包含 .onnx 与 tokens.txt 的模型目录。
// 只有 onnx 而没有 tokens 的旧 Piper 模型不能用于 sherpa 合成。
func (e *localEngine) findSherpaModel(voice string) (sherpaModel, bool) {
	id := strings.TrimSuffix(filepath.Base(strings.TrimSpace(voice)), ".onnx")
	if id == "" || id != filepath.Base(id) {
		return sherpaModel{}, false
	}
	dirs := []string{
		filepath.Join(e.ttsDir(), "sherpa-models", "vits-piper-"+id),
		filepath.Join(e.ttsDir(), "sherpa-models", id),
		filepath.Join(e.ttsDir(), "models", id),
		filepath.Join(e.ttsDir(), id),
	}
	for _, dir := range dirs {
		if found, ok := modelInDir(dir, id); ok {
			return found, true
		}
	}
	var result sherpaModel
	var ok bool
	_ = filepath.WalkDir(e.ttsDir(), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || ok {
			return nil
		}
		if strings.EqualFold(filepath.Base(path), id+".onnx") {
			if found, matched := modelInDir(filepath.Dir(path), id); matched {
				result, ok = found, true
			}
		}
		return nil
	})
	return result, ok
}

// sherpaModelForVoice 只匹配用户选中的音色，不跨音色回退。
// 回退到别的模型会让英式男声被读成美式女声，语义错误应由上层按音色映射处理。
func (e *localEngine) sherpaModelForVoice(voice string) (sherpaModel, bool) {
	return e.findSherpaModel(voice)
}

// englishLexicon 返回英文 VITS 模型使用的发音词典；sherpa v2 不再内置 espeak 前端。
func (e *localEngine) englishLexicon(modelDir string) string {
	return firstExisting([]string{
		filepath.Join(e.ttsDir(), sherpaEnglishLexicon),
		filepath.Join(e.ttsDir(), "sherpa-models", sherpaEnglishLexicon),
		filepath.Join(modelDir, sherpaEnglishLexicon),
	})
}

// models 扫描 data/tts 下的 .onnx 模型，作为本地可选发音。
func (e *localEngine) models() []Voice {
	seen := map[string]bool{}
	var models []Voice
	root := e.ttsDir()
	// 只列出能被实际引擎使用的模型：Sherpa 需要同目录的 tokens.txt；
	// 旧 Piper 模型仅在尚未安装 Sherpa 引擎时作为兼容保留，避免下载不完整的
	// 历史文件出现在发音下拉里却无法合成。
	sherpaInstalled := e.sherpaBinary() != ""
	legacyPiper := !sherpaInstalled && e.binaryPath() != ""
	_ = filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return nil
		}
		if !strings.EqualFold(filepath.Ext(path), ".onnx") {
			return nil
		}
		id := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
		if id == "" || seen[id] {
			return nil
		}
		if _, ok := modelInDir(filepath.Dir(path), id); !ok && !legacyPiper {
			return nil
		}
		seen[id] = true
		// 内置模型用目录里的中文名展示，避免下拉里出现 en_US-lessac-medium 这类 ID。
		// 用户自行放入的其它模型不在目录中，回退到文件名。
		name := id
		if spec, ok := findVoiceSpec(id); ok {
			name = spec.Name
		}
		models = append(models, Voice{ID: id, Name: name, Engine: EngineLocal})
		return nil
	})
	sort.Slice(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	return models
}

// modelForVoice 只匹配用户选中的音色，不跨音色回退到默认模型。
func (e *localEngine) modelForVoice(voice string) string {
	id := strings.TrimSuffix(filepath.Base(strings.TrimSpace(voice)), ".onnx")
	if id == "" {
		return ""
	}
	for _, model := range e.models() {
		if strings.EqualFold(model.ID, id) {
			return e.findModelPath(model.ID)
		}
	}
	return ""
}

func (e *localEngine) findModelPath(id string) string {
	if id == "" || id != filepath.Base(id) {
		return ""
	}
	candidates := []string{
		filepath.Join(e.ttsDir(), "models", id+".onnx"),
		filepath.Join(e.ttsDir(), id+".onnx"),
		filepath.Join(e.ttsDir(), "piper-dist", id+".onnx"),
	}
	if path := firstExisting(candidates); path != "" {
		return path
	}
	var found string
	_ = filepath.WalkDir(e.ttsDir(), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || found != "" {
			return nil
		}
		if strings.EqualFold(filepath.Base(path), id+".onnx") {
			found = path
		}
		return nil
	})
	return found
}

// synthesize 优先用 Sherpa-ONNX（官方提供 arm64 预编译包），失败时再尝试 Piper。
func (e *localEngine) synthesize(ctx context.Context, text, voice string) ([]byte, error) {
	var errors []string
	if sherpa := e.sherpaBinary(); sherpa != "" {
		if model, ok := e.sherpaModelForVoice(voice); ok {
			audio, err := e.synthesizeSherpa(ctx, sherpa, model, text)
			if err == nil && len(audio) > 0 {
				return audio, nil
			}
			if err != nil {
				errors = append(errors, "Sherpa: "+err.Error())
			}
		}
	}
	if piper := e.binaryPath(); piper != "" {
		if model := e.modelForVoice(voice); model != "" {
			audio, err := e.synthesizePiper(ctx, piper, model, text)
			if err == nil && len(audio) > 0 {
				return audio, nil
			}
			if err != nil {
				errors = append(errors, "Piper: "+err.Error())
			}
		}
	}
	if len(errors) == 0 {
		errors = append(errors, "本地 TTS 尚未安装语音模型")
	}
	return nil, fmt.Errorf("%s", strings.Join(errors, "；"))
}

func (e *localEngine) synthesizePiper(ctx context.Context, binary, model, text string) ([]byte, error) {
	args := []string{"--model", model, "--output-raw"}
	if config := model + ".json"; fileExists(config) {
		args = append(args, "--config", config)
	}
	if espeak := e.espeakDataDir(binary); espeak != "" {
		args = append(args, "--espeak_data", espeak)
	}

	cmd := proc.CommandContext(ctx, binary, args...)
	cmd.Stdin = strings.NewReader(text + "\n")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	if runErr == nil && stdout.Len() > 0 {
		sampleRate, channels := readPiperAudioFormat(model)
		return wrapPCMAsWAV(stdout.Bytes(), sampleRate, channels)
	}
	if runErr != nil && !looksLikeUnknownOption(stderr.String()) {
		return nil, fmt.Errorf("%v: %s", runErr, summarizeProcessError(stderr.String()))
	}

	// 兼容不支持 --output-raw 的旧版 Piper：让它写临时 WAV，读完立即删除。
	audio, err := e.synthesizePiperFile(ctx, binary, model, text, args)
	if err != nil {
		if runErr != nil {
			return nil, fmt.Errorf("%v: %s", runErr, summarizeProcessError(stderr.String()))
		}
		return nil, err
	}
	return audio, nil
}

func (e *localEngine) synthesizePiperFile(ctx context.Context, binary, model, text string, baseArgs []string) ([]byte, error) {
	if err := os.MkdirAll(e.ttsDir(), 0o755); err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(e.ttsDir(), "piper-*.wav")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()
	defer func() { _ = os.Remove(tmpPath) }()

	args := make([]string, 0, len(baseArgs)+2)
	for _, arg := range baseArgs {
		if arg != "--output-raw" {
			args = append(args, arg)
		}
	}
	args = append(args, "--output_file", tmpPath)

	cmd := proc.CommandContext(ctx, binary, args...)
	cmd.Stdin = strings.NewReader(text + "\n")
	var stderr bytes.Buffer
	cmd.Stdout = &stderr
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("%v: %s", err, summarizeProcessError(stderr.String()))
	}
	return os.ReadFile(tmpPath)
}

func (e *localEngine) synthesizeSherpa(ctx context.Context, binary string, model sherpaModel, text string) ([]byte, error) {
	lexicon := e.englishLexicon(filepath.Dir(model.model))
	if lexicon == "" {
		return nil, fmt.Errorf("缺少 %s，请重新安装离线语音", sherpaEnglishLexicon)
	}
	if err := os.MkdirAll(e.ttsDir(), 0o755); err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(e.ttsDir(), "sherpa-*.wav")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()
	defer func() { _ = os.Remove(tmpPath) }()

	args := []string{
		"--vits-model=" + model.model,
		"--vits-tokens=" + model.tokens,
		"--vits-lexicon=" + lexicon,
		"--output-filename=" + tmpPath,
		text,
	}

	cmd := proc.CommandContext(ctx, binary, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("%v: %s", err, summarizeProcessError(stderr.String()))
	}
	return os.ReadFile(tmpPath)
}

func (e *localEngine) espeakDataDir(binary string) string {
	dirs := []string{
		filepath.Join(filepath.Dir(binary), "espeak-ng-data"),
		filepath.Join(e.ttsDir(), "piper-dist", "espeak-ng-data"),
		filepath.Join(e.ttsDir(), "piper-dist", "piper", "espeak-ng-data"),
		filepath.Join(e.ttsDir(), "espeak-ng-data"),
	}
	return firstExistingDir(dirs)
}

func readPiperAudioFormat(model string) (sampleRate, channels int) {
	sampleRate, channels = 22050, 1
	data, err := os.ReadFile(model + ".json")
	if err != nil {
		return
	}
	var cfg piperConfig
	if json.Unmarshal(data, &cfg) != nil {
		return
	}
	if cfg.Audio.SampleRate > 0 {
		sampleRate = cfg.Audio.SampleRate
	}
	if cfg.Audio.Channels > 0 {
		channels = cfg.Audio.Channels
	}
	return
}

func looksLikeUnknownOption(stderr string) bool {
	lower := strings.ToLower(stderr)
	for _, marker := range []string{"unknown option", "unrecognized", "invalid option", "unknown argument", "usage:"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func summarizeProcessError(stderr string) string {
	text := strings.TrimSpace(stderr)
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if len([]rune(line)) > 240 {
			line = string([]rune(line)[:240]) + "…"
		}
		return line
	}
	return "无错误输出"
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func firstExisting(paths []string) string {
	for _, path := range paths {
		if fileExists(path) {
			return path
		}
	}
	return ""
}

func firstExistingDir(paths []string) string {
	for _, path := range paths {
		if dirExists(path) {
			return path
		}
	}
	return ""
}
