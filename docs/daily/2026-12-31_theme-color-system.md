# 2026-12-31 theme-color-system

- **Trellis 任务**：`.trellis/tasks/12-31-theme-color-system/`
- **日期**：2026-12-31
- **类型**：feature（父任务 `12-31-theme-statusbar` 子任务 S1）

## 做了什么

- 新增共享纯逻辑 `src-core/appearance.ts`：`ThemeMode`（dark/light/system）、`Appearance`、`DEFAULT_APPEARANCE`（跟随系统 + 默认蓝）、`ACCENT_PRESETS`（6 色）、`normalizeThemeMode` / `normalizeAccentColor` / `parseAppearance` / `serializeAppearance` / `resolveTheme` / `pickAccentContrast`（WCAG 对比色）。
- `styles.css` 全量颜色 token 化：`:root` 深色基线保持原值，`:root[data-theme="light"]` 提供浅灰白浅色主题；主色统一走 `--accent*`（`--accent-base` 由 JS 写入），语义色/徽标/SQL 高亮/滚动条/阴影/verdict 均 token 化；保留品牌渐变、动态分组色、色板色块为例外。新增 `.theme-transition`（reduced-motion 下禁用）。
- 新增 `src-renderer/appearance.ts`（`APPEARANCE_KEY='sqldiff.appearance.v1'`、`loadAppearance`/`persistAppearance`/`applyAppearanceToDom`）并在 Zustand `store.ts` 接入 `appearance`、`systemPrefersDark` 与 4 个动作；`App.tsx` 启动应用外观并监听 `prefers-color-scheme`（清理监听），顶部栏加入临时主题三选控件（S2 替换）。
- `index.html` `<head>` 增加首帧防闪内联脚本，按与 core 相同规则读 `sqldiff.appearance.v1` 并写入 `data-theme`、`--accent-base`、`--accent-contrast`、`color-scheme`。
- 新增单测 `tests/core/appearance.test.ts`（11 项）与 `tests/renderer/appearance.test.ts`（9 项）；无头浏览器冒烟 77 项断言与 15 张两主题截图记录在任务 `verification.md`；同步更新前端 spec（state-management / component-guidelines / quality-guidelines / directory-structure）。

## 为什么这么做

原样式把 80 余处颜色硬编码在 `styles.css`，只能深色；把颜色收敛为 token 后，浅色主题与用户强调色只需覆盖变量，深色基线值与旧值一致以保证零回归。主题偏好放 Zustand + localStorage 并集中 DOM 应用，便于后续 S3 配置同步直接调用 `setAppearance`；首帧前由 `index.html` 内联脚本先写主题，避免刷新时白屏闪深/浅。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/appearance.ts` | 新建：主题/强调色纯逻辑与对比色计算 |
| `apps/desktop/src-renderer/appearance.ts` | 新建：localStorage 读写与 DOM 应用 helper |
| `apps/desktop/src-renderer/styles.css` | 修改：深/浅 token 体系、全量颜色 token 替换、过渡类 |
| `apps/desktop/src-renderer/store.ts` | 修改：appearance/systemPrefersDark 状态与动作 |
| `apps/desktop/src-renderer/App.tsx` | 修改：应用外观、系统主题监听、临时主题选择控件（仅本任务相关改动提交） |
| `apps/desktop/index.html` | 修改：首帧防闪内联脚本 |
| `apps/desktop/tests/core/appearance.test.ts` | 新建：纯逻辑 11 项测试 |
| `apps/desktop/tests/renderer/appearance.test.ts` | 新建：持久化/store/DOM 9 项测试 |
| `.trellis/spec/frontend/*.md` | 修改：主题 token、appearance 契约、测试与验证要求 |
| `.trellis/tasks/12-31-theme-color-system/` | PRD/design/implement/verification 与截图 |

## 踩到的坑

- **坑位**：浅色主题块遗漏设计表中的 `--accent-soft` 浅色覆盖（应为 14% 混色，否则继承深色 22%）。
  **根因**：token 迁移按可见选择器逐段替换时，`--accent-soft` 仅用于折叠态圆弧按钮渐变，深色下不突兀，容易漏掉浅色覆盖。
  **通用解法**：token 表定义与 `:root[data-theme="light"]` 覆盖需逐项对账（check 阶段核对全部 token），并在浅色截图中覆盖折叠态元素。已由 trellis-check 补齐并重跑门禁。
- **坑位**：深色下主按钮/激活 Tab 文字由白字变为 `#0f172a`（默认蓝 `#3b82f6` 经 `pickAccentContrast` 计算对比度更高）。
  **根因**：强调色对比色由 WCAG 亮度决定，不再固定白色；默认蓝对深色文字约 4.85:1，对白色约 3.68:1。
  **通用解法**：验收强调色不要硬编码白色文字断言，应检查 `--accent-contrast` 与对比度；这是父设计明确的契约。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/frontend/component-guidelines.md`、`state-management.md`、`quality-guidelines.md`、`directory-structure.md`（CSS token 体系、appearance 状态/持久化契约、首帧脚本与 core 同步规则、主题变更验证清单），不另建知识文件

## 遗留 / 后续

- [ ] 临时主题切换 `<select>` 在父任务子任务 S2（`12-31-topbar-settings-drawer`）中替换为顶部栏主题菜单 + 设置抽屉主题页，并删除 `.theme-quick` 样式。
- [ ] Preflight verdict 徽标浅色对比度为估算值（≥4.5），demo 流程不触发 Preflight，真机预检路径可在 S2/S4 冒烟时补截图。
- [ ] 下拉菜单、设置抽屉、更新弹窗属 S2/S4。
- [ ] 工作树中 `App.tsx` 的「导出 .sql」→「导出」文案改动属于用户另一条指令，本任务提交未包含，保持未暂存。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 59 文件 / 995 项全绿（+20：core 11 + renderer 9）
npm run build       # 通过（dist-renderer/index.html 3.05 kB、CSS 44.61 kB、JS 608.82 kB，仅既有 >500 kB 提示）
```

无头 Chrome（Playwright + Vite dev）77 项断言全过：深/浅/跟随系统三模式切换立即生效、emulateMedia 模拟系统深浅色实时响应、刷新保持、损坏存储回退默认、深浅计算样式抽查（body/card/按钮/输入框/SQL 高亮/任务卡/弹窗）、6 预设 + 自定义短 hex + 非法回退 + 对比色、首帧写主题与强调色变量、控制台仅既有 favicon 404；截图 15 张见任务 `screenshots/`，详见 `verification.md`。

复核（trellis-check）：可提交；自查仅补齐 `--accent-soft` 浅色覆盖并重跑全部门禁通过。
