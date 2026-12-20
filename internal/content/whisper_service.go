package content

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"aling-go/internal/config"
	"aling-go/internal/proc"
	"aling-go/internal/system"
	"aling-go/internal/tools"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type whisperProgress struct {
	Progress int    `json:"progress"`
	Status   string `json:"status"`
	// Key 对应字幕事件的 key，供前端过滤切换媒体后的旧任务进度。
	// 老调用方可能不传，前端应把空 key 视为不过滤。
	Key string `json:"key,omitempty"`
	// Metrics 为分段识别的阶段与性能指标；整文件/平台转录不携带，前端保持旧行为。
	Metrics *whisperMetrics `json:"metrics,omitempty"`
}

var whisperModels = []struct {
	Name   string
	File   string
	Size   string
	SHA256 string
}{
	{"tiny", "ggml-tiny.bin", "75MB", "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21"},
	{"base", "ggml-base.bin", "142MB", "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"},
	{"small", "ggml-small.bin", "466MB", "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"},
	{"turbo", "ggml-large-v3-turbo.bin", "1.6GB", "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69"},
	{"large", "ggml-large-v3.bin", "3.1GB", "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2"},
}

// 下载源按优先级排序，逐一尝试；失败或取消保留 tmp，下次下载从头覆盖
var whisperModelSources = []struct {
	Name string
	Base string
}{
	{"hf-mirror", "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main"},
	{"huggingface", "https://huggingface.co/ggerganov/whisper.cpp/resolve/main"},
}

type WhisperModelInfo struct {
	Name       string `json:"name"`
	File       string `json:"file"`
	Size       string `json:"size"`
	Downloaded bool   `json:"downloaded"`
}

type WhisperDownloadProgress struct {
	Model    string `json:"model"`
	Progress int    `json:"progress"`
}

type WhisperService struct {
	app     *application.App
	dataDir string
	store   *config.Store
	// cfgMu 保护 modelFile 与 whisperLang：UI goroutine 写入、转录 goroutine 读取
	cfgMu       sync.RWMutex
	modelFile   string
	whisperLang string
	dlMu        sync.Mutex
	dlActive    bool
	dlCancel    context.CancelFunc
	dlProgress  int
	dlModel     string

	// tasks 按事件 key 记录正在运行的转录，用于切换媒体/重新转录时取消旧任务。
	tasksMu sync.Mutex
	tasks   map[string]*whisperTask
}

type whisperTask struct {
	cancel context.CancelFunc
	paused atomic.Bool
	key    string
	// playPosition 是转录启动时的播放头位置（秒），用于计算滞后与优先识别窗口。
	playPosition float64
}

func NewWhisperService(app *application.App, dataDir string, store *config.Store) *WhisperService {
	s := &WhisperService{
		app:         app,
		dataDir:     dataDir,
		store:       store,
		modelFile:   "ggml-tiny.bin",
		whisperLang: "auto",
		dlProgress:  -1,
	}
	st := store.Settings()
	if st.WhisperModel != "" {
		s.modelFile = st.WhisperModel
	}
	if st.WhisperLang != "" {
		s.whisperLang = st.WhisperLang
	}
	return s
}

func (s *WhisperService) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	return nil
}
func (s *WhisperService) ServiceShutdown() error { return nil }

// --- Transcribe ---

// Transcribe 转录本地文件。本地媒体走分段流水线：首段优先、按窗口识别、重叠去重；
// 无法取得时长时回退到整文件转录。增量事件的 key 为文件路径（供前端过滤）。
//
// 失败时返回 error：Wails 会把绑定方法的 error 变成前端 promise 的 reject，
// 这是失败原因唯一能到达界面的通道 —— 发布版不写日志，Windows 上也没有控制台，
// 只记日志会让“转录失败”和“没识别到语音”在界面上完全一样。
func (s *WhisperService) Transcribe(filePath string) ([]SubtitleItem, error) {
	return s.TranscribeAt(filePath, 0)
}

// TranscribeAt 与 Transcribe 相同，但传入启动时的播放头位置（秒）：
// 优先识别该位置附近的窗口，并用它计算进度事件里的滞后秒数。
// 已缓存窗口直接复用，只识别未覆盖区间。
func (s *WhisperService) TranscribeAt(filePath string, playPosition float64) ([]SubtitleItem, error) {
	ctx, task := s.beginTask(filePath)
	defer s.finishTask(task)
	task.playPosition = playPosition
	return s.transcribeSegmented(ctx, task, filePath, filePath, false)
}

// Retranscribe 显式覆盖模式：忽略该媒体在当前模型/语言下的窗口缓存，重新识别全部区间。
// 前端「重新转录」按钮使用；普通转录走 Transcribe/TranscribeAt 的补全策略。
func (s *WhisperService) Retranscribe(filePath string) ([]SubtitleItem, error) {
	return s.RetranscribeAt(filePath, 0)
}

func (s *WhisperService) RetranscribeAt(filePath string, playPosition float64) ([]SubtitleItem, error) {
	ctx, task := s.beginTask(filePath)
	defer s.finishTask(task)
	task.playPosition = playPosition
	return s.transcribeSegmented(ctx, task, filePath, filePath, true)
}

// TranscribeWithKey 转录文件，但用自定义 key 作为事件标识。
// 播客/在线视频等场景下，实际转的是临时 WAV 文件，但前端用原始 URL 过滤事件，
// 因此需要把原始标识作为 key 穿透下去。
func (s *WhisperService) TranscribeWithKey(filePath, key string) ([]SubtitleItem, error) {
	ctx, task := s.beginTask(key)
	defer s.finishTask(task)
	return s.transcribeFile(ctx, filePath, key, true)
}

