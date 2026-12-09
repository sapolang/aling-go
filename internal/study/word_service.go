package study

import (
	"context"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type WordService struct {
	app *application.App
}

func NewWordService(app *application.App) *WordService {
	injectLogger(app)
	return &WordService{app: app}
}

func (s *WordService) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	return nil
}
func (s *WordService) ServiceShutdown() error { return nil }

// --- Words ---

func (s *WordService) DbWordsList() []Word {
	return dbWordsList()
}

func (s *WordService) DbWordsAdd(word Word) int {
	return dbWordsAdd(word)
}

func (s *WordService) DbWordsUpdate(id int, data Word) {
	dbWordsUpdate(id, data)
}

func (s *WordService) DbWordsDelete(id int) {
	dbWordsDelete(id)
}

func (s *WordService) DbWordsDeleteBatch(ids []int) {
	dbWordsDeleteBatch(ids)
}

func (s *WordService) DbWordsGetReview() []Word {
	return dbWordsGetReview()
}

func (s *WordService) DbWordsGetReviewCount() int {
	return dbWordsGetReviewCount()
}

func (s *WordService) DbWordsSearch(query string) []Word {
	return dbWordsSearch(query)
}

// --- Review logs / stats ---

func (s *WordService) LogReview(wordID int, quality int) {
	dbReviewLogAdd(wordID, quality)
}

// GradeWord 应用 SM-2 评分、更新排期并记录复习日志。
// 桌面端在前端计算后写回；手机端没有前端 SRS 逻辑，统一走这里。
// 返回 false 表示词不存在。
func (s *WordService) GradeWord(wordID int, quality int) bool {
	return dbGradeWord(wordID, quality)
}

func (s *WordService) GetLearningStats() LearningStats {
	return dbLearningStats()
}

// GradeCount 表示某个复习评分出现的次数。
type GradeCount struct {
	Grade int `json:"grade"`
	Count int `json:"count"`
}

// LevelCount 表示某个掌握等级的生词数量。
type LevelCount struct {
	Level int `json:"level"`
	Count int `json:"count"`
}

// TypingDayStat 表示某一天的打字练习聚合数据。
type TypingDayStat struct {
	Date          string  `json:"date"`
	Count         int     `json:"count"`
	AvgAccuracy   float64 `json:"avgAccuracy"`
	AvgWPM        float64 `json:"avgWpm"`
	TotalDuration int     `json:"totalDuration"`
}

// ExtendedStats 是统计页的多维度扩展统计结果。
type ExtendedStats struct {
	GradeDistribution []GradeCount    `json:"gradeDistribution"`
	LevelDistribution []LevelCount    `json:"levelDistribution"`
	TypingDaily       []TypingDayStat `json:"typingDaily"`
}

// GetExtendedStats 返回统计页的多维度扩展统计：
// 复习评分分布、生词等级分布、最近 30 天打字练习趋势。
func (s *WordService) GetExtendedStats() ExtendedStats {
	return ExtendedStats{
		GradeDistribution: queryGradeDistribution(),
		LevelDistribution: queryLevelDistribution(),
		TypingDaily:       queryTypingDailyStats(),
	}
}

// queryGradeDistribution 按评分聚合 review_logs，返回各评分的复习次数。
func queryGradeDistribution() []GradeCount {
	result := make([]GradeCount, 0)
	rows, err := queries().GradeDistribution(context.Background())
	if err != nil {
		logger.Error("extendedStats grades", "error", err)
		return result
	}
	for _, row := range rows {
		result = append(result, GradeCount{Grade: int(row.Grade), Count: int(row.Count)})
	}
	return result
}

// queryLevelDistribution 按等级聚合 words 表，返回各等级的生词数量。
func queryLevelDistribution() []LevelCount {
	result := make([]LevelCount, 0)
	rows, err := queries().LevelDistribution(context.Background())
	if err != nil {
		logger.Error("extendedStats levels", "error", err)
		return result
	}
	for _, row := range rows {
		result = append(result, LevelCount{Level: row.Level, Count: int(row.Count)})
	}
	return result
}

// queryTypingDailyStats 按天聚合最近 30 天打字记录（次数/平均正确率/平均 WPM/总时长）。
func queryTypingDailyStats() []TypingDayStat {
	result := make([]TypingDayStat, 0)
	rows, err := queries().TypingDailyStats(context.Background())
	if err != nil {
		logger.Error("extendedStats typing", "error", err)
		return result
	}
	for _, row := range rows {
		result = append(result, TypingDayStat{
			Date:          row.D,
			Count:         int(row.Count),
			AvgAccuracy:   row.AvgAccuracy,
			AvgWPM:        row.AvgWpm,
			TotalDuration: int(row.TotalDuration),
		})
	}
	return result
}

// --- Tags ---

func (s *WordService) DbTagsList() []Tag {
	return dbTagsList()
}

func (s *WordService) DbTagsAdd(name, color string) int {
	return dbTagsAdd(name, color)
}

func (s *WordService) DbTagsDelete(id int) {
	dbTagsDelete(id)
}

// --- Export / Import ---

func (s *WordService) DbExport() string {
	return dbExport()
}

func (s *WordService) DbImport(jsonStr string) ImportResult {
	return dbImport(jsonStr)
}

func (s *WordService) DbClear() {
	dbClear()
}

// --- Batch ---

func (s *WordService) AddWordsBatch(words []Word) int {
	return dbAddWordsBatch(words)
}
