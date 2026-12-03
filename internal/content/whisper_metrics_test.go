package content

import (
	"testing"
	"time"
)

func TestLagSeconds(t *testing.T) {
	cases := []struct {
		play, recognized, want float64
	}{
		{10, 30, 0},
		{30, 30, 0},
		{42.5, 30, 12.5},
		{100, 30, 70},
	}
	for _, tc := range cases {
		if got := lagSeconds(tc.play, tc.recognized); got != tc.want {
			t.Errorf("lagSeconds(%v, %v) = %v, want %v", tc.play, tc.recognized, got, tc.want)
		}
	}
}

func TestRealtimeRate(t *testing.T) {
	if got := realtimeRate(50, 10000); got != 5 {
		t.Errorf("realtimeRate(50, 10000) = %v, want 5", got)
	}
	if got := realtimeRate(50, 100000); got != 0.5 {
		t.Errorf("realtimeRate(50, 100000) = %v, want 0.5", got)
	}
	if got := realtimeRate(50, 0); got != 0 {
		t.Errorf("realtimeRate with zero duration = %v, want 0", got)
	}
}

func TestWhisperStatsSnapshot(t *testing.T) {
	st := newWhisperStats()
	st.markFirstSegment()
	first := st.firstSegmentDelay
	if first < 0 {
		t.Fatalf("first segment delay = %d, want >= 0", first)
	}
	// markFirstSegment 只记录第一次，后续调用不应覆盖
	time.Sleep(time.Millisecond)
	st.markFirstSegment()
	if st.firstSegmentDelay != first {
		t.Fatal("markFirstSegment overwrote the first delay")
	}
	st.addAudioPrepare(120 * time.Millisecond)
	st.addWindow(2*time.Second, 25)
	st.cacheHits = 3
	st.cacheMisses = 1

	m := st.snapshot(whisperStageStreaming, 60, 50)
	if m.Stage != whisperStageStreaming {
		t.Errorf("stage = %s", m.Stage)
	}
	if m.FirstSegmentDelay != first {
		t.Errorf("first segment delay = %d, want %d", m.FirstSegmentDelay, first)
	}
	if m.AudioPrepareMs < 100 {
		t.Errorf("audio prepare ms = %d, want >= 100", m.AudioPrepareMs)
	}
	if m.WindowRecognizeMs < 1900 {
		t.Errorf("window recognize ms = %d, want >= 1900", m.WindowRecognizeMs)
	}
	if m.RealtimeRate <= 0 || m.RealtimeRate > 30 {
		t.Errorf("realtime rate = %v, looks wrong", m.RealtimeRate)
	}
	if m.LagSeconds != 0 || m.RecognizedUntil != 60 {
		t.Errorf("lag = %v, recognizedUntil = %v", m.LagSeconds, m.RecognizedUntil)
	}
	if m.CacheHits != 3 || m.CacheMisses != 1 {
		t.Errorf("cache counts = %d/%d", m.CacheHits, m.CacheMisses)
	}
}

func TestWhisperStatsLagInSnapshot(t *testing.T) {
	st := newWhisperStats()
	m := st.snapshot(whisperStageFirst, 25, 40)
	if m.LagSeconds != 15 {
		t.Errorf("lag = %v, want 15", m.LagSeconds)
	}
}