// TranscribePreparedWav 转录已经按 Whisper 要求转好的 16kHz 单声道 WAV，
// 跳过 extractAudio 的再次解码与临时缓存。调用方需保证 WAV 格式符合要求。
func (s *WhisperService) TranscribePreparedWav(wavPath, key string) ([]SubtitleItem, error) {
	ctx, task := s.beginTask(key)
	defer s.finishTask(task)
	return s.transcribeFile(ctx, wavPath, key, false)
}

// CancelTranscription 取消指定 key 的转录任务。Wails 绑定暴露给前端，
// 切换媒体/关闭文件时调用，真正终止后端的 ffmpeg 与 whisper 子进程。
func (s *WhisperService) CancelTranscription(key string) {
	s.tasksMu.Lock()
	task := s.tasks[key]
	s.tasksMu.Unlock()
	if task != nil {
		s.app.Logger.Debug("CancelTranscription", "key", key)
		task.cancel()
	}
}

// SetTranscriptionPaused 暂停/恢复排队中的窗口。已在识别的窗口会跑完，
// 暂停只阻止下一个窗口开始，避免把正在写的 JSON 截断。
func (s *WhisperService) SetTranscriptionPaused(key string, paused bool) {
	s.tasksMu.Lock()
	task := s.tasks[key]
	s.tasksMu.Unlock()
	if task != nil {
		s.app.Logger.Debug("SetTranscriptionPaused", "key", key, "paused", paused)
		task.paused.Store(paused)
	}
}

// beginTask 注册当前任务；同一 key 的旧任务会被取消，避免两个转录同时写字幕。
// finish 只在任务仍是当前任务时注销，防止旧任务清理掉新任务的注册。
func (s *WhisperService) beginTask(key string) (context.Context, *whisperTask) {
	s.tasksMu.Lock()
	if prev := s.tasks[key]; prev != nil {
		prev.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	task := &whisperTask{cancel: cancel, key: key}
	if s.tasks == nil {
		s.tasks = make(map[string]*whisperTask)
	}
	s.tasks[key] = task
	s.tasksMu.Unlock()
	return ctx, task
}

// finishTask 取消任务并从注册表移除。只有当前任务仍占用该 key 时才删除，
// 避免旧任务收尾时注销新任务的注册。
func (s *WhisperService) finishTask(t *whisperTask) {
	t.cancel()
	s.tasksMu.Lock()
	if s.tasks[t.key] == t {
		delete(s.tasks, t.key)
	}
	s.tasksMu.Unlock()
}

// waitIfPaused 在窗口边界等待恢复；取消优先于暂停，保证切媒体时能立即退出。
func (t *whisperTask) waitIfPaused(ctx context.Context) error {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for t.paused.Load() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
	return nil
}

// emitProgress 发送带 key 的进度事件；没有 app 的测试实例直接跳过。
func (s *WhisperService) emitProgress(key string, progress int, status string, metrics *whisperMetrics) {
	if s.app == nil || s.app.Event == nil {
		return
	}
	s.app.Event.Emit("whisper:progress", whisperProgress{
		Key: key, Progress: progress, Status: status, Metrics: metrics,
	})
}

// transcribeSegmented 按窗口识别本地媒体。窗口按覆盖顺序处理，不排队等待整份解码；
// 相邻窗口的重叠区间按绝对时间戳去重。时长探测失败时回退到整文件转录。
// overwrite 为 true 时忽略窗口缓存（重新转录），否则只识别未缓存区间。
func (s *WhisperService) transcribeSegmented(ctx context.Context, task *whisperTask, filePath, key string, overwrite bool) ([]SubtitleItem, error) {
	s.app.Logger.Debug("Transcribe segmented", "filePath", filePath, "key", key, "overwrite", overwrite)
	stats := newWhisperStats()
	prepareStart := time.Now()
	duration, ok := probeMediaDuration(ctx, s.dataDir, s.app.Logger, filePath)
	windows := planWhisperWindows(duration, whisperWindowDuration, whisperWindowOverlap)
	if !ok || len(windows) == 0 {
		s.app.Logger.Debug("Transcribe segmented fallback to whole file", "duration", duration)
		return s.transcribeFile(ctx, filePath, key, true)
	}
	defer cleanAudioWindows(s.dataDir, filePath)

	// 缓存签名绑定媒体与识别参数；模型/语言/窗口参数变化会落到不同目录。
	sig := whisperCacheSignature{
		MediaID: filePath,
		Model:   s.currentModelFile(),
		Lang:    s.currentWhisperLang(),
		Window:  whisperWindowDuration,
		Overlap: whisperWindowOverlap,
	}
	cache := newWhisperWindowCache(s.dataDir, sig)
	if overwrite {
		cache.clear()
	}

	// 先用缓存字幕充实 deduper：重复转录/断点恢复时，界面能立即拿到已识别内容。
	// 缓存命中不计入首段延迟——那个指标衡量的是本次真实识别的出字速度。
	deduper := newWhisperDeduper(0.2)
	for _, item := range cache.all(windows) {
		deduper.add(item)
	}
	cached := deduper.snapshot()
	if len(cached) > 0 {
		s.emitSegments(key, cached, false)
		writeWholeSubtitleCache(s.dataDir, filePath, cached)
	}

	stats.addAudioPrepare(time.Since(prepareStart))
	pending := cache.missing(windows)
	stats.cacheHits = len(windows) - len(pending)
	stats.cacheMisses = len(pending)
	// 快进启动：优先识别播放头附近窗口；缓存命中的窗口已经是「识别完」的状态。
	pending = orderWindowsByPosition(pending, task.playPosition)

	// covered 以窗口起点记录已识别（含缓存命中）的窗口，用于计算播放头处的真实滞后。
	covered := make(map[float64]bool, len(windows))
	pendingStarts := make(map[float64]bool, len(pending))
	for _, win := range pending {
		pendingStarts[win.StartTime] = true
	}
	for _, win := range windows {
		if !pendingStarts[win.StartTime] {
			covered[win.StartTime] = true
		}
	}

	stage := whisperStageLoading
	if len(cached) > 0 {
		stage = whisperStageStreaming
	}
	emit := func(progress int, recognizedUntil float64) {
		s.emitProgress(key, progress, "transcribing", ptrMetrics(stats.snapshot(stage, recognizedUntil, task.playPosition)))
	}
	recognizedUntil := continuousCoveredUntil(windows, covered, task.playPosition)
	emit(0, recognizedUntil)

	for i, win := range pending {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := task.waitIfPaused(ctx); err != nil {
			return nil, err
		}
		prepStart := time.Now()
		wavPath, err := extractAudioWindow(ctx, s.dataDir, s.app.Logger, filePath, win)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, s.transcriptionError(err, true)
		}
		stats.addAudioPrepare(time.Since(prepStart))
		stage = whisperStageFirst
		if len(cached) > 0 || i > 0 {
			stage = whisperStageStreaming
		}
		s.emitProgress(key, i*100/len(pending), "transcribing", ptrMetrics(stats.snapshot(stage, recognizedUntil, task.playPosition)))

		// GPU 失败重试前要丢掉当前窗口已推送的增量，并把前面窗口的结果补回去，
		// 否则 GPU/CPU 两次结果会在前端短暂混在一起。before 在本窗口开始识别前记录，
		// truncate 只撤销本窗口的残留，保留之前窗口与前序缓存的内容。
		before := deduper.len()
		onReset := func() {
			deduper.truncate(before)
			s.emitSegments(key, nil, true)
			if snapshot := deduper.snapshot(); len(snapshot) > 0 {
				s.emitSegments(key, snapshot, false)
			}
		}
		// 当前窗口在整体进度里占的区间：窗口内百分比按此区间线性映射。
		winFrom := i * 100 / len(pending)
		winTo := (i + 1) * 100 / len(pending)
		opts := whisperRunOptions{
			Key: key, Offset: win.StartTime, Deduper: deduper, OnFirstSegment: stats.markFirstSegment,
			MapProgress: func(p int) int {
				if p < 0 {
					p = 0
				} else if p > 100 {
					p = 100
				}
				return winFrom + p*(winTo-winFrom)/100
			},
		}
		recognizeStart := time.Now()
		items, err := s.runWhisperWithFallback(ctx, wavPath, opts, onReset)
		_ = os.Remove(wavPath)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, s.transcriptionError(err, false)
		}
		stats.addWindow(time.Since(recognizeStart), win.Duration)
		if err := cache.save(win, items); err != nil {
			s.app.Logger.Warn("save whisper window cache", "error", err, "start", win.StartTime)
		}
		covered[win.StartTime] = true
		recognizedUntil = continuousCoveredUntil(windows, covered, task.playPosition)
		snapshot := deduper.snapshot()
		writeWholeSubtitleCache(s.dataDir, filePath, snapshot)
		stage = whisperStageStreaming
		emit((i+1)*100/len(pending), recognizedUntil)
	}
	emit(100, duration)
	return deduper.snapshot(), nil
}

