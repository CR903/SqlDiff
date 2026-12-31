# 父任务集成复核记录

日期：2026-12-31
父任务：`.trellis/tasks/12-31-theme-statusbar/`（父 PRD 见同目录 `prd.md`）
环境：macOS，Node，clean detached worktree（HEAD 含 S1–S4 全部提交与 `fe39bcf` 测试时钟修复），node_modules 复用工作区安装。

## 子任务归档与提交

| 子任务 | 功能提交 | 日志提交 | 归档提交 |
|---|---|---|---|
| S1 `12-31-theme-color-system` | `dacbc6e` | `e5b9074` | `880b28d` |
| S2 `12-31-topbar-settings-drawer` | `6b96f76` | `ad4e713` | `a75e0c5` |
| S3 `12-31-config-sync-gist` | `bcdc66b` | `68ca761` | `5c9de3e` |
| S4 `12-31-update-management` | `238ba87` | `a1dbce3` | `eeff4c5` |
| 父任务规划（PRD/design/implement/路线图） | `d809ec5` | — | 本记录 |
| 集成阶段测试修复 | `fe39bcf`（store-sync 假时钟固定到 2031，脱离真实时间） | — | — |

各子任务归档目录：`.trellis/tasks/archive/2026-12/12-31-theme-color-system/`、`12-31-topbar-settings-drawer/`、`12-31-config-sync-gist/`、`12-31-update-management/`（均含 `verification.md` 与截图）。

## 集成阶段发现与修复

- **问题**：在 clean worktree 跑全量测试时 `tests/renderer/store-sync.test.ts` 偶发失败（`自动同步调度（防抖 / 最小间隔）`）。
  **根因**：前一用例失败后遗留模块级 `syncRetryAfter = 真实时间 + 30s`；后续防抖用例把假系统时间固定为 `2026-12-31T10:00:00Z`，当真实 UTC 时间接近该值时会命中退避分支而不触发自动同步。该问题与运行时刻相关，在工作树并行改动下曾被掩盖。
  **修复**：两处 `setSystemTime` 改为 `2031-01-01T00:00:00Z`，第二个最小间隔用例的 `lastSyncAt` 同步改为 `2030-12-31T23:59:55Z`（保持「距上次 5s」语义），提交 `fe39bcf`；复跑全量稳定通过。
  **沉淀**：已在该测试文件与集成记录说明；不改变生产逻辑，无需新增 spec 契约。

