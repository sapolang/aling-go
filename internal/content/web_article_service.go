package content

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"

	"aling-go/internal/pdf"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/net/html"
)

const (
	webArticleTimeout   = 20 * time.Second
	webArticleMaxBytes  = 5 << 20 // 5 MiB，正文页面足够，防止异常大响应
	webArticleUserAgent = "Mozilla/5.0 (compatible; AlingReader/1.0)"
	webArticleMaxImages = 40
)

// WebArticleService 抓取网页正文并切成适合精读的段落与句子，
// 也可把文章保存为本地文件，纳入文件库与学习历史。
type WebArticleService struct {
	app        *application.App
	dataDir    string
	librarySvc *LibraryService
	historySvc *HistoryService
}

func NewWebArticleService(app *application.App, dataDir string) *WebArticleService {
	return &WebArticleService{app: app, dataDir: dataDir}
}

// 依赖注入沿用项目的 setter 模式：服务注册顺序早于 LibraryService / HistoryService。
func (s *WebArticleService) SetLibraryService(svc *LibraryService) { s.librarySvc = svc }
func (s *WebArticleService) SetHistoryService(svc *HistoryService) { s.historySvc = svc }

func webArticleDir(dataDir string) string {
	return filepath.Join(dataDir, "web-articles")
}

func (s *WebArticleService) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	return nil
}

func (s *WebArticleService) ServiceShutdown() error { return nil }

// WebArticleLoad 抓取 URL 的正文，返回标题与按块切好的富文本句子。
func (s *WebArticleService) WebArticleLoad(rawURL string) WebArticle {
	parsed, err := parseWebArticleURL(rawURL)
	if err != nil {
		return WebArticle{Error: err.Error()}
	}

	ctx, cancel := context.WithTimeout(context.Background(), webArticleTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return WebArticle{Error: "构造请求失败：" + err.Error()}
	}
	req.Header.Set("User-Agent", webArticleUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		loggerOf(s.app).Warn("web article fetch", "url", parsed.String(), "error", err)
		return WebArticle{Error: "抓取网页失败：" + err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return WebArticle{Error: fmt.Sprintf("网页返回状态 %d", resp.StatusCode)}
	}

	contentType := resp.Header.Get("Content-Type")
	if !strings.Contains(strings.ToLower(contentType), "html") &&
		!strings.Contains(strings.ToLower(contentType), "xhtml") {
		return WebArticle{Error: "该链接不是网页（Content-Type: " + contentType + "）"}
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, webArticleMaxBytes))
	if err != nil {
		return WebArticle{Error: "读取网页内容失败：" + err.Error()}
	}

	article := parseWebArticle(body, parsed.String())
	if len(article.Blocks) == 0 {
		return WebArticle{Error: "未能从网页中提取到正文，该页面可能由脚本动态渲染"}
	}
	return article
}

// WebArticleSave 抓取正文并保存为本地 .webarticle 文件，同时写入文件库与学习历史。
// 同一 URL 重复保存覆盖同一文件，不会产生重复条目。
func (s *WebArticleService) WebArticleSave(rawURL string) WebArticleSaveResult {
	article := s.WebArticleLoad(rawURL)
	if !article.OK || len(article.Blocks) == 0 {
		return WebArticleSaveResult{Error: article.Error}
	}
	if s.dataDir == "" {
		return WebArticleSaveResult{Error: "未配置数据目录"}
	}
	dir := webArticleDir(s.dataDir)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return WebArticleSaveResult{Error: "创建文章目录失败：" + err.Error()}
	}
	path := filepath.Join(dir, md5Hash(article.SourceURL)+".webarticle")
	b, err := json.Marshal(article)
	if err != nil {
		return WebArticleSaveResult{Error: "序列化文章失败：" + err.Error()}
	}
	if err := os.WriteFile(path, b, 0644); err != nil {
		return WebArticleSaveResult{Error: "保存文章失败：" + err.Error()}
	}
	if s.librarySvc != nil {
		s.librarySvc.LibraryAddWeb(path, article.Title)
	}
	if s.historySvc != nil {
		s.historySvc.Upsert(HistoryUpsertInput{
			MediaKey:  path,
			Kind:      HistoryKindWeb,
			MediaKind: "web",
			Title:     article.Title,
			SourceURL: article.SourceURL,
		})
	}
	return WebArticleSaveResult{
		OK: true, Path: path, Title: article.Title, SourceURL: article.SourceURL,
	}
}

