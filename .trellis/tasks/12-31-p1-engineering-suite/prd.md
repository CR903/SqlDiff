# P1 工程化与效率迭代（父任务）

## Goal

按 `docs/roadmap.md` 的 P1 清单推进 SqlDiff 的工程化与协作效率能力，形成可发布的三批迭代（v0.3 / v0.4 / v0.5），并在本任务树中为每项建立可独立规划、实现、验收、归档的 Trellis 子任务。

## 背景

- v0.2.x 已交付：深/浅主题、顶部栏与设置中心、GitHub Gist 配置同步、检查更新与更新管理、节点拖拽排序等。
- 当前仍是 MySQL 单引擎、只读对比桌面工具；工程化（多引擎、快照、CLI/CI、迁移格式）与协作效率（命令面板、历史审计、巡检通知、WebDAV/S3、节点库效率）为下一阶段主线。
- 所有细节范围、价值与依赖以 `docs/roadmap.md` P1-1 ~ P1-12 为准；本任务拆为 12 个子任务，按三批交付：
  - **v0.3（第一批，优先）**：P1-1 多引擎、P1-2 离线快照、P1-3 CLI/CI、P1-4 迁移/建模导出。四者依赖链清晰，先做可解锁工程化能力。
  - **v0.4（第二批）**：P1-5 数据对比增强、P1-6 报告与回滚、P1-7 Preflight 规则、P1-8 命令面板与快捷键、P1-9 对比历史审计。
  - **v0.5（第三批）**：P1-10 定时巡检通知、P1-11 WebDAV/S3 同步、P1-12 节点库效率。

## 范围与子任务

| 批次 | 子任务 slug | 主题 |
|---|---|---|
| v0.3 | `12-31-p1-multi-engine` | PostgreSQL / MariaDB 引擎适配 |
| v0.3 | `12-31-p1-schema-snapshot` | 离线 Schema 快照与快照对比 |
| v0.3 | `12-31-p1-cli-ci` | CLI 与 GitHub Actions drift 门禁 |
| v0.3 | `12-31-p1-export-formats` | 迁移与建模格式导出 |
| v0.4 | `12-31-p1-data-compare` | 数据对比增强（自动键、导出、忽略规则、同步 DML） |
| v0.4 | `12-31-p1-report-rollback` | HTML/PDF 审查报告 + 回滚 SQL |
| v0.4 | `12-31-p1-preflight-rules` | Preflight 自定义规则/版本矩阵/评分 |
| v0.4 | `12-31-p1-command-palette` | 命令面板与快捷键体系 |
| v0.4 | `12-31-p1-compare-history` | 结果级对比历史与审计导出 |
| v0.5 | `12-31-p1-scheduled-watch` | 定时巡检与 Webhook/IM 通知 |
| v0.5 | `12-31-p1-sync-webdav-s3` | 配置同步 WebDAV / S3 扩展 |
| v0.5 | `12-31-p1-node-library` | 节点库效率增强（批量/筛选/统计） |

## 跨子任务要求

- **MySQL 零回归**：既有对比引擎、场景任务板、Preflight、导出（JSON / DBeaver / DataGrip / SQL / 报告）、节点密钥存储行为不被破坏；所有子任务必须跑通全量 `typecheck / lint / test / build`。
- **只读不执行**：产品仍只读采集与生成 SQL/脚本；任何「同步 DML / 迁移脚本 / 回滚脚本 / CLI」均只导出、不执行（CI 也只生成报告与退出码）。
- **秘密边界**：快照、审查报告、CLI 报告、同步/巡检配置、日志与任务产物中不得出现密码/私钥/明文连接串；凭据仅走主进程 vault/环境变量；敏感配置加密存储。
- **跨层契约**：新增/修改 IPC 必须同步更新 `src-core` 契约（或独立模块类型）、`preload.ts`、`main.ts` 与 renderer 调用方；共享纯逻辑放 `src-core`，渲染层保持浏览器安全（无 `node:*`/`electron`/`mysql2`/`pg`/`ssh2` 运行时导入）。
- **样式与 UI**：复用现有 CSS token、组件/弹窗/抽屉模式与 lucide 图标；深浅主题均正常；不引入第二套样式体系或组件库。
- **依赖管控**：新增运行时依赖须说明必要性、仅主进程/CLI 使用、更新 `package-lock.json`；避免把重型 GUI/编辑器依赖带入渲染层。
- **测试与文档**：每个子任务必须有纯逻辑 Vitest（golden 优先）、必要的 smoke/交互验证、`verification.md`、`docs/daily` 日志与索引；归档前更新相关 `backend`/`frontend` spec；涉及跨层契约的新增 spec 文档并在 `backend/index.md` 注册。
- **兼容性**：旧版 `nodes.json`、导出 JSON、快照格式（新格式独立版本号）、Gist 同步文档与既有 localStorage key 保持向后兼容或安全降级。

## 验收标准（父任务）

- [ ] 12 个子任务各有 PRD；v0.3 批次子任务在启动前已有完整 `design.md` / `implement.md`；其余批次在各自启动前补齐。
- [ ] 每个子任务独立满足自身验收标准并归档（`task.py archive`），过程含 `trellis-check` 复核、spec 更新、开发日志与索引。
- [ ] v0.3 四任务完成后可形成 v0.3 发布：多引擎（至少 MySQL/MariaDB/PostgreSQL）基础对比、离线快照、CLI/CI 示例、迁移格式导出可用。
- [ ] clean worktree 全量门禁通过；既有功能与测试零回归。
- [ ] `docs/roadmap.md` 对应项状态/版本说明在每批完成后同步；`docs/plan.md` 既有商业规划不被改动。
- [ ] 所有子任务产物无秘密；生成的 SQL/脚本不执行。

## 非目标

- 不实现 P2/P3 项（更多引擎 SQL Server/Oracle/SQLite/ClickHouse/MongoDB、交互式 ER 图、表数据浏览器、测试数据生成、多语言、商业/支付、大模型分析、跨类型对比、Agent 模式等）。
- 不采购签名证书/支付账号等外部流程；不改变现有商业条款。
- 不在本轮重写对比核心为全新架构（P1-1 仅做必要的引擎/方言抽象并保证回归）。
