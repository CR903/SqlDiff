# 实施计划：检查更新与更新管理

前置：S2 已归档（顶部栏按钮/设置抽屉注入位）。可与 S3 并行，但同一工作树建议串行。

## 执行清单

1. **纯逻辑**：新增 `src-core/release.ts` + `tests/core/release.test.ts`（版本解析/比较/Release 解析/资产选择/下载 URL 白名单）。
2. **依赖与打包配置**：`apps/desktop` 安装 `electron-updater`（更新 `package.json`/lock）；`electron-builder.yml` 加 publish github 配置；与实际 electron-builder 版本核对字段。
3. **更新管理器**：新增 `src-main/update-manager.ts`（可注入 deps；状态机、模式判定、GitHub 检查、updater 路径与降级、下载、安装、偏好、定时器、事件）+ `tests/main/update-manager.test.ts` 按 design §7 用例矩阵。
4. **IPC 接线**：`preload.ts` 增加 `api.update` 类型+实现；`main.ts` 创建 UpdateManager（userDataDir/downloadsDir/win 推送），注册 `update.get-state/check/download/install/set-prefs/open-release`；窗口/应用退出时 `dispose()`；注意 `app.isPackaged`、`process.platform/arch`、`app.getVersion()`。
5. **渲染层**：`store.ts` 增加 update 状态与动作；`App.tsx` 订阅 `update.onState` 并启动刷新、更新提示弹窗状态与渲染；`update-settings-panel.tsx`（更新管理面板 + UpdateDialog）；`topbar.tsx` 检查更新按钮接入状态/红点/禁用；`settings-drawer.tsx` 用真实面板替换占位。
6. **发布工作流**：新增 `.github/workflows/release.yml`；核对 workflow YAML（可用 `python3 -c "import yaml; yaml.safe_load(open(...))"` 或 Node yaml 校验）；确认 electron-builder publish 配置与产物名（可运行 `npx electron-builder --dir`/`npm run pack:mac` 视时间与环境验证，至少核对默认 artifactName 与 dmg 命名）。
7. **验证**：
   - `npm run typecheck && npm run lint && npm test && npm run build`（新增依赖后重新 build 确认 main 编译包含 electron-updater）。
   - 无头浏览器 smoke（预览模式注入 `window.sqldiff.update` stub 或在 Electron 中 dev 模式）：顶部按钮点击（checking→not-available/available/error）、更新弹窗展示与关闭、更新管理页各项控件、忽略/取消忽略、两主题截图。真实 IPC 路径可在 Electron dev 模式做一次真实 GitHub API 检查（若网络可用），或在测试中注入 fake fetch 验证。
   - 未在本机实测项（Windows 安装/更新、签名 mac updater、真实 tag 发布）明确写入 `verification.md`。
8. **spec/文档**：新增 `backend/update-release.md`（IPC 契约、状态机、模式判定、发布流程、资产命名）；`backend/index.md`、`directory-structure.md` 登记；`frontend/component-guidelines.md`（UpdateDialog/UpdateSettingsPanel）、`state-management.md`（update 状态与订阅）；必要时更新 `quality-guidelines.md` 打包说明。
9. **收尾**：`docs/daily/YYYY-MM-DD_update-management.md` + 索引行；`task.py archive`。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 门槛与回滚

- updater 抛错必须降级且应用不崩溃；下载失败清理临时文件；自动检查关闭后不发起定时请求。
- 版本比较/资产选择单测不过不归档；发布工作流 YAML 语法错误不归档。
- 回滚：移除 workflow、publish 配置、electron-updater 依赖与 update 接线，恢复 S2 占位提示即可。
