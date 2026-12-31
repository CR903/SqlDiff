# 设计：顶部栏与设置滑出层

父设计见 `.trellis/tasks/12-31-theme-statusbar/design.md` §3。

## 1. 组件与文件

- `src-renderer/topbar.tsx`（新）：
  - `Topbar(props)`，props 见父设计 §3.1（含 `nodes`/`nodesLoading` 供导出项禁用判断，`appearance`/`onSetThemeMode`，`settings`/`update` 回调）。
  - 内部小组件 `MenuButton`（受控/非受控下拉）：`open` state、trigger ref、菜单 `role="menu"`、`button role="menuitem"`、外点（document mousedown）与 Esc 关闭；项支持 `checked`（`role="menuitemradio" aria-checked`）与 `disabled`。
  - 隐藏 `<input type="file" accept="application/json,.json">` 放 Topbar 内（原 NodeLibrary 的 `fileRef` 上移）；选中后重置 `e.target.value=''` 并调用 `onImportFile(file)`。
  - 图标：分组 `FolderCog`、新增 `Plus`、导入 `Upload`、导出 `Download`、检查更新 `RefreshCw`（busy 时 `animate-spin` 类）、主题 `Sun`/`Moon`/`Monitor`、GitHub `Github`、Preflight 历史 `History`、设置 `Settings`（与现有 lucide 用法一致，箭头 `ChevronDown`）。
  - 顶部结构：`<header className="topbar">` 内 `.topbar-left`（brand + 标题 + `.topbar-group` 操作组）与 `.topbar-right`（`.topbar-group` 系统组）。窄宽度：CSS `@media (max-width: 1180px)` 隐藏按钮文字 `.topbar-btn-label`（保留图标与 aria-label/title）；具体断点以最小窗口宽度实测调整。
- `src-renderer/settings-drawer.tsx`（新）：
  - `export type SettingsSection = 'theme' | 'color' | 'sync' | 'update' | 'about'`。
  - `SettingsDrawer(props)`（父设计 §3.2）；内部面板组件：`ThemePanel`、`ColorPanel`、`AboutPanel`（以及占位 `SyncPanelSlot`/`UpdatePanelSlot` 接收 `syncPanel`/`updatePanel` props，缺省渲染占位文本）。
  - 打开时 `useEffect` 注册 `keydown` Esc → `onClose()`，卸载清理；`section` 受控，点击导航调用 `onSectionChange`。
  - 版本号：`useEffect` 调 `window.sqldiff.app.version()` → state；失败 `-`。
  - hex 输入本地草稿：合法才调用 `onSetAccent`；非法显示 `.form-err` 风格提示。
- `src-renderer/App.tsx`：
  - 新增本地 state `settingsOpen`、`settingsSection`；`openSettings(section: SettingsSection = 'theme')`。
  - 顶部栏替换原 `<header className="topbar">`；传入原 handlers（`handleExport`、`setExportTarget`、`handleImportFile`、`setLegacyImportOpen`、`setGroupModalOpen`、`setNodeModal({editingId:null})`、`setPreflightHistoryOpen`、`setAppearance` 相关 store 动作）。
  - 渲染 `<SettingsDrawer ... onOpenNodeGroups={() => { setSettingsOpen(false); setGroupModalOpen(true); }} syncPanel={<SyncSettingsPanel .../>} updatePanel={<UpdateSettingsPanel .../>} />`（S2 阶段可传占位；S3/S4 落地后接入真实面板；若组件未就绪保留占位并在 verification 记录）。
  - 顶部「检查更新」回调：`handleCheckUpdate` 先经占位/后续 store action（S4 提供 `checkUpdate({manual:true})` 并打开更新弹窗；S2 未接入前 toast「更新检查将在后续版本接入」）。S2 的 PRD 允许占位，S4 完成时替换。
  - 更新/同步状态可先不订阅；S4/S3 添加。
- `NodeLibrary`：删除 `onOpenGroups`/`onNewNode`/`onExport`/`onExportDbeaver`/`onExportDatagrip`/`onImportFile`/`onImportLegacy` props 与 `.pane-head-actions`/`.lib-tools`/隐藏 input；`pane-head` 只保留标题。确认 App 中调用处同步删除。

## 2. 主进程 IPC：`app.openExternal`

