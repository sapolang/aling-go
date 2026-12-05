package content

import "testing"

func TestToSimplifiedChinese(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"繁体词组", "繁體中文和頭髮", "繁体中文和头发"},
		{"简体幂等", "繁体中文和头发", "繁体中文和头发"},
		{"非中文", "Hello, 123!", "Hello, 123!"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := toSimplifiedChinese(tt.in); got != tt.want {
				t.Fatalf("toSimplifiedChinese(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestMaybeToSimplified(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"繁体中文", "繁體中文", "繁体中文"},
		{"日文含假名", "日本語の字幕です", "日本語の字幕です"},
		{"韩文", "한국어 자막", "한국어 자막"},
		{"英文", "Hello world", "Hello world"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := maybeToSimplified(tt.in); got != tt.want {
				t.Fatalf("maybeToSimplified(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestNormalizeByLanguage(t *testing.T) {
	tests := []struct {
		name string
		lang string
		in   string
		want string
	}{
		{"指定中文", "zh", "繁體中文", "繁体中文"},
		{"指定繁体中文", "zh-Hant", "繁體中文", "繁体中文"},
		{"指定日文", "ja", "日本語の字幕です", "日本語の字幕です"},
		{"英文", "en", "Hello world", "Hello world"},
		{"自动识别中文", "auto", "繁體中文", "繁体中文"},
		{"自动识别日文", "auto", "日本語の字幕です", "日本語の字幕です"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := normalizeByLanguage(tt.in, tt.lang); got != tt.want {
				t.Fatalf("normalizeByLanguage(%q, %q) = %q, want %q", tt.in, tt.lang, got, tt.want)
			}
		})
	}
}

func TestNormalizeSubtitleItems(t *testing.T) {
	items := []SubtitleItem{{Text: "繁體中文"}, {Text: "日本語の字幕です"}}
	got := normalizeSubtitleItems(items, "zh")
	if got[0].Text != "繁体中文" || got[1].Text != "日本语の字幕です" {
		t.Fatalf("normalizeSubtitleItems = %+v", got)
	}
}
