# 验证记录：主题与配色系统（`12-31-theme-color-system`）

日期：2026-12-31 · 环境：macOS（darwin，本地无 Docker 依赖）· Vite dev 预览（无 Electron IPC，demo 数据）

## 1. 门禁命令结果

在 `apps/desktop` 执行：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | ✅ 通过（`tsc --noEmit` 无错误） |
| `npm run lint` | ✅ 通过（`eslint .` 无告警/错误） |
| `npm test` | ✅ 通过：59 个测试文件、995 个测试（新增 `tests/core/appearance.test.ts` 11 项 + `tests/renderer/appearance.test.ts` 9 项，共 +20） |
| `npm run build` | ✅ 通过（`dist-renderer/index.html` 3.05 kB、CSS 44.54 kB、JS 608.84 kB；仅既有 chunk >500 kB 提示） |

## 2. 实现清单

- `src-core/appearance.ts`（新）：`ThemeMode` / `ResolvedTheme` / `Appearance` / `DEFAULT_APPEARANCE` / `ACCENT_PRESETS` / `normalizeThemeMode` / `normalizeAccentColor` / `isValidAccentColor` / `parseAppearance` / `serializeAppearance` / `resolveTheme` / `relativeLuminance` / `pickAccentContrast`。
- `src-renderer/appearance.ts`（新）：`APPEARANCE_KEY='sqldiff.appearance.v1'`、`loadAppearance`、`persistAppearance`、`systemPrefersDark`、`resolvedThemeOf`、`applyAppearanceToDom`（`data-theme`、`--accent-base`、`--accent-contrast`、`color-scheme`，可选 `.theme-transition`）。
- `src-renderer/store.ts`：`appearance`、`systemPrefersDark` 状态与 `setThemeMode` / `setAccent` / `setAppearance` / `setSystemPrefersDark` 动作（持久化 + DOM 应用，值相同不写；系统偏好变化不写 localStorage）。
- `src-renderer/App.tsx`：启动应用外观 effect + `matchMedia('(prefers-color-scheme: dark)')` 监听（含旧版 `addListener` 回退，清理完整）；顶部栏放置**临时**主题三选 `<select aria-label="主题">`（代码注释标明 S2 会替换并删除）。
- `index.html`：`<head>` 内联脚本首帧防闪（读取 `sqldiff.appearance.v1`，按与 core 相同规则写 `data-theme`、`--accent-base`、`--accent-contrast`、`color-scheme`，全程 try/catch）。
- `src-renderer/styles.css`：顶部 `:root` 深色 token（值=原硬编码值）+ `:root[data-theme="light"]` 浅色覆盖；全量颜色字面量替换为 `var(--token)`；新增 `.theme-transition` 过渡（`prefers-reduced-motion: reduce` 禁用）与 `.theme-quick`（临时控件样式）。

### 关键实现决策

1. **对比文字取「更高对比」**：`pickAccentContrast` 按 WCAG 相对亮度比较白/`#0f172a`，取高者。默认蓝 `#3b82f6` 对 `#0f172a` 约 4.85:1、对白约 3.68:1，因此 `--accent-contrast` 在默认蓝下为 `#0f172a`（大号加粗按钮文本满足 4.5 对比度），与父设计测试说明一致（蓝/黄/浅色返回深色文字）。深色 `#111827` 等深色强调色返回 `#ffffff`。
2. **深色基线 token 映射**：结构性 token 均保持原值；主色系统一走 `--accent*`：`btn-primary`/`tab-btn.active` 底由 `#2563eb` 归一到 `--accent`（默认蓝 `#3b82f6`），`.btn-primary:hover` 走 `--accent-hover`；`sql-view` 等 SQL 块按父设计表使用 `--bg-code`（深色 `#0f172a`，原为 `#0b0f14`）。这两处是父设计明确要求的 token 化归一，其余深色结构色与基线一致（见 §4 计算样式断言）。
3. **动态色/品牌色例外**：`--group-color` / `--a-group-color` / `--b-group-color` 及其 fallback 保留字面量；`.brand` 渐变保留 `#3b82f6 → #8b5cf6`；分组色板/取色器彩色由组件行内写入，不在 CSS token 内。
4. **动画**：仅主题/强调色用户切换（`setThemeMode`/`setAccent`）带 `.theme-transition` 0.22s 过渡（260ms 后移除）；外部同步 `setAppearance`、首帧、系统偏好变化不使用过渡，避免多余副作用。布局数值、现有动画（面板折叠、卡片回弹、节点描边）未改。

## 3. 残留颜色字面量清单（`styles.css` 选择器区域）

已核对：除下方全部例外外，`body` 之后所有选择器无 `#hex` / `rgb()` 字面量。

