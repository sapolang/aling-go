package system

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/sashabaranov/go-openai"
)

const (
	aiKindExtractVocab = "extract-vocab"
	// aiExtractPromptVersion 参与缓存 key：改抽取 prompt 只让抽取缓存失效。
	aiExtractPromptVersion = "v5"
	// 整批 JSON 解析失败时先按小块重试，避免直接退化成几十次单句请求。
	vocabFallbackChunkSize = 5
)

const (
	vocabCategoryGeneral = "general"
	vocabCategoryDomain  = "domain"
	vocabCategoryPhrase  = "phrase"
)

// ExtractedVocabItem 是从整批材料中抽出的一个生词、专题术语或常用表达。
type ExtractedVocabItem struct {
	Word          string `json:"word"`
	Pos           string `json:"pos"`
	Meaning       string `json:"meaning"`
	Category      string `json:"category"`
	Level         string `json:"level"`
	Example       string `json:"example"`
	SentenceIndex int    `json:"sentenceIndex"`
}

// ExtractVocabResult 返回整理后的候选清单，前端按 category 与 level 分组展示。
type ExtractVocabResult struct {
	OK    bool                 `json:"ok"`
	Error string               `json:"error"`
	Data  []ExtractedVocabItem `json:"data"`
}

// extractedVocabWire 对应模型输出字段（term），与对外结构 Word 解耦。
type extractedVocabWire struct {
	Term          string `json:"term"`
	Pos           string `json:"pos"`
	Meaning       string `json:"meaning"`
	Category      string `json:"category"`
	Level         string `json:"level"`
	Example       string `json:"example"`
	SentenceIndex int    `json:"sentenceIndex"`
}

const aiExtractVocabSystemPrompt = `你是英语学习助手。用户会给你一个大字符串，内容是英文句子组成的 JSON 数组（来自字幕、文档或文章）。
请从整批材料中整理值得学习的词汇和表达，只输出 JSON 数组，不要表格、解释或其他文字。

每个元素是一个对象：
{"term":"原文中真实出现的单词或短语","pos":"词性，如 n./v./adj./adv./phrase","meaning":"贴合文中语境的简洁中文释义","category":"general 或 domain 或 phrase","level":"B1/B2/C1/C2，仅 general 需要","sentenceIndex":0,"example":"该词所在的输入原句，原样照抄"}

category 分三类：
- general：阅读时真正会造成障碍的单词。只挑对学习者有难度的高价值词，过滤 a/the/is 这类简单基础词；同一个词根只保留一个（不要 decide 和 decision 都列）；用 CEFR 估计 level，只取 B1/B2/C1/C2，优先 B1/B2/C1。
- domain：文章主题专有术语、行业或时政特有名词（人名、机构、政策、专业概念），中英对照，不做 CEFR 分级，level 留空。
- phrase：原文中地道的固定搭配、动词短语、习语，必须是原句里连续出现的表达，中英对照，不做 CEFR 分级，level 留空。

严格要求（必须遵守）：
1. 整批最多 15 个候选，general/domain/phrase 三类合计不超过 15 个；宁缺毋滥，只保留最值得学的。
2. 同一个词或表达只出现一次；跨句重复时合并，只保留最贴合语境的例句和对应的 sentenceIndex。
3. term 必须是原句中真实出现的词或连续短语，不得改写，不得编造原句没有的表达。
4. example 必须是该候选所在的输入原句，原样照抄；不要额外编写例句、不要全文翻译、不要做长难句解析。
5. meaning 只给贴合该句语境的中文释义，简洁，不要拓展。
6. level 只对 general 有效且只能是 B1/B2/C1/C2；domain 和 phrase 的 level 必须是空字符串。
7. 只输出 JSON 数组本身，不要解释、不要代码块标记、不要编号、不要表格。`

// errVocabParse 表示模型输出无法解析成候选数组。
var errVocabParse = errors.New("解析词汇失败")

