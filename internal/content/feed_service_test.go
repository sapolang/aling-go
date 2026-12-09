package content

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"aling-go/internal/config"
	"aling-go/internal/core"
	"aling-go/internal/store"
	"aling-go/internal/store/userdb"
)

const sampleRSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>6 Minute English</title>
    <link>https://www.bbc.co.uk/programmes/p02pc9tn</link>
    <description>&lt;p&gt;Learn English in 6 minutes&lt;/p&gt;</description>
    <image><url>https://example.com/cover.jpg</url></image>
    <item>
      <title>Episode 1: Coffee</title>
      <description>All about coffee &amp; tea</description>
      <guid isPermaLink="false">ep-1</guid>
      <pubDate>Mon, 04 Nov 2024 09:00:00 +0000</pubDate>
      <enclosure url="https://example.com/ep1.mp3" type="audio/mpeg" length="12345"/>
      <itunes:duration>06:12</itunes:duration>
    </item>
    <item>
      <title>Episode 2: Sleep</title>
      <pubDate>Tue, 05 Nov 2024 09:00:00 +0000</pubDate>
      <enclosure url="https://example.com/ep2.mp3" type="audio/mpeg"/>
      <itunes:duration>3723</itunes:duration>
    </item>
    <item>
      <title>无音频的条目</title>
      <guid>ep-3</guid>
    </item>
  </channel>
</rss>`

func TestParseRSS(t *testing.T) {
	title, desc, image, siteURL, episodes, err := parseRSS([]byte(sampleRSS))
	if err != nil {
		t.Fatalf("parseRSS error: %v", err)
	}
	if title != "6 Minute English" {
		t.Errorf("title = %q", title)
	}
	if desc != "Learn English in 6 minutes" {
		t.Errorf("desc = %q", desc)
	}
	if image != "https://example.com/cover.jpg" {
		t.Errorf("image = %q", image)
	}
	if siteURL != "https://www.bbc.co.uk/programmes/p02pc9tn" {
		t.Errorf("siteURL = %q", siteURL)
	}
	// 没有 enclosure 的条目应被跳过
	if len(episodes) != 2 {
		t.Fatalf("episodes = %d, want 2", len(episodes))
	}
	if episodes[0].GUID != "ep-1" {
		t.Errorf("guid = %q", episodes[0].GUID)
	}
	if episodes[0].Duration != 372 {
		t.Errorf("duration = %d, want 372", episodes[0].Duration)
	}
	if episodes[0].PublishedAt != "2024-11-04T09:00:00Z" {
		t.Errorf("publishedAt = %q", episodes[0].PublishedAt)
	}
	// guid 缺失时回退到音频地址
	if episodes[1].GUID != "https://example.com/ep2.mp3" {
		t.Errorf("guid fallback = %q", episodes[1].GUID)
	}
	if episodes[1].Duration != 3723 {
		t.Errorf("duration = %d, want 3723", episodes[1].Duration)
	}
}

func TestParseRSSRejectsInvalidDocument(t *testing.T) {
	if _, _, _, _, _, err := parseRSS([]byte(`<html><body>not a feed</body></html>`)); err == nil {
		t.Fatal("expected error for non-rss document")
	}
}

const sampleAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <link rel="self" href="https://www.youtube.com/feeds/videos.xml?channel_id=UC123"/>
  <link rel="alternate" href="https://www.youtube.com/channel/UC123"/>
  <id>yt:channel:UC123</id>
  <title>Test Channel</title>
  <entry>
    <id>yt:video:abc</id>
    <title>Video One</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc"/>
    <published>2024-11-04T09:00:00+00:00</published>
    <updated>2024-11-05T09:00:00+00:00</updated>
    <media:group>
      <media:description>Desc &lt;b&gt;one&lt;/b&gt;</media:description>
      <media:thumbnail url="https://i.ytimg.com/vi/abc/hq.jpg"/>
      <media:content url="https://www.youtube.com/v/abc?version=3" type="application/x-shockwave-flash"/>
    </media:group>
  </entry>
</feed>`