// emitSegments 发送字幕增量/重置事件；没有 app 的测试实例跳过。
func (s *WhisperService) emitSegments(key string, items []SubtitleItem, reset bool) {
	if s.app == nil || s.app.Event == nil {
		return
	}
	s.app.Event.Emit("whisper:segments", whisperSegmentsEvent{Key: key, Items: items, Reset: reset})
}

func ptrMetrics(m whisperMetrics) *whisperMetrics { return &m }

// runWhisperWithFallback 先尝试 GPU，失败则改用 CPU 重试。
// offset 是窗口在媒体中的绝对起点，用于把窗口内时间戳换算为绝对时间。
func (s *WhisperService) runWhisperWithFallback(ctx context.Context, wavPath string, opts whisperRunOptions, onReset func()) ([]SubtitleItem, error) {
	items, err := s.runWhisper(ctx, wavPath, opts)
	if err == nil {
		return items, nil
	}
	if ctx.Err() != nil {
		return nil, err
	}
	s.app.Logger.Info("GPU transcription failed, retrying without GPU", "error", err)
	if onReset != nil {
		onReset()
	} else {
		s.app.Event.Emit("whisper:segments", whisperSegmentsEvent{Key: opts.Key, Reset: true})
	}
	return s.runWhisper(ctx, wavPath, opts, "-ng")
}

