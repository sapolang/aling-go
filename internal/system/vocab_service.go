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
	aiExtractPromptVersion = "v1"
)

// ExtractedVocabItem 是某一句中抽出的一个生词或常用表达。
type ExtractedVocabItem struct {
	Word    string `json:"word"`
	Meaning string `json:"meaning"`
	Note    string `json:"note"`
	Type    string `json:"type"`
	Example string `json:"example"`
}

// ExtractVocabResult 按输入句子顺序返回候选，Data[i] 对应 texts[i]。
type ExtractVocabResult struct {
	OK    bool                   `json:"ok"`
	Error string                 `json:"error"`
	Data  [][]ExtractedVocabItem `json:"data"`
}

// extractedVocabWire 对应模型输出字段（term），与对外结构 Word 解耦。
type extractedVocabWire struct {
	Term    string `json:"term"`
	Meaning string `json:"meaning"`
	Note    string `json:"note"`
	Type    string `json:"type"`
	Example string `json:"example"`
}

const aiExtractVocabSystemPrompt = `你是英语学习助手。用户会给你一个 JSON 字符串数组，里面是英文句子（来自字幕、文档或文章）。
请逐句整理值得学习的生词和常用表达，输出 JSON 数组：第 i 个元素必须对应第 i 句输入，是该句的候选数组。

每个候选是一个对象：
{"term":"原文中出现的单词或短语","meaning":"贴合该句语境的中文释义","note":"用法、搭配或辨析要点，简短中文","type":"word 或 phrase","example":"该候选所在的输入原句，原样照抄"}

严格要求（必须遵守）：
1. 输入有几句话，输出就必须有几个元素，长度和顺序完全一致；严禁合并、拆分或漏项。
2. 每句最多 4 个候选；没有合适候选时输出空数组 []。
3. 优先高频实词（名词、动词、形容词、副词）和固定搭配（动词短语、介词短语、习语）；不要抽代词、冠词、连词、助动词、be 动词、裸动词原形等没有学习价值的词。
4. term 必须是原句中真实出现的词或连续短语，不得改写，不得编造原句没有的表达。
5. example 必须是该候选所在的输入原句，原样照抄。
6. 只输出 JSON 数组本身，不要解释、不要代码块标记、不要编号。`

// errVocabLengthMismatch 表示模型返回的候选条数与输入句数不一致。
var errVocabLengthMismatch = errors.New("词汇候选条数不匹配")

// ExtractVocab 批量抽取一组句子中的生词与常用表达，返回与输入等长、顺序一致的结果。
// 整批结果进 AI 缓存，重复调用不重复计费；模型条数不齐时回退逐句抽取兜底。
func (s *AIService) ExtractVocab(texts []string) ExtractVocabResult {
	if len(texts) == 0 {
		return ExtractVocabResult{OK: true, Data: [][]ExtractedVocabItem{}}
	}
	out, err := s.extractVocabOnce(texts)
	if err == nil {
		return ExtractVocabResult{OK: true, Data: out}
	}
	if !errors.Is(err, errVocabLengthMismatch) {
		return ExtractVocabResult{Error: err.Error()}
	}
	// 单句请求天然 1:1；个别句子仍失败时保留空候选，保证整批等长返回。
	out = make([][]ExtractedVocabItem, len(texts))
	for i, text := range texts {
		one, oneErr := s.extractVocabOnce([]string{text})
		if oneErr != nil || len(one) == 0 {
			out[i] = []ExtractedVocabItem{}
			continue
		}
		out[i] = one[0]
	}
	return ExtractVocabResult{OK: true, Data: out}
}

// extractVocabOnce 执行一次批量抽取请求（含缓存读写）。
// 条数不一致时返回 errVocabLengthMismatch，由 ExtractVocab 决定是否回退。
func (s *AIService) extractVocabOnce(texts []string) ([][]ExtractedVocabItem, error) {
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
		if out, err := parseExtractedVocab(cached); err == nil && len(out) == len(texts) {
			return out, nil
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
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
		return nil, err
	}
	if len(resp.Choices) == 0 {
		return nil, errors.New("模型返回空内容")
	}

	content := stripJSONFence(resp.Choices[0].Message.Content)
	out, err := parseExtractedVocab(content)
	if err != nil {
		return nil, err
	}
	if len(out) != len(texts) {
		return nil, fmt.Errorf("%w：期望 %d，实际 %d", errVocabLengthMismatch, len(texts), len(out))
	}
	aiCachePut(key, aiKindExtractVocab, cfg.Model, string(in), content)
	return out, nil
}

// parseExtractedVocab 解析模型输出的二维数组，并转换为对外结构。
func parseExtractedVocab(content string) ([][]ExtractedVocabItem, error) {
	var raw [][]extractedVocabWire
	if err := json.Unmarshal([]byte(content), &raw); err != nil {
		return nil, fmt.Errorf("解析词汇失败：%w", err)
	}
	out := make([][]ExtractedVocabItem, len(raw))
	for i, items := range raw {
		list := make([]ExtractedVocabItem, 0, len(items))
		for _, item := range items {
			term := strings.TrimSpace(item.Term)
			if term == "" {
				continue
			}
			list = append(list, ExtractedVocabItem{
				Word:    term,
				Meaning: strings.TrimSpace(item.Meaning),
				Note:    strings.TrimSpace(item.Note),
				Type:    strings.TrimSpace(item.Type),
				Example: strings.TrimSpace(item.Example),
			})
		}
		out[i] = list
	}
	return out, nil
}