func TestParseAtomYouTubeFeed(t *testing.T) {
	title, _, image, siteURL, episodes, err := parseRSS([]byte(sampleAtom))
	if err != nil {
		t.Fatalf("parseRSS error: %v", err)
	}
	if title != "Test Channel" {
		t.Errorf("title = %q", title)
	}
	// YouTube 的 Atom 源没有 logo，用首条视频封面兜底
	if image != "https://i.ytimg.com/vi/abc/hq.jpg" {
		t.Errorf("image = %q", image)
	}
	if siteURL != "https://www.youtube.com/channel/UC123" {
		t.Errorf("siteURL = %q", siteURL)
	}
	if len(episodes) != 1 {
		t.Fatalf("episodes = %d, want 1", len(episodes))
	}
	ep := episodes[0]
	if ep.Link != "https://www.youtube.com/watch?v=abc" {
		t.Errorf("link = %q", ep.Link)
	}
	// media:content 是视频播放页，不应被当成可下载音频
	if ep.AudioURL != "" {
		t.Errorf("audioURL = %q, want empty", ep.AudioURL)
	}
	if ep.GUID != "yt:video:abc" {
		t.Errorf("guid = %q", ep.GUID)
	}
	if ep.Description != "Desc one" {
		t.Errorf("description = %q", ep.Description)
	}
	if ep.PublishedAt != "2024-11-04T09:00:00Z" {
		t.Errorf("publishedAt = %q", ep.PublishedAt)
	}
	if ep.Image != "https://i.ytimg.com/vi/abc/hq.jpg" {
		t.Errorf("episode image = %q", ep.Image)
	}
}

const sampleRSSWithMedia = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Pod</title>
    <link>https://example.com</link>
    <description>Pod desc</description>
    <itunes:image href="https://example.com/cover.jpg"/>
    <item>
      <title>Ep with artwork</title>
      <guid>ep-a</guid>
      <pubDate>Tue, 05 Nov 2024 09:00:00 +0000</pubDate>
      <enclosure url="https://example.com/a.mp3" type="audio/mpeg"/>
      <media:thumbnail url="https://example.com/a.jpg"/>
    </item>
    <item>
      <title>Ep without artwork</title>
      <link>https://example.com/ep-b</link>
      <enclosure url="https://example.com/b.mp3" type="audio/mpeg"/>
    </item>
  </channel>
