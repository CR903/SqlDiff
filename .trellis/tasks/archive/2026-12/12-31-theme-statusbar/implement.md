# 实施计划：主题、顶部栏/设置中心、配置同步、更新管理

## 执行顺序与依赖

```text
S1 theme-color-system
  └─→ S2 topbar-settings-drawer
        ├─→ S3 config-sync-gist
        └─→ S4 update-management
父任务：S1..S4 全部归档后做集成复核 + 父任务日志 + 归档
```

- 每个子任务独立执行 Trellis 流程：`task.py start`（当前活动任务需为空或让 `start` 切换）→ 实现 → 质量检查 → spec 更新 → 提交 → 写 `docs/daily/YYYY-MM-DD_<slug>.md` 并在 `docs/index.md` 追加行 → `task.py archive`。
- 子任务 `start` 前在会话中确认规划（本文件即规划产物）。
- 先做 S1：后续所有新 UI 组件直接使用 token，避免二次返工。
- S2 先搭好顶部栏、设置抽屉骨架与 `SettingsSection` 类型，S3/S4 只向抽屉注入面板；S2 中同步/更新面板先用占位（「即将接入」），不阻塞 S2 验收，但 S2 归档前若 S3/S4 已就绪则替换为真实面板。

## 全局质量门禁

每个子任务完成前在 `apps/desktop` 执行：

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

- 改动 Electron 主进程/preload/IPC 后必须跑 `npm run build`（含 main 编译）。
- 交互类改动补无头浏览器或 Electron CDP smoke，报告与截图写入对应任务目录（`verification.md` + `screenshots/`）。
- 每次归档前完成该子任务的开发日志与索引（见 AGENTS.md 门禁），有可沉淀知识同步 `docs/knowledge/`。
- 每个子任务检查并更新相关 spec：`frontend/state-management.md`、`frontend/directory-structure.md`、`frontend/component-guidelines.md`、`frontend/quality-guidelines.md`、`backend/index.md`、`backend/directory-structure.md`（新 IPC/模块说明；如新增同步/更新契约文档放 `backend/` 并在 `backend/index.md` 登记）。

## S1 theme-color-system

- 前置：无（首个执行）。
- 主要改动：
  - 新增 `src-core/appearance.ts` + `tests/core/appearance.test.ts`。
  - `src-renderer/styles.css`：token 定义（深/浅）、全量颜色替换、过渡类；`index.html` 首帧脚本。
  - `src-renderer/store.ts`：appearance 状态与动作、matchMedia 监听（或 App effect）；`api` 不需要新 IPC。
  - 更新 `frontend/state-management.md` localStorage key、`frontend/component-guidelines.md` 样式约定。
- 验证重点：
  - 单测：主题解析、强调色校验/回退、对比色、存储解析容错。
  - 深色基线截图对比（主界面、分组弹窗、任务卡）无回归；浅色两主题截图覆盖：主界面、节点库、对比区、任务卡、全屏弹窗、分组管理、节点弹窗、导出弹窗、连接串导入、Preflight 历史、设置占位/后续设置抽屉。
  - 跟随系统：用 CDP `Emulation.setEmulatedMedia` 切换 `prefers-color-scheme` 验证实时生效。
  - 刷新后保持；`localStorage['sqldiff.appearance.v1']` 内容正确；损坏值回退默认。
  - 强调色 6 预设 + 自定义 + 恢复默认，主按钮/选中态/焦点环/链接颜色变化（计算样式断言）。
- 完成标准：所有颜色 token 化且无浅色遗漏；门禁全绿；spec 更新；日志与截图归档。

## S2 topbar-settings-drawer

- 前置：S1 完成。
- 主要改动：
  - 新增 `src-renderer/topbar.tsx`、`src-renderer/settings-drawer.tsx`（+ 必要的小下拉/菜单 helper）。
  - `App.tsx`：顶部栏替换、节点库 props 收敛、`settingsOpen/settingsSection` 本地状态、设置抽屉渲染、`openExternal` 调用；移除 `.lib-tools` / `.pane-head-actions` 及节点库对应 props。
  - `src-main/main.ts` + `preload.ts`：`app.openExternal`（白名单）。
  - `styles.css`：顶部栏左右布局、菜单、抽屉、遮罩、关于页样式（全部 token）。
  - 更新 spec：`frontend/component-guidelines.md`（新组件）、`frontend/directory-structure.md`、`backend/index.md`（openExternal 契约）。
- 验证重点：
  - 顶部栏左侧 4 入口/5 下拉项全部可用（分组弹窗、新增弹窗、导入 JSON、导入连接串、导出 JSON、导出 DBeaver、导出 DataGrip）；节点库不再有重复入口。
  - 右侧：检查更新（S4 未接入时优雅提示/占位不可用？→ S2 先提供按钮和回调，S4 接入；S2 验收时点击给出占位 toast 或调用占位 IPC 可后续替换，但按钮可出现）、主题菜单三选、GitHub 外链、Preflight 历史打开、设置打开抽屉。
  - 抽屉 5 分类切换、主题/配色/关于页功能、Esc/遮罩/关闭、打开分组管理、外链白名单单测（非法 URL 被拒）。
  - 底部状态栏覆盖计数与授权范围提示仍可展开/收起（回归）。
  - 双主题截图：顶部栏菜单展开、设置抽屉各页、关于页。
- 完成标准：门禁全绿；回归既有相关测试（NodeLibrary 相关测试若因 props 变更需同步更新）；spec 更新；日志归档。

## S3 config-sync-gist

