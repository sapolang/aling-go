package content

import "encoding/json"

type SubtitleItem struct {
	ID        int     `json:"id"`
	StartTime float64 `json:"startTime"`
	EndTime   float64 `json:"endTime"`
	Text      string  `json:"text"`
}

// UnmarshalJSON 兼容早期字幕缓存使用的 start/end 字段名。
// 当前序列化格式为 startTime/endTime，旧缓存缺这两个字段会反序列化成零值，
// 导致时间戳全部变成 0。当新字段为零时，用旧字段名兜底。
func (s *SubtitleItem) UnmarshalJSON(data []byte) error {
	type plain SubtitleItem
	var v struct {
		plain
		LegacyStart *float64 `json:"start"`
		LegacyEnd   *float64 `json:"end"`
	}
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	*s = SubtitleItem(v.plain)
	if s.StartTime == 0 && v.LegacyStart != nil {
		s.StartTime = *v.LegacyStart
	}
	if s.EndTime == 0 && v.LegacyEnd != nil {
		s.EndTime = *v.LegacyEnd
	}
	return nil
}

type WhisperStatus struct {
	Loaded  bool   `json:"loaded"`
	Loading bool   `json:"loading"`
	Model   string `json:"model"`
}

// RecentEntry 是最近打开列表的一项，供前端直接渲染。
type RecentEntry struct {
	Path         string  `json:"path"`
	Name         string  `json:"name"`
	Type         string  `json:"type"`
	LastPosition float64 `json:"lastPosition,omitempty"`
}

type LibraryImportResult struct {
	Files    []LibraryFile `json:"files"`
	Imported int           `json:"imported"`
	Skipped  int           `json:"skipped"`
	Dropped  int           `json:"dropped"`
}

type LibraryFile struct {
	Path         string  `json:"path"`
	Name         string  `json:"name"`
	Type         string  `json:"type"`
	FolderID     string  `json:"folderId"`
	AddedAt      string  `json:"addedAt"`
	LastPosition float64 `json:"lastPosition,omitempty"`
}

type Folder struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt string `json:"createdAt"`
	ParentID  string `json:"parentId"`
}

type LibraryData struct {
	Folders []Folder      `json:"folders"`
	Files   []LibraryFile `json:"files"`
}

type ArticleCategory struct {
	ID          int    `json:"id"`
	EnName      string `json:"enName"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Cover       string `json:"cover"`
	Length      int    `json:"length"`
}

type ArticleItem struct {
	ID             int    `json:"id"`
	CategoryEnName string `json:"categoryEnName"`
	Title          string `json:"title"`
	TitleTranslate string `json:"titleTranslate"`
	Text           string `json:"text"`
	TextTranslate  string `json:"textTranslate"`
	AudioSrc       string `json:"audioSrc"`
	LrcPosition    string `json:"lrcPosition"`
	QuestionJSON   string `json:"questionJson"`
	IndexOrder     int    `json:"indexOrder"`
}

type TypingRecord struct {
	ID        int     `json:"id"`
	ArticleID int     `json:"articleId"`
	Mode      string  `json:"mode"`
	Accuracy  float64 `json:"accuracy"`
	WPM       float64 `json:"wpm"`
	Duration  int     `json:"duration"`
	Mistakes  string  `json:"mistakes"`
	CreatedAt string  `json:"createdAt"`
}

type TypingProgress struct {
	ArticleID    int     `json:"articleId"`
	Mode         string  `json:"mode"`
	Position     int     `json:"position"`
	Completed    bool    `json:"completed"`
	BestAccuracy float64 `json:"bestAccuracy"`
	BestWPM      float64 `json:"bestWpm"`
	UpdatedAt    string  `json:"updatedAt"`
}
