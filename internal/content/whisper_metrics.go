package content

import "time"

// whisper 识别阶段。前端据此显示不同文案，便于区分耗时环节。
const (
	whisperStageLoading   = "loading"   // 模型加载与音频准备
	whisperStageFirst     = "first"     // 首段识别（尚未产出首批字幕）
	whisperStageStreaming = "streaming" // 持续识别（已产出首批字幕）
)

// whisperMetrics 是随进度事件下发的实时指标。所有时间单位为秒/毫秒，
// 前端只做展示，不做二次计算，避免前后端口径不一致。
type whisperMetrics struct {
	// Stage 当前阶段：loading / first / streaming
	Stage string `json:"stage"`
	// FirstSegmentDelay 从开始转录到首批字幕的毫秒数；0 表示尚未产出。
	FirstSegmentDelay int64 `json:"firstSegmentDelay"`
	// AudioPrepareMs 音频准备（时长探测 + 窗口提取）累计耗时。
	AudioPrepareMs int64 `json:"audioPrepareMs"`
	// WindowRecognizeMs Whisper 识别累计耗时。
	WindowRecognizeMs int64 `json:"windowRecognizeMs"`
	// RealtimeRate 实时倍率：已覆盖音频时长 / 识别耗时。大于 1 表示快于实时。
	RealtimeRate float64 `json:"realtimeRate"`
	// LagSeconds 当前滞后：播放位置超过已识别截止点的时间；0 表示未滞后。
	LagSeconds float64 `json:"lagSeconds"`
	// RecognizedUntil 已识别到的媒体时间点（秒），供前端计算滞后。
	RecognizedUntil float64 `json:"recognizedUntil"`
	// CacheHits 命中的窗口数，CacheMisses 为实际识别的窗口数。
	CacheHits   int `json:"cacheHits"`
	CacheMisses int `json:"cacheMisses"`
}

// whisperStats 在单次转录内累计指标。非并发安全，只在转录 goroutine 内更新。
type whisperStats struct {
	startedAt         time.Time
	audioPrepareMs    int64
	windowRecognizeMs int64
	recognizedSeconds float64
	firstSegmentDelay int64
	firstSegmentSeen  bool
	cacheHits         int
	cacheMisses       int
}

func newWhisperStats() *whisperStats {
	return &whisperStats{startedAt: time.Now()}
}

func (st *whisperStats) addAudioPrepare(d time.Duration) {
	st.audioPrepareMs += d.Milliseconds()
}

func (st *whisperStats) addWindow(d time.Duration, audioSeconds float64) {
	st.windowRecognizeMs += d.Milliseconds()
	st.recognizedSeconds += audioSeconds
}

func (st *whisperStats) markFirstSegment() {
	if !st.firstSegmentSeen {
		st.firstSegmentSeen = true
		st.firstSegmentDelay = time.Since(st.startedAt).Milliseconds()
	}
}

// lag 计算播放位置相对已识别截止点的滞后秒数。
func lagSeconds(playPosition, recognizedUntil float64) float64 {
	if playPosition <= recognizedUntil {
		return 0
	}
	return playPosition - recognizedUntil
}

// realtimeRate 计算实时倍率。识别耗时为 0 时返回 0，避免除零和无穷大。
func realtimeRate(audioSeconds float64, recognizeMs int64) float64 {
	if recognizeMs <= 0 {
		return 0
	}
	return audioSeconds / (float64(recognizeMs) / 1000)
}

// snapshot 生成当前指标快照。stage 由调用方根据是否已产出首段决定。
func (st *whisperStats) snapshot(stage string, recognizedUntil, playPosition float64) whisperMetrics {
	return whisperMetrics{
		Stage:             stage,
		FirstSegmentDelay: st.firstSegmentDelay,
		AudioPrepareMs:    st.audioPrepareMs,
		WindowRecognizeMs: st.windowRecognizeMs,
		RealtimeRate:      realtimeRate(st.recognizedSeconds, st.windowRecognizeMs),
		LagSeconds:        lagSeconds(playPosition, recognizedUntil),
		RecognizedUntil:   recognizedUntil,
		CacheHits:         st.cacheHits,
		CacheMisses:       st.cacheMisses,
	}
}
