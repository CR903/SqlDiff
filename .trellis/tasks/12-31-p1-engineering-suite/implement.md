# 实施计划：P1 工程化与效率迭代

## 任务地图

| 批次 | 子任务 | 依赖 | 规划状态 |
|---|---|---|---|
| v0.3 | `p1-multi-engine` P1-1 | 无 | 已有 prd/design/implement，可 review 后 start |
| v0.3 | `p1-schema-snapshot` P1-2 | P1-1 引擎适配（可先 MySQL 后补 PG） | 已有 prd/design/implement |
| v0.3 | `p1-cli-ci` P1-3 | P1-2 快照格式 + P1-1 引擎 | 已有 prd/design/implement |
| v0.3 | `p1-export-formats` P1-4 | P1-1 方言（先兼容 MySQL） | 已有 prd/design/implement |
| v0.4 | `p1-data-compare` P1-5 | P1-1 | 已建 PRD；start 前补 design/implement |
| v0.4 | `p1-report-rollback` P1-6 | P1-4 rollback 共享 + 审查 manifest | 已建 PRD；start 前补 design/implement |
| v0.4 | `p1-preflight-rules` P1-7 | P1-1 | 已建 PRD；start 前补 design/implement |
| v0.4 | `p1-command-palette` P1-8 | P0 顶部栏/设置入口命名 | 已建 PRD；start 前补 design/implement |
| v0.4 | `p1-compare-history` P1-9 | P1-2 快照（关联） | 已建 PRD；start 前补 design/implement |
| v0.5 | `p1-scheduled-watch` P1-10 | P1-2/P1-3 | 已建 PRD；start 前补 design/implement |
| v0.5 | `p1-sync-webdav-s3` P1-11 | P0-3 Gist 同步引擎 | 已建 PRD；start 前补 design/implement |
| v0.5 | `p1-node-library` P1-12 | P0-2 节点库布局 | 已建 PRD；start 前补 design/implement |

- 每个子任务开始前：补齐自身 `design.md` / `implement.md`（若尚未有）、`implement.jsonl`/`check.jsonl` 清单，review 后 `task.py start <task-dir>`。
- 每个子任务完成后：门禁 + 独立干净树验证（必要时）+ spec 更新 + 开发日志 `docs/daily/YYYY-MM-DD_<slug>.md` + `docs/index.md` 行 + `task.py archive`。
- 子任务无严格阻塞时可按用户优先级调整顺序（如 P1-12 / P1-11 / P1-8 可提前到 v0.3 期间并行）。

## 批次交付门禁

### 每个子任务

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

- 如涉及主进程 / CLI 构建：同时验证 `npm run build` 与 CLI 构建命令（P1-3 定义）。
- 涉及真实数据库（P1-1）时：MySQL 全量回归必须通过；PostgreSQL/MariaDB 真实连接测试在可用 Docker/本地库环境执行并写入 `verification.md`，无环境时明确列出未实测范围并补 fake/契约单测。
- 涉及 UI 的交互（P1-8/P1-9/P1-10/P1-11/P1-12/P1-2）：无头浏览器或 Electron CDP smoke + 深/浅主题截图。
- 无秘密检查：快照/报告/历史/日志/CLI 输出/通知 payload 无凭据。

### 每批次集成复核（父任务）

1. 该批次全部子任务归档后，在 clean worktree 跑全量门禁。
2. 集成无头冒烟：新入口（快照、导出、命令面板、历史、巡检、同步 provider 等）在设置抽屉/顶部栏/节点库可达，主题与既有功能不回归。
3. 同步 `docs/roadmap.md`（标记已完成）、更新 `docs/index.md` 日志索引与 spec 文档索引（新增 `backend/*` 契约在 `backend/index.md` 登记）。
4. 写父任务批次日志 `docs/daily/YYYY-MM-DD_p1-engineering-suite.md`（或按批次拆分追加到同一任务日志，按根目录规范「一任务一日志」保持同一文件追加）；本任务全部批次完成后归档父任务。

## 首批（v0.3）执行建议

1. **P1-1 多引擎**：先落引擎注册表 + NodeMeta.engine/UI/校验/MariaDB（低风险、快速可见），再做方言/表模型抽象与 PostgreSQL adapter（元数据 + 结构 diff + 数据对比）；PostgreSQL 的 Preflight 明确不支持提示，规则矩阵留 P1-7。建议拆 2-3 个 commit，主任务内先跑通 MySQL 回归。
2. **P1-2 离线快照**：基于 P1-1 的 metadata 采集接口（至少 MySQL/MariaDB/PostgreSQL）落快照格式/存储/IPC/UI/对比源。
3. **P1-3 CLI/CI**：消费快照格式与 compare-service，CLI 构建不得依赖 Electron GUI；补 GitHub Actions 示例与文档。
4. **P1-4 导出生态**：纯函数 exporter + golden 测试 + UI 入口；逆向语句与 P1-6 共享模块。

## 风险与回滚

- P1-1 方言重构风险最高：保留现有 MySQL 函数与 golden 测试作为回归基线；新路径通过引擎开关切换；若 PG 需延期，可先交付 MariaDB + 引擎基础设施（需在子任务 `design.md` 与验收中明确拆分，且用户确认）。
- 新增依赖 `pg` 仅主进程/CLI；若安装或打包问题，可隔离 adapter 延迟 require 并在 `verification.md` 记录。
- 各子任务独立 commit + spec/daily，可按子任务 revert；共享模块（engine/snapshot/exporters）以新增文件为主。
- 所有批次均不修改既有节点密钥存储格式与导出 JSON 兼容性。
