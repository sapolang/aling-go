package content

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestWebArticleLoadFile(t *testing.T) {
	dataDir := t.TempDir()
	webDir := webArticleDir(dataDir)
	if err := os.MkdirAll(webDir, 0755); err != nil {
		t.Fatal(err)
	}
	original := WebArticle{
		OK:        true,
		Title:     "Saved article",
		SourceURL: "https://example.com/post",
		Blocks: []WebArticleBlock{{
			Kind:      "p",
			Text:      "Hello world.",
			Sentences: []WebArticleSentence{{Text: "Hello world.", Runs: []WebArticleRun{{Text: "Hello world."}}}},
		}},
	}
	b, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(webDir, "abc.webarticle")
	if err := os.WriteFile(path, b, 0644); err != nil {
		t.Fatal(err)
	}

	svc := NewWebArticleService(nil, dataDir)
	got := svc.WebArticleLoadFile(path)
	if !got.OK || got.Title != original.Title || got.SourceURL != original.SourceURL {
		t.Fatalf("unexpected loaded article: %+v", got)
	}
	if len(got.Blocks) != 1 || got.Blocks[0].Kind != "p" || len(got.Blocks[0].Sentences) != 1 {
		t.Fatalf("unexpected blocks: %+v", got.Blocks)
	}

	if r := svc.WebArticleLoadFile(filepath.Join(dataDir, "abc.txt")); r.OK || r.Error == "" {
		t.Fatalf("expected non-webarticle file to be rejected, got %+v", r)
	}

	outside := filepath.Join(t.TempDir(), "outside.webarticle")
	if err := os.WriteFile(outside, b, 0644); err != nil {
		t.Fatal(err)
	}
	if r := svc.WebArticleLoadFile(outside); r.OK || r.Error == "" {
		t.Fatalf("expected outside path to be rejected, got %+v", r)
	}
}

func TestLibraryAddWeb(t *testing.T) {
	dataDir := t.TempDir()
	svc := NewLibraryService(nil, dataDir)
	path := filepath.Join(dataDir, "abc.webarticle")

	files := svc.LibraryAddWeb(path, "文章标题")
	if len(files) != 1 || files[0].Type != "web" || files[0].Name != "文章标题" {
		t.Fatalf("unexpected library files: %+v", files)
	}

	// 同一路径重复保存只更新名称，不产生重复条目
	files = svc.LibraryAddWeb(path, "新标题")
	if len(files) != 1 || files[0].Name != "新标题" {
		t.Fatalf("expected one deduped entry, got %+v", files)
	}

	data, err := os.ReadFile(filepath.Join(dataDir, "library.json"))
	if err != nil {
		t.Fatal(err)
	}
	var lib LibraryData
	if err := json.Unmarshal(data, &lib); err != nil {
		t.Fatal(err)
	}
	if len(lib.Files) != 1 || lib.Files[0].Path != path {
		t.Fatalf("unexpected persisted library: %+v", lib.Files)
	}
}