// transcribeFile 转录整份文件；extract 为 true 时先用 ffmpeg 解出 16kHz 单声道 WAV。
func (s *WhisperService) transcribeFile(ctx context.Context, filePath, key string, extract bool) ([]SubtitleItem, error) {
	s.app.Logger.Debug("Transcribe start", "filePath", filePath, "key", key, "extract", extract)
	wavPath := filePath
	decodeFailed := false
	if extract {
		wavPath = extractAudio(ctx, s.dataDir, s.app.Logger, filePath)
		s.app.Logger.Debug("Transcribe wavPath", "wavPath", wavPath)
		// ffmpeg 解不出音频时仍把原文件交给 whisper 试一次（来源本身可能就是 16kHz WAV），
		// 但要记下这个前提：失败时原因多半是解码而不是识别。
		if wavPath == "" {
			s.app.Logger.Debug("Transcribe extractAudio returned empty, using original file")
			decodeFailed = true
			wavPath = filePath
		}
	}
	items, err := s.runWhisperWithFallback(ctx, wavPath, whisperRunOptions{Key: key}, nil)
	if err != nil {
		return nil, s.transcriptionError(err, decodeFailed)
	}
	return items, nil
}

// transcriptionError 记录失败原因，并补上“解码失败”这个前置环节的信息：
// ffmpeg 没转出 WAV 时，whisper 的报错只会是读不了音频，看不出问题出在解码。
func (s *WhisperService) transcriptionError(err error, decodeFailed bool) error {
	s.app.Logger.Info("Transcription failed", "error", err, "decodeFailed", decodeFailed)
	return wrapTranscriptionError(err, decodeFailed)
}

// wrapTranscriptionError 是 transcriptionError 的纯函数部分，便于单测。
func wrapTranscriptionError(err error, decodeFailed bool) error {
	if err == nil || !decodeFailed {
		return err
	}
	return fmt.Errorf("音频解码失败（ffmpeg 未能转出 WAV）: %w", err)
}

// summarizeStderr 把 whisper 的 stderr 压成可直接展示的短摘要。
// whisper 的进度是覆盖式输出（`\r` 不换行），整段拼进错误消息会变成一大段重复文本；
// 而错误消息现在会作为前端 promise 的 reject 弹给用户，长度必须有界。
func summarizeStderr(text string) string {
	const (
		maxLines = 6
		maxWidth = 200
	)
	lines := make([]string, 0, maxLines)
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r", "\n"), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			if runes := []rune(line); len(runes) > maxWidth {
				line = string(runes[:maxWidth]) + "…"
			}
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return strings.Join(lines, " | ")
}

// whisperRunOptions 是一次 whisper 调用的配置。
// deduper 非空时，stdout 增量在推送前先按绝对时间戳去重（分段流水线用）；
// 整文件转录传 nil，保持原有逐条推送行为。
type whisperRunOptions struct {
	Key            string
	Offset         float64
	Deduper        *whisperDeduper
	OnFirstSegment func()
	// MapProgress 把 whisper 的窗口内百分比映射到整体进度（分段流水线用）；
	// nil 时原样透传，整文件转录保持 0-100 的原始语义。
	MapProgress func(int) int
}

// runWhisper 执行一次 whisper-sidecar，key 用于事件分发。
// options.Offset 是窗口起点，用于把窗口内时间戳换算成媒体中的绝对时间；整文件转录传 0。
// 返回值始终以最终 JSON 为权威；同时通过 whisper:segments 事件增量推送。
func (s *WhisperService) runWhisper(ctx context.Context, wavPath string, opts whisperRunOptions, extraArgs ...string) ([]SubtitleItem, error) {
	sidecar := s.findWhisperSidecar()
	if sidecar == "" {
		return nil, fmt.Errorf("未找到本地转录组件 whisper-sidecar，发布版请重新安装应用，开发环境请运行 make sidecar")
	}

	modelPath := s.modelPath()
	outDir := filepath.Join(s.dataDir, "temp-transcript")
	if err := os.MkdirAll(outDir, 0755); err != nil {
		return nil, fmt.Errorf("创建转录临时目录失败: %w", err)
	}
	// 输出文件名必须包含窗口起点，否则分段识别时后一个窗口会覆盖前一个窗口的 JSON。
	outFile := filepath.Join(outDir, fmt.Sprintf("%s-%d", md5Hash(opts.Key), int64(opts.Offset*1000)))
	// 上一次失败的残留会让下面的读取误判为成功
	_ = os.Remove(outFile + ".json")

	requestedLang := s.currentWhisperLang()
	args := []string{"-f", wavPath, "-m", modelPath, "-oj", "-of", outFile, "-pp", "-l", requestedLang}
	args = append(args, extraArgs...)
	cmd := proc.CommandContext(ctx, sidecar, args...)
	s.app.Logger.Debug("Transcribe cmd", "cmd", cmd.String())

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("读取 whisper 输出失败: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, fmt.Errorf("读取 whisper 日志失败: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("启动 whisper 失败: %w", err)
	}

	var (
		stderrMu    sync.Mutex
		stderrLines []string
		readDone    sync.WaitGroup
		langTracker whisperLanguageTracker
	)
	readDone.Add(2)

	// stderr: 进度条 + 系统信息
	go func() {
		defer readDone.Done()
		scanner := bufio.NewScanner(stderr)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for scanner.Scan() {
			line := scanner.Text()
			stderrMu.Lock()
			stderrLines = append(stderrLines, line)
			stderrMu.Unlock()
			if lang, ok := parseWhisperDetectedLanguage(line); ok {
				langTracker.set(lang)
			}
			if strings.Contains(line, "%") {
				parts := strings.Fields(line)
				for _, p := range parts {
					if strings.HasSuffix(p, "%") {
						pct := strings.TrimSuffix(p, "%")
						var prog int
						if _, err := fmt.Sscanf(pct, "%d", &prog); err == nil {
							// 分段模式下 whisper 的 0-100 是「当前窗口内」的进度，
							// 直接下发会和窗口级整体进度互相覆盖，导致界面百分比来回跳。
							if opts.MapProgress != nil {
								prog = opts.MapProgress(prog)
							}
							s.app.Event.Emit("whisper:progress",
								whisperProgress{
									Progress: prog,
									Status:   "transcribing",
									Key:      opts.Key,
								})
						}
					}
				}
			}
		}
	}()

	// stdout: 逐 segment 增量输出，格式 "[hh:mm:ss.mmm --> hh:mm:ss.mmm]  text"
	go func() {
		defer readDone.Done()
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		var count int
		for scanner.Scan() {
			line := scanner.Text()
			if item, ok := parseWhisperSegmentLine(line); ok {
				count++
				item.Text = normalizeByLanguage(item.Text, langTracker.language(requestedLang))
				absolute := shiftWhisperItems([]SubtitleItem{item}, opts.Offset)[0]
				s.app.Logger.Debug("whisper segment streamed", "n", count, "start", absolute.StartTime)
				// 分段流水线里先查重再推送：重叠区的同一句只显示一次。
				if opts.Deduper != nil && !opts.Deduper.add(absolute) {
					continue
				}
				if opts.OnFirstSegment != nil {
					opts.OnFirstSegment()
				}
				s.app.Event.Emit("whisper:segments", whisperSegmentsEvent{
					Key:   opts.Key,
					Items: []SubtitleItem{absolute},
				})
			}
		}
		if count == 0 {
			s.app.Logger.Warn("whisper stdout produced no parseable segments")
		}
	}()

	// StderrPipe/StdoutPipe 文档要求读完管道后才能调用 Wait
	readDone.Wait()
	waitErr := cmd.Wait()

	data, err := os.ReadFile(outFile + ".json")
	if err != nil {
		stderrMu.Lock()
		stderrText := strings.Join(stderrLines, "\n")
		stderrMu.Unlock()
		if stderrText != "" {
			// 完整 stderr 只进日志；错误消息会一路弹到界面上，必须压成短摘要
			s.app.Logger.Debug("whisper stderr", "text", stderrText)
			return nil, fmt.Errorf("whisper 退出异常（%v），stderr: %s", waitErr, summarizeStderr(stderrText))
		}
		return nil, fmt.Errorf("whisper 退出异常（%v），sidecar: %s", waitErr, sidecar)
	}

	result, err := parseWhisperJSON(data, opts.Offset, langTracker.language(requestedLang))
	if err != nil {
		return nil, fmt.Errorf("解析 whisper 输出失败: %w", err)
	}
	_ = os.Remove(outFile + ".json")
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	return result, nil
}

