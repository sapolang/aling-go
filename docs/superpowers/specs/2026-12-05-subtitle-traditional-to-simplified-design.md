# 字幕繁体中文转简体设计

## 背景

Whisper 对中文语音经常输出繁体字形；YouTube 的 `zh-Hant` 字幕轨本身也是繁体。当前项目把转录和在线字幕直接写入 `SubtitleItem` / `SubtitleCue`，展示、缓存、复制和导出都沿用原文。

用户希望：

- Whisper 转录的中文统一显示为简体。
- YouTube 的 `zh-Hant` 字幕也转换为简体。
- 已存在的旧字幕缓存自动转换，不需要用户重新转录。

## 目标

1. 所有中文 Whisper 字幕（本地媒体、播客、YouTube/B 站音轨转录）输出简体。
2. YouTube 选中 `zh-Hant`（以及 `zh`/`zh-TW`/`zh-HK` 等繁体轨）时输出简体。
3. 旧缓存读取时自动转换，不改动缓存文件本身。
4. 英文、日文、韩文等非中文内容不被误转。

## 非目标

- 不修改 whisper.cpp sidecar，也不改变转录模型或识别参数。
- 不做简体转繁体、词汇替换或台湾用词转换。
- 不新增设置项；检测到中文就转换。
- 不改数据库 schema，不改用户数据目录结构。
- 不主动重写旧缓存文件。

## 方案

### 选型

使用纯 Go 的 `github.com/longbridgeapp/opencc`，转换模式 `t2s`。

理由：

- 词典通过 `go:embed` 内置，不需要 CGO、外部二进制或运行时下载。
- 转换确定性强，覆盖词组和异体字，优于手写字符映射。
- 比前端转换更完整：显示、缓存、复制、导出都拿到简体文本。
- 比 whisper `--prompt` 可靠，不依赖模型服从提示词。

不采用：

- 前端 `opencc-js`：需要覆盖所有展示/导出路径，且缓存仍是繁体。
- whisper `--prompt`：只能引导模型，不能保证输出简体。
- 手写字符映射：词组和异体字容易出错。

### 转换器

新增 `internal/content/chinese_convert.go`：

- `toSimplifiedChinese(text string) string`：调用 OpenCC `t2s`。
- `maybeToSimplified(text string) string`：仅当文本含汉字、且不含日文假名/韩文谚文时转换；用于语言未知的旧缓存和流式早期结果。
- `normalizeByLanguage(text, lang string) string`：
  - `lang == "zh"` 或以 `zh-` 开头：转换。
  - 明确为其他语言（`en`、`ja`、`ko` 等）：不转换。
  - 空、`auto` 或未知：走 `maybeToSimplified`。
- 转换器用 `sync.Once` 懒加载；初始化失败时回退原文并记录一次日志，不中断转录。
- 用一个互斥锁包住 `Convert`，避免并发转录同时调用第三方转换器。

### Whisper

修改 `internal/content/whisper_service.go`：

1. 最终 JSON 解析增加 `result.language`。
2. stderr 扫描时识别 `auto-detected language: zh`，保存本次运行检测到的语言，供流式输出判断。
3. stdout 增量字幕在推送前调用 `normalizeByLanguage`：
   - 用户指定 `zh`：直接转换。
   - 自动检测：优先使用已检测到的语言；尚未检测到时用 `maybeToSimplified` 兜底。
4. 最终 JSON 的每个 segment 用 `result.language` 再规范化一次，确保最终结果与语言一致。
5. 语言解析、规范化逻辑保持为纯函数，便于单测。

### YouTube 字幕

修改 `internal/content/youtube_subtitles.go`：

- `pickSubtitleFile` 返回文件路径和轨道语言（从 `<id>.<lang>.vtt` 提取）。
- 选中的轨道语言以 `zh` 开头时，对 `parseVTT` 结果逐条调用 `toSimplifiedChinese`。
- 其他语言轨道保持原样。

### 旧缓存自动转换

只读转换，不回写文件：

- `whisper_cache.go` 的窗口缓存 `load`：根据缓存内已有的 `Lang` 字段调用 `normalizeByLanguage`；`auto` 走中文特征判断。
- 整份字幕缓存 `LibraryService.GetCachedSubtitles`：`[]SubtitleItem` 没有语言字段，逐条调用 `maybeToSimplified`。
- `PlatformService.TranscribePodcast` 读取 `[]SubtitleItem` 缓存时同样逐条 `maybeToSimplified`。
- `PlatformService.TranscribeBySource`、`subtitlesByPlatform` 读取 `[]SubtitleCue` 缓存时逐条 `maybeToSimplified`。

新产生的缓存来自已经转换后的字幕，写入时已经是简体；读取端再做一次规范化是幂等的。

### 关键边界

- 简体文本再次 `t2s` 应保持不变。
- `日本語`、含假名的日文句子、韩文和英文不转换。
- 中文夹英文、数字、标点时只转换汉字部分。
- 自动检测为 `ja` 时，即使旧缓存里有纯汉字行也不能依赖启发式；最终 JSON 以语言字段为准。

## 测试

新增/补充 Go 单元测试：

1. `toSimplifiedChinese`：`繁體中文` → `繁体中文`，含词组的例子（如 `頭髮` → `头发`），简体输入不变。
2. `maybeToSimplified`：英文、含假名日文、韩文不变；纯中文繁体转换。
3. `normalizeByLanguage`：`zh` 转换，`ja`/`en` 不转换，`auto` 走特征判断。
4. Whisper JSON：`result.language == "zh"` 时转换；`ja` 时不转换。
5. 流式语言解析：能从 `auto-detected language: zh` 提取 `zh`。
6. 缓存读取：旧窗口缓存、旧整份缓存、旧平台缓存读取后为简体。
7. YouTube：`pickSubtitleFile` 返回正确语言；`zh-Hant` VTT 解析后为简体。

运行：

- `go test ./...`
- `go vet ./...`
- `make lint`

## 风险

- OpenCC 词典会给二进制增加约 1MB；初次初始化有少量内存和耗时开销。
- 旧缓存没有语言元数据时使用中文特征判断；含纯汉字行的日文旧缓存存在极小误转风险，新缓存和正常日文句子有假名保护。
- YouTube 同时存在简体轨和繁体轨时仍按现有优先级选择；只有选中繁体轨时才需要转换。