</rss>`

func TestParseRSSEpisodeArtwork(t *testing.T) {
	_, _, image, _, episodes, err := parseRSS([]byte(sampleRSSWithMedia))
	if err != nil {
		t.Fatalf("parseRSS error: %v", err)
	}
	// 频道没有 <image> 时用 itunes:image
	if image != "https://example.com/cover.jpg" {
		t.Errorf("feed image = %q", image)
	}
	if len(episodes) != 2 {
		t.Fatalf("episodes = %d, want 2", len(episodes))
	}
	if episodes[0].Image != "https://example.com/a.jpg" {
		t.Errorf("episode 0 image = %q", episodes[0].Image)
	}
	// 条目没有独立封面时用频道封面兜底
	if episodes[1].Image != "https://example.com/cover.jpg" {
		t.Errorf("episode 1 image = %q", episodes[1].Image)
	}
	if episodes[1].GUID != "https://example.com/b.mp3" {
		t.Errorf("episode 1 guid = %q", episodes[1].GUID)
	}
}

func TestParseDuration(t *testing.T) {
	cases := map[string]int{
		"":          0,
		"90":        90,
		"06:12":     372,
		"01:02:03":  3723,
		"not-a-num": 0,
	}
	for in, want := range cases {
		if got := parseDuration(in); got != want {
			t.Errorf("parseDuration(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestSanitizeFileName(t *testing.T) {
	if got := sanitizeFileName("EP1: Coffee / Tea?"); got != "EP1_ Coffee _ Tea_" {
		t.Errorf("sanitizeFileName = %q", got)
	}
	if got := sanitizeFileName("   "); got != "" {
		t.Errorf("blank name = %q", got)
	}
}

func TestHTTPClientReusesConnections(t *testing.T) {
	var mu sync.Mutex
	remotes := map[string]struct{}{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		remotes[r.RemoteAddr] = struct{}{}
		mu.Unlock()
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()

	svc := &FeedService{}
	for i := 0; i < 5; i++ {
		resp, err := svc.httpClient().Get(srv.URL)
		if err != nil {
			t.Fatalf("request %d: %v", i, err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	}

	// 连接复用时所有请求应来自同一个本地连接
	if len(remotes) != 1 {
		t.Fatalf("got %d connections, want 1 (keep-alive not reused)", len(remotes))
	}
}

func TestSetProxyRebuildsHTTPClient(t *testing.T) {
	dir := t.TempDir()
	svc := &FeedService{dataDir: dir, store: config.New(dir, nil)}
	before := svc.httpClient()
	if got := svc.httpClient(); got != before {
		t.Fatal("httpClient should be cached")
	}

	if r := svc.SetProxy("http://127.0.0.1:7890"); !r.OK {
		t.Fatalf("SetProxy failed: %s", r.Error)
	}
	if svc.httpClient() == before {
		t.Fatal("proxy change should rebuild the HTTP client")
	}
}

func TestFeedHTTPClientUsesSystemProxyByDefault(t *testing.T) {
	dir := t.TempDir()
	svc := &FeedService{dataDir: dir, store: config.New(dir, nil)}

	client := svc.httpClient()
	transport, ok := client.Transport.(*http.Transport)
	if !ok || transport.Proxy == nil {
		t.Fatal("default feed client should have a proxy function")
	}

	req, err := http.NewRequest(http.MethodGet, "https://example.com/feed.xml", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if r := svc.SetProxy("http://127.0.0.1:7890"); !r.OK {
		t.Fatalf("SetProxy failed: %s", r.Error)
	}
	transport = svc.httpClient().Transport.(*http.Transport)
	got, err := transport.Proxy(req)
	if err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
		t.Fatalf("proxy after SetProxy = %v, %v; want manually configured proxy", got, err)
	}
}

func TestBilibiliProxyUsesServerSideStreamID(t *testing.T) {
	s := &MediaService{mediaPort: 18080}
	for _, raw := range []string{
		"https://example.com/video.mp4",
		"http://upos-sz-mirror.bilivideo.com/video.mp4",
		"https://bilivideo.com.evil.example/video.mp4",
		"https://upos-sz-mirror.bilivideo.com@evil.example/video.mp4",
	} {
		if got := s.biliProxyURL(raw); got != "" {
			t.Errorf("biliProxyURL(%q) = %q, want empty", raw, got)
		}
	}

	upstream := "https://upos-sz-mirror.bilivideo.com/video.mp4?foo=bar"
	proxy := s.biliProxyURL(upstream)
	parsed, err := url.Parse(proxy)
	if err != nil {
		t.Fatalf("parse proxy URL: %v", err)
	}
	if parsed.Query().Get("url") != "" {
		t.Fatalf("proxy URL still exposes upstream URL: %q", proxy)
	}
	id := parsed.Query().Get("id")
	if id == "" {
		t.Fatalf("proxy URL has no stream ID: %q", proxy)
	}
	if s.biliStreamID != id || s.biliUpstream != upstream {
		t.Fatalf("stored stream = (%q, %q), want (%q, %q)", s.biliStreamID, s.biliUpstream, id, upstream)
	}

	s.remoteClientFn = func() *http.Client { return http.DefaultClient }
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/bili-stream?url="+url.QueryEscape("https://example.com/video.mp4"), nil)
	s.handleBiliStream(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("legacy URL parameter status = %d, want %d", recorder.Code, http.StatusBadRequest)
	}
}

func TestBilibiliProxyFallsBackToBackupCDN(t *testing.T) {
	const backup = "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a.mp4?e=tok"

	t.Run("rotated CDN host is allowed", func(t *testing.T) {
		s := &MediaService{mediaPort: 18080}
		primary := "https://q6ux09t.edge.mountaintoys.cn:4483/upgcxcode/a.mp4?e=tok"
		proxy := s.biliProxyURLForDURL(biliPlayURLDURL{URL: primary, BackupURL: []string{backup}})
		if proxy == "" {
			t.Fatal("primary CDN host should pass validation")
		}
		if s.biliUpstream != primary {
			t.Fatalf("biliUpstream = %q, want %q", s.biliUpstream, primary)
		}
	})

	t.Run("fallback to backup when primary is rejected", func(t *testing.T) {
		s := &MediaService{mediaPort: 18080}
		proxy := s.biliProxyURLForDURL(biliPlayURLDURL{
			URL:       "https://cdn.example.com/a.mp4",
			BackupURL: []string{"http://upos-sz-mirror.bilivideo.com/a.mp4", backup},
		})
		if proxy == "" {
			t.Fatal("should fall back to an allowed backup URL")
		}
		if s.biliUpstream != backup {
			t.Fatalf("biliUpstream = %q, want %q", s.biliUpstream, backup)
		}
	})

	t.Run("reject all unsafe candidates", func(t *testing.T) {
		s := &MediaService{mediaPort: 18080}
		proxy := s.biliProxyURLForDURL(biliPlayURLDURL{
			URL:       "https://evil.example/a.mp4",
			BackupURL: []string{"https://bilivideo.com.evil.example/a.mp4"},
		})
		if proxy != "" {
			t.Fatalf("biliProxyURLForDURL = %q, want empty", proxy)
		}
		if s.biliStreamID != "" || s.biliUpstream != "" {
			t.Fatal("rejected candidates must not be registered as upstream")
		}
	})
}

// biliRoundTripperFunc 把发往 B站 API 的请求重定向到本地测试服务
type biliRoundTripperFunc func(*http.Request) (*http.Response, error)

func (f biliRoundTripperFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestGetBilibiliStreamWithRotatedCDN(t *testing.T) {
	viewJSON := `{"code":0,"message":"OK","data":{"title":"测试视频","duration":42,"cid":12345,"pic":"https://i0.hdslb.com/bfs/archive/cover.jpg"}}`
	playJSON := `{"code":0,"message":"OK","data":{"quality":64,"durl":[{"url":"https://q6ux09t.edge.mountaintoys.cn:4483/upgcxcode/v.mp4?e=tok","backup_url":["https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/v.mp4?e=tok"]}]}}`

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "playurl") {
			_, _ = io.WriteString(w, playJSON)
			return
		}
		_, _ = io.WriteString(w, viewJSON)
	}))
	defer srv.Close()

	s := &MediaService{mediaPort: 18080}
	s.SetBilibiliAuth(func() string { return "test-cookie" }, func() *http.Client {
		return &http.Client{Transport: biliRoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			req.URL.Scheme = "http"
			req.URL.Host = strings.TrimPrefix(srv.URL, "http://")
			return http.DefaultTransport.RoundTrip(req)
		})}
	})

	res := s.GetBilibiliStream("BV1vHy2zSEGp", 0)
	if !res.OK || res.URL == "" {
		t.Fatalf("GetBilibiliStream failed: %+v", res)
	}
	if res.Title != "测试视频" || res.Duration != 42 || res.Quality != 64 {
		t.Fatalf("unexpected stream result: %+v", res)
	}
	if !strings.Contains(res.URL, "/bili-stream?id=") {
		t.Fatalf("unexpected proxy URL: %q", res.URL)
	}
	if !strings.HasPrefix(s.biliUpstream, "https://q6ux09t.edge.mountaintoys.cn:4483/") {
		t.Fatalf("unexpected upstream: %q", s.biliUpstream)
	}
}

func TestDetectPlatformAnchorsURL(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		kind platformKind
		id   string
	}{
		{name: "youtube watch", raw: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", kind: platformYouTube, id: "video:dQw4w9WgXcQ"},
		{name: "youtube watch with params", raw: "https://www.youtube.com/watch?foo=1&v=dQw4w9WgXcQ", kind: platformYouTube, id: "video:dQw4w9WgXcQ"},
		{name: "youtube short", raw: "https://youtu.be/dQw4w9WgXcQ?t=1", kind: platformYouTube, id: "video:dQw4w9WgXcQ"},
		{name: "youtube handle without scheme", raw: "www.youtube.com/@MKBHD", kind: platformYouTube, id: "@MKBHD"},
		{name: "bilibili space", raw: "https://space.bilibili.com/123456", kind: platformBilibili, id: "123456"},
		{name: "fake youtube in query", raw: "https://evil.example/?next=https://www.youtube.com/@MKBHD", kind: platformYouTube, id: ""},
		{name: "fake bilibili in path", raw: "https://evil.example/https://space.bilibili.com/123456", kind: platformBilibili, id: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			kind, id := DetectPlatform(tt.raw)
			if kind != tt.kind || id != tt.id {
				t.Fatalf("DetectPlatform(%q) = (%v, %q), want (%v, %q)", tt.raw, kind, id, tt.kind, tt.id)
			}
		})
	}
}

func TestExtractYouTubeChannelIDFromCanonicalHref(t *testing.T) {
	const channelID = "UC1234567890123456789012"
	data := []byte(`<html><head><link rel="alternate" href="https://evil.example/"><link rel="canonical" href="https://www.youtube.com/channel/` + channelID + `"></head></html>`)
	got, err := extractYouTubeChannelID(data)
	if err != nil || got != channelID {
		t.Fatalf("extractYouTubeChannelID() = %q, %v; want %q", got, err, channelID)
	}
}

func TestBilibiliMidFromURLBoundaries(t *testing.T) {
	for _, raw := range []string{
		"https://rsshub.app/bilibili/user/video/12345",
		"https://space.bilibili.com/12345",
	} {
		if got := bilibiliMidFromURL(raw); got != "12345" {
			t.Errorf("bilibiliMidFromURL(%q) = %q, want 12345", raw, got)
		}
	}
	fake := "https://evil.example/?next=space.bilibili.com/12345"
	if got := bilibiliMidFromURL(fake); got != "" {
		t.Errorf("bilibiliMidFromURL(%q) = %q, want empty", fake, got)
	}
}

const sampleRSSWithVideo = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Video Pod</title>
    <link>https://example.com</link>
    <item>
      <title>Direct video</title>
      <guid>v-1</guid>
      <link>https://example.com/watch/1</link>
      <media:content url="https://cdn.example.com/clips/1.mp4" type="video/mp4"/>
    </item>
    <item>
      <title>Video enclosure</title>
      <guid>v-2</guid>
      <enclosure url="https://cdn.example.com/clips/2.webm" type="video/webm"/>
    </item>
    <item>
      <title>Page only</title>
      <guid>v-3</guid>
      <link>https://vimeo.com/12345</link>
      <media:content url="https://vimeo.com/12345" type="text/html"/>
    </item>
  </channel>
</rss>`