// ExtractVocab 批量整理一组句子中的生词、专题术语与常用表达，返回分级候选清单。
// 整批结果进 AI 缓存；JSON 解析失败时先按小块重试，最后才逐句兜底。
func (s *AIService) ExtractVocab(texts []string) (result ExtractVocabResult) {
	start := time.Now()
	defer func() {
		s.logger().Info("vocab: 抽取完成",
			"sentences", len(texts),
			"elapsed", time.Since(start).String(),
			"candidates", len(result.Data),
			"ok", result.OK,
			"error", result.Error)
	}()
	if len(texts) == 0 {
		return ExtractVocabResult{OK: true, Data: []ExtractedVocabItem{}}
	}
	out, err := s.extractVocabOnce(texts)
	if err == nil {
		return ExtractVocabResult{OK: true, Data: normalizeVocab(out, len(texts))}
	}
	// 单句请求没有更细的回退粒度，解析失败直接报错，保留可诊断信息。
	if len(texts) == 1 && errors.Is(err, errVocabParse) {
		return ExtractVocabResult{Error: err.Error()}
	}
	if !errors.Is(err, errVocabParse) {
		return ExtractVocabResult{Error: err.Error()}
	}
	// 大块解析失败时先按小块重试，通常 4 次请求就能替代 20 次单句请求。
	if len(texts) > vocabFallbackChunkSize {
		s.logger().Warn("vocab: 整批解析失败，转小块重试", "sentences", len(texts), "error", err)
		return s.extractVocabInChunks(texts)
	}
	// 小块仍失败时逐句兜底，个别失败保留空候选，不让整批失败。
	out = []ExtractedVocabItem{}
	for _, text := range texts {
		one, oneErr := s.extractVocabOnce([]string{text})
		if oneErr != nil {
			continue
		}
		out = append(out, one...)
	}
	out = normalizeVocab(out, len(texts))
	s.cacheVocabBatch(texts, out)
	return ExtractVocabResult{OK: true, Data: out}
}

// extractVocabOnce 执行一次批量抽取请求（含缓存读写）。
func (s *AIService) extractVocabOnce(texts []string) ([]ExtractedVocabItem, error) {
	client, cfg, err := s.client()
	if err != nil {
		return nil, err
	}

	in, err := json.Marshal(texts)
	if err != nil {
		return nil, err
	}
	key := aiCacheKey(aiKindExtractVocab, cfg.Model, string(in), aiExtractPromptVersion)
	if cached, ok := aiCacheGet(key); ok {
		if out, err := parseExtractedVocab(cached); err == nil {
			s.logger().Info("vocab: 命中缓存", "sentences", len(texts), "inputBytes", len(in), "candidates", len(out))
			return out, nil
		}
	}

	reqStart := time.Now()
	s.logger().Info("vocab: 请求模型",
		"sentences", len(texts),
		"inputBytes", len(in),
		"model", cfg.Model,
		"baseURL", cfg.BaseURL,
		"promptVersion", aiExtractPromptVersion)
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	resp, err := client.CreateChatCompletion(ctx, openai.ChatCompletionRequest{
		Model: cfg.Model,
		Messages: []openai.ChatCompletionMessage{
			{Role: openai.ChatMessageRoleSystem, Content: aiExtractVocabSystemPrompt},
			{Role: openai.ChatMessageRoleUser, Content: string(in)},
		},
		Temperature: 0.2,
	})
	if err != nil {
		s.logger().Warn("vocab: 模型请求失败",
			"elapsed", time.Since(reqStart).String(),
			"sentences", len(texts), "error", err)
		return nil, err
	}
	if len(resp.Choices) == 0 {
		s.logger().Warn("vocab: 模型返回空内容", "elapsed", time.Since(reqStart).String())
		return nil, errors.New("模型返回空内容")
	}

	content := stripJSONFence(resp.Choices[0].Message.Content)
	out, err := parseExtractedVocab(content)
	if err != nil {
		s.logger().Warn("vocab: 解析失败",
			"elapsed", time.Since(reqStart).String(),
			"sentences", len(texts), "outputBytes", len(content), "error", err)
		return nil, err
	}
	s.logger().Info("vocab: 模型返回", append([]any{
		"elapsed", time.Since(reqStart).String(),
		"sentences", len(texts),
		"inputBytes", len(in),
		"outputBytes", len(content),
		"candidates", len(out),
	}, aiUsageFields(cfg, resp.Usage)...)...)
	aiCachePut(key, aiKindExtractVocab, cfg.Model, string(in), content)
	return out, nil
}

