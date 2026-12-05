package tts

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestWrapPCMAsWAV(t *testing.T) {
	pcm := []byte{1, 2, 3, 4}
	wav, err := wrapPCMAsWAV(pcm, 22050, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(wav) != 44+len(pcm) {
		t.Fatalf("WAV 长度 = %d, want %d", len(wav), 44+len(pcm))
	}
	if string(wav[:4]) != "RIFF" || string(wav[8:12]) != "WAVE" || string(wav[36:40]) != "data" {
		t.Fatalf("WAV 头不正确: %q", wav[:44])
	}
	if got := binary.LittleEndian.Uint32(wav[24:28]); got != 22050 {
		t.Fatalf("采样率 = %d", got)
	}
	if got := binary.LittleEndian.Uint32(wav[40:44]); got != uint32(len(pcm)) {
		t.Fatalf("data 长度 = %d", got)
	}
}

func TestWrapPCMRejectsEmpty(t *testing.T) {
	if _, err := wrapPCMAsWAV(nil, 22050, 1); err == nil {
		t.Fatal("空 PCM 应返回错误")
	}
}

func TestSecMSGECStableWithinFiveMinuteWindow(t *testing.T) {
	base := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	first := secMSGEC(base)
	second := secMSGEC(base.Add(4 * time.Minute))
	if first != second {
		t.Fatalf("同一 5 分钟窗口令牌应一致: %s != %s", first, second)
	}
	if len(first) != 81 || first != strings.ToUpper(first) || !strings.Contains(first, "-") {
		t.Fatalf("令牌格式不对: %q", first)
	}
	if third := secMSGEC(base.Add(6 * time.Minute)); third == first {
		t.Fatal("跨窗口后令牌应变化")
	}
}

func TestAudioPayload(t *testing.T) {
	header := []byte("Path:audio\r\n")
	message := make([]byte, 2+len(header)+3)
	binary.BigEndian.PutUint16(message[:2], uint16(len(header)))
	copy(message[2:], header)
	copy(message[2+len(header):], []byte{9, 8, 7})
	got := audioPayload(message)
	if string(got) != string([]byte{9, 8, 7}) {
		t.Fatalf("audioPayload = %v", got)
	}
	if audioPayload([]byte{1}) != nil {
		t.Fatal("过短消息应返回 nil")
	}
}

func TestBuildSSMLEscapesTextAndRestrictsVoice(t *testing.T) {
	ssml := buildSSML("A < B & C", normalizeEdgeVoice("bad'voice"))
	if !strings.Contains(ssml, "A &lt; B &amp; C") {
		t.Fatalf("文本未转义: %s", ssml)
	}
	if !strings.Contains(ssml, "name='"+DefaultEdgeVoice+"'") {
		t.Fatalf("非法 voice 未回退: %s", ssml)
	}
}

func TestSafeArchiveTargetRejectsTraversal(t *testing.T) {
	root := t.TempDir()
	if _, err := safeArchiveTarget(root, "../evil"); err == nil {
		t.Fatal("应拒绝 ../ 路径")
	}
	if _, err := safeArchiveTarget(root, "/etc/passwd"); err == nil {
		t.Fatal("应拒绝绝对路径")
	}
	got, err := safeArchiveTarget(root, "piper/espeak-ng-data/file")
	if err != nil {
		t.Fatalf("正常相对路径失败: %v", err)
	}
	if !strings.HasPrefix(got, root) {
		t.Fatalf("目标路径跑出 root: %s", got)
	}
}

func TestLocalModelsUseFriendlyNames(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	modelsDir := filepath.Join(dataDir, "tts", "models")
	if err := os.MkdirAll(modelsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// 内置模型 + 一个用户自行放入的未知模型，都带 tokens.txt 才是可用模型。
	for _, id := range []string{"en_US-lessac-medium", "en_US-amy-medium", "en_US-custom-medium"} {
		if err := os.WriteFile(filepath.Join(modelsDir, id+".onnx"), []byte("fake"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(modelsDir, "tokens.txt"), []byte("a 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	got := make(map[string]string)
	for _, model := range engine.models() {
		got[model.ID] = model.Name
	}
	want := map[string]string{
		"en_US-lessac-medium": "Lessac · 美式女声（推荐）",
		"en_US-amy-medium":    "Amy · 美式女声",
		"en_US-custom-medium": "en_US-custom-medium",
	}
	for id, wantName := range want {
		if got[id] != wantName {
			t.Errorf("模型 %s 名字 = %q, want %q", id, got[id], wantName)
		}
	}
}

// 没有 tokens.txt 的历史 onnx 无法交给 Sherpa，不应出现在发音列表里。
func TestLocalModelsHideUnusableOnnx(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	modelsDir := filepath.Join(dataDir, "tts", "models")
	if err := os.MkdirAll(modelsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	onnx := filepath.Join(modelsDir, "en_GB-alan-medium.onnx")
	if err := os.WriteFile(onnx, []byte("fake"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := engine.models(); len(got) != 0 {
		t.Fatalf("不可用模型不应列出: %+v", got)
	}
	if err := os.WriteFile(filepath.Join(modelsDir, "tokens.txt"), []byte("a 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := engine.models(); len(got) != 1 || got[0].ID != "en_GB-alan-medium" {
		t.Fatalf("补上 tokens.txt 后应列出模型: %+v", got)
	}
}

func TestSherpaAssetForPlatform(t *testing.T) {
	url, name, err := sherpaAssetForPlatform()
	if err != nil {
		t.Skipf("当前平台无自动安装资产: %v", err)
	}
	if !strings.HasPrefix(url, sherpaReleaseBase+sherpaVersion+"/") || !strings.HasSuffix(name, ".tar.bz2") {
		t.Fatalf("资产地址异常: %s %s", url, name)
	}
}

// sherpa 官方压缩包会带一层版本目录，安装器解压到 sherpa-dist 后
// 必须仍能找到 bin/sherpa-onnx-offline-tts。
func TestSherpaBinaryFoundInArchiveLayout(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	binDir := filepath.Join(dataDir, "tts", "sherpa-dist", "sherpa-onnx-v2.0.3-osx-arm64-shared", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	name := "sherpa-onnx-offline-tts"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	binary := filepath.Join(binDir, name)
	if err := os.WriteFile(binary, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := engine.sherpaBinary(); got != binary {
		t.Fatalf("sherpaBinary = %q, want %q", got, binary)
	}
}

// 只有 onnx 与 tokens.txt 同目录的模型才能交给 sherpa 合成。
func TestFindSherpaModelRequiresTokens(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	dir := filepath.Join(dataDir, "tts", "sherpa-models", "vits-piper-en_US-lessac-medium")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	onnx := filepath.Join(dir, "en_US-lessac-medium.onnx")
	if err := os.WriteFile(onnx, []byte("fake"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := engine.findSherpaModel("en_US-lessac-medium"); ok {
		t.Fatal("缺少 tokens.txt 时不应返回可用模型")
	}
	tokens := filepath.Join(dir, "tokens.txt")
	if err := os.WriteFile(tokens, []byte("a 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	model, ok := engine.findSherpaModel("en_US-lessac-medium")
	if !ok || model.model != onnx || model.tokens != tokens {
		t.Fatalf("findSherpaModel = %+v, ok=%v", model, ok)
	}
}

// 选中的本地音色缺失时不能跨音色回退，否则英式男声会被读成美式女声。
func TestSherpaModelForVoiceDoesNotFallBackToOtherVoice(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	dir := filepath.Join(dataDir, "tts", "sherpa-models", "vits-piper-en_US-lessac-medium")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"en_US-lessac-medium.onnx", "tokens.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("fake"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// 只装了 lessac，请求 alan 时必须失败，让上层走在线音色回退。
	if got, ok := engine.sherpaModelForVoice("en_GB-alan-medium"); ok {
		t.Fatalf("请求未安装的 alan 不应回退到其它模型，得到 %+v", got)
	}
	// 选中的音色存在时仍正常返回。
	if _, ok := engine.sherpaModelForVoice("en_US-lessac-medium"); !ok {
		t.Fatal("已安装的 lessac 应正常返回")
	}
}

func TestEdgeVoiceForLocalKeepsLanguageAndGender(t *testing.T) {
	cases := map[string]string{
		"en_GB-alan-medium":         "en-GB-RyanNeural",  // 英式男声
		"en_US-lessac-medium":       "en-US-JennyNeural", // 美式女声
		"en_US-amy-medium.onnx":     "en-US-JennyNeural", // 带扩展名
		"some/unknown/custom-voice": DefaultEdgeVoice,    // 未知音色回默认
	}
	for voice, want := range cases {
		if got := edgeVoiceForLocal(voice); got != want {
			t.Errorf("edgeVoiceForLocal(%q) = %q, want %q", voice, got, want)
		}
	}
}

// Piper 官方压缩包会把二进制放在 piper/ 子目录，安装器解压到 piper-dist 后
// 必须仍能找到 piper-dist/piper/piper，否则首次安装会被误判为失败。
func TestPiperBinaryFoundInArchiveLayout(t *testing.T) {
	dataDir := t.TempDir()
	engine := newLocalEngine(dataDir)
	binDir := filepath.Join(dataDir, "tts", "piper-dist", "piper")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	name := "piper"
	if runtime.GOOS == "windows" {
		name = "piper.exe"
	}
	binary := filepath.Join(binDir, name)
	if err := os.WriteFile(binary, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	espeakDir := filepath.Join(binDir, "espeak-ng-data")
	if err := os.MkdirAll(espeakDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := engine.binaryPath(); got != binary {
		t.Fatalf("binaryPath = %q, want %q", got, binary)
	}
	if got := engine.espeakDataDir(binary); got != espeakDir {
		t.Fatalf("espeakDataDir = %q", got)
	}
}
