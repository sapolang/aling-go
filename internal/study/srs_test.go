package study

import (
	"math"
	"testing"
	"time"
)

// sm2 必须与前端 frontend/src/lib/srs.ts 的实现保持一致，
// 否则手机端与桌面端会对同一个词算出不同的复习排期。
func TestSM2(t *testing.T) {
	cases := []struct {
		name         string
		efactor      float64
		interval     int
		repetitions  int
		quality      int
		wantInterval int
		wantReps     int
		wantEFactor  float64
	}{
		// 忘记：重置间隔与重复次数。
		{"forgot resets", 2.5, 6, 3, 1, 1, 0, 1.96},
		// 首次通过：间隔 1 天。
		{"first pass", 2.5, 0, 0, 3, 1, 1, 2.36},
		{"first easy", 2.5, 0, 0, 5, 1, 1, 2.6},
		// 第二次通过：间隔 6 天。
		{"second pass", 2.5, 1, 1, 4, 6, 2, 2.5},
		// 第三次开始按 efactor 增长。
		{"third pass", 2.5, 6, 2, 4, 15, 3, 2.5},
		// 困难（quality=3）时使用 1.2 倍间隔，而不是 efactor。
		{"hard with repetitions", 2.5, 6, 2, 3, 7, 3, 2.36},
		// 简单（quality=5）额外乘 1.3。
		{"easy with repetitions", 2.5, 6, 2, 5, 20, 3, 2.6},
		// 未初始化的 efactor 退回 2.5。
		{"default efactor", 0, 0, 0, 4, 1, 1, 2.5},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := sm2(tc.efactor, tc.interval, tc.repetitions, tc.quality)
			if got.Interval != tc.wantInterval {
				t.Fatalf("Interval = %d, want %d", got.Interval, tc.wantInterval)
			}
			if got.Repetitions != tc.wantReps {
				t.Fatalf("Repetitions = %d, want %d", got.Repetitions, tc.wantReps)
			}
			if math.Abs(got.EFactor-tc.wantEFactor) > 1e-9 {
				t.Fatalf("EFactor = %v, want %v", got.EFactor, tc.wantEFactor)
			}
			if _, err := time.Parse("2006-01-02", got.NextReview); err != nil {
				t.Fatalf("NextReview = %q 不是合法日期: %v", got.NextReview, err)
			}
		})
	}
}

func TestGradeWordAppliesSchedulingAndLogs(t *testing.T) {
	setupTestDB(t)

	id := dbWordsAdd(Word{
		Word:       "graded",
		NextReview: "2000-01-01",
		EFactor:    2.5,
	})
	if id == 0 {
		t.Fatal("dbWordsAdd returned 0")
	}

	if !dbGradeWord(id, 4) {
		t.Fatal("dbGradeWord(existing) = false")
	}

	words := dbWordsList()
	if len(words) != 1 {
		t.Fatalf("dbWordsList len = %d, want 1", len(words))
	}
	got := words[0]
	if got.Repetitions != 1 || got.Interval != 1 || got.EFactor != 2.5 || got.Level != 3 {
		t.Fatalf("评分后 SRS 字段未更新: %+v", got)
	}
	if got.NextReview == "2000-01-01" || got.NextReview == "" {
		t.Fatalf("评分后 NextReview 未更新: %q", got.NextReview)
	}
	if _, err := time.Parse("2006-01-02", got.NextReview); err != nil {
		t.Fatalf("NextReview = %q 不是合法日期: %v", got.NextReview, err)
	}

	if stats := dbLearningStats(); stats.TotalReviews != 1 || stats.TodayReviews != 1 {
		t.Fatalf("复习日志未写入: %+v", stats)
	}

	if dbGradeWord(999999, 4) {
		t.Fatal("不存在的词不应评分成功")
	}
}
