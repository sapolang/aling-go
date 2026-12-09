package study

import (
	"math"
	"time"
)

// SRSResult 是一次 SM-2 评分后的排期结果。
// 字段语义与前端 frontend/src/lib/srs.ts 保持一致，避免手机端与桌面端
// 对同一个词算出不同的下次复习时间。
type SRSResult struct {
	NextReview  string
	EFactor     float64
	Interval    int
	Repetitions int
}

// sm2 是 SM-2 算法的 Go 实现，参数与前端 lib/srs.ts 的 sm2 对应。
// 日期使用 UTC 截断，与前端 new Date(...).toISOString().split('T')[0] 的行为一致。
func sm2(efactor float64, interval, repetitions, quality int) SRSResult {
	if efactor <= 0 {
		efactor = 2.5
	}

	var newInterval, newRepetitions int
	if quality < 3 {
		newInterval = 1
		newRepetitions = 0
	} else {
		switch repetitions {
		case 0:
			newInterval = 1
		case 1:
			newInterval = 6
		default:
			newInterval = int(math.Round(float64(interval) * efactor))
		}
		newRepetitions = repetitions + 1
	}

	if quality == 3 && repetitions > 0 {
		newInterval = max(1, int(math.Round(float64(interval)*1.2)))
	} else if quality == 5 {
		newInterval = int(math.Round(float64(newInterval) * 1.3))
	}

	newEFactor := math.Max(1.3, efactor+(0.1-float64(5-quality)*(0.08+float64(5-quality)*0.02)))
	nextReview := time.Now().UTC().AddDate(0, 0, newInterval).Format("2006-01-02")

	return SRSResult{
		NextReview:  nextReview,
		EFactor:     newEFactor,
		Interval:    newInterval,
		Repetitions: newRepetitions,
	}
}