| 位置 | 字面量 | 理由 |
|---|---|---|
| `.brand` 渐变 | `#3b82f6`, `#8b5cf6` | 品牌 logo 渐变，明确不随主题/强调色变化 |
| `.node-group-folder` fallback | `#f59e0b` | 动态 `--group-color` fallback |
| `.node-row` / `.node-row:focus-visible` / `.node-row-border-rect` / `.slot.filled` / `.node-group-manage-row.active` fallback | `#3b82f6` | 动态 `--group-color` fallback |
| `.node-group-swatch` / `.node-group-manage-row` fallback | `#64748b` | 动态 `--group-color` fallback |
| `.slot-group-badge` fallback | `#334155` | 动态 `--group-color` fallback |
| `.task-card-color-split` fallback | `#3b82f6`, `#94a3b8` | 动态 `--a-group-color` / `--b-group-color` fallback |

`--accent-hover` / `--accent-strong` / `--accent-soft` / `--accent-ring` / `--accent-glow` 内部使用 `color-mix(...)` 混合基准色 `#ffffff` / `#000000` / `#0f172a`，仅出现在 token 定义处，属于设计允许的强调色派生算法。

## 4. 无头浏览器 smoke（Playwright + 系统 Chrome，headless，1440×900）

- 启动：`npm run dev -- --host 127.0.0.1 --port 5199 --strictPort`（Vite dev）。
- 驱动：Playwright `chromium.launch({ channel: 'chrome', headless: true })`；脚本位于临时目录（不纳入仓库）。
- 结果：**77 项断言全部通过，0 失败**（结果 JSON 保存在临时目录 `smoke-result.json`）。

### 4.1 主题与计算样式断言

- 首次加载（无存储、系统浅色）：`data-theme="light"`，`body` 背景 `rgb(243, 245, 248)`；临时控件默认 `system`。
- 切深色：`data-theme="dark"`，`localStorage` 写入 `themeMode:"dark"`；`body` `rgb(11, 15, 20)`、`.card` `rgb(19, 26, 35)`、`.topbar` 边框 `rgb(35, 45, 58)`、`.btn` `rgb(30, 41, 59)`、`.btn-primary` `rgb(59, 130, 246)`、`.btn-primary` 文字 `rgb(15, 23, 42)`、`.sql-view` `rgb(15, 23, 42)`、`.sql-view` 文字 `rgb(148, 163, 184)`、`.tok-kw` `rgb(199, 146, 234)`。
- 切浅色（默认蓝）：`data-theme="light"`、`localStorage` 写入 `themeMode:"light"`；`body` `rgb(243, 245, 248)`、`.card` `rgb(255, 255, 255)`、`.topbar` 边框 `rgb(219, 226, 236)`、`.node-row` `rgb(255, 255, 255)`、`.node-group-head` 文字 `rgb(51, 65, 85)`、`.btn-primary` `rgb(59, 130, 246)` / 文字 `rgb(15, 23, 42)`、`.node-search` `rgb(255, 255, 255)`、`.sql-view` `rgb(246, 248, 250)` / 文字 `rgb(81, 97, 115)`、`.tok-kw` `rgb(124, 58, 237)`、`.tok-str` `rgb(21, 128, 61)`、`.tok-num` `rgb(194, 65, 12)`、`.tok-cmt` `rgb(107, 114, 128)`、`.task-card` `rgb(255, 255, 255)`、全屏弹窗 `.task-card-fullscreen-modal` `rgb(255, 255, 255)`、弹窗 `.modal` `rgb(255, 255, 255)`。
- 切换后 260ms 移除 `.theme-transition` 已由单元测试覆盖。

### 4.2 系统主题实时响应

- 选择 `system` 后：`page.emulateMedia({ colorScheme: 'dark' })` → `dataset.theme` 实时变 `dark`、`body` `rgb(11, 15, 20)`；切回 `light` → 实时变 `light`、`body` `rgb(243, 245, 248)`。

### 4.3 持久化与容错

- 深色 → 刷新：`dataset.theme="dark"`，控件回显 `dark`。
- `localStorage` 写入 `{broken-json` → 刷新回退默认：`system` 模式且按系统解析为浅色，控件回显 `system`。

### 4.4 强调色

- 6 预设（`#3b82f6/#8b5cf6/#10b981/#f97316/#06b6d4/#ec4899`）：逐一切换（经存储 + 刷新走首帧脚本）均断言 `--accent-base`、`.btn-primary` 计算背景为对应 rgb、`--accent-contrast` 与 core 同算法期望一致、`.link-btn` 颜色可计算。
- 自定义短 hex `#ABC` → 归一 `#aabbcc`；非法 `oops` → 回退 `#3b82f6`；深色强调色 `#111827` → 对比文字 `#ffffff`；恢复默认蓝通过。
- 页面内强调色切换动作由 `tests/renderer/appearance.test.ts` 覆盖（`setAccent` 归一化/非法回退/DOM 变量写入）。

### 4.5 首帧无闪烁证据

- 新 context + `addInitScript` 在 `readystatechange` → `interactive` 时记录：默认系统浅色下 `data-theme="light"`、`--accent-base="#3b82f6"` 已写入（早于 React 渲染）。
- 预置存储 `{themeMode:'dark', accent:'#ec4899'}` + 系统深色：`interactive` 时 `data-theme="dark"`、`--accent-base="#ec4899"` 已写入。

### 4.6 控制台