// WebArticleLoadFile 读取已保存的文章，无需重新联网。
func (s *WebArticleService) WebArticleLoadFile(path string) WebArticle {
	cleaned := strings.TrimSpace(path)
	if extOf(filepath.Ext(cleaned)) != "webarticle" {
		return WebArticle{Error: "不是有效的网页文章文件"}
	}
	if s.dataDir != "" {
		abs, err := filepath.Abs(cleaned)
		if err != nil {
			return WebArticle{Error: "文章路径无效"}
		}
		root, err := filepath.Abs(webArticleDir(s.dataDir))
		if err != nil {
			return WebArticle{Error: "文章目录无效"}
		}
		rel, err := filepath.Rel(root, abs)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return WebArticle{Error: "文章路径不在应用数据目录内"}
		}
	}
	data, err := os.ReadFile(cleaned)
	if err != nil {
		return WebArticle{Error: "读取文章失败：" + err.Error()}
	}
	var article WebArticle
	if err := json.Unmarshal(data, &article); err != nil {
		return WebArticle{Error: "文章文件已损坏：" + err.Error()}
	}
	if len(article.Blocks) == 0 {
		return WebArticle{Error: "文章没有正文内容"}
	}
	article.OK = true
	return article
}

// parseWebArticleURL 只接受 http(s)，且必须有主机名，避免把本地文件或任意协议交给抓取器。
func parseWebArticleURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return nil, fmt.Errorf("链接格式不正确，请粘贴完整的 http(s) 网页地址")
	}
	return u, nil
}

// parseWebArticle 定位正文容器，提取带排版的块，并复用 PDF 的分句逻辑切句。
func parseWebArticle(body []byte, sourceURL string) WebArticle {
	doc, err := html.Parse(strings.NewReader(string(body)))
	if err != nil {
		return WebArticle{Error: "解析网页 HTML 失败：" + err.Error()}
	}

	title := extractWebTitle(doc)
	root := findWebArticleRoot(doc)
	if root == nil {
		return WebArticle{Error: "未能从网页中提取到正文"}
	}
	base, err := url.Parse(sourceURL)
	if err != nil {
		base = &url.URL{}
	}
	blocks := collectWebBlocks(root, base)
	if len(blocks) == 0 {
		return WebArticle{Error: "未能从网页中提取到正文，该页面可能由脚本动态渲染"}
	}
	return WebArticle{OK: true, Title: title, SourceURL: sourceURL, Blocks: blocks}
}

