package system

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"aling-go/internal/config"
	"aling-go/internal/core"
	"aling-go/internal/store/userdb"

	"github.com/sashabaranov/go-openai"
	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	aiKindTranslate      = "translate"
	aiKindExplain        = "explain"
	aiKindTranslateBatch = "translate-batch"
	// 提示词版本参与缓存 key，改 prompt 后不会命中旧缓存
	aiPromptVersion = "v1"
	// 批量字幕翻译单独的版本：改 batch prompt 只让批量缓存失效，不影响单句翻译与解释
	aiBatchPromptVersion = "v2"
	defaultAIBaseURL     = "https://api.deepseek.com"
	defaultAIModel       = "deepseek-flash"
	// SubtitleTranslateBatchSize 整份字幕翻译每批句数：一次请求翻多句，兼顾 context 长度与请求次数。
	SubtitleTranslateBatchSize = 30
)

// AIConfig 本地持久化的模型接入配置（含 API Key，文件权限 0600）
type AIConfig struct {
	BaseURL string `json:"baseUrl"`
	APIKey  string `json:"apiKey"`
	Model   string `json:"model"`
}

// AIConfigView 回传前端的配置视图
type AIConfigView struct {
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
	HasKey  bool   `json:"hasKey"`
	// APIKeyMask 已保存 Key 的掩码，与原文等长，直接展示在输入框
	APIKeyMask string `json:"apiKeyMask"`
}

// maskAPIKey 保留首尾，中间用 * 填充，掩码长度与原文一致
func maskAPIKey(key string) string {
	n := len(key)
	if n == 0 {
		return ""
	}
	if n <= 13 {
		return strings.Repeat("*", n)
	}
	return key[:9] + strings.Repeat("*", n-13) + key[n-4:]
}

type AITestResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// AIModelListResult 从服务端拉取到的可用模型列表
type AIModelListResult struct {
	OK     bool     `json:"ok"`
	Models []string `json:"models"`
	Error  string   `json:"error"`
}

// ActionResult 是只有成功/失败语义的通用结果
type ActionResult struct {
	OK      bool   `json:"ok"`
	Error   string `json:"error"`
	Message string `json:"message"`
}

type AIStreamResult struct {
	Cached bool   `json:"cached"`
	Text   string `json:"text"`
	Error  string `json:"error"`
}

type AIExplainResult struct {
	OK    bool           `json:"ok"`
	Error string         `json:"error"`
	Data  *AIExplainData `json:"data,omitempty"`
}

// AIExplainData 句子详解的结构化输出
type AIExplainData struct {
	Translation string `json:"translation"`
	Grammar     string `json:"grammar"`
	Keywords    []struct {
		Word    string `json:"word"`
		Meaning string `json:"meaning"`
		Note    string `json:"note"`
	} `json:"keywords"`
	Context  string `json:"context"`
	Pitfalls string `json:"pitfalls"`
}

// AIChatMessage 一条问答消息，用于把多轮对话历史回传给模型。
type AIChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// AIChatRequest 围绕当前句的多轮问答请求。
type AIChatRequest struct {
	// Sentence 当前正在精读的句子
	Sentence string `json:"sentence"`
	// Context 候选上下文（通常为本段或全文）
	Context string `json:"context"`
	// Question 本轮用户问题
	Question string `json:"question"`
	// History 之前的多轮对话，按时间顺序排列
	History []AIChatMessage `json:"history"`
}

type AIService struct {
	app   *application.App
	store *config.Store
	mu    sync.RWMutex
	cfg   AIConfig
}

func NewAIService(app *application.App, store *config.Store) *AIService {
	cfg := AIConfig{BaseURL: defaultAIBaseURL, Model: defaultAIModel}
	st := store.Settings()
	if v := strings.TrimSpace(st.AIBaseURL); v != "" {
		cfg.BaseURL = strings.TrimRight(v, "/")
	}
	if v := strings.TrimSpace(st.AIModel); v != "" {
		cfg.Model = v
	}
	cfg.APIKey = store.Secrets().AIAPIKey
	return &AIService{app: app, store: store, cfg: cfg}
}

func (s *AIService) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	return nil
}
func (s *AIService) ServiceShutdown() error { return nil }