type whisperJSONOutput struct {
	Result struct {
		Language string `json:"language"`
	} `json:"result"`
	Transcription []struct {
		Offsets struct {
			From int `json:"from"`
			To   int `json:"to"`
		} `json:"offsets"`
		Text string `json:"text"`
	} `json:"transcription"`
}

// parseWhisperJSON 把 whisper-cli 的最终 JSON 转成字幕条目。
// 语言优先取 result.language；缺失时用调用方提供的 fallback 语言。
func parseWhisperJSON(data []byte, offset float64, fallbackLang string) ([]SubtitleItem, error) {
	var out whisperJSONOutput
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	lang := out.Result.Language
	if lang == "" {
		lang = fallbackLang
	}
	result := make([]SubtitleItem, 0, len(out.Transcription))
	for i, ss := range out.Transcription {
		result = append(result, SubtitleItem{
			ID:        i + 1,
			StartTime: float64(ss.Offsets.From)/1000 + offset,
			EndTime:   float64(ss.Offsets.To)/1000 + offset,
			Text:      strings.TrimSpace(ss.Text),
		})
	}
	return normalizeSubtitleItems(result, lang), nil
}

// whisperLanguageTracker 保存本次 whisper 运行自动检测到的语言。
// stderr 的检测行先于解码输出，stdout 和最终 JSON 都通过它决定是否繁转简。
type whisperLanguageTracker struct {
	mu       sync.RWMutex
	detected string
}

func (t *whisperLanguageTracker) set(lang string) {
	lang = strings.ToLower(strings.TrimSpace(lang))
	if lang == "" {
		return
	}
	t.mu.Lock()
	t.detected = lang
	t.mu.Unlock()
}

// language 在用户显式指定语言时优先返回它；auto 时返回检测结果，未检测到则原样返回。
func (t *whisperLanguageTracker) language(requested string) string {
	requested = strings.ToLower(strings.TrimSpace(requested))
	if requested != "" && requested != "auto" {
		return requested
	}
	t.mu.RLock()
	detected := t.detected
	t.mu.RUnlock()
	if detected != "" {
		return detected
	}
	return requested
}

// parseWhisperDetectedLanguage 从 whisper 的 stderr 行中提取自动检测语言。
func parseWhisperDetectedLanguage(line string) (string, bool) {
	const marker = "auto-detected language:"
	idx := strings.Index(strings.ToLower(line), marker)
	if idx < 0 {
		return "", false
	}
	rest := strings.TrimSpace(line[idx+len(marker):])
	if rest == "" {
		return "", false
	}
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		return "", false
	}
	return strings.ToLower(fields[0]), true
}

// whisperSegmentsEvent 是 whisper:segments 事件载荷：增量推送时只包含一条，
// 用数组是为了将来支持一次多条；key 用于前端过滤掉切换文件后的过期事件；
// Reset 用于通知前端清空当前 key 已接收的增量。
type whisperSegmentsEvent struct {
	Key   string         `json:"key"`
	Items []SubtitleItem `json:"items"`
	// Reset 为 true 表示丢弃该 key 已推送的增量（例如 GPU 失败后改用 CPU 重试）。
	Reset bool `json:"reset,omitempty"`
}

