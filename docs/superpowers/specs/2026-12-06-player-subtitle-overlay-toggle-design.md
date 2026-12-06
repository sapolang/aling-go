# 播放器画面字幕开关恢复设计

**状态：** 已确认（2026-12-06）

## 意图

恢复视频舞台控制条右侧的「显示/隐藏画面字幕」按钮。该按钮只控制播放器画面上叠加的字幕浮层（用于避开视频自带烧录字幕），与右侧字幕列表的显示模式是两个独立概念。

## 目标

- 恢复按钮，位置在固定控制条按钮 📌 左侧。
- 隐藏时整层不渲染：字幕文字、遮罩、拖动调节手柄一起消失。
- 再次显示时沿用当前「全部 / 仅英文 / 仅中文」显示模式。
- 状态跨会话记住。

## 非目标

- 不恢复 `SubtitleDisplayMode` 的 `off` 选项，顶部下拉仍是「全部 / 仅英文 / 仅中文」。
- 不影响右侧字幕列表、mini 播放条、音频/专注模式的当前句、字幕偏移和翻译功能。
- 不修改 `filterSubtitleText`、`SUBTITLE_MODES` 或快捷键循环逻辑。
- 不新增前端测试框架或依赖。

## 方案

1. **独立布尔状态（采用）**：`playerStore` 增加 `subtitleOverlayVisible`，只影响画面浮层。显示语言与是否可见互不耦合。
2. **重新引入 `off` 模式（放弃）**：会让顶部下拉出现「隐藏」，并再次把面板列表、mini 条、音频当前句卷进隐藏语义，重蹈 `795621a` 的问题。
3. **通过清空 `subtitles` 隐藏（放弃）**：会丢失字幕数据，右侧列表无法继续使用。

## 实现决定

- `playerStore` 新增：
  - `subtitleOverlayVisible: boolean`，默认 `true`。
  - `setSubtitleOverlayVisible(visible: boolean): void`。
  - localStorage key `aling.subtitleOverlayVisible`，存 `'0'` 表示隐藏，其余视为显示。
- `VideoSubtitleOverlay` 在 `subtitleOverlayVisible === false` 或没有字幕时返回 `null`。
- `VideoStage` 控制条恢复按钮，复用 `.pp-caption-toggle` 样式；图标用 `Captions` / `CaptionsOff`；无字幕时禁用；`aria-pressed` 反映可见状态。
- 状态不随切换媒体重置，保持全局偏好。

## 验证

- 运行中的应用：按钮存在；点击后 `.pp-sub-overlay` 消失；右侧字幕面板和列表仍在；再次点击恢复。
- 刷新窗口后隐藏状态仍然生效。
- `npm run build`、`npm run lint`、`npm run format:check`。