// logger 返回服务绑定的日志器；单测直接构造 AIService 时退回默认日志器。
func (s *AIService) logger() *slog.Logger {
	if s.app != nil && s.app.Logger != nil {
		return s.app.Logger
	}
	return slog.Default()
}

// --- 配置 ---

func (s *AIService) GetAIConfig() AIConfigView {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return AIConfigView{BaseURL: s.cfg.BaseURL, Model: s.cfg.Model, HasKey: s.cfg.APIKey != "", APIKeyMask: maskAPIKey(s.cfg.APIKey)}
}

// SetAIConfig 保存配置；apiKey 为空时保留原值
func (s *AIService) SetAIConfig(in AIConfig) ActionResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	if v := strings.TrimSpace(in.BaseURL); v != "" {
		s.cfg.BaseURL = strings.TrimRight(v, "/")
	}
	if v := strings.TrimSpace(in.Model); v != "" {
		s.cfg.Model = v
	}
	if v := strings.TrimSpace(in.APIKey); v != "" {
		s.cfg.APIKey = v
	}
	if err := s.saveConfig(); err != nil {
		return ActionResult{Error: err.Error()}
	}
	return ActionResult{OK: true}
}

// ListAIModels 从 OpenAI 兼容的 /models 端点拉取可用模型列表。
// 用传入的 baseURL/key 请求，便于在保存到配置前先拉取；key 为空时沿用已保存的 Key。
func (s *AIService) ListAIModels(in AIConfig) AIModelListResult {
	baseURL := strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if baseURL == "" {
		s.mu.RLock()
		baseURL = s.cfg.BaseURL
		s.mu.RUnlock()
	}
	if baseURL == "" {
		return AIModelListResult{Error: "请先填写接口地址"}
	}
	apiKey := strings.TrimSpace(in.APIKey)
	if apiKey == "" || strings.Contains(apiKey, "***") {
		s.mu.RLock()
		apiKey = s.cfg.APIKey
		s.mu.RUnlock()
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/models", nil)
	if err != nil {
		return AIModelListResult{Error: "请求地址无效：" + err.Error()}
	}
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return AIModelListResult{Error: "拉取模型失败：" + err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return AIModelListResult{Error: fmt.Sprintf("服务端返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(body)))}
	}

	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return AIModelListResult{Error: "解析模型列表失败：" + err.Error()}
	}
	models := make([]string, 0, len(payload.Data))
	for _, item := range payload.Data {
		if id := strings.TrimSpace(item.ID); id != "" {
			models = append(models, id)
		}
	}
	return AIModelListResult{OK: true, Models: models}
}

func (s *AIService) saveConfig() error {
	cfg := s.cfg
	if err := s.store.UpdateSettings(func(st *config.Settings) {
		st.AIBaseURL = cfg.BaseURL
		st.AIModel = cfg.Model
	}); err != nil {
		return err
	}
	// API Key 单独落到 0600 的 secrets.json
	return s.store.UpdateSecrets(func(sc *config.Secrets) {
		sc.AIAPIKey = cfg.APIKey
	})
}

// isDeepSeekBaseURL 判断当前是否接入 DeepSeek，用于隔离仅 DeepSeek 需要的请求参数。
func isDeepSeekBaseURL(baseURL string) bool {
	u, err := url.Parse(baseURL)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "api.deepseek.com" || strings.HasSuffix(host, ".deepseek.com")
}

// deepSeekTransport 给 DeepSeek 的 chat/completions 请求补上 thinking=disabled。
// DeepSeek V4 默认开启思考且 effort=high，生词抽取这类结构化任务不需要思考，
// 开着只会更慢、还可能在输出里混入思考内容。go-openai 无对应字段，故在传输层注入。
type deepSeekTransport struct {
	base http.RoundTripper
}

func (t deepSeekTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil && req.Method == http.MethodPost && strings.HasSuffix(req.URL.Path, "/chat/completions") {
		body, err := io.ReadAll(req.Body)
		if err == nil {
			var payload map[string]any
			if json.Unmarshal(body, &payload) == nil {
				payload["thinking"] = map[string]any{"type": "disabled"}
				if patched, marshalErr := json.Marshal(payload); marshalErr == nil {
					req.Body = io.NopCloser(bytes.NewReader(patched))
					req.ContentLength = int64(len(patched))
				}
			}
		}
	}
	return t.base.RoundTrip(req)
}

// --- 用量与费用 ---

// deepSeekPrice 是每百万 token 的美元单价。定价见 https://api-docs.deepseek.com/quick_start/pricing
type deepSeekPrice struct {
	cacheHit, cacheMiss, output float64
}

// deepSeekPriceFor 返回模型在峰时/低谷的单价。
func deepSeekPriceFor(model string, peak bool) (deepSeekPrice, bool) {
	switch strings.ToLower(model) {
	case "deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp":
		if peak {
			return deepSeekPrice{0.006, 0.3, 1.2}, true
		}
		return deepSeekPrice{0.003, 0.15, 0.6}, true
	case "deepseek-v4-pro":
		if peak {
			return deepSeekPrice{0.044, 1.32, 3.96}, true
		}
		return deepSeekPrice{0.022, 0.66, 1.98}, true
	}
	return deepSeekPrice{}, false
}

// deepSeekPeak 判断峰时：UTC 工作日 01:00-04:00、06:00-10:00。
// 官方还排除中国法定节假日，这里不内置节假日表，费用仅为估算。
func deepSeekPeak(at time.Time) bool {
	t := at.UTC()
	if t.Weekday() == time.Saturday || t.Weekday() == time.Sunday {
		return false
	}
	h := t.Hour()
	return (h >= 1 && h < 4) || (h >= 6 && h < 10)
}

// aiEstimateCostUSD 估算单次请求的美元费用与计价档位。
// 仅 DeepSeek 官方模型有公开单价；本地模型按 0 计费，"local" 表示不计价。
func aiEstimateCostUSD(cfg AIConfig, usage openai.Usage, at time.Time) (float64, string) {
	if !isDeepSeekBaseURL(cfg.BaseURL) {
		return 0, "local"
	}
	peak := deepSeekPeak(at)
	price, ok := deepSeekPriceFor(cfg.Model, peak)
	if !ok {
		return 0, "unpriced-model"
	}
	tier := "offpeak"
	if peak {
		tier = "peak"
	}
	cached := 0
	if usage.PromptTokensDetails != nil {
		cached = usage.PromptTokensDetails.CachedTokens
	}
	if cached > usage.PromptTokens {
		cached = usage.PromptTokens
	}
	miss := usage.PromptTokens - cached
	cost := float64(cached)/1e6*price.cacheHit +
		float64(miss)/1e6*price.cacheMiss +
		float64(usage.CompletionTokens)/1e6*price.output
	return cost, tier
}

// usageOrZero 兼容流式响应最后一包才带 usage 的情况。
func usageOrZero(u *openai.Usage) openai.Usage {
	if u == nil {
		return openai.Usage{}
	}
	return *u
}

// aiUsageFields 把一次模型调用的 token 用量和估算费用转成 slog 字段。
func aiUsageFields(cfg AIConfig, usage openai.Usage) []any {
	fields := []any{
		"promptTokens", usage.PromptTokens,
		"completionTokens", usage.CompletionTokens,
		"totalTokens", usage.TotalTokens,
	}
	if usage.PromptTokensDetails != nil && usage.PromptTokensDetails.CachedTokens > 0 {
		fields = append(fields, "cachedTokens", usage.PromptTokensDetails.CachedTokens)
	}
	if usage.CompletionTokensDetails != nil && usage.CompletionTokensDetails.ReasoningTokens > 0 {
		fields = append(fields, "reasoningTokens", usage.CompletionTokensDetails.ReasoningTokens)
	}
	cost, tier := aiEstimateCostUSD(cfg, usage, time.Now())
	fields = append(fields, "costUSD", fmt.Sprintf("%.6f", cost), "priceTier", tier)
	return fields
}

func (s *AIService) client() (*openai.Client, AIConfig, error) {
	s.mu.RLock()
	cfg := s.cfg
	s.mu.RUnlock()
	if cfg.APIKey == "" {
		return nil, cfg, errors.New("未配置 API Key")
	}
	c := openai.DefaultConfig(cfg.APIKey)
	c.BaseURL = cfg.BaseURL
	// 本地 Ollama 等模型首字响应可能较慢，放宽 HTTP 超时；单次调用仍有各自的 context 超时。
	httpClient := &http.Client{Timeout: 180 * time.Second}
	if isDeepSeekBaseURL(cfg.BaseURL) {
		httpClient.Transport = deepSeekTransport{base: http.DefaultTransport}
	}
	c.HTTPClient = httpClient
	return openai.NewClientWithConfig(c), cfg, nil
}

// TestAIConnection 用一次最小请求验证 baseURL / Key / 模型是否可用
func (s *AIService) TestAIConnection() AITestResult {
	res := AITestResult{}
	client, cfg, err := s.client()
	if err != nil {
		res.Message = err.Error()
		return res
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	resp, err := client.CreateChatCompletion(ctx, openai.ChatCompletionRequest{
		Model:               cfg.Model,
		Messages:            []openai.ChatCompletionMessage{{Role: openai.ChatMessageRoleUser, Content: "ping"}},
		MaxCompletionTokens: 5,
	})
	if err != nil {
		res.Message = err.Error()
	} else if len(resp.Choices) > 0 {
		res.OK = true
		res.Message = fmt.Sprintf("连接成功（%s）", cfg.Model)
	} else {
		res.Message = "服务返回空结果"
	}
	return res
}

// --- 缓存 ---

// aiCacheEnabled 是 AI 缓存总开关。关闭时跳过读写，每次都真实请求模型，便于测量耗时。
var aiCacheEnabled = true

func aiCacheKey(kind, model, text, extra string) string {
	raw := strings.Join([]string{kind, aiPromptVersion, model, extra, text}, "\x00")
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// aiQueries 返回基于当前用户库句柄的类型安全查询集合。
func aiQueries() *userdb.Queries {
	return userdb.New(core.DB)
}

func aiCacheGet(key string) (string, bool) {
	if !aiCacheEnabled {
		return "", false
	}
	target, err := aiQueries().GetAICache(context.Background(), key)
	if err != nil || target == "" {
		return "", false
	}
	return target, true
}

func aiCachePut(key, kind, model, source, target string) {
	if !aiCacheEnabled {
		return
	}
	_ = aiQueries().PutAICache(context.Background(), userdb.PutAICacheParams{
		Hash:   key,
		Kind:   kind,
		Model:  model,
		Source: source,
		Target: target,
	})
}

// --- 翻译 ---

const aiTranslateSystemPrompt = `你是英语学习助手。把用户提供的英文翻译成自然、准确、通顺中文。
要求：
1. 只输出译文，不要解释、不要加引号、不要输出原文
2. 保留人名、地名、专有名词和必要的英文术语
3. 如果有上下文，结合上下文确定词义与语气`

// aiTranslateBatchSystemPrompt 整份字幕批量翻译：输入是 JSON 字符串数组，
// 要求原样返回等长的 JSON 字符串数组，顺序一一对应。
// 字幕常是连续短对话，模型容易把相邻几句合并成一条导致条数不齐，这里显式禁止合并/拆分。
const aiTranslateBatchSystemPrompt = `你是英语学习助手。用户会给你一个 JSON 字符串数组，里面是英文字幕句子。
请逐句翻译，输出 JSON 字符串数组：第 i 条译文必须对应第 i 句原文，一一对应，不多不少。

严格要求（必须遵守）：
1. 原文里有几句话，译文就必须有几条，长度完全一致，顺序完全一致。
2. 即使相邻句子语义连贯、看起来像同一句话，也严禁合并成一条译文；同样严禁把一句拆成多条。
3. 只输出 JSON 字符串数组本身，不要编号、不要解释、不要代码块标记、不要输出原文。
4. 每句译文自然、准确、通顺，保留人名、地名、专有名词和必要的英文术语，语气贴合口语字幕。`

// errTranslationLengthMismatch 表示模型返回的译文条数与输入不一致。
// 此时无法把译文和原句对齐，TranslateBatch 会回退到逐句翻译。
var errTranslationLengthMismatch = errors.New("译文条数不匹配")

// TranslateBatch 一次性翻译一组句子，返回与输入等长、顺序一致的译文。
// 用 JSON 数组收发，便于模型稳定对齐句序；整批结果进 AI 缓存，重复调用不重复计费。
// 模型偶尔漏译或合并句子导致条数不齐，此时无法对齐，回退逐句翻译兜底。
func (s *AIService) TranslateBatch(texts []string) ([]string, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	out, err := s.translateBatchOnce(texts)
	if err == nil {
		return out, nil
	}
	if !errors.Is(err, errTranslationLengthMismatch) {
		return nil, err
	}
	// 单句请求天然 1:1，不会出现条数错位；个别句子仍失败时保留原文，
	// 保证整批等长返回，不让整个窗口的翻译作废。
	out = make([]string, len(texts))
	for i, text := range texts {
		one, oneErr := s.translateBatchOnce([]string{text})
		if oneErr != nil || len(one) == 0 {
			out[i] = text
			continue
		}
		out[i] = one[0]
	}
	return out, nil
}

// translateBatchOnce 执行一次批量翻译请求（含缓存读写）。
// 条数不一致时返回 errTranslationLengthMismatch，由 TranslateBatch 决定是否回退。
func (s *AIService) translateBatchOnce(texts []string) ([]string, error) {
	client, cfg, err := s.client()
	if err != nil {
		return nil, err
	}

	in, err := json.Marshal(texts)
	if err != nil {
		return nil, err
	}
	key := aiCacheKey(aiKindTranslateBatch, cfg.Model, string(in), aiBatchPromptVersion)
	if cached, ok := aiCacheGet(key); ok {
		var out []string
		if err := json.Unmarshal([]byte(cached), &out); err == nil && len(out) == len(texts) {
			return out, nil
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	resp, err := client.CreateChatCompletion(ctx, openai.ChatCompletionRequest{
		Model: cfg.Model,
		Messages: []openai.ChatCompletionMessage{
			{Role: openai.ChatMessageRoleSystem, Content: aiTranslateBatchSystemPrompt},
			{Role: openai.ChatMessageRoleUser, Content: string(in)},
		},
		Temperature: 0.2,
	})
	if err != nil {
		return nil, err
	}
	if len(resp.Choices) == 0 {
		return nil, errors.New("模型返回空内容")
	}

	content := stripJSONFence(resp.Choices[0].Message.Content)
	var out []string
	if err := json.Unmarshal([]byte(content), &out); err != nil {
		return nil, fmt.Errorf("解析译文失败：%w", err)
	}
	if len(out) != len(texts) {
		return nil, fmt.Errorf("%w：期望 %d，实际 %d", errTranslationLengthMismatch, len(texts), len(out))
	}
	s.logger().Info("translate: 批量模型返回", append([]any{
		"sentences", len(texts), "outputBytes", len(content),
	}, aiUsageFields(cfg, resp.Usage)...)...)
	aiCachePut(key, aiKindTranslateBatch, cfg.Model, string(in), content)
	return out, nil
}

// TranslateStream 翻译句子。命中缓存时直接返回译文；否则异步流式推送
// ai:translate:chunk → ai:translate:done 事件，方法本身立即返回。
func (s *AIService) TranslateStream(text, contextText, reqID string) AIStreamResult {
	text = strings.TrimSpace(text)
	if text == "" {
		return AIStreamResult{Error: "文本为空"}
	}
	client, cfg, err := s.client()
	if err != nil {
		return AIStreamResult{Error: err.Error()}
	}

	key := aiCacheKey(aiKindTranslate, cfg.Model, text, contextText)
	if cached, ok := aiCacheGet(key); ok {
		return AIStreamResult{Cached: true, Text: cached}
	}

	go s.streamTranslate(client, cfg, text, contextText, reqID, key)
	return AIStreamResult{}
}

func (s *AIService) streamTranslate(client *openai.Client, cfg AIConfig, text, contextText, reqID, key string) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	msgs := []openai.ChatCompletionMessage{
		{Role: openai.ChatMessageRoleSystem, Content: aiTranslateSystemPrompt},
	}
	if strings.TrimSpace(contextText) != "" {
		msgs = append(msgs, openai.ChatCompletionMessage{
			Role:    openai.ChatMessageRoleUser,
			Content: "上下文（仅供理解，不要翻译）：\n" + contextText,
		})
	}
	msgs = append(msgs, openai.ChatCompletionMessage{
		Role:    openai.ChatMessageRoleUser,
		Content: "请翻译：\n" + text,
	})

	stream, err := client.CreateChatCompletionStream(ctx, openai.ChatCompletionRequest{
		Model:         cfg.Model,
		Messages:      msgs,
		Temperature:   0.2,
		StreamOptions: &openai.StreamOptions{IncludeUsage: true},
	})
	if err != nil {
		s.app.Event.Emit("ai:translate:done", map[string]string{"reqId": reqID, "error": err.Error()})
		return
	}
	defer func() { _ = stream.Close() }()

	var b strings.Builder
	var usage *openai.Usage
	for {
		resp, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			s.app.Event.Emit("ai:translate:done", map[string]string{
				"reqId": reqID, "text": b.String(), "error": err.Error(),
			})
			return
		}
		// 最后一包只有 usage、没有 choices，先记下来再跳过。
		if resp.Usage != nil {
			usage = resp.Usage
		}
		if len(resp.Choices) == 0 {
			continue
		}
		delta := resp.Choices[0].Delta.Content
		if delta == "" {
			continue
		}
		b.WriteString(delta)
		s.app.Event.Emit("ai:translate:chunk", map[string]string{"reqId": reqID, "delta": delta})
	}

	result := strings.TrimSpace(b.String())
	if result == "" {
		s.app.Event.Emit("ai:translate:done", map[string]string{"reqId": reqID, "error": "模型返回空内容"})
		return
	}
	s.logger().Info("translate: 流式模型返回", append([]any{
		"outputBytes", len(result),
	}, aiUsageFields(cfg, usageOrZero(usage))...)...)
	aiCachePut(key, aiKindTranslate, cfg.Model, text, result)
	s.app.Event.Emit("ai:translate:done", map[string]string{"reqId": reqID, "text": result})
}

// --- 详解 ---

const aiExplainSystemPrompt = `你是英语精读助手。对给定的英文句子做结构化讲解，只输出 JSON，不要输出任何多余文字。
JSON 字段要求：
{
  "translation": "整句中文译文",
  "grammar": "句子主干、从句、时态/语态的拆解说明",
  "keywords": [{"word": "原文出现的词或短语", "meaning": "在句中的含义", "note": "用法/搭配要点"}],
  "context": "该句在上下文中的作用、语气或隐含意思",
  "pitfalls": "中文母语学习者容易误读或误译的要点"
}
keywords 取 2-5 个对理解句意最关键的词或短语。所有字段都用中文说明。`

// Explain 返回结构化详解结果
func (s *AIService) Explain(text, contextText string) AIExplainResult {
	text = strings.TrimSpace(text)
	if text == "" {
		return AIExplainResult{Error: "文本为空"}
	}
	client, cfg, err := s.client()
	if err != nil {
		return AIExplainResult{Error: err.Error()}
	}

	key := aiCacheKey(aiKindExplain, cfg.Model, text, contextText)
	if cached, ok := aiCacheGet(key); ok {
		var data AIExplainData
		if err := json.Unmarshal([]byte(cached), &data); err != nil {
			return AIExplainResult{Error: "解析缓存结果失败：" + err.Error()}
		}
		return AIExplainResult{OK: true, Data: &data}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	userContent := "句子：\n" + text
	if strings.TrimSpace(contextText) != "" {
		userContent = "上下文：\n" + contextText + "\n\n句子：\n" + text
	}

	resp, err := client.CreateChatCompletion(ctx, openai.ChatCompletionRequest{
		Model: cfg.Model,
		Messages: []openai.ChatCompletionMessage{
			{Role: openai.ChatMessageRoleSystem, Content: aiExplainSystemPrompt},
			{Role: openai.ChatMessageRoleUser, Content: userContent},
		},
		Temperature: 0.2,
		ResponseFormat: &openai.ChatCompletionResponseFormat{
			Type: openai.ChatCompletionResponseFormatTypeJSONObject,
		},
	})
	if err != nil {
		return AIExplainResult{Error: err.Error()}
	}
	if len(resp.Choices) == 0 {
		return AIExplainResult{Error: "模型返回空内容"}
	}

	content := stripJSONFence(resp.Choices[0].Message.Content)
	var data AIExplainData
	if err := json.Unmarshal([]byte(content), &data); err != nil {
		return AIExplainResult{Error: "解析模型输出失败：" + err.Error()}
	}
	s.logger().Info("explain: 模型返回", append([]any{
		"outputBytes", len(content),
	}, aiUsageFields(cfg, resp.Usage)...)...)
	aiCachePut(key, aiKindExplain, cfg.Model, text, content)
	return AIExplainResult{OK: true, Data: &data}
}

// --- 多轮问答 ---

const aiChatSystemPrompt = `你是英语精读辅导老师，正在帮助中文母语学习者读懂一段英文材料。
要求：
1. 用中文回答，先给结论，再给必要解释，避免空泛
2. 用户问某个词或短语时，说明它在当前句中的含义、词性和常见搭配
3. 用户问句子结构或语法时，结合原句拆解，不要脱离原句泛泛而谈
4. 需要时给出更自然的表达或简短例句，但不要堆砌
5. 不确定就说明不确定，不要编造`

// ChatStream 围绕当前句进行多轮问答。结果通过
// ai:chat:chunk → ai:chat:done 事件流式推送给前端，方法本身立即返回。
func (s *AIService) ChatStream(req AIChatRequest, reqID string) AIStreamResult {
	question := strings.TrimSpace(req.Question)
	if question == "" {
		return AIStreamResult{Error: "问题为空"}
	}
	client, cfg, err := s.client()
	if err != nil {
		return AIStreamResult{Error: err.Error()}
	}
	go s.streamChat(client, cfg, req, reqID)
	return AIStreamResult{}
}

func (s *AIService) streamChat(client *openai.Client, cfg AIConfig, req AIChatRequest, reqID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	msgs := []openai.ChatCompletionMessage{
		{Role: openai.ChatMessageRoleSystem, Content: aiChatSystemPrompt},
	}
	if contextText := strings.TrimSpace(req.Context); contextText != "" {
		msgs = append(msgs, openai.ChatCompletionMessage{
			Role:    openai.ChatMessageRoleUser,
			Content: "文章上下文（仅供理解）：\n" + contextText,
		})
	}
	if sentence := strings.TrimSpace(req.Sentence); sentence != "" {
		msgs = append(msgs, openai.ChatCompletionMessage{
			Role:    openai.ChatMessageRoleUser,
			Content: "当前句子：\n" + sentence,
		})
	}
	for _, h := range req.History {
		content := strings.TrimSpace(h.Content)
		if content == "" {
			continue
		}
		role := openai.ChatMessageRoleUser
		if h.Role == "assistant" {
			role = openai.ChatMessageRoleAssistant
		}
		msgs = append(msgs, openai.ChatCompletionMessage{Role: role, Content: content})
	}
	msgs = append(msgs, openai.ChatCompletionMessage{
		Role:    openai.ChatMessageRoleUser,
		Content: req.Question,
	})

	stream, err := client.CreateChatCompletionStream(ctx, openai.ChatCompletionRequest{
		Model:         cfg.Model,
		Messages:      msgs,
		Temperature:   0.4,
		StreamOptions: &openai.StreamOptions{IncludeUsage: true},
	})
	if err != nil {
		s.app.Event.Emit("ai:chat:done", map[string]string{"reqId": reqID, "error": err.Error()})
		return
	}
	defer func() { _ = stream.Close() }()

	var b strings.Builder
	var usage *openai.Usage
	for {
		resp, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			s.app.Event.Emit("ai:chat:done", map[string]string{
				"reqId": reqID, "text": b.String(), "error": err.Error(),
			})
			return
		}
		if resp.Usage != nil {
			usage = resp.Usage
		}
		if len(resp.Choices) == 0 {
			continue
		}
		delta := resp.Choices[0].Delta.Content
		if delta == "" {
			continue
		}
		b.WriteString(delta)
		s.app.Event.Emit("ai:chat:chunk", map[string]string{"reqId": reqID, "delta": delta})
	}

	result := strings.TrimSpace(b.String())
	if result == "" {
		s.app.Event.Emit("ai:chat:done", map[string]string{"reqId": reqID, "error": "模型返回空内容"})
		return
	}
	s.logger().Info("chat: 流式模型返回", append([]any{
		"outputBytes", len(result),
	}, aiUsageFields(cfg, usageOrZero(usage))...)...)
	s.app.Event.Emit("ai:chat:done", map[string]string{"reqId": reqID, "text": result})
}

// 模型偶尔会包一层 ```json ``` 代码块，去掉后再解析
func stripJSONFence(s string) string {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "```") {
		return s
	}
	s = strings.TrimPrefix(s, "```json")
	s = strings.TrimPrefix(s, "```")
	s = strings.TrimSuffix(s, "```")
	return strings.TrimSpace(s)
}
