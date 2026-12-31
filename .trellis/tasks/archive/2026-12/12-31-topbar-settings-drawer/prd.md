# 顶部栏与状态栏重构 + 设置滑出层

父任务：`12-31-theme-statusbar` · 前置：`12-31-theme-color-system`（token 与 appearance 状态已就绪）· 后续：S3/S4 向设置抽屉注入面板。

## Goal

参考需求方提供的顶部栏截图（左：常用操作组；右：系统入口组；中间留白），重构 SqlDiff 顶部栏：把散落在左侧节点库的分组、新增、导入、导出（含 DBeaver/DataGrip/连接串）收敛到顶部栏左侧，右侧提供检查更新、主题切换、GitHub、Preflight 历史、设置；设置以右侧滑出层呈现，包含主题、配色、配置同步、更新管理、关于我们 5 个分类。底部状态栏仅保留对比状态信息。

## Requirements

### 顶部栏
- 结构：`brand + 标题(可精简为 SqlDiff) + 左侧操作组` | `右侧系统组`；图标统一 `lucide-react`，按钮 icon+文字（窄窗口只留图标，保留 `aria-label`/`title`）。
- 左侧操作组：
  - **分组**：打开节点分组管理弹窗（原 `NodeLibrary` 分组按钮行为）。
  - **新增**：打开新增节点弹窗（原节点库新增行为）。
  - **导入 ▾**：菜单项 = 导入节点 JSON（触发原 file input → `handleImportFile`）、导入连接串（原 `LegacyImportModal` 入口）。
  - **导出 ▾**：菜单项 = 导出节点 JSON（原 `handleExport`）、导出到 DBeaver（原 `setExportTarget('dbeaver')`，无节点/加载中禁用）、导出到 DataGrip（同上）。
- 右侧系统组：
  - **检查更新**：触发更新检查（S4 接入真实逻辑；S2 先接回调/占位，点击给明确提示，不报错）；检查中显示旋转/禁用；有可用更新时显示提示点（由 S4 提供状态）。
  - **主题切换**：图标随解析主题（太阳/月亮/显示器），点击弹出菜单：深色 / 浅色 / 跟随系统，当前项选中标识；选择调用 appearance store。
  - **GitHub**：调用 `api.app.openExternal('https://github.com/CR903/SqlDiff')`。
  - **Preflight 历史**：保留原入口（打开 Preflight 历史弹窗）。
  - **设置**：打开设置滑出层（默认「主题」分类）。
- 原 `.topbar` 中「深色智能化」文案移除；`⌘/Ctrl+Enter 对比` 提示移动到对比按钮 title 或保留为更弱的提示（不挤压按钮）。
- 移除 `NodeLibrary` 中的 `.pane-head-actions`（分组/新增）与 `.lib-tools`（导出/DBeaver/DataGrip/导入/连串/隐藏 file input）及对应 props；节点库其余行为（Tab/搜索/收藏/测试/编辑/删除/折叠/分组/悬停 Popover/拖入 A/B 槽）不变。
- 顶部栏在最小窗口宽度下不换行、不水平溢出；下拉菜单支持外点/Esc 关闭，带 `role="menu"`/`menuitem` 与 `aria-expanded`。

### 设置滑出层（右侧 drawer）
- 从右侧滑入、全高、带遮罩与滑入动画；`role="dialog" aria-modal="true"`；Esc / 遮罩 / 关闭按钮关闭；打开时锁定主界面滚动/交互（遮罩层拦截点击即可）。
- 左侧分类导航 5 项：主题、配色、配置同步、更新管理、关于我们；右侧内容区独立滚动；支持从外部指定初始分类（`onOpenSettings(section?)`）。
- **主题页**：三选单选（深色/浅色/跟随系统）+ 当前生效说明（跟随系统时显示系统当前解析结果）+ 即时预览说明。
- **配色页**：6 个预设强调色（色块按钮，选中态/`aria-pressed`）、自定义取色 `<input type="color">` + hex 输入校验（非法提示且不改值）、恢复默认蓝；「节点分组颜色」入口（关闭抽屉并打开分组管理弹窗）。
- **配置同步页 / 更新管理页**：由 S3/S4 提供的面板组件注入（S2 时先渲染占位说明「将在后续接入」，接口按 `syncPanel`/`updatePanel` ReactNode props 预留）；S2 文件结构可先建立 `sync-settings-panel.tsx`/`update-settings-panel.tsx` 占位或直接在抽屉内留位，S3/S4 替换。
- **关于我们页**：logo/应用名/版本号（`api.app.version()`，加载失败显示 `-`）、简介、GitHub 仓库链接、问题反馈（Issues）链接、开源依赖许可说明（Electron/React/Zustand/lucide-react/mysql2/ssh2/sql-formatter）、版权行 `© 2026 SqlDiff`。
- 所有外链经主进程 `app.openExternal(url)`：仅允许 `https` 且 host `github.com` 且 pathname 以 `/CR903/SqlDiff` 开头；非法 URL 拒绝（返回 false 或抛错，不打开）。preload 暴露 `app.openExternal`。

### 底部状态栏
- 保留 `.statusbar` 现有内容与行为：对比状态文本、`skippedCount` 未检查对象按钮与明细、`visShow` 授权范围按钮与明细；不承载顶部按钮。

## 约束

- 复用现有 handlers/弹窗/业务校验，不重写导入导出/节点/分组逻辑。
- 不引入组件库/新依赖；图标 `lucide-react`；全部样式使用 S1 的 token，浅色/深色两主题均需正常。
- 渲染层不得 import 主进程运行时；新 IPC 必须同步更新 `preload.ts` 的 `SqlDiffApi` 与 `main.ts` handler。
- 更新 `frontend/component-guidelines.md`、`directory-structure.md`、`state-management.md`（App 本地 UI state 新增设置抽屉状态）、`backend/index.md`（openExternal 契约）。

## Acceptance Criteria

- [ ] 顶部栏左侧：分组/新增/导入▾（2 项）/导出▾（3 项）全部可用，行为与旧入口一致（含导出 DBeaver/DataGrip 禁用条件与无秘密提示、连接串导入弹窗、JSON 导入文件选择）。
- [ ] 节点库不再有重复的分组/新增/导入/导出/DBeaver/DataGrip/连串入口；节点库既有交互（Tab/搜索/收藏/测试/编辑/删除/折叠/拖放/悬停 Popover）回归通过。
- [ ] 顶部栏右侧：检查更新（占位或已接 S4）、主题三选菜单、GitHub 外链、Preflight 历史、设置全部可点；主题菜单选中态正确；图标随主题变化。
- [ ] 设置滑出层 5 个分类可切换；主题页三选可用并与顶部菜单同步；配色页预设/自定义/非法值/恢复默认/分组色入口可用；关于页版本与链接可用；Esc/遮罩/关闭可用。
- [ ] `app.openExternal` 白名单单测通过（合法 GitHub 链接放行、其他域名/协议/http 拒绝）；主进程 `shell.openExternal` 只被合法 URL 触发（注入测试）。
- [ ] 底部状态栏覆盖/授权明细与既有行为回归通过；顶部栏在最小窗口宽度不溢出。
- [ ] 深/浅两主题截图（顶部栏、两个下拉菜单、主题菜单、设置抽屉各页）；CDP/无头冒烟记录写入 `verification.md`。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通过；spec 更新；开发日志 + 索引完成。
