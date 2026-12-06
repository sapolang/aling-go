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

// SubtitleTranslateService 把英文字幕翻译成中文，并把译文拼进字幕文本：
// 每句变成 "原文\n译文"，与前端「全部 / 仅英文 / 仅中文」的按行过滤保持一致。
// 支持整份翻译与播放窗口翻译；逐批进行，每批完成即写回字幕缓存，
// 中断后重开媒体仍能看到已翻译部分。
type SubtitleTranslateService struct {
	library  *LibraryService
	platform *PlatformService
	ai       batchTranslator
}

func NewSubtitleTranslateService(library *LibraryService, platform *PlatformService, ai *system.AIService) *SubtitleTranslateService {
	return &SubtitleTranslateService{library: library, platform: platform, ai: ai}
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

// TranslateSubtitles 翻译前端当前显示的全部字幕。
func (s *SubtitleTranslateService) TranslateSubtitles(sourceKind, sourceKey string, items []SubtitleItem) SubtitleTranslateResult {
	return s.translateByFilter(sourceKind, sourceKey, items, func(SubtitleItem) bool { return true })
}

// TranslateSubtitlesRange 只翻译 startTime 落在 [fromTime, fromTime+windowSeconds)
// 窗口内的字幕，供播放时边播边翻。窗口外的字幕原样保留，避免一次翻译整份字幕。
// 边界按 startTime 判断：跨越窗口起点的长句由它所属的位置决定，不重复翻译。
func (s *SubtitleTranslateService) TranslateSubtitlesRange(sourceKind, sourceKey string, items []SubtitleItem, fromTime, windowSeconds float64) SubtitleTranslateResult {
	return s.translateByFilter(sourceKind, sourceKey, items, func(sub SubtitleItem) bool {
		return sub.StartTime >= fromTime && sub.StartTime < fromTime+windowSeconds
	})
}

// translateByFilter 翻译 inScope 选中的字幕。只对尚无中文的行翻译；
// 已是双语或纯中文的行原样保留。译文按来源写回缓存并返回前端：
// 本地文件与导入 SRT 走 LibraryService 缓存，平台视频走平台字幕缓存，
// 保证重开媒体时读到的仍是同一份字幕。
// Items 始终是完整字幕列表（含未翻译部分），前端可整体替换显示。
// 错误只写进 result.Error（不 reject），并带上已翻译的部分，前端据此刷新。
func (s *SubtitleTranslateService) translateByFilter(sourceKind, sourceKey string, items []SubtitleItem, inScope func(SubtitleItem) bool) SubtitleTranslateResult {
	if len(items) == 0 {
		return SubtitleTranslateResult{Error: "没有可翻译的字幕"}
	}
	save := s.persistTarget(sourceKind, sourceKey)
	if save == nil {
		return SubtitleTranslateResult{Error: "无法确定字幕缓存位置"}
	}

	subs := make([]SubtitleItem, len(items))
	copy(subs, items)

	// 收集需要翻译的下标与原文；窗口外、已有中文和空行的跳过
	type job struct {
		idx  int
		text string
	}
	jobs := make([]job, 0, len(subs))
	inScopeCount := 0
	for i, sub := range subs {
		if !inScope(sub) {
			continue
		}
		inScopeCount++
		text := strings.TrimSpace(sub.Text)
		if text == "" || subtitleHasCJK(text) {
			continue
		}
		jobs = append(jobs, job{idx: i, text: text})
	}
	res := SubtitleTranslateResult{
		OK:      true,
		Count:   inScopeCount,
		Skipped: inScopeCount - len(jobs),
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
			zh := strings.TrimSpace(translated[k])
			// 逐句兜底时该句保留的是原文，不重复拼一遍
			if zh == "" || zh == j.text {
				continue
			}
			subs[j.idx].Text = j.text + "\n" + zh
		}
		save(subs)
	}
	res.Items = subs
	return res
}

// persistTarget 返回与播放来源一致的缓存写入函数。
// 平台视频的字幕在平台缓存里，本地文件与导入 SRT 在 LibraryService 缓存里；
// 按文件路径查平台字幕会落空，所以这里必须区分来源。
func (s *SubtitleTranslateService) persistTarget(sourceKind, sourceKey string) func([]SubtitleItem) {
	if s.platform != nil {
		switch strings.ToLower(strings.TrimSpace(sourceKind)) {
		case "youtube", "bilibili":
			kind, id, err := normalizePlatformSource(sourceKind, sourceKey)
			if err == nil {
				return func(items []SubtitleItem) {
					s.platform.cacheSubtitleCues(kind, id, cuesFromSubtitleItems(items))
				}
			}
		}
	}
	if sourceKey != "" && s.library != nil {
		return func(items []SubtitleItem) { s.library.CacheSubtitles(sourceKey, items) }
	}
	return nil
}

func cuesFromSubtitleItems(items []SubtitleItem) []SubtitleCue {
	cues := make([]SubtitleCue, len(items))
	for i, item := range items {
		cues[i] = SubtitleCue{Start: item.StartTime, End: item.EndTime, Text: item.Text}
	}
	return cues
}
