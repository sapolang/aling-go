package content

import (
	"strings"
	"testing"
)

func TestParseWebArticleURL(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		wantErr bool
	}{
		{"https", "https://example.com/a", false},
		{"http", "http://example.com", false},
		{"spaces", "  https://example.com/a  ", false},
		{"no scheme", "example.com", true},
		{"file scheme", "file:///tmp/a", true},
		{"empty", "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := parseWebArticleURL(tt.raw)
			if (err != nil) != tt.wantErr {
				t.Fatalf("parseWebArticleURL(%q) error = %v, wantErr %v", tt.raw, err, tt.wantErr)
			}
		})
	}
}

func TestParseWebArticle(t *testing.T) {
	page := `<html><head><title>The mental toll of working in tech - DEV Community</title></head>
<body><nav>应被忽略的导航</nav>
<article>
  <div class="crayons-article__context-note"><p>应被忽略的提示</p></div>
  <h1>The mental toll of working in tech</h1>
  <p>Working in technology can be rewarding. It can also be exhausting. Many people feel the pressure.</p>
  <p>Dr. Smith explains <strong>why</strong>. This is a <em>second</em> sentence! And a <a href="/about">third question</a>?</p>
  <script>应被忽略的脚本</script>
  <aside>应被忽略的侧栏</aside>
</article></body></html>`

	got := parseWebArticle([]byte(page), "https://example.com/a")
	if !got.OK {
		t.Fatalf("OK = false, error = %s", got.Error)
	}
	if got.Title != "The mental toll of working in tech" {
		t.Fatalf("Title = %q", got.Title)
	}
	if len(got.Blocks) < 3 {
		t.Fatalf("Blocks count = %d, want >= 3: %+v", len(got.Blocks), got.Blocks)
	}
	if got.Blocks[0].Kind != "h1" || got.Blocks[1].Kind != "p" {
		t.Fatalf("block kinds = %q, %q", got.Blocks[0].Kind, got.Blocks[1].Kind)
	}
	joined := strings.Join(allSentences(got), " ")
	if strings.Contains(joined, "应被忽略") {
		t.Fatalf("skip tags leaked into text: %s", joined)
	}
	if !strings.Contains(joined, "Dr. Smith explains why. This") {
		t.Fatalf("abbreviation sentence split wrong: %s", joined)
	}

	foundBold, foundItalic, foundLink := false, false, false
	for _, block := range got.Blocks {
		for _, sentence := range block.Sentences {
			for _, run := range sentence.Runs {
				if run.Bold && run.Text == "why" {
					foundBold = true
				}
				if run.Italic && run.Text == "second" {
					foundItalic = true
				}
				if run.Link == "https://example.com/about" && strings.Contains(run.Text, "third") {
					foundLink = true
				}
			}
		}
	}
	if !foundBold || !foundItalic || !foundLink {
		t.Fatalf("inline styles lost: bold=%v italic=%v link=%v", foundBold, foundItalic, foundLink)
	}
}

func TestParseWebArticleFallsBackToMain(t *testing.T) {
	page := `<html><body><main><p>Only paragraph in main. With a second sentence.</p></main></body></html>`
	got := parseWebArticle([]byte(page), "https://example.com/b")
	if !got.OK || len(got.Blocks) != 1 {
		t.Fatalf("main fallback failed: %+v", got)
	}
}

func TestParseWebArticleNoText(t *testing.T) {
	page := `<html><body><script>var a = 1;</script></body></html>`
	got := parseWebArticle([]byte(page), "https://example.com/c")
	if got.OK || !strings.Contains(got.Error, "未能") {
		t.Fatalf("expected no-text error, got %+v", got)
	}
}

func TestParseWebArticleImages(t *testing.T) {
	page := `<html><body><article>
  <p>A paragraph with words.</p>
  <img src="/hero.png" alt="Hero" />
  <img class="avatar" src="/avatar.png" />
  <img src="/icon.svg" width="24" height="24" />
  <img src="data:image/png;base64,AAAA" />
</article></body></html>`
	got := parseWebArticle([]byte(page), "https://example.com/d")
	if !got.OK {
		t.Fatalf("OK = false, error = %s", got.Error)
	}
	var images []WebArticleBlock
	for _, block := range got.Blocks {
		if block.Kind == "img" {
			images = append(images, block)
		}
	}
	if len(images) != 1 {
		t.Fatalf("images = %d, want 1: %+v", len(images), images)
	}
	if images[0].ImageURL != "https://example.com/hero.png" || images[0].ImageAlt != "Hero" {
		t.Fatalf("unexpected image: %+v", images[0])
	}
}

func allSentences(a WebArticle) []string {
	var out []string
	for _, block := range a.Blocks {
		for _, sentence := range block.Sentences {
			out = append(out, sentence.Text)
		}
	}
	return out
}