// cacheVocabBatch 把兜底拼出的结果按批量 key 写回缓存（wire 字段仍是 term）。
func (s *AIService) cacheVocabBatch(texts []string, out []ExtractedVocabItem) {
	_, cfg, err := s.client()
	if err != nil {
		return
	}
	in, err := json.Marshal(texts)
	if err != nil {
		return
	}
	wire := make([]extractedVocabWire, 0, len(out))
	for _, item := range out {
		wire = append(wire, extractedVocabWire{
			Term:          item.Word,
			Pos:           item.Pos,
			Meaning:       item.Meaning,
			Category:      item.Category,
			Level:         item.Level,
			Example:       item.Example,
			SentenceIndex: item.SentenceIndex,
		})
	}
	content, err := json.Marshal(wire)
	if err != nil {
		return
	}
	key := aiCacheKey(aiKindExtractVocab, cfg.Model, string(in), aiExtractPromptVersion)
	aiCachePut(key, aiKindExtractVocab, cfg.Model, string(in), string(content))
}

// extractVocabInChunks 把大块拆成小块重试；小块仍失败时再逐句兜底。
func (s *AIService) extractVocabInChunks(texts []string) ExtractVocabResult {
	out := []ExtractedVocabItem{}
	for start := 0; start < len(texts); start += vocabFallbackChunkSize {
		end := start + vocabFallbackChunkSize
		if end > len(texts) {
			end = len(texts)
		}
		part := s.ExtractVocab(texts[start:end])
		if !part.OK {
			for i, text := range texts[start:end] {
				one := s.ExtractVocab([]string{text})
				if one.OK {
					for _, item := range one.Data {
						item.SentenceIndex = start + i
						out = append(out, item)
					}
				}
			}
			continue
		}
		for _, item := range part.Data {
			// 小块内部下标从 0 开始，合并回整批时要加回偏移。
			item.SentenceIndex += start
			out = append(out, item)
		}
	}
	out = normalizeVocab(out, len(texts))
	s.cacheVocabBatch(texts, out)
	return ExtractVocabResult{OK: true, Data: out}
}

// parseExtractedVocab 解析模型输出的扁平候选数组，并转换为对外结构。
func parseExtractedVocab(content string) ([]ExtractedVocabItem, error) {
	var raw []extractedVocabWire
	if err := json.Unmarshal([]byte(content), &raw); err != nil {
		return nil, fmt.Errorf("%w：%v", errVocabParse, err)
	}
	out := make([]ExtractedVocabItem, 0, len(raw))
	for _, item := range raw {
		term := strings.TrimSpace(item.Term)
		if term == "" {
			continue
		}
		out = append(out, ExtractedVocabItem{
			Word:          term,
			Pos:           strings.TrimSpace(item.Pos),
			Meaning:       strings.TrimSpace(item.Meaning),
			Category:      strings.TrimSpace(item.Category),
			Level:         strings.ToUpper(strings.TrimSpace(item.Level)),
			Example:       strings.TrimSpace(item.Example),
			SentenceIndex: item.SentenceIndex,
		})
	}
	return out, nil
}

// normalizeVocab 归一化分类与等级、修正越界的例句下标。
// general 只保留 B1/B2/C1/C2；domain/phrase 不分级，level 清空。
func normalizeVocab(items []ExtractedVocabItem, textCount int) []ExtractedVocabItem {
	for i := range items {
		category := items[i].Category
		if category != vocabCategoryDomain && category != vocabCategoryPhrase {
			category = vocabCategoryGeneral
		}
		items[i].Category = category
		level := items[i].Level
		if category != vocabCategoryGeneral || (level != "B1" && level != "B2" && level != "C1" && level != "C2") {
			level = ""
		}
		items[i].Level = level
		if items[i].SentenceIndex < 0 || items[i].SentenceIndex >= textCount {
			items[i].SentenceIndex = 0
		}
	}
	return items
}