func TestParseRSSKeepsDirectVideoURL(t *testing.T) {
	_, _, _, _, episodes, err := parseRSS([]byte(sampleRSSWithVideo))
	if err != nil {
		t.Fatalf("parseRSS error: %v", err)
	}
	if len(episodes) != 3 {
		t.Fatalf("episodes = %d, want 3", len(episodes))
	}
	// media:content 的直链视频要保留为 mediaUrl，不能当成音频或丢弃
	if episodes[0].MediaURL != "https://cdn.example.com/clips/1.mp4" {
		t.Errorf("episode 0 mediaUrl = %q", episodes[0].MediaURL)
	}
	if episodes[0].AudioURL != "" {
		t.Errorf("episode 0 audioUrl = %q, want empty", episodes[0].AudioURL)
	}
	// enclosure 指向视频文件时同样归入 mediaUrl
	if episodes[1].MediaURL != "https://cdn.example.com/clips/2.webm" {
		t.Errorf("episode 1 mediaUrl = %q", episodes[1].MediaURL)
	}
	if episodes[1].AudioURL != "" {
		t.Errorf("episode 1 audioUrl = %q, want empty", episodes[1].AudioURL)
	}
	// 视频播放页既不是音频也不是可播放的直链
	if episodes[2].MediaURL != "" || episodes[2].AudioURL != "" {
		t.Errorf("page episode URLs = (%q, %q), want empty", episodes[2].AudioURL, episodes[2].MediaURL)
	}
}