// parseWhisperSegmentLine 解析 whisper-cli stdout 的单行输出。
// 格式固定为 "[hh:mm:ss.mmm --> hh:mm:ss.mmm]  text content"，
// 不匹配或文本为空时返回 ok=false，调用方应忽略该日志行。
func parseWhisperSegmentLine(line string) (SubtitleItem, bool) {
	line = strings.TrimRight(line, "\r\n")
	if !strings.HasPrefix(line, "[") {
		return SubtitleItem{}, false
	}
	// 时间戳格式 hh:mm:ss.mmm，中间以 " --> " 分隔
	rest := line[1:]
	end := strings.Index(rest, "]")
	if end < 0 {
		return SubtitleItem{}, false
	}
	timestamps := strings.TrimSpace(rest[:end])
	text := strings.TrimSpace(rest[end+1:])
	if text == "" {
		return SubtitleItem{}, false
	}
	parts := strings.SplitN(timestamps, "-->", 2)
	if len(parts) != 2 {
		return SubtitleItem{}, false
	}
	start, ok1 := parseWhisperTimestamp(strings.TrimSpace(parts[0]))
	endTs, ok2 := parseWhisperTimestamp(strings.TrimSpace(parts[1]))
	if !ok1 || !ok2 {
		return SubtitleItem{}, false
	}
	return SubtitleItem{
		StartTime: start,
		EndTime:   endTs,
		Text:      text,
	}, true
}

// parseWhisperTimestamp 解析 hh:mm:ss.mmm 为秒数。精度只到毫秒，多余的小数会被丢弃。
func parseWhisperTimestamp(ts string) (float64, bool) {
	ts = strings.TrimSpace(ts)
	if ts == "" {
		return 0, false
	}
	// 允许 "." 或 "," 作为毫秒分隔符（SRT 用 ","，whisper stdout 用 "."）
	ts = strings.Replace(ts, ",", ".", 1)
	var h, m int
	var s float64
	if _, err := fmt.Sscanf(ts, "%d:%d:%f", &h, &m, &s); err != nil {
		return 0, false
	}
	if m < 0 || m >= 60 || s < 0 || s >= 60 {
		return 0, false
	}
	return float64(h)*3600 + float64(m)*60 + s, true
}

// --- Whisper status / model ---

func (s *WhisperService) WhisperStatus() WhisperStatus {
	modelFile := s.currentModelFile()
	_, err := os.Stat(filepath.Join(s.dataDir, "whisper-models", modelFile))
	return WhisperStatus{
		Loaded:  err == nil,
		Loading: false,
		Model:   modelFile,
	}
}

func (s *WhisperService) SetWhisperModel(name string) {
	modelFile := s.modelFileFor(name)
	s.cfgMu.Lock()
	s.modelFile = modelFile
	s.cfgMu.Unlock()
	if err := s.store.UpdateSettings(func(st *config.Settings) {
		st.WhisperModel = modelFile
	}); err != nil {
		s.app.Logger.Warn("save whisper model", "error", err)
	}
}

func (s *WhisperService) GetWhisperLang() string {
	return s.currentWhisperLang()
}

func (s *WhisperService) SetWhisperLang(lang string) {
	s.cfgMu.Lock()
	s.whisperLang = lang
	s.cfgMu.Unlock()
	if err := s.store.UpdateSettings(func(st *config.Settings) {
		st.WhisperLang = lang
	}); err != nil {
		s.app.Logger.Warn("save whisper lang", "error", err)
	}
}

func (s *WhisperService) ListWhisperModels() []WhisperModelInfo {
	modelDir := filepath.Join(s.dataDir, "whisper-models")
	list := make([]WhisperModelInfo, 0, len(whisperModels))
	for _, m := range whisperModels {
		_, err := os.Stat(filepath.Join(modelDir, m.File))
		list = append(list, WhisperModelInfo{
			Name:       m.Name,
			File:       m.File,
			Size:       m.Size,
			Downloaded: err == nil,
		})
	}
	return list
}

// --- Model download ---