- `src-main/main.ts` 新增纯校验函数（可放 `src-main/external-link.ts` 便于单测）：`isAllowedExternalUrl(raw: unknown): boolean`：`new URL` 解析；`protocol === 'https:'`；`hostname === 'github.com'`；`pathname === '/CR903/SqlDiff'` 或以 `/CR903/SqlDiff/` 开头。允许 releases、issues 等子路径。
- handler `ipcMain.handle('app.open-external', (_e, url) => { if (!isAllowedExternalUrl(url)) return false; void shell.openExternal(url as string); return true; })`；`shell` 从 electron import。
- `preload.ts`：`SqlDiffApi.app.openExternal(url: string): Promise<boolean>`；类型声明同步。
- 测试：`tests/main/external-link.test.ts` 纯校验矩阵（合法 https、http、其他 host、相似前缀 `github.com/evil`、带端口/用户名）；handler 侧由注入或直接不测（shell 调用仅一行）。
- 关于页/更新弹窗后续都复用该 IPC；若未来需其他外链域名，扩展白名单而非放宽规则。

## 3. 样式（styles.css，全部 token）

- `.topbar` 改为 `display:flex; align-items:center; gap; padding`，去除原 `.topbar-right` 专用样式；新增：
  - `.topbar-left`、`.topbar-right`（`margin-left:auto`）、`.topbar-group`（flex、gap、分隔线 `+ .topbar-group` 或 `padding-left` + `border-left`）。
  - `.topbar-btn`：透明背景、icon+label、hover `--bg-hover`、focus-visible `--accent` 环、active 态；`.topbar-btn-badge` 小红点（`--danger`）。
  - `.menu`（绝对定位 Popover 列表，`--bg-popover`、`--border-control`、`--shadow-md`、圆角、最小宽、项 hover/selected/disabled），`.menu-item`、`.menu-sep`。
  - `.settings-mask`、`.settings-drawer`、`.settings-head`、`.settings-body`、`.settings-nav`、`.settings-nav-btn`（激活态 `--accent-soft` + `--accent-strong`）、`.settings-panel`、`.settings-section`、`.settings-field`、`.color-swatches`、`.color-swatch`（选中环 `--accent`）、`.about-*`。
  - 滑入动画 keyframes（`transform: translateX(100%) → 0`，0.28s）+ 遮罩淡入；`prefers-reduced-motion` 关闭。
- 标题区域精简：保留 `.brand` 与 `.title`（`SqlDiff 桌面版`），移除 `.subtitle` 或保留为更短文案（不占按钮空间）；`.topbar` 右侧不再放 kbd 提示（移入对比按钮 title）。

## 4. 测试与验证

- 单测：`tests/main/external-link.test.ts`；如有纯 helper（如设置分类常量、主题菜单项、导出项 disabled 逻辑）可放 renderer/core 测试。
- 无头浏览器 smoke（`npm run dev` + Playwright/系统 Chrome；无 IPC 环境下顶部按钮走 demo handlers）：
  1. 顶部栏左侧 4 个入口、右侧 5 个入口存在且可访问名称正确；
  2. 导入菜单/导出菜单/主题菜单打开、项数、点击导出 DBeaver 打开 `ExportModal`、导入连接串打开 `LegacyImportModal`；
  3. 节点库不存在 `.pane-head-actions`/`.lib-tools` 重复按钮；节点库原有功能（测试/编辑/折叠/搜索）仍可点；
  4. 设置抽屉打开、5 个分类切换、主题三选与顶部菜单同步、配色页选择/自定义/非法 hex、关于页版本与链接；
  5. 底部状态栏既有行为回归（demo 下 `skippedCount`/授权提示若有数据可验证，或人工核对代码未改）；
  6. 两主题截图（顶部栏/菜单/抽屉各页/关于页）。
- Electron/CDP 最好补一次 `openExternal` 点击验证（或至少确认 IPC 调用参数）；GitHub 外链不需真实打开浏览器（可拦截/通过主进程日志或 mock）。

## 5. 风险与回滚

- 移除 NodeLibrary props 需同步清理现有测试/E2E 选择器（先 `grep` 依赖 `.lib-tools`、`.pane-head-actions` 的测试）。
- 顶部栏宽度：最小窗口（查看 `createWindow` 的 `minWidth`）实测；不换行作为硬约束。
- 回滚：S2 改动集中在新组件 + App 组合 + main 一个 handler；可整体 revert 回旧顶部栏/节点库入口，不影响 S1。
