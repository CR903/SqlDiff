# 2026-12-31 theme-statusbar

- **Trellis 任务**：`.trellis/tasks/12-31-theme-statusbar/`（父任务，含 4 个子任务）
- **日期**：2026-12-31
- **类型**：feature（迭代：主题/顶部栏/设置/配置同步/更新管理 + 后续路线图）

## 做了什么

- **规划**：基于 grilling 与竞品调研创建父任务 `12-31-theme-statusbar` 及 4 个子任务（theme-color-system / topbar-settings-drawer / config-sync-gist / update-management），落盘总 PRD、技术设计（CSS token 表、IPC 契约、同步/更新架构）、实施计划与 `docs/roadmap.md`（P0–P3 功能开发清单，含竞品调研摘要）。
- **S1 主题与配色**：`src-core/appearance.ts` + `src-renderer/appearance.ts`；`styles.css` 全量颜色 token 化（深色基线原值 + 浅灰白浅色覆盖 + `--accent*` 强调色 + 语义/徽标/SQL 高亮/verdict/滚动条）；`sqldiff.appearance.v1` 持久化、首帧内联防闪、`prefers-color-scheme` 监听；6 预设 + 自定义强调色与 WCAG 对比色。
- **S2 顶部栏与设置抽屉**：`topbar.tsx`（左 分组/新增/导入▾/导出▾；右 检查更新/主题菜单/GitHub/Preflight 历史/设置）、`MenuButton`、`settings-drawer.tsx`（右侧滑出层 5 分类，主题/配色/关于可用）、移除节点库重复入口；`src-main/external-link.ts` 白名单（仅 `https://github.com/CR903/SqlDiff*`，拒绝空白/控制字符/异常端口/userinfo）+ `app.openExternal`。
- **S3 配置同步（GitHub Gist）**：`src-core/sync.ts`（sqldiff-sync v1 schema/严格校验/按 updatedAt 合并/tombstone/未启用集合保留）、`secure-store.ts`（safeStorage/AES 加密配置）、`sync-crypto.ts`（PBKDF2 310k + AES-256-GCM 秘密加密）、`sync-github.ts`、`sync-manager.ts`（指纹/首次建 Gist/push-pull-bidirectional/秘密/900KB 限制/日志/状态）；`api.sync` IPC 与 `sync.status` 推送；store 自动同步调度（2s 防抖/10s 最小间隔/30s 退避/单飞+pending/快照应用不循环）与 `SyncSettingsPanel`。
- **S4 检查更新与更新管理**：`src-core/release.ts`（版本/Release/资产/下载白名单）、`update-manager.ts`（dev/updater/download 模式判定、GitHub Release 检测、electron-updater 降级、流式下载、安装、定时检查、`update-settings.json` 偏好、事件推送）；`api.update` IPC；`UpdateSettingsPanel` + `UpdateDialog`；`electron-updater` 依赖、`electron-builder.yml` GitHub publish + 版本/架构 `artifactName`、`.github/workflows/release.yml`（`v*` tag 构建发布）。
- **集成复核**：clean worktree 全量门禁通过，补集成无头冒烟（9 个顶部入口、5 个设置页非占位、主题切换、Esc 关闭、预览模式提示）与 4 张截图；修复集成阶段发现的 store-sync 测试假时钟依赖真实时间问题（`fe39bcf`）；逐条核对父 PRD 验收项并写 `verification.md`。
- **spec/知识**：新增 `backend/config-sync.md`、`backend/update-release.md`；更新 frontend/backend 的 index、directory-structure、component-guidelines、state-management、quality-guidelines；更新 `docs/roadmap.md` 与 `docs/index.md`。

## 为什么这么做

原样式 80+ 处硬编码深色且无变量，先用 token 体系才能让浅色与用户强调色不变成补丁式覆盖；常用操作散落在节点库且没有设置中心，顶部栏 + 右侧滑出层把入口与承载面一次理顺；同步跨主进程（nodes/secrets/preflight-history）与渲染层 localStorage，采用主进程持密钥/指纹 + 渲染层快照往返的边界，并用条目级 updatedAt/tombstone 支撑多设备合并；未签名 macOS 无法使用 electron-updater，按平台分流到 GitHub Release 检测 + 下载 dmg 打开，同时保留 Windows/已签名 mac 的 electron-updater 路径。

## 改了哪些文件

| 范围 | 主要文件 |
|---|---|
| 主题（S1） | `apps/desktop/src-core/appearance.ts`、`src-renderer/appearance.ts`、`styles.css`、`store.ts`、`App.tsx`、`index.html`、`tests/core/appearance.test.ts`、`tests/renderer/appearance.test.ts` |
| 顶部栏/设置（S2） | `src-renderer/topbar.tsx`、`settings-drawer.tsx`、`src-main/external-link.ts`、`main.ts`、`preload.ts`、`tests/main/external-link.test.ts`、`App.tsx`、`styles.css` |
| 配置同步（S3） | `src-core/sync.ts`、`src-main/secure-store.ts`、`sync-crypto.ts`、`sync-github.ts`、`sync-manager.ts`、`store-json.ts`、`main.ts`、`preload.ts`、`src-renderer/sync-settings-panel.tsx`、`store.ts`、`tests/{core,main,renderer}/sync*` |
| 更新（S4） | `src-core/release.ts`、`src-main/update-manager.ts`、`main.ts`、`preload.ts`、`src-renderer/update-text.ts`、`update-settings-panel.tsx`、`store.ts`、`App.tsx`、`package.json/lock`、`electron-builder.yml`、`.github/workflows/release.yml`、`tests/{core,main,renderer}/…` |
| 文档/spec | `docs/roadmap.md`、`docs/daily/2026-12-31_{theme-color-system,topbar-settings-drawer,config-sync-gist,update-management,theme-statusbar}.md`、`docs/index.md`、`.trellis/spec/backend/{config-sync,update-release}.md` 及前后端相关 spec |
| 任务 | `.trellis/tasks/archive/2026-12/{12-31-theme-color-system,12-31-topbar-settings-drawer,12-31-config-sync-gist,12-31-update-management}/`、`.trellis/tasks/12-31-theme-statusbar/`（父 PRD/design/implement/verification/screenshots） |

