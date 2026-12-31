# 实施计划：顶部栏与设置滑出层

前置：`12-31-theme-color-system` 已归档。开始前 grep 现有测试对节点库 `.lib-tools`/`.pane-head-actions`/相关 props 的引用。

## 执行清单

1. **主进程 IPC**：新增 `src-main/external-link.ts`（`isAllowedExternalUrl`）+ `tests/main/external-link.test.ts`；`main.ts` 注册 `app.open-external` 并 import `shell`；`preload.ts` 增加 `app.openExternal`。
2. **顶部栏组件**：新增 `src-renderer/topbar.tsx`（`Topbar` + `MenuButton` + 隐藏 file input）。包含全部 props 与菜单逻辑；「检查更新」「设置」通过回调由 App 提供。
3. **设置抽屉**：新增 `src-renderer/settings-drawer.tsx`（`SettingsSection`、`SettingsDrawer`、`ThemePanel`、`ColorPanel`、`AboutPanel`、占位 slot）。
4. **App 接线**：替换 `<header className="topbar">`；新增 `settingsOpen/settingsSection` 本地 state 与 `openSettings`；渲染 `<SettingsDrawer>`；`handleCheckUpdate` 暂用占位（S4 替换）；`onOpenExternal` 调用 `window.sqldiff.app.openExternal` 并处理失败 toast。
5. **清理节点库**：`NodeLibrary` 删除 `.pane-head-actions`、`.lib-tools`、隐藏 file input 与 7 个回调 props；同步 `App.tsx` 调用、相关类型与测试（搜索 `onExportDbeaver`、`onImportLegacy`、`lib-tools` 等）。
6. **样式**：在 `styles.css` 新增/调整 `.topbar*`、`.menu*`、`.settings-*`、`.color-*`、`.about-*`，全部使用 S1 token；加窄宽度断点隐藏按钮文字；滑入动画 + reduced-motion。
7. **验证**：
   - `npm run typecheck && npm run lint && npm test && npm run build`。
   - 无头浏览器 smoke（脚本放临时目录，结果写 `verification.md`，截图存 `screenshots/`）按 design §4 清单逐项执行；覆盖两主题。
   - 检查顶部栏在窗口最小宽度（CSS 宽度 ≈ `createWindow` minWidth）不换行。
   - 若 S3/S4 尚未完成，设置抽屉的「配置同步」「更新管理」为占位并在 verification 中标记「待 S3/S4 接入」。
8. **spec 更新**：`frontend/component-guidelines.md`（Topbar/SettingsDrawer/Menu 组件契约）、`frontend/directory-structure.md`（新文件）、`frontend/state-management.md`（App 本地 state：settingsOpen/settingsSection）、`backend/index.md` + `backend/directory-structure.md`（`app.openExternal` 与 `external-link.ts` 白名单）。
9. **收尾**：写 `docs/daily/YYYY-MM-DD_topbar-settings-drawer.md` + `docs/index.md` 行；`task.py archive`。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 门槛与回滚

- 节点库重复入口必须移除（需求方明确要求单入口）；若某入口行为回归不通过不归档。
- 顶部栏溢出或设置抽屉在浅色下不可读不归档。
- 可按文件 revert 回旧 NodeLibrary 顶部入口（保持 S1 主题不受影响）。