func TestDirectVideoURLChecks(t *testing.T) {
	videoCases := []struct {
		raw  string
		typ  string
		want bool
	}{
		{"https://cdn.example.com/v/1.mp4", "", true},
		{"https://cdn.example.com/v/1.webm?token=abc", "", true},
		{"https://cdn.example.com/stream/1", "video/mp4", true},
		{"https://cdn.example.com/watch/1", "video/mp4", true},
		{"https://cdn.example.com/page.html", "video/mp4", false},
		{"https://www.youtube.com/watch?v=abc", "video/mp4", false},
		{"https://cdn.example.com/a.mp3", "audio/mpeg", false},
	}
	for _, tt := range videoCases {
		if got := isDirectVideoURL(tt.raw, tt.typ); got != tt.want {
			t.Errorf("isDirectVideoURL(%q, %q) = %v, want %v", tt.raw, tt.typ, got, tt.want)
		}
	}

	pageCases := []struct {
		raw  string
		typ  string
		want bool
	}{
		{"https://www.youtube.com/watch?v=abc", "", true},
		{"https://www.youtube.com/watch?v=abc", "video/mp4", true},
		{"https://www.youtube.com/v/abc?version=3", "application/x-shockwave-flash", true},
		{"https://vimeo.com/12345", "text/html", true},
		{"https://cdn.example.com/v/1.mp4", "", false},
		{"https://cdn.example.com/a.mp3", "", false},
		{"https://cdn.example.com/clips/1.mp4", "video/mp4", false},
	}
	for _, tt := range pageCases {
		if got := isMediaPageURL(tt.raw, tt.typ); got != tt.want {
			t.Errorf("isMediaPageURL(%q, %q) = %v, want %v", tt.raw, tt.typ, got, tt.want)
		}
	}
}