- 无 JS 异常（无 `pageerror`）。仅有一条 `Failed to load resource: 404`，经确认请求为 `/favicon.ico`（项目原本未提供 favicon，Vite dev 返回 404；与主题改动无关，页面响应监听未捕获到其他 404 资源）。

## 5. 截图索引（`screenshots/`）

| 文件 | 内容 |
|---|---|
| `01-dark-main.png` | 深色主界面（含 demo 对比结果任务卡） |
| `02-dark-task-fullscreen.png` | 深色任务卡全屏弹窗 |
| `03-dark-groups-modal.png` | 深色节点分组管理弹窗 |
| `04-dark-node-modal.png` | 深色新增节点弹窗 |
| `05-dark-preflight-history.png` | 深色 Preflight 历史弹窗 |
| `06-dark-export-dbeaver.png` | 深色 DBeaver 导出选择弹窗 |
| `07-dark-legacy-import.png` | 深色连接串导入弹窗 |
| `11-light-main.png` | 浅色（默认蓝）主界面 |
| `12-light-task-fullscreen.png` | 浅色任务卡全屏弹窗 |
| `13-light-groups-modal.png` | 浅色节点分组管理弹窗 |
| `14-light-node-modal.png` | 浅色新增节点弹窗 |
| `15-light-preflight-history.png` | 浅色 Preflight 历史弹窗 |
| `16-light-export-dbeaver.png` | 浅色 DBeaver 导出选择弹窗 |
| `17-light-legacy-import.png` | 浅色连接串导入弹窗 |
| `18-light-main-purple.png` | 浅色 + 紫色强调色主界面 |

人工目视抽查：`01-dark-main.png`、`11-light-main.png`、`13-light-groups-modal.png`、`14-light-node-modal.png` 无深色残留/不可读文本；浅色主界面任务卡、徽标、SQL 高亮与分组色清晰。

## 6. 未覆盖项 / 风险

- **Preflight verdict 徽标浅色对比度**：浅色下沿用原浅底深字语义色（`#d4edda/#155724` 等），仅边框在浅色加深；未在 demo 流程中触发 Preflight（需真实对比），未做截图验证。对比度按配色值估算 ≥ 4.5（如 `#155724` on `#d4edda`），但未做浏览器计算样式断言。
- **`reliable === false` 文案**：未涉及改动，仍为既有未验证路径。
- **Popover / toast / 下拉菜单 / 设置抽屉 / 更新弹窗**：Popover 样式已 token 化但未单独截图（hover 态）；下拉菜单、设置抽屉、更新弹窗属 S2/S4 尚未实现；toast 在截图中可见（`01/11` 底部）并已 token 化。
- **Electron 真机窗口**：仅做 Vite dev 无头 Chrome 冒烟，未启动 Electron 打包窗口验证原生控件 `color-scheme` 外观；`index.html` 首帧脚本在打包产物 `dist-renderer/index.html` 中已保留（构建成功）。
- **Service Worker/本地缓存**：无。
- **`--accent-contrast` 视觉**：默认蓝下主按钮文字为深色 `#0f172a`（对比度更高，符合 `pickAccentContrast` 契约），与旧版白字不同；S2 设置页如希望强制白字需另议，不属本任务范围。

## 7. 建议的 spec 更新要点（主会话负责写入）

- `frontend/state-management.md`：
  - Renderer localStorage 现持 6 个 key：新增 `sqldiff.appearance.v1`（`{version:1, themeMode, accent}`，无秘密）。
  - Zustand 新增 `appearance: Appearance`、`systemPrefersDark: boolean` 与动作 `setThemeMode` / `setAccent` / `setAppearance` / `setSystemPrefersDark`；`setAppearance` 供后续 S3 同步合并结果使用（值相同不写，避免同步回环）。
  - `App` 负责 `matchMedia('(prefers-color-scheme: dark)')` 监听与启动 DOM 应用；`src-renderer/appearance.ts` 是唯一写 `data-theme`/`--accent-*`/`color-scheme` 的位置。
- `frontend/component-guidelines.md`：
  - `styles.css` 颜色一律走 CSS token；`:root` 为深色基线、`:root[data-theme="light"]` 为浅色覆盖；强调色走 `--accent*`（`--accent-base`/`--accent-contrast` 由 JS 写入 `<html>`）；动态分组色与品牌渐变例外。
  - 主题切换时临时 `.theme-transition`，`prefers-reduced-motion` 禁用；不得在组件内直接写颜色字面量或主题 DOM。
- `frontend/quality-guidelines.md`：
  - 新增纯逻辑 `tests/core/appearance.test.ts` + 渲染 helper/store `tests/renderer/appearance.test.ts`；主题改动需深色基线零回归 + 浅色关键页面截图 + 系统主题模拟 + 首帧 `data-theme` 断言。
  - 截图/证据记录于任务目录。
- `frontend/directory-structure.md`：`src-core/appearance.ts`、`src-renderer/appearance.ts` 模块位置说明。

## 8. 测试数量变化

- 新增：`tests/core/appearance.test.ts`（11 项）、`tests/renderer/appearance.test.ts`（9 项）→ 总计 **+20 项**（59 文件 / 995 测试全部通过）。