// findWebArticleRoot 按 article → main → body 的顺序找正文容器。
func findWebArticleRoot(doc *html.Node) *html.Node {
	var article, main, body *html.Node
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "article":
				if article == nil {
					article = n
				}
			case "main":
				if main == nil {
					main = n
				}
			case "body":
				if body == nil {
					body = n
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	for _, candidate := range []*html.Node{article, main, body} {
		if candidate != nil {
			return candidate
		}
	}
	return nil
}

// extractWebTitle 取 <title>，去掉站点后缀（如 " - DEV Community"）。
func extractWebTitle(doc *html.Node) string {
	var title string
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if title != "" {
			return
		}
		if n.Type == html.ElementNode && n.Data == "title" && n.FirstChild != nil {
			title = strings.TrimSpace(n.FirstChild.Data)
			return
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	for _, sep := range []string{" - ", " – ", " — ", " | "} {
		if i := strings.LastIndex(title, sep); i > 0 {
			title = strings.TrimSpace(title[:i])
		}
	}
	return title
}

// webTextSkipTags 是不应进入正文的标签。
var webTextSkipTags = map[string]bool{
	"script": true, "style": true, "noscript": true, "nav": true,
	"aside": true, "footer": true, "header": true, "form": true,
	"svg": true, "iframe": true, "button": true, "select": true,
}

// webBlockKinds 是各自构成一个正文块的标签，值直接作为前端的 kind。
var webBlockKinds = map[string]bool{
	"p": true, "h1": true, "h2": true, "h3": true, "h4": true,
	"h5": true, "h6": true, "li": true, "blockquote": true,
	"pre": true, "figcaption": true,
}

// webNoiseClasses 命中 class/id 的区块一律跳过，避免侧栏、推荐阅读混进正文。
var webNoiseClasses = []string{
	"context-note", "article__context", "related", "recommend", "sidebar",
	"comment", "share", "newsletter", "advert", "promo", "breadcrumb",
	"pagination", "crayons-tag", "article__actions", "article__header",
	"article__meta", "article__tags", "reaction", "social", "author-bio",
	"footer", "header",
}

// collectWebBlocks 按文档顺序提取正文块；图片作为独立块，过滤头像与小图标。
func collectWebBlocks(root *html.Node, base *url.URL) []WebArticleBlock {
	var blocks []WebArticleBlock
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			if shouldSkipWebNode(n) {
				return
			}
			if n.Data == "img" {
				if src, alt, ok := webImage(n, base); ok && len(blocks) < webArticleMaxImages {
					blocks = append(blocks, WebArticleBlock{Kind: "img", ImageURL: src, ImageAlt: alt})
				}
				return
			}
			if webBlockKinds[n.Data] {
				var runs []WebArticleRun
				collectInlineRuns(n, base, inlineStyle{}, &runs)
				if block := makeTextBlock(n.Data, runs); block != nil {
					blocks = append(blocks, *block)
				}
				return
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	for c := root.FirstChild; c != nil; c = c.NextSibling {
		walk(c)
	}
	return blocks
}

func shouldSkipWebNode(n *html.Node) bool {
	if webTextSkipTags[n.Data] {
		return true
	}
	if hasHTMLAttr(n, "hidden") || htmlAttr(n, "aria-hidden") == "true" {
		return true
	}
	if strings.Contains(strings.ToLower(htmlAttr(n, "style")), "display:none") {
		return true
	}
	markers := strings.ToLower(htmlAttr(n, "class") + " " + htmlAttr(n, "id"))
	for _, noise := range webNoiseClasses {
		if strings.Contains(markers, noise) {
			return true
		}
	}
	return false
}

// webImage 只保留正文里的 http(s) 图片，剔除头像、图标与内联 emoji。
func webImage(n *html.Node, base *url.URL) (string, string, bool) {
	src := htmlAttr(n, "src")
	if src == "" || strings.HasPrefix(strings.ToLower(src), "data:") {
		return "", "", false
	}
	u, err := url.Parse(src)
	if err != nil {
		return "", "", false
	}
	abs := base.ResolveReference(u)
	if abs.Scheme != "http" && abs.Scheme != "https" {
		return "", "", false
	}
	markers := strings.ToLower(htmlAttr(n, "class") + " " + abs.String())
	for _, noise := range []string{"avatar", "icon", "emoji", "reaction", "logo", "badge", "spacer", "pixel", "profile_image"} {
		if strings.Contains(markers, noise) {
			return "", "", false
		}
	}
	if strings.Contains(strings.ToLower(abs.Path), "/assets/") && strings.HasSuffix(strings.ToLower(abs.Path), ".svg") {
		return "", "", false
	}
	for _, dim := range []string{"width", "height"} {
		value := strings.TrimSuffix(strings.TrimSpace(htmlAttr(n, dim)), "px")
		if size, err := strconv.Atoi(value); err == nil && size > 0 && size <= 64 {
			return "", "", false
		}
	}
	return abs.String(), htmlAttr(n, "alt"), true
}

type inlineStyle struct {
	bold   bool
	italic bool
	link   string
}

// collectInlineRuns 收集块内的文本与行内样式（strong/em/a/br）。
func collectInlineRuns(n *html.Node, base *url.URL, style inlineStyle, out *[]WebArticleRun) {
	if n.Type == html.TextNode {
		appendInlineRun(out, normalizeInlineText(n.Data), style)
		return
	}
	if n.Type != html.ElementNode {
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			collectInlineRuns(c, base, style, out)
		}
		return
	}
	if webTextSkipTags[n.Data] {
		return
	}
	switch n.Data {
	case "strong", "b":
		style.bold = true
	case "em", "i":
		style.italic = true
	case "a":
		if href := htmlAttr(n, "href"); href != "" {
			if u, err := url.Parse(href); err == nil {
				style.link = base.ResolveReference(u).String()
			}
		}
	case "br":
		appendInlineRun(out, " ", style)
		return
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		collectInlineRuns(c, base, style, out)
	}
}

func appendInlineRun(out *[]WebArticleRun, text string, style inlineStyle) {
	if text == "" {
		return
	}
	if len(*out) > 0 {
		last := &(*out)[len(*out)-1]
		if last.Bold == style.bold && last.Italic == style.italic && last.Link == style.link {
			last.Text += text
			return
		}
	}
	*out = append(*out, WebArticleRun{
		Text: text, Bold: style.bold, Italic: style.italic, Link: style.link,
	})
}

// makeTextBlock 把行内片段拼成文本，按标点切句，并把样式片段对齐到每句。
func makeTextBlock(kind string, runs []WebArticleRun) *WebArticleBlock {
	runs = trimInlineRuns(runs)
	text := inlineRunsText(runs)
	if strings.TrimSpace(text) == "" {
		return nil
	}
	sentences := make([]WebArticleSentence, 0)
	cursor := 0
	for _, group := range pdf.SplitParagraphSentences(text) {
		for _, sentence := range group {
			idx := strings.Index(text[cursor:], sentence)
			if idx < 0 {
				continue
			}
			start := cursor + idx
			end := start + len(sentence)
			cursor = end
			styled := sliceInlineRuns(runs, start, end)
			if len(styled) == 0 {
				continue
			}
			sentences = append(sentences, WebArticleSentence{Text: sentence, Runs: styled})
		}
	}
	if len(sentences) == 0 {
		return nil
	}
	return &WebArticleBlock{Kind: kind, Text: strings.TrimSpace(text), Sentences: sentences}
}

func sliceInlineRuns(runs []WebArticleRun, start, end int) []WebArticleRun {
	var out []WebArticleRun
	pos := 0
	for _, run := range runs {
		runStart, runEnd := pos, pos+len(run.Text)
		pos = runEnd
		if runEnd <= start || runStart >= end {
			continue
		}
		lo, hi := 0, len(run.Text)
		if start > runStart {
			lo = start - runStart
		}
		if end < runEnd {
			hi = end - runStart
		}
		if lo >= hi {
			continue
		}
		part := run.Text[lo:hi]
		if strings.TrimSpace(part) == "" {
			continue
		}
		out = append(out, WebArticleRun{
			Text: part, Bold: run.Bold, Italic: run.Italic, Link: run.Link,
		})
	}
	return out
}

func trimInlineRuns(runs []WebArticleRun) []WebArticleRun {
	if len(runs) == 0 {
		return nil
	}
	runs[0].Text = strings.TrimLeft(runs[0].Text, " \t\n")
	runs[len(runs)-1].Text = strings.TrimRight(runs[len(runs)-1].Text, " \t\n")
	out := runs[:0]
	for _, run := range runs {
		if run.Text != "" {
			out = append(out, run)
		}
	}
	return out
}

func inlineRunsText(runs []WebArticleRun) string {
	var b strings.Builder
	for _, run := range runs {
		b.WriteString(run.Text)
	}
	return b.String()
}

// normalizeInlineText 把连续空白收成单个空格，同时保留首尾空格以维持词间距。
func normalizeInlineText(s string) string {
	var b strings.Builder
	inSpace := false
	for _, r := range s {
		if unicode.IsSpace(r) {
			if !inSpace {
				b.WriteByte(' ')
				inSpace = true
			}
			continue
		}
		inSpace = false
		b.WriteRune(r)
	}
	return b.String()
}

func htmlAttr(n *html.Node, name string) string {
	for _, attr := range n.Attr {
		if strings.EqualFold(attr.Key, name) {
			return attr.Val
		}
	}
	return ""
}

func hasHTMLAttr(n *html.Node, name string) bool {
	for _, attr := range n.Attr {
		if strings.EqualFold(attr.Key, name) {
			return true
		}
	}
	return false
}
