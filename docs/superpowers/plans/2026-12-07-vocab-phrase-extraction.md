# 从听力材料与文档材料整理生词和常用表达 Implementation Plan

**Goal:** 用户在播放器字幕、PDF 听力、网页精读三个场景里，一键把材料中的单词和常用表达批量抽取成候选清单，勾选后加入生词库。

**Architecture:** 后端在 `AIService` 新增批量抽取 API（纯文本句子数组进、逐句结构化候选出，复用 `ai_translations` 缓存 + 条数不齐逐句兜底）；前端统一成 `string[]` 输入，新 hook 负责分批抽取、去重、频次聚合、查重，通用面板组件挂到三个页面；用户勾选后走现有 `wordStore`/`DbWordsAdd` 入库。不自动入库，必须经过用户确认。

**Tech Stack:** Go、Wails v3 bindings、React 18、TypeScript、Zustand、Vite。

## 关键决策（已按推荐值定，可调整）

1. **不复用 `Explain` 逐句抽词**：`Explain` 每句 2-5 个 `keywords` 质量合适，但逐句调用 191 句 = 191 次请求。新增批量 API，一次 20-30 句，和 `TranslateBatch` 同构。
2. **用户确认后入库**：抽取产出是「候选清单」，展示词/短语、释义、例句、出现次数、是否已在词库；用户勾选才写入。不静默塞满生词库。
3. **词和短语都抽**：prompt 明确要求同时抽单词和常用搭配（动词短语、固定表达），短语存进 `words` 表的 `word` 字段（phrase 无音标属正常）。
4. **一个通用组件 + 三处入口**：不做独立页面。三页各自把材料归一成 `string[]` 传入同一个 `VocabExtractPanel`。

## Global Constraints

- 不新增 Go 依赖、不新增 DB 表、不改 `words` schema。生词入库复用现有 `AddWordsBatch`/`DbWordsAdd`。
- AI 缓存复用 `ai_translations` 表，新增独立的 `kind`/prompt 版本，改 prompt 只让抽取缓存失效，不影响 translate/explain。
- 与 `TranslateBatch` 一致：模型返回条数不齐时逐句兜底，个别失败保留空候选，不让整批失败；空候选不展示。
- 没配 AI Key / 配置错误时静默提示一次，不阻塞材料正常使用。
- 抽取不阻塞播放/阅读；批量串行，块间让出事件循环，提供进度。
- 去重与词形归一化在前端做（纯 JS，不占后端状态）；大小写不敏感，简单词形归一（复数/过去式仅在完全相同词干时合并，不做词形还原）。
- 用户可见文案中文；沿用现有组件与样式类，不引入新配色。

## Review Focus

- 三种材料（字幕/PDF/网页）传入的句子顺序与展示一致，候选例句能对应到原文。
- 已在生词库中的词默认不勾选、明确标记；勾选后不重复插入。
- 同一词跨多句出现时合并为一条并显示次数，例句取首次出现。
- 抽取中切换材料/关闭面板，旧结果不覆盖新候选（run 守卫）。
- 批量条数不齐、JSON 解析失败、模型报错三种情况都有兜底，不出现整批全空且无提示。
- 缓存命中时不重复请求 AI；重启应用后再次抽取命中缓存。
- 勾选入库后 `WordList`/复习页能立即看到。

---

### Task 1: 后端批量抽取 API

**Files:**
- Modify: `internal/system/translate_service.go`（或新建 `internal/system/vocab_service.go`，与现有 AI 方法同包即可）
- Test: `internal/system/translate_service_test.go`（或对应 `_test.go`）
- Generate: `make bindings`（生成物不入库）

**Interfaces:**
- Consumes: `s.client()`、`aiCacheGet/Put`、`aiCacheKey`、`stripJSONFence`、`translateBatchOnce` 同款兜底模式。
- Produces:
  - `aiKindExtractVocab = "extract-vocab"`、`aiExtractPromptVersion = "v1"`
  - `ExtractedVocabItem { Word, Meaning, Note, Type, Example }` 及 `ExtractVocabResult { OK, Error, Data }`
  - `AIService.ExtractVocab(texts []string) ExtractVocabResult`

- [ ] **Step 1: 定义结构与 prompt**

  prompt 要求：输入 JSON 字符串数组（英文字幕句），输出 JSON 数组，每个元素对应输入一句，值是对该句抽出的候选数组；每项含 `term`（原文出现的词或短语）、`meaning`（中文义，贴合该句语境）、`note`（用法/搭配要点）、`type`（`word` 或 `phrase`）、`example`（原句）。每句最多 4 个，优先高频实词与固定搭配，不抽代词/冠词/裸动词原形，不编造原句没有的表达。强调输入输出一一对应、不得合并或漏项。

- [ ] **Step 2: 实现 `ExtractVocab`**

  照抄 `TranslateBatch` 骨架：空输入返回空；`client()`；`json.Marshal(texts)` 做 cache key（`aiKindExtractVocab`, model, input, `aiExtractPromptVersion`）；命中且长度一致直接返回；120s 超时；JSON 数组解析；条数不等返回哨兵错误后**逐句兜底**（复用或抽出 `extractVocabOnce`，单句天然 1:1）；单句仍失败则给空数组，整批等长返回；写缓存。