## 踩到的坑

- **坑位**：深色基线 token 化后，默认蓝强调色下主按钮/激活 Tab 文字由白色变成 `#0f172a`（`pickAccentContrast` 按 WCAG 选对比更高者），与旧深色观感不同。
  **根因**：强调色对比色改为动态计算，默认蓝对深色文字约 4.85:1、对白色约 3.68:1。
  **通用解法**：接受为设计契约（验收不硬编码白色文字），在 `frontend/quality-guidelines.md` 与 S1 日志中说明；需要深色文字时选择更暗的预设强调色。
- **坑位**：同步实现曾出现未启用集合的 tombstone 被清理并 PATCH 远端、pull 缺云端文件写出空文档、旧节点 reconcile 复活远端已删分组、Preflight 历史读取失败被视为清空；更新实现曾出现下载失败后重试被 `phase==='error'` 短路、下载中检查打断进度、流式写盘未循环。
  **根因**：边界状态未纳入单飞/校验；读失败与空列表语义混用；Node `write` 可能部分写入。
  **通用解法**：状态机对下载/检查统一单飞并允许失败重试；同步项 flags 贯穿 prune/merge/PATCH；`nodesChanged` 时不拿旧节点 reconcile；可选输入用 `undefined` 区分读取失败；写入循环直到完成。均写入 `backend/config-sync.md` / `backend/update-release.md` 并补回归测试。
- **坑位**：集成阶段 clean worktree 跑测试时 `store-sync.test.ts` 防抖用例偶发失败（前一用例遗留 `syncRetryAfter=真实时间+30s`，后续用例假时间为 `2026-12-31T10:00:00Z`，真实 UTC 接近 10:00 时误命中退避）。
  **根因**：模块级时间状态跨测试残留 + 假时间与真实时间过近。
  **通用解法**：测试假时间使用远离当前的固定年份（2031）并与 `lastSyncAt` 配套；复跑确认稳定（提交 `fe39bcf`）。集成阶段务必在 clean worktree 复跑全量测试，避免并行工作树掩盖时间敏感问题。
- **坑位**：`electron-builder` 默认 mac dmg 名不含架构，资产选择存在歧义；已通过显式 `artifactName`（含 `${version}-${arch}`）与本地双架构打包验证解决。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/backend/config-sync.md`、`.trellis/spec/backend/update-release.md`、`.trellis/spec/backend/{index,directory-structure,quality-guidelines}.md`、`.trellis/spec/frontend/{component-guidelines,state-management,quality-guidelines,directory-structure,hook-guidelines}.md`（主题 token、组件/抽屉契约、同步与更新跨层契约、安全边界、验证要求）；不另建知识文件

## 遗留 / 后续

- [ ] 真实 GitHub PAT（Gists 读/写）联调 Gist 同步：用户可在设置-配置同步自行填写验证；当前由 fake fetch/客户端与管理器单测覆盖。
- [ ] 真实 `v*` tag 触发 `.github/workflows/release.yml` 发布、Windows NSIS 实机安装/更新、已签名 macOS 的真实 electron-updater 路径未实机执行（本机为未签名 macOS，已做本地双架构打包与命名核对）。
- [ ] 下载取消按钮（PRD 可选）、`fallbackReason` 落盘日志未实现。
- [ ] 后续功能清单见 `docs/roadmap.md`（P1 近期：多引擎第一步/离线快照/CLI+CI/迁移格式导出/数据对比增强/报告回滚/Preflight 规则/命令面板/审计/定时巡检/WebDAV+S3/节点库效率；P2/P3 略）。
- [ ] 工作树中并行的节点拖拽排序、任务卡操作区样式/测试改动及 `.qoder` 删除、`.gitignore`、`.mnemon/` 未纳入本任务提交，保持未提交。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # clean worktree 70 文件 / 1186 项全绿（并行工作树 71 文件 / 1195 项）
npm run build       # 通过
```

- 集成无头冒烟（clean worktree Vite dev + Playwright 系统 Chrome）：顶部栏 9 个入口存在；节点库无重复入口；主题菜单浅/深切换 `data-theme` 正确；设置抽屉 5 个分类（主题/配色/配置同步/更新管理/关于我们）均渲染真实面板（无 S2 占位文案）；Esc 关闭抽屉；预览模式点击检查更新给出预期 toast；仅既有 favicon 404 噪声；4 张集成截图见 `.trellis/tasks/12-31-theme-statusbar/screenshots/`。
- 各子任务单独验证：S1 77 项断言 + 15 张截图；S2 87 项断言 + 12 张截图；S3 101 项新增单测 + 36 项 stub smoke + 3 张截图 + 安全审计；S4 80 项新增单测 + stub smoke + 5 张截图 + YAML 校验 + 本地 `electron-builder --mac --arm64 --x64` 产出 `SqlDiff-0.1.1-arm64.dmg`/`SqlDiff-0.1.1-x64.dmg`/`latest-mac.yml`。
- 详细逐条对照见 `.trellis/tasks/12-31-theme-statusbar/verification.md` 与各子任务归档内 `verification.md`。