func (s *WhisperService) DownloadWhisperModel(modelName string) error {
	s.dlMu.Lock()
	if s.dlActive {
		s.dlMu.Unlock()
		return fmt.Errorf("download already in progress")
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.dlActive = true
	s.dlCancel = cancel
	s.dlModel = modelName
	s.dlProgress = 0
	s.dlMu.Unlock()

	cleanup := func() {
		cancel()
		s.dlMu.Lock()
		s.dlActive = false
		s.dlCancel = nil
		s.dlProgress = -1
		s.dlModel = ""
		s.dlMu.Unlock()
	}
	defer cleanup()

	modelFile := s.modelFileFor(modelName)
	urls := make([]string, 0, len(whisperModelSources))
	for _, src := range whisperModelSources {
		urls = append(urls, src.Base+"/"+modelFile)
	}
	fetch := func(url, tmpPath string) error {
		s.app.Logger.Info("downloading whisper model", "url", url, "model", modelName)
		if err := s.downloadFromURL(ctx, url, tmpPath); err != nil {
			if ctx.Err() != nil {
				return err
			}
			s.app.Logger.Info("download attempt failed", "url", url, "error", err)
			return err
		}
		return nil
	}
	return s.downloadModel(ctx, modelName, urls, fetch)
}

// CancelDownloadWhisperModel 取消正在进行的模型下载。没有下载任务时是空操作。
// 取消后临时文件仍留在磁盘上，下次下载会被从头覆盖。
func (s *WhisperService) CancelDownloadWhisperModel() {
	s.dlMu.Lock()
	cancel := s.dlCancel
	s.dlMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// downloadHTTPError 携带 HTTP 状态码，让下载逻辑能区分瞬时故障（429/5xx）
// 和永久性错误（404 等）。前者值得在同一源上重试，后者应尽快切下一个源。
type downloadHTTPError struct {
	statusCode int
	status     string
}

func (e *downloadHTTPError) Error() string {
	return "unexpected status: " + e.status
}

// isTransientDownloadError 判断是否为可重试的瞬时故障。
func isTransientDownloadError(err error) bool {
	var httpErr *downloadHTTPError
	if !errors.As(err, &httpErr) {
		return false
	}
	return httpErr.statusCode == http.StatusTooManyRequests || httpErr.statusCode >= http.StatusInternalServerError
}

// downloadModel 依次尝试各个下载地址。只有校验通过且重命名成功后才会切换当前模型，
// 避免下载失败后 WhisperStatus 与转录仍指向一个不存在的模型文件。
// 单个源遇到 429/5xx 这类瞬时故障时，先在同一源上退避重试，重试耗尽才切下一个源，
// 避免一次偶发限流就把用户甩到更慢的兜底源（官方源走代理会被甩到海外 CDN）。
func (s *WhisperService) downloadModel(ctx context.Context, modelName string, urls []string, fetch func(url, tmpPath string) error) error {
	modelFile := s.modelFileFor(modelName)
	modelDir := filepath.Join(s.dataDir, "whisper-models")
	_ = os.MkdirAll(modelDir, 0755)
	modelPath := filepath.Join(modelDir, modelFile)
	tmpPath := modelPath + ".tmp"

	var lastErr error
	for _, url := range urls {
		if err := ctx.Err(); err != nil {
			return err
		}
		fetchErr := s.fetchWithRetry(ctx, url, tmpPath, fetch)
		if fetchErr != nil {
			if ctx.Err() != nil {
				return fetchErr
			}
			lastErr = fetchErr
			continue
		}
		if err := verifyModelSHA256(tmpPath, modelFile); err != nil {
			_ = os.Remove(tmpPath)
			return err
		}
		if err := os.Rename(tmpPath, modelPath); err != nil {
			return err
		}
		s.cfgMu.Lock()
		s.modelFile = modelFile
		s.cfgMu.Unlock()
		return nil
	}
	return fmt.Errorf("all download sources failed: %w", lastErr)
}

// 同源重试参数。做成变量便于测试时缩短等待。
var (
	whisperFetchMaxAttempts = 3
	whisperFetchRetryDelay  = 800 * time.Millisecond
)

// fetchWithRetry 在单个下载源上重试瞬时故障（429/5xx）。非瞬时错误立即返回，
// 由 downloadModel 切换到下一个源；重试耗尽后返回最后一次错误。
// 每次退避都响应 ctx 取消，避免用户取消后还在后台等待。
func (s *WhisperService) fetchWithRetry(ctx context.Context, url, tmpPath string, fetch func(url, tmpPath string) error) error {
	var err error
	for attempt := 0; attempt < whisperFetchMaxAttempts; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		err = fetch(url, tmpPath)
		if err == nil || !isTransientDownloadError(err) {
			return err
		}
		if attempt == whisperFetchMaxAttempts-1 {
			break
		}
		if s.app != nil {
			s.app.Logger.Info("download transient failure, retrying same source",
				"url", url, "attempt", attempt+1, "error", err)
		}
		timer := time.NewTimer(whisperFetchRetryDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	return err
}

// whisperHTTPTransport 用于 huggingface.co 兜底源：沿用项目统一的代理策略，
// 环境变量优先、未设置时回退系统代理（macOS SystemConfiguration / Windows WinINET）。
// 从 Finder 启动的 GUI 应用没有 shell 代理环境变量，不接 system.ProxyFunc 会直连导致失败。
func whisperHTTPTransport() *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = system.ProxyFunc()
	return transport
}

// whisperMirrorTransport 用于 hf-mirror.com 国内镜像源：完全不走代理。
// 系统代理出口通常在海外，hf-mirror 检测到海外请求会把下载 302 到 huggingface
// 美国 CDN（实测约 111KB/s），比直连命中的国内 CDN（实测约 280KB/s）慢得多。
// 因此这里显式禁用代理（包括环境变量代理），整个 302 重定向链都直连。
func whisperMirrorTransport() *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return transport
}

// whisperTransportFor 按下载源选择 transport：国内镜像避开系统代理，兜底源保留统一策略。
func whisperTransportFor(modelURL string) *http.Transport {
	if strings.HasPrefix(modelURL, "https://hf-mirror.com/") {
		return whisperMirrorTransport()
	}
	return whisperHTTPTransport()
}

// downloadFromURL 单连接下载到 tmpPath。已有 tmp 文件时用 HTTP Range 从断点续传；
// 服务器不支持续传（返回 200）或临时文件范围失效（416/Content-Range 不匹配）时
// 丢弃 tmp 从头下载。失败或取消均保留 tmp 文件供下次续传。
func (s *WhisperService) downloadFromURL(ctx context.Context, url, tmpPath string) error {
	client := &http.Client{Transport: whisperTransportFor(url), Timeout: 30 * 60 * 1e9}
	for attempt := 0; attempt < 2; attempt++ {
		var offset int64
		if fi, err := os.Stat(tmpPath); err == nil && fi.Mode().IsRegular() {
			offset = fi.Size()
		}
		restart, err := s.downloadFromURLAttempt(ctx, client, url, tmpPath, offset)
		if !restart {
			return err
		}
		if err := os.Remove(tmpPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return fmt.Errorf("download restart limit exceeded")
}

// downloadFromURLAttempt 发起一次 GET，offset > 0 时带 Range 续传。
// 返回 restart=true 表示已有临时文件不可续传，需要删除后从头再试。
func (s *WhisperService) downloadFromURLAttempt(ctx context.Context, client *http.Client, url, tmpPath string, offset int64) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false, err
	}
	// 避免自动 gzip 让字节偏移与 Content-Range 不一致
	req.Header.Set("Accept-Encoding", "identity")
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	resp, err := client.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && offset > 0 {
		return true, nil
	}

	appendMode := false
	var total int64
	switch resp.StatusCode {
	case http.StatusPartialContent:
		if offset == 0 {
			return false, &downloadHTTPError{statusCode: resp.StatusCode, status: resp.Status}
		}
		start, size, parseErr := parseContentRange(resp.Header.Get("Content-Range"))
		if parseErr != nil || start != offset {
			// 范围的起点/格式对不上，丢弃本地状态从头下载更安全
			return true, nil
		}
		appendMode = true
		total = size
	case http.StatusOK:
		// 服务器不支持 Range，忽略本地断点从头覆盖
		offset = 0
		total = resp.ContentLength
	default:
		return false, &downloadHTTPError{statusCode: resp.StatusCode, status: resp.Status}
	}

	openFlags := os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	if appendMode {
		openFlags = os.O_CREATE | os.O_WRONLY | os.O_APPEND
	}
	out, err := os.OpenFile(tmpPath, openFlags, 0600)
	if err != nil {
		return false, err
	}
	defer out.Close()

	if offset > 0 {
		s.emitDownloadProgress(offset, total)
	}
	done := offset
	buf := make([]byte, 32*1024)
	for {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := out.Write(buf[:n]); werr != nil {
				return false, fmt.Errorf("write error: %w", werr)
			}
			done += int64(n)
			s.emitDownloadProgress(done, total)
		}
		if rerr == io.EOF {
			if total >= 0 && done != total {
				return false, fmt.Errorf("incomplete download: got %d of %d bytes", done, total)
			}
			return false, nil
		}
		if rerr != nil {
			return false, rerr
		}
	}
}