// setupFeedTestDB 替换全局用户库，供需要查询节目表的处理函数测试使用
func setupFeedTestDB(t *testing.T) *sql.DB {
	t.Helper()
	prev := core.DB
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	if _, err := db.Exec(store.Schema); err != nil {
		_ = db.Close()
		t.Fatalf("create schema: %v", err)
	}
	core.DB = db
	t.Cleanup(func() {
		core.DB = prev
		_ = db.Close()
	})
	return db
}

func TestPodcastStreamRejectsUnknownEpisode(t *testing.T) {
	setupFeedTestDB(t)
	s := &MediaService{remoteClientFn: func() *http.Client { return http.DefaultClient }}

	recorder := httptest.NewRecorder()
	s.handlePodcastStream(recorder, httptest.NewRequest(http.MethodGet, "/podcast-stream?id=99", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
}

func TestPodcastStreamForwardsRangeForMediaURL(t *testing.T) {
	db := setupFeedTestDB(t)

	var gotRange string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotRange = r.Header.Get("Range")
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Range", "bytes 0-3/100")
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("data"))
	}))
	defer upstream.Close()

	if _, err := db.Exec(`INSERT INTO feeds (url, title) VALUES ('https://feed.example/rss', 'Feed')`); err != nil {
		t.Fatalf("insert feed: %v", err)
	}
	if _, err := db.Exec(
		`INSERT INTO feed_episodes (feed_id, guid, title, media_url) VALUES (1, 'ep-1', 'Ep', ?)`,
		upstream.URL+"/video.mp4",
	); err != nil {
		t.Fatalf("insert episode: %v", err)
	}

	s := &MediaService{remoteClientFn: func() *http.Client { return http.DefaultClient }}
	request := httptest.NewRequest(http.MethodGet, "/podcast-stream?id=1", nil)
	request.Header.Set("Range", "bytes=0-3")
	recorder := httptest.NewRecorder()
	s.handlePodcastStream(recorder, request)

	if gotRange != "bytes=0-3" {
		t.Errorf("upstream Range = %q, want bytes=0-3", gotRange)
	}
	if recorder.Code != http.StatusPartialContent {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusPartialContent)
	}
	if recorder.Body.String() != "data" {
		t.Errorf("body = %q, want data", recorder.Body.String())
	}
}