- 前置：S1（appearance 数据）、S2（设置抽屉注入位）。若 S4 并行未完成不阻塞。
- 主要改动：
  - `src-core/sync.ts` + `tests/core/sync.test.ts`（合并、校验、tombstone、计数）。
  - `src-main/secure-store.ts` + 测试（复用 vault 加密原语，safeStorage 与 AES 回退两路径）。
  - `src-main/sync-crypto.ts` + 测试（口令派生、加解密、错口令失败、随机盐/IV）。
  - `src-main/sync-github.ts` + 测试（注入 fetch：getUser/getGist/create/update、错误映射）。
  - `src-main/sync-manager.ts` + `main.ts`/`preload.ts` 接线（`sync.*` IPC、`sync.status` 推送、指纹/状态/日志文件、同步引擎）。
  - `src-renderer/sync-settings-panel.tsx`、`store.ts` 同步状态/动作/调度（自动同步防抖、启动同步、应用合并结果）、`settings-drawer.tsx` 注入面板；`App.tsx` 订阅 `sync.status`。
  - spec：`frontend/state-management.md`（同步状态）、`backend/index.md` 登记 `sync` 契约文档；新增 `backend/config-sync.md` 记录契约与安全边界。
- 验证重点：
  - 用 mock GitHub API（或本地 fake fetch）跑通：测试连接、自动建 Gist、绑定已有 Gist、双向合并（各集合）、`updatedAt` 冲突、删除 tombstone 不复活、禁用集合不删除远端、上传/下载显式覆盖、断开连接。
  - 秘密：默认不上传；开启且设口令 → 远端 `secrets` 为密文（不含明文密码/私钥）；另一设备同口令可解密恢复；错口令报错且不破坏本地；未设口令勾选秘密被阻止并提示。
  - 安全：`sync-config.json` 加密存储（不出现明文 token）；日志、IPC 返回值、错误信息不含 token/口令/秘密明文。
  - 自动同步：变更后防抖触发、单飞、失败退避、不无限循环（应用合并结果后不再触发无意义推送）。
  - UI：设置-配置同步页所有控件与状态；无网络/401/Gist 不存在错误提示可读；日志面板与清空。
  - 双主题截图。
- 完成标准：门禁全绿；契约/安全边界写入 spec；日志归档。

## S4 update-management

- 前置：S2（设置抽屉 + 顶部栏按钮位）。可与 S3 并行或之后。
- 主要改动：
  - `src-core/release.ts` + `tests/core/release.test.ts`。
  - `src-main/update-manager.ts`（检测/模式判定/定时器/偏好/下载/安装/事件）+ `tests/main/update-manager.test.ts`；`main.ts`/`preload.ts` 接线（`update.*`）。
  - `src-renderer/update-settings-panel.tsx`（更新管理面板 + 更新提示弹窗）、store/App 订阅 `update.state`、顶部栏检查更新按钮接入。
  - `package.json` 增加 `electron-updater`；`electron-builder.yml` publish 配置；新增 `.github/workflows/release.yml`；更新 `backend/quality-guidelines.md` 或新增 `backend/update-release.md` 发布/更新契约。
- 验证重点：
  - 单测：semver 比较、Release JSON 解析（非法/缺字段）、资产按平台/架构选择、忽略版本、手动 vs 自动检查差异、electron-updater 不可用降级、下载 host 白名单。
  - 手动检查：mock GitHub Release（新版/最新/失败）→ UI 状态、更新弹窗、打开发布页；忽略版本后自动检查静默、手动仍提示、可取消忽略。
  - macOS 未签名降级路径：模拟/实际下载 dmg 到下载目录并 `openPath`（无真实网络时用 mock 下载 URL + 本地文件验证流程）；开发模式禁用下载只给发布页。
  - Windows updater 路径：通过注入 fake autoUpdater/环境判定验证事件接线（当前 macOS 环境无法真实运行 Windows 安装包，写明未覆盖项）。
  - 发布 workflow 语法/配置检查（yaml 审阅 + `electron-builder.yml` 配置字段有效性）；`npm run pack` 产物资产名与 `pickReleaseAsset` 匹配（可行时实跑本机 mac 打包至少确认 dmg 名，或静态核对）。
  - 双主题截图（更新提示弹窗、更新管理页）。
- 完成标准：门禁全绿；未在本机实测的部分在 `verification.md` 明确记录；spec 更新；日志归档。

## 父任务集成复核（S1–S4 归档后）

1. 回顾 `prd.md` 全部验收项逐条打勾；补 `verification.md`（集成门禁 + 跨子任务 smoke：主题切换下配置同步/更新面板、顶部栏入口、设置抽屉 5 页、外链）。
2. 全量门禁：`npm run typecheck && npm run lint && npm test && npm run build`。
3. 更新 `frontend`/`backend` spec 索引与新增契约文档；确认 `docs/roadmap.md` 已入 `docs/index.md`。
4. 写父任务日志 `docs/daily/YYYY-MM-DD_theme-statusbar.md` + 索引行。
5. 提交（按仓库提交风格，一个逻辑变更一个 commit；建议 S1–S4 各自 commit + 父任务文档 commit），父任务 `task.py archive`。

## 已知风险与回滚点

- 样式 token 迁移面大：S1 独立 commit，若浅色遗漏可单独 revert 或追加修复 commit；深色零回归用截图对比把关。
- localStorage key 新增/同步写回：S3 应用合并结果后若出现循环触发，关闭自动同步或回滚 S3 commit（不影响 S1/S2）。
- electron-updater 平台差异：S4 检测/下载/安装分层注入，必要时只保留 GitHub Release 检测 + 打开发布页降级。
- 当前工作树有上一任务（`node-groups-colors-taskcard-fullscreen`）未提交改动：**开始 S1 前先由用户确认提交/归档上一任务或清理工作树**，避免混入本任务提交；`.qoder` 等既有删除改动不属于本任务，不纳入本任务提交（除非用户另行确认）。