## 自动化门禁（clean worktree，提交后状态）

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 70 文件 / 1186 项全绿（clean 树不含工作区并行未提交的拖拽/任务卡测试；并行工作树下为 71 文件 / 1195 项）
npm run build       # 通过（tsc --noEmit + vite build + tsc -p tsconfig.main.json）
```

## 集成无头冒烟（clean worktree Vite dev + Playwright 系统 Chrome，1440×920）

断言结果（脚本输出摘要）：
- 顶部栏 9 个入口全部存在且可访问：分组、新增、导入、导出、检查更新、主题、GitHub、Preflight 历史、设置；节点库不存在 `.lib-tools` / `.pane-head-actions` 重复入口。
- 顶部栏主题菜单切「浅色」→ `html[data-theme=light]`；切「深色」→ `html[data-theme=dark]`。
- 设置抽屉导航 5 项存在：主题 / 配色 / 配置同步 / 更新管理 / 关于我们；各页均非 S2 占位文案：
  - 主题页含三选与「当前生效：浅色」；
  - 配色页含预设/自定义/恢复默认/节点分组颜色入口；
  - 配置同步页显示 GitHub Gist 说明与预览模式不可用提示（无 IPC 预期行为）；
  - 更新管理页显示更新说明与预览模式不可用提示（无 IPC 预期行为）；
  - 关于我们页含 GitHub 仓库/反馈/开源许可与版本 `v-`（预览无 IPC 预期回退）。
- Esc 关闭设置抽屉成功。
- 预览模式下点击「检查更新」→ toast「当前为预览模式（无主进程），无法检查更新」。
- 控制台错误：仅 Vite 既有 `/favicon.ico` 404 噪声（无其他 page error）。

截图（`screenshots/`）：
- `integration-light-main.png`（浅色主界面 + 顶部栏）
- `integration-dark-main.png`（深色主界面）
- `integration-light-settings-update.png`（设置-更新管理）
- `integration-light-settings-about.png`（设置-关于我们）

## 父 PRD 验收标准逐项对照

| 验收项 | 结果 | 依据 |
|---|---|---|
| 深/浅/跟随系统三模式可切换、立即生效、重启保持、跟随系统实时生效、首屏无闪烁 | ✅ | S1 `verification.md`（77 项 smoke 断言、首帧 `data-theme`、emulateMedia、刷新保持、损坏回退） |
| 浅色覆盖所有界面无深色残留，关键文本可读，截图冒烟通过 | ✅ | S1 深/浅截图 15 张 + 计算样式抽查；S2/S3/S4 各自新增界面均深浅截图；token 仅例外清单保留 |
| 6 预设 + 自定义强调色可切换、持久化、主色联动 | ✅ | S1 单测 + smoke；`--accent*` token |
| 顶部栏左侧/右侧入口全部可用；节点库重复入口移除；底部状态栏保留 | ✅ | S2 单测/smoke + 本集成 smoke；节点库回归 |
| 设置抽屉 5 分类完整；主题/配色/关于可用；同步/更新由子任务接入；Esc/遮罩/关闭；外链经主进程 | ✅ | S2 smoke + S3/S4 面板注入；本集成 smoke；`external-link` 10 项单测 |
| Gist 配置同步：连接/校验/断开、同步项、可选口令加密秘密、自动合并、手动双向/上传/下载、日志、错误 | ✅（真实网络未测） | S3 101 项新增单测 + 36 项 stub smoke + 4 处边界修复与回归；真实 PAT/Gist 需用户手测，见未覆盖项 |
| 检查更新与更新管理：手动/自动、版本比较、弹窗、降级下载 dmg/发布页、忽略版本/日志、发布 workflow | ✅（Windows/签名 mac/真实发布未测） | S4 80 项新增单测 + stub smoke + YAML 校验 + 本地双架构打包验证；未实机部分已列明 |
| `npm run typecheck/lint/test/build` 全过；新增纯逻辑 Vitest；交互冒烟与截图 | ✅ | 本记录 clean worktree 门禁 + 各子任务 `verification.md` |
| `docs/roadmap.md` 完成并入 `docs/index.md`；前后端 spec 同步（localStorage、IPC、组件、主题 token、同步/更新契约） | ✅ | `docs/roadmap.md`；`backend/config-sync.md`、`backend/update-release.md`；frontend/backend 各 spec 已更新 |
| 子任务日志 + 索引；父任务集成日志与归档 | ✅ | S1–S4 `docs/daily` 已入索引；父日志 `docs/daily/2026-12-31_theme-statusbar.md` |

## 未覆盖 / 需人工确认（不阻塞本次归档）

- 真实 GitHub PAT（Gists 读/写）连接真实私有 Gist 的联调：由用户在「设置 → 配置同步」自行填入测试；当前协议/编排由 fake fetch/客户端与管理器单测覆盖。
- 真实 Electron 窗口内 safeStorage 钥匙串、真实 preload IPC 点击、关于页真实版本号：预览模式显示不可用/`v-` 属预期，主进程路径由单测覆盖。
- Windows NSIS 实机安装/更新流程、已签名 macOS 的真实 electron-updater 路径：本机为 macOS 未签名，用注入 fake autoUpdater 的单测 + 本地未签名 dmg 打包验证命名；实机行为需在相应平台确认。
- 真实推送 `v*` tag 触发 `.github/workflows/release.yml` 发布：需用户确认版本与推送；当前仅验证 YAML 解析与本地 `latest-mac.yml`/dmg 产物名。
- 下载取消按钮未实现（PRD 标注可选）；更新 `fallbackReason` 仅当前进程状态。
- 工作树中并行的节点拖拽排序、任务卡操作区样式/测试与 `.qoder` 删除、`.gitignore`、`.mnemon/` 未包含在本父/子任务提交中，保持未提交状态。