- [ ] **Step 3: 测试**

  mock HTTP server 覆盖：正常批量等长、条数不齐触发逐句兜底、单句失败保留空候选、malformed JSON 报错、缓存命中不二次请求。跑 `go test ./internal/system/`、`go vet ./...`。

- [ ] **Step 4: 生成 bindings**

  `make bindings`，确认 `frontend/bindings/.../aiservice.ts` 出现 `ExtractVocab`。

---

### Task 2: bridge / 类型 / 前端 hook

**Files:**
- Modify: `frontend/src/api/bridge.ts`
- Modify: `frontend/src/types/api.d.ts`
- Create: `frontend/src/hooks/useVocabExtraction.ts`

**Interfaces:**
- Consumes: `ExtractVocab` binding、`useWordStore`（拿现有词表查重）、`aiGetConfig`。
- Produces: `window.api.aiExtractVocab(texts: string[])`, `useVocabExtraction()`。

- [ ] **Step 1: 暴露 API**

  bridge 引入 `ExtractVocab` 并挂 `aiExtractVocab`；`api.d.ts` 补类型（candidate/result）。

- [ ] **Step 2: hook 状态与入参**

  `useVocabExtraction()` 返回 `{ candidates, extract, addSelected, progress, loading, error, reset }`。`extract(sentences: string[], sourceKey: string)`：run 守卫（sourceKey 或调用序号变化作废旧结果）；先 `aiGetConfig()` 检查 Key；按 20 句分块串行，块间 `setTimeout(0)`；每块更新进度。

- [ ] **Step 3: 聚合与查重**

  每块返回后把候选归一化（trim、小写 key、简单词形合并），跨句累加 `count`、保留首次 `example` 和所在句索引；用 `wordStore.words` 的 word 集合标记 `inLibrary`（大小写不敏感）；结果按 `(count desc, type)` 排序。

- [ ] **Step 4: 入库**

  `addSelected(keys: string[])`：把选中候选按 `Word` 结构（`word`/`definition`=meaning/`example`=`原句 + note`/`tags`=来源标签/`phonetic` 空/`level` 1）逐条 `wordStore.addWord`，完成后刷新词库；已存在的不重复插入。

---

### Task 3: 通用候选面板组件

**Files:**
- Create: `frontend/src/components/VocabExtractPanel.tsx`
- Modify: `frontend/src/pages/Player.css`（沿用现有类，仅按需补少量布局）

**Interfaces:**
- Consumes: `useVocabExtraction`、`Button`/`Card`/`Badge`/`Checkbox` 等现有 UI 组件、`speak`（朗读单词，可选）。
- Produces: `<VocabExtractPanel sentences sourceKey title onAdded? />`。

- [ ] **Step 1: 面板结构**

  顶部「整理生词/表达」按钮 + 进度；候选列表每行：checkbox、词/短语、type 徽标、次数、中文释义、note、例句（截断）、已在库标记；底部「加入生词库 (N)」。空态/加载态/错误态文案齐全。

- [ ] **Step 2: 交互**

  默认勾选不在库且 count≥1 的项；已在库项禁用勾选；支持全选/反选；加入后按钮变「已加入 N 个」并显示反馈；关闭面板调用 `reset()`，切材料时 run 守卫作废旧结果。

---

### Task 4: 三个页面接入

**Files:**
- Modify: `frontend/src/pages/Player.tsx`（或字幕面板 `TranscriptPanel.tsx`）
- Modify: `frontend/src/pages/PdfListenPlayer.tsx`
- Modify: `frontend/src/pages/WebArticleReader.tsx`

**Interfaces:**
- Consumes: 现有材料数据（`subtitles`、`document.sentences`、`article.blocks`）、`VocabExtractPanel`。
- Produces: 各页面一处「整理词汇」入口。

- [ ] **Step 1: 播放器**

  字幕面板工具栏加入口，`sentences = subtitles.map(s => s.text)`，`sourceKey = historyKey || filePath`。

- [ ] **Step 2: PDF 听力页**

  材料信息区加入口，`sentences = listenSentences.map(s => s.text)`（或全文句子），`sourceKey = path`。

- [ ] **Step 3: 网页精读页**

  材料信息区加入口，`sentences = blocks.flatMap(b => b.sentences.map(s => 拼接 runs 文本))`，`sourceKey = path || url`。

---

### Task 5: 验证

- [ ] 后端：`go test ./...`、`go vet ./...`。
- [ ] 前端：`npx tsc --noEmit`、Prettier、ESLint、`npx vite build --emptyOutDir false`。
- [ ] 运行时（Wails 应用，hook `aiExtractVocab` 用假数据避免计费）：
  - 播放器：抽字幕 → 候选按频次排序、已在库标记正确 → 勾选入库 → `WordList` 可见。
  - PDF：整篇文档抽取，例句与句子对应；切文档后旧结果不残留。
  - 网页：多 block 句子正确归一。
  - 缓存：同材料二次抽取命中缓存（无新请求）。
  - 兜底：hook 返回条数不齐 → 逐句兜底；返回错误 → 面板显示错误不崩溃。
- [ ] 现场还原所有 hook 与注入数据。