// parseContentRange 解析 206 响应的 Content-Range（bytes start-end/total）。
// total 可能为 "*"，此时返回 -1 表示总大小未知。
func parseContentRange(header string) (start, total int64, err error) {
	const prefix = "bytes "
	if !strings.HasPrefix(header, prefix) {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	spec := strings.TrimPrefix(header, prefix)
	rangePart, totalPart, ok := strings.Cut(spec, "/")
	if !ok {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	startPart, endPart, ok := strings.Cut(rangePart, "-")
	if !ok {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	start, err = strconv.ParseInt(startPart, 10, 64)
	if err != nil || start < 0 {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	end, err := strconv.ParseInt(endPart, 10, 64)
	if err != nil || end < start {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	if totalPart == "*" {
		return start, -1, nil
	}
	total, err = strconv.ParseInt(totalPart, 10, 64)
	if err != nil || total <= end {
		return 0, 0, fmt.Errorf("invalid Content-Range: %q", header)
	}
	return start, total, nil
}

// emitDownloadProgress 只在整数百分比变化时更新并 emit，避免每读 32KB 就发一次跨进程事件
// （1.6GB 文件会有约 5 万次无意义通知，拖慢 UI）。
func (s *WhisperService) emitDownloadProgress(done, total int64) {
	if total <= 0 {
		return
	}
	pct := int(done * 100 / total)
	if pct > 100 {
		pct = 100
	}
	s.dlMu.Lock()
	if s.dlProgress == pct {
		s.dlMu.Unlock()
		return
	}
	s.dlProgress = pct
	s.dlMu.Unlock()
	if s.app != nil {
		s.app.Event.Emit("whisper:download-progress", pct)
	}
}

func verifyModelSHA256(path, modelFile string) error {
	want := ""
	for _, m := range whisperModels {
		if m.File == modelFile {
			want = m.SHA256
			break
		}
	}
	if want == "" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		return fmt.Errorf("SHA256 mismatch: got %s, want %s", got, want)
	}
	return nil
}

func (s *WhisperService) GetDownloadProgress() *WhisperDownloadProgress {
	s.dlMu.Lock()
	defer s.dlMu.Unlock()
	if s.dlProgress < 0 {
		return nil
	}
	return &WhisperDownloadProgress{Model: s.dlModel, Progress: s.dlProgress}
}

// --- Helpers ---

func (s *WhisperService) modelPath() string {
	return filepath.Join(s.dataDir, "whisper-models", s.currentModelFile())
}

func (s *WhisperService) currentModelFile() string {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	return s.modelFile
}

func (s *WhisperService) currentWhisperLang() string {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	return s.whisperLang
}

func (s *WhisperService) modelFileFor(name string) string {
	for _, m := range whisperModels {
		if m.Name == name {
			return m.File
		}
	}
	return "ggml-tiny.bin"
}

func (s *WhisperService) findWhisperSidecar() string {
	p := tools.FindWhisper(s.dataDir)
	if p != "" {
		s.app.Logger.Debug("findWhisperSidecar found", "path", p)
	} else {
		s.app.Logger.Debug("findWhisperSidecar not found")
	}
	return p
}