// 多 P 视频：cid 选择对应分 P，时长用该 P 自身时长而非累加总时长，并校验非法 cid。
func TestGetBilibiliStreamParts(t *testing.T) {
	viewJSON := `{"code":0,"message":"OK","data":{"title":"合集视频","duration":2108,"cid":111,"pic":"https://i0.hdslb.com/bfs/archive/cover.jpg","pages":[{"cid":111,"page":1,"part":"导览","duration":295},{"cid":222,"page":2,"part":"正片","duration":1813}]}}`
	playJSON := `{"code":0,"message":"OK","data":{"quality":64,"durl":[{"url":"https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/v.mp4?e=tok"}]}}`

	var seenCIDs []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "playurl") {
			seenCIDs = append(seenCIDs, r.URL.Query().Get("cid"))
			_, _ = io.WriteString(w, playJSON)
			return
		}
		_, _ = io.WriteString(w, viewJSON)
	}))
	defer srv.Close()

	s := &MediaService{mediaPort: 18080}
	s.SetBilibiliAuth(func() string { return "test-cookie" }, func() *http.Client {
		return &http.Client{Transport: biliRoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			req.URL.Scheme = "http"
			req.URL.Host = strings.TrimPrefix(srv.URL, "http://")
			return http.DefaultTransport.RoundTrip(req)
		})}
	})

	// 默认取 P1，时长为该 P 自身时长（不是 2108 秒的总时长）
	def := s.GetBilibiliStream("BV1BWsm6bEy1", 0)
	if !def.OK || def.CID != 111 || def.Duration != 295 {
		t.Fatalf("默认分 P 结果 = %+v, want CID=111 Duration=295", def)
	}
	if len(def.Parts) != 2 || def.Parts[1].CID != 222 || def.Parts[1].Title != "正片" {
		t.Fatalf("分 P 列表不正确: %+v", def.Parts)
	}

	// 指定 P2：取流 cid 与时长都切到 P2
	res := s.GetBilibiliStream("BV1BWsm6bEy1", 222)
	if !res.OK || res.CID != 222 || res.Duration != 1813 {
		t.Fatalf("指定 P2 结果 = %+v, want CID=222 Duration=1813", res)
	}
	if len(seenCIDs) != 2 || seenCIDs[0] != "111" || seenCIDs[1] != "222" {
		t.Fatalf("playurl 请求的 cid = %v, want [111 222]", seenCIDs)
	}

	// 非法 cid 被拒绝，不发起取流请求
	bad := s.GetBilibiliStream("BV1BWsm6bEy1", 999)
	if bad.OK || bad.Error == "" {
		t.Fatalf("非法 cid 应报错: %+v", bad)
	}
	if len(seenCIDs) != 2 {
		t.Fatalf("非法 cid 不应请求 playurl, seen = %v", seenCIDs)
	}
}

// GetBilibiliInfo 只取视频信息与分 P，不应触发 playurl 取流。
func TestGetBilibiliInfo(t *testing.T) {
	viewJSON := `{"code":0,"message":"OK","data":{"title":"合集视频","duration":2108,"cid":111,"pic":"https://i0.hdslb.com/bfs/archive/cover.jpg","pages":[{"cid":111,"page":1,"part":"导览","duration":295},{"cid":222,"page":2,"part":"正片","duration":1813}]}}`

	playurlCalls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "playurl") {
			playurlCalls++
			_, _ = io.WriteString(w, `{"code":0}`)
			return
		}
		_, _ = io.WriteString(w, viewJSON)
	}))
	defer srv.Close()

	s := &MediaService{mediaPort: 18080}
	s.SetBilibiliAuth(func() string { return "test-cookie" }, func() *http.Client {
		return &http.Client{Transport: biliRoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			req.URL.Scheme = "http"
			req.URL.Host = strings.TrimPrefix(srv.URL, "http://")
			return http.DefaultTransport.RoundTrip(req)
		})}
	})

	info := s.GetBilibiliInfo("BV1BWsm6bEy1")
	if !info.OK || info.CID != 111 || info.Title != "合集视频" {
		t.Fatalf("GetBilibiliInfo = %+v", info)
	}
	if len(info.Parts) != 2 || info.Parts[1].CID != 222 || info.Parts[1].Title != "正片" {
		t.Fatalf("分 P 列表不正确: %+v", info.Parts)
	}
	if playurlCalls != 0 {
		t.Fatalf("GetBilibiliInfo 不应请求 playurl, calls = %d", playurlCalls)
	}

	if bad := s.GetBilibiliInfo("not-a-bvid"); bad.OK || bad.Error == "" {
		t.Fatalf("非法 bvid 应报错: %+v", bad)
	}
}

