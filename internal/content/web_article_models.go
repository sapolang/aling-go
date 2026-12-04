package content

// WebArticleRun 是一段带行内样式的文本。
type WebArticleRun struct {
	Text   string `json:"text"`
	Bold   bool   `json:"bold,omitempty"`
	Italic bool   `json:"italic,omitempty"`
	Link   string `json:"link,omitempty"`
}

// WebArticleSentence 是一个可朗读的句子，Runs 保留行内样式用于显示。
type WebArticleSentence struct {
	Text string          `json:"text"`
	Runs []WebArticleRun `json:"runs"`
}

// WebArticleBlock 是正文的一个块：段落、标题、引用、列表项、代码块或图片。
type WebArticleBlock struct {
	Kind      string               `json:"kind"`
	Text      string               `json:"text"`
	Sentences []WebArticleSentence `json:"sentences"`
	ImageURL  string               `json:"imageUrl,omitempty"`
	ImageAlt  string               `json:"imageAlt,omitempty"`
}

// WebArticle 是网页正文抓取结果。
type WebArticle struct {
	OK        bool              `json:"ok"`
	Title     string            `json:"title"`
	SourceURL string            `json:"sourceUrl"`
	Blocks    []WebArticleBlock `json:"blocks"`
	Error     string            `json:"error"`
}

// WebArticleSaveResult 是保存网页文章为本地材料的结果。
type WebArticleSaveResult struct {
	OK        bool   `json:"ok"`
	Path      string `json:"path"`
	Title     string `json:"title"`
	SourceURL string `json:"sourceUrl"`
	Error     string `json:"error"`
}
