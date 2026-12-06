package content

import (
	"fmt"
	"strings"
	"unicode"

	"aling-go/internal/system"
)

// batchTranslator 抽象整批翻译，便于测试时替换成假实现。
type batchTranslator interface {
	TranslateBatch(texts []string) ([]string, error)
}

// SubtitleTranslateService 把整份英文字幕翻译成中文，并把译文拼进字幕文本：
// 每句变成 "原文\n译文"，与前端「全部 / 仅英文 / 仅中文」的按行过滤保持一致。
// 翻译逐批进行，每批完成即写回字幕缓存，中断后重开媒体仍能看到已翻译部分。
type SubtitleTranslateService struct {
	library *LibraryService
	ai      batchTranslator
}

func NewSubtitleTranslateService(library *LibraryService, ai *system.AIService) *SubtitleTranslateService {
	return &SubtitleTranslateService{library: library, ai: ai}
}

// SubtitleTranslateResult 整份翻译的结果。Items 为翻译后的双语字幕，
// 前端拿到后直接 setSubtitles 刷新显示，无需再读一次缓存。
type SubtitleTranslateResult struct {
	OK      bool           `json:"ok"`
	Error   string         `json:"error"`
	Count   int            `json:"count"`
	Skipped int            `json:"skipped"`
	Items   []SubtitleItem `json:"items"`
}

// 判断是否含 CJK 字符：已含中文的字幕不再翻译，避免重复覆盖。
func subtitleHasCJK(text string) bool {
	for _, r := range text {
		if unicode.Is(unicode.Han, r) ||
			unicode.In(r, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
			return true
		}
	}
	return false
}

// TranslateSubtitles 翻译指定媒体的整份字幕。只对尚无中文的行翻译；
// 已是双语或纯中文的行原样保留。结果写回字幕缓存并返回前端。
// 错误只写进 result.Error（不 reject），并带上已翻译的部分，前端据此刷新。
func (s *SubtitleTranslateService) TranslateSubtitles(filePath string) SubtitleTranslateResult {
	subs := s.library.GetCachedSubtitles(filePath)
	if len(subs) == 0 {
		return SubtitleTranslateResult{Error: "没有可翻译的字幕"}
	}

	// 收集需要翻译的下标与原文；已有中文的跳过
	type job struct {
		idx  int
		text string
	}
	jobs := make([]job, 0, len(subs))
	for i, sub := range subs {
		text := strings.TrimSpace(sub.Text)
		if text == "" || subtitleHasCJK(text) {
			continue
		}
		jobs = append(jobs, job{idx: i, text: text})
	}
	res := SubtitleTranslateResult{
		OK:      true,
		Count:   len(subs),
		Skipped: len(subs) - len(jobs),
	}
	if len(jobs) == 0 {
		res.Items = subs
		return res
	}

	// 分批翻译，每批写一次缓存，便于中断后恢复已翻译部分
	const batch = system.SubtitleTranslateBatchSize
	for start := 0; start < len(jobs); start += batch {
		end := start + batch
		if end > len(jobs) {
			end = len(jobs)
		}
		texts := make([]string, 0, end-start)
		for _, j := range jobs[start:end] {
			texts = append(texts, j.text)
		}
		translated, err := s.ai.TranslateBatch(texts)
		if err != nil {
			res.OK = false
			res.Error = fmt.Sprintf("翻译第 %d-%d 句失败：%v", start+1, end, err)
			res.Items = subs
			return res
		}
		for k, j := range jobs[start:end] {
			subs[j.idx].Text = j.text + "\n" + strings.TrimSpace(translated[k])
		}
		s.library.CacheSubtitles(filePath, subs)
	}
	res.Items = subs
	return res
}
