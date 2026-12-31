# 设计：主题与配色系统

父设计见 `.trellis/tasks/12-31-theme-statusbar/design.md` §2（token 表/模块契约/防闪烁）。

## 1. 模块边界

- `src-core/appearance.ts`（新，纯逻辑）：
  - `ThemeMode = 'dark' | 'light' | 'system'`、`ResolvedTheme`、`Appearance { themeMode; accent }`、`DEFAULT_APPEARANCE`、`ACCENT_PRESETS`。
  - `normalizeThemeMode`、`normalizeAccentColor`（接受 `#rgb`/`#rrggbb` 大小写 → 归一 `#rrggbb` 小写；非法回退 `#3b82f6`）、`parseAppearance(raw)`、`serializeAppearance`、`resolveTheme(mode, prefersDark)`、`pickAccentContrast(accent)`（WCAG 相对亮度 vs 白/深色对比，取高者）。
- `src-renderer/appearance.ts`（新，渲染层 helper）：
  - `APPEARANCE_KEY = 'sqldiff.appearance.v1'`。
  - `loadAppearance(): Appearance`（try/catch + `parseAppearance`）、`persistAppearance(a)`。
  - `applyAppearanceToDom(a: Appearance, prefersDark: boolean, opts?: { animate?: boolean })`：解析 resolved theme；写 `document.documentElement.dataset.theme`、`style.setProperty('--accent-base', accent)`、`--accent-contrast`、`style.colorScheme`；可选加 `.theme-transition` 并在 `transitionend`/超时后移除。
- `src-renderer/store.ts`：`appearance: Appearance` 初始 `loadAppearance()`；`resolvedTheme` 可派生（App 持有 `systemPrefersDark` 或 store 存 `systemPrefersDark`）；动作 `setThemeMode`、`setAccent`、`setAppearance(next)`（都调用 `persistAppearance` + `applyAppearanceToDom`，`setAppearance` 用于同步合并结果，若值相同不写）。
- `src-renderer/App.tsx`：mount effect 注册 `matchMedia('(prefers-color-scheme: dark)')` change 监听 →更新 store `systemPrefersDark` 并重新应用 DOM（仅 system 模式视觉变化）；卸载清理。theme 菜单/设置页通过 props 或 store selector 读取。
- `apps/desktop/index.html`：`<head>` 内联脚本（放在样式表之前）：
  - `try { const raw = localStorage.getItem('sqldiff.appearance.v1'); ... 只解析 themeMode/accent，设置 document.documentElement.dataset.theme、--accent-base/--accent-contrast、color-scheme } catch {}`；不引入 React/模块导入。

## 2. CSS 改造方法

1. `styles.css` 顶部写 `:root { /* 深色 token，值=现有硬编码 */ }` 与 `:root[data-theme="light"] { /* 浅色覆盖 */ }`，token 名称按父设计 §2.1。
2. 把 `body`、`*` 滚动条、所有选择器中的颜色字面量逐条替换为 `var(--token)`；`color-mix` 仅用于 `--accent-*` 派生。为深色 token 填原值，所以深色外观不变。
3. 主色系列（`#3b82f6/#2563eb/#60a5fa/#93c5fd/#273449` 等）→ `--accent*`；焦点 `outline: 2px solid #3b82f6` → `var(--accent)`；hover 蓝 → `--accent-hover`；选中背景（`#1d2c46`/`#172235`）→ `--bg-selected`/`--accent-soft` 按上下文选。
4. 保留例外：`.brand` 渐变（品牌）；`--group-color` 等动态变量；分组色板按钮的彩色色块；`--verdict-*` 固定浅底语义色（必要时通过 token 微调深浅主题边框/文字）。
5. 浅色 value 按父设计表格；对 `box-shadow`、`background: rgb(0 0 0 / x%)`、`linear-gradient(...)` 拆成 token（`--shadow-*`、`--gradient-toggle`）。
6. `html` 设置 `color-scheme: dark` / light；滚动条使用 `--scrollbar-*`。
7. `.theme-transition *, .theme-transition *::before/after { transition: background-color .22s ease, border-color .22s ease, color .22s ease, fill .22s ease, stroke .22s ease !important }`（仅切换主题时加 class，`@media (prefers-reduced-motion: reduce)` 禁用）。

## 3. 目标元素清单（浅色验证覆盖）

顶部栏、节点库（分组头/节点行/左侧色条/悬停操作/Popover/搜索/Tab）、A/B 槽、对比配置卡（含折叠/展开）、任务板与任务卡（含全屏）、数据对比区/状态行、底部状态栏、概览/覆盖/授权明细卡、所有 `.modal`（节点/分组/场景/导出/连接串/审查/风险/全屏/Preflight 历史）、toast、下拉菜单（S2 后）、设置抽屉（S2 后）。

## 4. 测试与验证

- 单测 `tests/core/appearance.test.ts`：默认值、三模式解析、大小写/短 hex/#rgba 非法回退、`resolveTheme`、`pickAccentContrast`（蓝/黄/浅色返回深色文字）、序列化往返、损坏 JSON。
- 渲染层 helper 测试（放 `tests/renderer/appearance.test.ts` 或在 core 测试中测纯部分）：可用最小 fake document 或只测 `src-core` + 纯解析函数；避免引入 jsdom。
- 浏览器 smoke（`npm run dev` + Playwright/无头 Chrome）：点击/调用 store 切主题，检查 `data-theme`、计算样式（`body` background、`.card` background、`.btn-primary` background、`.tok-kw` color 等）、`localStorage`、刷新保持、系统 prefers-color-scheme 模拟、强调色 6 预设与自定义/非法值、首帧无白闪（检查 `document.documentElement.dataset.theme` 在 load 后立即存在）。
- 截图对比：深色改造前后关键页面逐像素/目视无差异；浅色页面截图存任务 `screenshots/`。

## 5. 回滚

`styles.css` 与 `index.html`/`appearance.ts`/store 改动独立；若浅色不可接受可恢复 `data-theme` 始终 `dark`（最小降级），或整体 revert 本子任务，不影响后续未开始的任务。
