package api

import (
	"net/http"
	"net/url"
	"strings"
)

// handleTranscribe 触发一次异步转录。转录耗时较长，启动 goroutine 后立即返回，
// 前端通过 /api/transcribe/status 轮询进度与结果。
func (s *Server) handleTranscribe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	path := transcribePath(r)
	if path == "" {
		http.Error(w, "invalid path", http.StatusBadRequest)
		return
	}
	if _, status := s.deps.Media.AuthorizeMediaPath(path); status != 0 {
		http.Error(w, http.StatusText(status), status)
		return
	}
	if !s.mediaInLibrary(path) {
		http.Error(w, "path not in library", http.StatusForbidden)
		return
	}
	if s.deps.Transcriber == nil {
		http.Error(w, "transcriber unavailable", http.StatusServiceUnavailable)
		return
	}

	s.transcribeMu.Lock()
	if job := s.transcribeJobs[path]; job != nil && job.Status == "running" {
		s.transcribeMu.Unlock()
		s.writeJSON(w, http.StatusOK, transcribeTrigger{Accepted: true, AlreadyRunning: true})
		return
	}
	s.transcribeJobs[path] = &transcribeJob{Status: "running"}
	s.transcribeMu.Unlock()

	// 独立 goroutine 执行转录；TranscribeAt 内部会把字幕写进 PWA 读取的缓存。
	// 状态在结束时更新，失败原因带回给轮询方。
	go func() {
		subs, err := s.deps.Transcriber.TranscribeAt(path, 0)
		s.transcribeMu.Lock()
		defer s.transcribeMu.Unlock()
		job := s.transcribeJobs[path]
		if job == nil || job.Status != "running" {
			return
		}
		if err != nil {
			job.Status = "failed"
			job.Error = err.Error()
			return
		}
		job.Status = "done"
		job.Count = len(subs)
	}()

	s.writeJSON(w, http.StatusOK, transcribeTrigger{Accepted: true})
}

// handleTranscribeStatus 返回指定媒体的转录状态。
// 内存态为空时回看字幕缓存：应用重启后仍能显示「已转录」。
func (s *Server) handleTranscribeStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	path := transcribePath(r)
	if path == "" {
		http.Error(w, "invalid path", http.StatusBadRequest)
		return
	}
	if _, status := s.deps.Media.AuthorizeMediaPath(path); status != 0 {
		http.Error(w, http.StatusText(status), status)
		return
	}
	if !s.mediaInLibrary(path) {
		http.Error(w, "path not in library", http.StatusForbidden)
		return
	}

	s.transcribeMu.RLock()
	var job transcribeJob
	if current := s.transcribeJobs[path]; current != nil {
		job = *current
	} else {
		job.Status = "idle"
	}
	s.transcribeMu.RUnlock()

	// 无内存任务时，缓存里有字幕即视为已转录（覆盖应用重启的情况）。
	if job.Status == "idle" && s.deps.Library != nil {
		if cached := s.deps.Library.GetCachedSubtitles(path); len(cached) > 0 {
			job.Status = "done"
			job.Count = len(cached)
		}
	}
	s.writeJSON(w, http.StatusOK, job)
}

// transcribePath 读取并规范化 path 查询参数，兼容重复编码（与 /api/subtitles 一致）。
func transcribePath(r *http.Request) string {
	path := strings.TrimSpace(r.URL.Query().Get("path"))
	if decoded, err := url.QueryUnescape(path); err == nil {
		path = decoded
	}
	return strings.TrimSpace(path)
}

// mediaInLibrary 只允许素材库登记的音视频触发转录，避免对 PDF/网页等无效转录。
func (s *Server) mediaInLibrary(path string) bool {
	if s.deps.Library == nil {
		return false
	}
	for _, f := range s.deps.Library.LibraryList().Files {
		if f.Path == path && (f.Type == "video" || f.Type == "audio") {
			return true
		}
	}
	return false
}

type transcribeTrigger struct {
	Accepted       bool `json:"accepted"`
	AlreadyRunning bool `json:"alreadyRunning,omitempty"`
}
