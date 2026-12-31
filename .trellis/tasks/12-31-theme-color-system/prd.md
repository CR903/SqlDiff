# 主题与配色系统（深/浅/跟随系统 + 强调色）

父任务：`12-31-theme-statusbar` · 前置：无（首个执行）· 后续影响：S2/S3/S4 全部使用本任务建立的 token。

## Goal

把当前硬编码的单一深色主题改造成 CSS 变量驱动的双主题体系：深色 / 浅色 / 跟随系统三模式 + 界面强调色（6 预设 + 自定义），浅色采用浅灰白风格；偏好持久化并可由配置同步读写；全界面无残留深色。

## Requirements

### 主题模式
- 三种模式：`dark`（深色）、`light`（浅色）、`system`（跟随系统）；默认 `system`。
- 切换立即全局生效（无需刷新）；写入 `sqldiff.appearance.v1`（`{version:1, themeMode, accent}`），重启保持；损坏/非法值安全回退默认。
- `system` 模式下监听 `prefers-color-scheme` 变化并实时切换；设置页可显示当前解析结果（深/浅）。
- 首帧无主题闪烁（首次绘制前 `data-theme` 已设置）。

### 浅色主题视觉
- 浅灰底（`#f3f5f8`）+ 白卡片 + 深色文字（`#1e293b`/`#0f172a`），语义层级与深色一致（层级/边框/悬停/选中/遮罩/阴影/滚动条）。
- 覆盖范围：主界面（顶部栏/节点库/对比区/任务板/底部状态栏）、所有弹窗（节点、分组管理、场景管理、导出、连接串导入、审查预览、风险说明、Preflight 历史、任务卡全屏）、Popover、toast、菜单、设置抽屉（后续）、SQL 高亮、徽标（新增/删除/修改/对象）、风险等级、Preflight verdict、状态行等。
- 深色主题视觉不得回归（值与现有一致）。
- 关键文本/背景对比度可读（正文/次要文字/按钮/选中态/徽标 ≥ 4.5 或按大号文字标准；verdict 徽标可读）。

### 界面强调色（配色）
- 6 个预设：蓝 `#3b82f6`、紫 `#8b5cf6`、绿 `#10b981`、橙 `#f97316`、青 `#06b6d4`、粉 `#ec4899`；支持自定义 `#rrggbb` 取色（非法回退/提示）；默认蓝。
- 影响主按钮、选中态/焦点环、链接、Tab 激活、进度条/主色渐变等所有原主色使用点；强调色上的文字自动取 `#fff` 或 `#0f172a` 保证对比。
- 品牌 logo 渐变与动态分组色不随强调色变化。
- 深/浅主题下强调色均可用。

### 状态与应用
- 偏好放 Zustand `appearance` 状态（`setThemeMode`/`setAccent`/`setAppearance`），组件只调用动作；DOM 应用逻辑集中（`data-theme`、`--accent-base`、`--accent-contrast`、`color-scheme`）。
- 暴露 `applyAppearanceToDom` 类纯/渲染 helper 供 S3 同步应用外部结果；应用后不产生多余副作用。
- 不使用新依赖、不引入组件库/第二套样式体系。

## 约束

- 只改 token 化与主题逻辑，不改布局数值、动画、既有功能行为；不破坏分组颜色 `--group-color`、SVG 描边、面板折叠动画、弹窗尺寸。
- 渲染层保持浏览器安全（无 `node:*`/`electron` 运行时依赖）；核心逻辑放大 `src-core/appearance.ts` 并补 `tests/core/appearance.test.ts`。
- 更新 frontend spec：`state-management.md`（新 localStorage key + appearance 状态）、`component-guidelines.md`（CSS 变量主题约定）。

## Acceptance Criteria

- [ ] `src-core/appearance.ts`：`ThemeMode`/`Appearance`/`ACCENT_PRESETS`/`normalizeThemeMode`/`normalizeAccentColor`/`parseAppearance`/`serializeAppearance`/`resolveTheme`/`pickAccentContrast`，Vitest 覆盖非法值、大小写 hex、对比色、存储容错。
- [ ] `styles.css` 颜色全部走 token；`:root` 深色 = 原值；`:root[data-theme="light"]` 浅色；无残留硬编码 #hex/rgb 在主界面选择器中（动态色/品牌渐变除外，列表在验证记录中列明）。
- [ ] `<html data-theme>`、`--accent-base`、`color-scheme` 正确随模式/强调色/系统变化；首帧内联脚本防闪烁；刷新保持；损坏 localStorage 回退。
- [ ] 深色基线截图无可见回归；浅色两主题（默认蓝 + 另一强调色）截图覆盖关键页面清单；计算样式抽查无深色残留。
- [ ] CDP/无头冒烟：模式切换、强调色切换、`Emulation.setEmulatedMedia` 模拟系统深浅（system 模式实时响应）、刷新持久化、非法 hex 回退。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通过；前端 spec 更新；开发日志 + 索引完成。
