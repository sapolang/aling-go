# 播放器画面字幕开关恢复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 恢复视频舞台右下角只控制画面字幕浮层的显示/隐藏按钮，且不影响右侧字幕面板。

**Architecture:** 在 `playerStore` 增加独立的 `subtitleOverlayVisible` 布尔状态并持久化；`VideoSubtitleOverlay` 读取它决定是否渲染；`VideoStage` 控制条恢复按钮切换它。显示模式与可见性互不耦合。

**Tech Stack:** React 18、TypeScript、Zustand、Vite、Wails v3。

**Spec:** `docs/superpowers/specs/2026-12-06-player-subtitle-overlay-toggle-design.md`

## Global Constraints

- 只改前端，不新增依赖，不动 Wails bindings。
- 用户可见文案使用中文，沿用现有按钮风格。
- localStorage key 固定为 `aling.subtitleOverlayVisible`，`'0'` 表示隐藏。
- 不修改 `SubtitleDisplayMode`、`SUBTITLE_MODES`、`filterSubtitleText`。
- 不隐藏右侧字幕列表、mini 条或音频/专注模式当前句。

## Review Focus

- 没有字幕时按钮应禁用，点击无效。
- 隐藏后再加载/导入字幕，浮层保持隐藏，右侧列表仍能看到字幕。
- 右侧字幕面板打开时切换浮层，面板和列表不受影响。
- 刷新窗口后隐藏状态仍然生效。
- 音频/专注模式当前句不随该开关隐藏。

---

### Task 1: 增加画面字幕可见状态并恢复控制条按钮

**Files:**
- Modify: `frontend/src/stores/playerStore.ts`
- Modify: `frontend/src/pages/player/VideoStage.tsx`
- Test: 运行中的 Wails 应用（通过 `wails-app` MCP 的 `js_eval` 检查 DOM 与 localStorage）

**Interfaces:**
- Consumes: 现有 `usePlayerStore`、`persist`、`.pp-caption-toggle` 样式。
- Produces:
  - `PlayerStore.subtitleOverlayVisible: boolean`
  - `PlayerStore.setSubtitleOverlayVisible(visible: boolean): void`
  - localStorage key `aling.subtitleOverlayVisible`

- [ ] **Step 1: 在运行中的应用写入失败检查**

通过 `wails-app` MCP 执行 `js_eval`，断言播放页存在 `.pp-caption-toggle`：

```js
const q = (s) => document.querySelectorAll(s).length
const actual = {
  captionToggle: q('.pp-caption-toggle'),
  videoControls: q('.pp-video-controls'),
  subtitleOverlay: q('.pp-sub-overlay'),
}
return {
  expected: { captionToggle: 1, videoControls: 1, subtitleOverlay: 1 },
  actual,
  pass:
    actual.captionToggle === 1 &&
    actual.videoControls === 1 &&
    actual.subtitleOverlay >= 1,
}
```

Expected: `pass: false`，`captionToggle: 0`（按钮已被上一条提交删除）。已确认失败基线。

- [ ] **Step 2: 在 `frontend/src/stores/playerStore.ts` 增加状态**

在 key 常量区加入：

```ts
const SUBTITLE_OVERLAY_VISIBLE_KEY = 'aling.subtitleOverlayVisible'
```

在 `loadSubtitleDisplayMode` 附近加入：

```ts
// 画面字幕浮层开关：只控制播放器上叠加的字幕，不影响右侧列表与 mini 条
const loadSubtitleOverlayVisible = (): boolean => {
  if (typeof localStorage === 'undefined') return true
  return localStorage.getItem(SUBTITLE_OVERLAY_VISIBLE_KEY) !== '0'
}
```

在 `PlayerStore` 接口的 `subtitleDisplayMode` 后加入：

```ts
/** 是否显示播放器画面上的字幕浮层；与右侧字幕列表、mini 条无关 */
subtitleOverlayVisible: boolean
```

在 setter 声明区 `setSubtitleDisplayMode` 后加入：

```ts
setSubtitleOverlayVisible: (visible: boolean) => void
```

在 store 初始值 `subtitleDisplayMode` 后加入：

```ts
subtitleOverlayVisible: loadSubtitleOverlayVisible(),
```

在 `setSubtitleDisplayMode` 后加入：

```ts
setSubtitleOverlayVisible: (subtitleOverlayVisible) => {
  persist(SUBTITLE_OVERLAY_VISIBLE_KEY, subtitleOverlayVisible ? '1' : '0')
  set({ subtitleOverlayVisible })
},
```

- [ ] **Step 3: 在 `frontend/src/pages/player/VideoStage.tsx` 接入浮层与按钮**

- 从 `lucide-react` 引入 `Captions`、`CaptionsOff`。
- 在 `VideoSubtitleOverlay` 内订阅 `subtitleOverlayVisible`，把返回条件改为：

```ts
if (!subtitleOverlayVisible || subtitles.length === 0) return null
```

- 在 `VideoStage` 内订阅：

```ts
const subtitleOverlayVisible = usePlayerStore((s) => s.subtitleOverlayVisible)
const hasSubtitles = usePlayerStore((s) => s.subtitles.length > 0)
```

- 在 `TransportControls` 与固定按钮之间恢复按钮：

```tsx
<button
  type="button"
  className="pp-pin pp-caption-toggle"
  title={subtitleOverlayVisible ? '隐藏画面字幕' : '显示画面字幕'}
  aria-label={subtitleOverlayVisible ? '隐藏画面字幕' : '显示画面字幕'}
  aria-pressed={subtitleOverlayVisible}
  disabled={!hasSubtitles}
  onClick={(e) => {
    e.stopPropagation()
    usePlayerStore.getState().setSubtitleOverlayVisible(!subtitleOverlayVisible)
  }}
>
  {subtitleOverlayVisible ? (
    <Captions className="h-4 w-4" />
  ) : (
    <CaptionsOff className="h-4 w-4" />
  )}
</button>
```

- [ ] **Step 4: 运行类型检查与 lint**

Run: `cd frontend && npm run build && npm run lint && npm run format:check`
Expected: 全部通过。

- [ ] **Step 5: 在运行中的应用验证 PASS**

通过 `wails-app` MCP 执行：

1. 断言 `.pp-caption-toggle` 数量为 1，`aria-pressed="true"`。
2. 打开右侧字幕面板（点击 `.pp-transcript-fab`），记录 `.pp-transcript` 和列表行数量。
3. 点击 `.pp-caption-toggle`，断言 `.pp-sub-overlay`、`.pp-sub-pill` 为 0；`.pp-transcript` 与列表行数量不变；`.pp-caption-toggle` 的 `aria-pressed="false"`。
4. 断言 `localStorage.getItem('aling.subtitleOverlayVisible') === '0'`。
5. 再次点击，断言浮层恢复（有当前句时 `.pp-sub-pill` 为 1）、`aria-pressed="true"`、localStorage 为 `'1'`。
6. 刷新窗口后断言隐藏状态持久化：先隐藏，`location.reload()`，重新检查按钮 `aria-pressed="false"` 且浮层不渲染。

- [ ] **Step 6: 提交**

```bash
git add frontend/src/stores/playerStore.ts frontend/src/pages/player/VideoStage.tsx docs/superpowers/specs/2026-12-06-player-subtitle-overlay-toggle-design.md docs/superpowers/plans/2026-12-06-player-subtitle-overlay-toggle.md
git commit -m "fix: 恢复播放器画面字幕显示开关"
```
