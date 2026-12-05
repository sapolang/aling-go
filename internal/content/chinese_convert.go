package content

import (
	"log/slog"
	"strings"
	"sync"
	"unicode"

	"github.com/longbridgeapp/opencc"
)

var (
	simplifiedOnce sync.Once
	simplifiedConv *opencc.OpenCC
	simplifiedErr  error
	simplifiedMu   sync.Mutex
)

// simplifiedConverter 懒加载 OpenCC t2s 转换器。词典内嵌在依赖里，
// 首次调用时初始化；失败时只记录一次，调用方回退原文。
func simplifiedConverter() (*opencc.OpenCC, error) {
	simplifiedOnce.Do(func() {
		simplifiedConv, simplifiedErr = opencc.New("t2s")
		if simplifiedErr != nil {
			slog.Warn("初始化繁简转换词典失败，字幕将保留原文", "error", simplifiedErr)
		}
	})
	return simplifiedConv, simplifiedErr
}

// toSimplifiedChinese 把繁体中文转换为简体中文；空文本或转换失败时返回原文。
func toSimplifiedChinese(text string) string {
	if text == "" {
		return text
	}
	conv, err := simplifiedConverter()
	if err != nil {
		return text
	}
	simplifiedMu.Lock()
	defer simplifiedMu.Unlock()
	out, err := conv.Convert(text)
	if err != nil {
		slog.Warn("繁简转换失败，字幕将保留原文", "error", err)
		return text
	}
	return out
}

// isChineseLanguage 判断 whisper / 字幕轨的语言标记是否中文。
func isChineseLanguage(lang string) bool {
	lang = strings.ToLower(strings.TrimSpace(lang))
	return lang == "zh" || strings.HasPrefix(lang, "zh-") || strings.HasPrefix(lang, "zh_")
}

// maybeToSimplified 用于语言未知的旧缓存和自动检测早期阶段：
// 只转换含汉字、且不含日文假名或韩文谚文的文本，避免误转日语和韩语。
func maybeToSimplified(text string) string {
	if text == "" || !containsHan(text) || containsKanaOrHangul(text) {
		return text
	}
	return toSimplifiedChinese(text)
}

func containsHan(text string) bool {
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func containsKanaOrHangul(text string) bool {
	for _, r := range text {
		if unicode.In(r, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
			return true
		}
	}
	return false
}

// normalizeByLanguage 按语言决定是否转换；auto 或空语言走中文特征判断。
func normalizeByLanguage(text, lang string) string {
	lang = strings.ToLower(strings.TrimSpace(lang))
	switch {
	case isChineseLanguage(lang):
		return toSimplifiedChinese(text)
	case lang != "" && lang != "auto":
		return text
	default:
		return maybeToSimplified(text)
	}
}

// normalizeSubtitleItems 原地规范化一组字幕文本。
func normalizeSubtitleItems(items []SubtitleItem, lang string) []SubtitleItem {
	for i := range items {
		items[i].Text = normalizeByLanguage(items[i].Text, lang)
	}
	return items
}