func TestSplitBiliVideoID(t *testing.T) {
	cases := []struct {
		in   string
		bvid string
		cid  int64
	}{
		{"bv:BV1BWsm6bEy1", "BV1BWsm6bEy1", 0},
		{"bv:BV1BWsm6bEy1:222", "BV1BWsm6bEy1", 222},
		{"BV1vHy2zSEGp:999", "BV1vHy2zSEGp", 999},
		{"bv:BV1vHy2zSEGp:bad", "BV1vHy2zSEGp", 0},
	}
	for _, c := range cases {
		bvid, cid := splitBiliVideoID(c.in)
		if bvid != c.bvid || cid != c.cid {
			t.Errorf("splitBiliVideoID(%q) = (%q, %d), want (%q, %d)", c.in, bvid, cid, c.bvid, c.cid)
		}
	}
}

// 节目列表分页：limit+1 探测 HasMore，offset 递增不重不漏。
func TestFeedEpisodesPagination(t *testing.T) {
	db := setupFeedTestDB(t)
	ctx := context.Background()
	const feedID = int64(77)

	res, err := q().AddFeed(ctx, userdb.AddFeedParams{
		Url: "https://example.com/podcast.xml", Title: "测试订阅",
	})
	if err != nil {
		t.Fatal(err)
	}
	fid := res

	for i := 0; i < 7; i++ {
		if err := q().UpsertFeedEpisode(ctx, userdb.UpsertFeedEpisodeParams{
			FeedID: fid, Guid: fmt.Sprintf("guid-%d", i),
			Title: fmt.Sprintf("节目 %d", i), PublishedAt: fmt.Sprintf("2026-01-%02dT00:00:00Z", i+1),
		}); err != nil {
			t.Fatal(err)
		}
	}
	_ = feedID

	s := &FeedService{}
	first := s.FeedEpisodes(fid, 3, 0)
	if first.Error != "" || len(first.Episodes) != 3 || !first.HasMore {
		t.Fatalf("第一页 = %+v, want 3 条且 HasMore", first)
	}
	if first.Episodes[0].Title != "节目 6" || first.Episodes[2].Title != "节目 4" {
		t.Fatalf("第一页顺序不对: %s / %s", first.Episodes[0].Title, first.Episodes[2].Title)
	}

	second := s.FeedEpisodes(fid, 3, 3)
	if len(second.Episodes) != 3 || !second.HasMore {
		t.Fatalf("第二页 = %+v, want 3 条且 HasMore", second)
	}

	last := s.FeedEpisodes(fid, 3, 6)
	if len(last.Episodes) != 1 || last.HasMore {
		t.Fatalf("末页 = %+v, want 1 条且 !HasMore", last)
	}
	if last.Episodes[0].Title != "节目 0" {
		t.Fatalf("末页标题 = %s, want 节目 0", last.Episodes[0].Title)
	}

	// 边界：offset 超出范围返回空且无更多
	beyond := s.FeedEpisodes(fid, 3, 99)
	if len(beyond.Episodes) != 0 || beyond.HasMore {
		t.Fatalf("越界页 = %+v, want 空且 !HasMore", beyond)
	}
	_ = db
}
