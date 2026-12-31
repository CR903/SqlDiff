# 总体技术设计：P1 工程化与效率迭代

> 各子任务在自身 `design.md` 中细化；本文件定义跨任务架构方向、共享边界、模块落点与依赖顺序。所有路径相对 `apps/desktop/`，新 CLI 包另述。

## 1. 模块总览

```text
src-core/                          # 纯逻辑（浏览器安全，可被 renderer/main/CLI 复用）
  engine.ts            [P1-1]  引擎注册表：Engine 类型、默认端口、引号/转义、能力开关、normalize/解析
  dialects/            [P1-1]  方言接口与 MySQL/PostgreSQL 实现（DDL 模型/diff 生成/分页/元数据规范化）
  snapshot.ts          [P1-2]  Schema 快照格式（版本化 JSON）、校验、序列化、比较来源解析
  compare-service.ts   [P1-2/3] 纯编排：输入（实时 MetadataSnapshot 或快照）→ 场景过滤 → compareRun → 结果
  exporters/           [P1-4]  迁移/建模格式导出（Liquibase/Flyway/golang-migrate/dbmate/DBML/Mermaid/Prisma/JSON）
  data-export.ts       [P1-5]  CSV/JSON/Excel 写出（Excel 建议主进程实现；renderer 仅下载文本）
  data-rules.ts        [P1-5]  主键/唯一键选择、无主键策略、忽略列/表、WHERE/LIMIT 配置校验
  report/              [P1-6]  HTML 报告模板（字符串纯函数，自包含、转义）；回滚 SQL 生成
  preflight-config.ts  [P1-7]  自定义规则/阈值 schema、规则集导入导出解析、版本矩阵判定
  shortcuts.ts         [P1-8]  快捷键默认表、冲突检测、自定义解析
  compare-history.ts   [P1-9]  对比结果摘要/hash、历史记录合并、两次结果 diff、审计 CSV/MD
  schedule.ts          [P1-10] 定时表达式/间隔解析、任务模型校验、通知 payload 模板
  sync-provider.ts     [P1-11] provider 接口与配置校验（Gist/WebDAV/S3 共用同步引擎）
  node-library.ts      [P1-12] 节点筛选/排序/统计纯函数（标签/最近使用/使用次数）
src-main/
  engines/             [P1-1]  mysql-adapter（mysql2，含 MariaDB）/ pg-adapter（pg 驱动）
  connection.ts        [P1-1]  保留 MySQL 导出兼容；新增按 engine 分发 pool/testConnection
  metadata.ts / data-fetch.ts   [P1-1] 由 adapter 调用；SQL 字符串按引擎分实现
  compare-run.ts                [P1-1] 按引擎调用对应 adapter + 同引擎校验 + 可见性收窄
  snapshots.ts         [P1-2]  userData/snapshots/*.json 读写、列表、删除、重命名（不含秘密）
  cli/                 [P1-3]  headless 入口（见 §3）
  history-store.ts     [P1-9]  compare-history.json（与现有 combo history.json 分开）
  scheduler.ts         [P1-10] 定时器生命周期、幂等执行、Webhook/桌面通知发送
  sync-webdav.ts / sync-s3.ts   [P1-11] provider 实现（复用 sync-manager 文档/合并/加密/日志）
src-renderer/
  command-palette.tsx  [P1-8]  Cmd/Ctrl+K 面板 + 快捷键帮助
  compare-history.tsx  [P1-9] 历史列表/筛选/差异视图/导出
  schedule-panel.tsx   [P1-10] 巡检任务配置与历史
  sync-settings-panel.tsx [P1-11] 扩展 provider 选择/配置（二选一互斥）
  NodeLibrary 等       [P1-12] 标签筛选、批量操作、统计排序
```

## 2. 关键架构决策

### 2.1 引擎抽象（P1-1）

- `Engine = 'mysql' | 'mariadb' | 'postgres'`；`NodeMeta.engine?: Engine`（缺省 `mysql` 向后兼容）；`src-core/engine.ts` 提供 `resolveEngine`、`normalizeEngine`、`engineDefaultPort`、`engineLabel`、能力表（`supportsShowCreate`、`supportsPreflight`、`supportsDataTruncatePaging` 等）。
- `src-main/engines/<engine>.ts` 实现统一 `EngineAdapter`：`createPool(node, secret)` → `DbPool`（query/end）、`testConnection`、`fetchMetadata(node/db, opts)`、`assessVisibility`、`formatSql` 方言、导出所需元信息。
- 元数据输出继续落到既有 `DatabaseMetadata`（name → DDL 文本），但 DDL 方言由 adapter 决定：
  - MySQL/MariaDB：现有 `SHOW CREATE TABLE/VIEW/PROCEDURE/FUNCTION`（MariaDB 完全复用 mysql2 驱动与语法，差异仅在引擎标签/默认端口；`SHOW CREATE` 兼容）。
  - PostgreSQL：从 `pg_catalog`/`information_schema` 查询表/列/约束/索引/视图/函数/过程，**由 adapter 生成规范化的 `CREATE TABLE/VIEW/FUNCTION/PROCEDURE` DDL**（标识符双引号、类型用 `format_type`、索引用 `pg_get_indexdef`、约束用 `pg_get_constraintdef`），使既有 `DatabaseMetadata` 形状不变。
- 差分层（P1-1 核心风险）：`src-core/diff.ts` 现基于 MySQL SHOW CREATE 文本解析并生成 `ALTER TABLE ... CHANGE COLUMN` 等 MySQL 语法。方案：抽出**结构化表模型**（列/主键/索引/表选项）与方言生成器：
  - `parseMysqlCreateTable`（迁移现有解析，保持现有输出逐字节不变）；
  - PostgreSQL adapter 直接产出结构化 `TableModel`（不经过文本反向解析）；
  - `diffTableModel(a, b, dialect)` 生成方言对应语句（PG 用 `ALTER COLUMN ... TYPE/ SET DEFAULT / DROP NOT NULL`、`ADD COLUMN`、`DROP COLUMN`、`ADD/DROP CONSTRAINT`/`CREATE INDEX` 等）；
  - 现有 `diffTable` 保留为 MySQL 包装以保兼容；`compareRun` 接收 `dialect` 参数（缺省 mysql）。
- 数据对比：SQL 生成（分页/计数/主键范围）按方言（MySQL `LIMIT offset, size` + 反引号；PG `LIMIT size OFFSET offset` + 双引号）；`data-fetch.ts` 通过 adapter 的 query 执行；行数据规范化为同一 `DataRow` 形状。
- 授权可见性：MySQL 走 `SHOW GRANTS` 现有逻辑；PostgreSQL 不在 P1-1 做复杂权限收窄（可保守标记 unreliable 或基于 `has_table_privilege` 初版），保持「不可证明 → 收窄/提示」原则。
- Preflight：P1-1 仅保证 MySQL/MariaDB 走现有 Preflight；PostgreSQL 明确返回「当前引擎暂不支持 Preflight/加速建议」可读提示（规则矩阵与 PG 规则在 P1-7）。
- 导入导出：`ExportJSON` 兼容无 engine 的旧文件（默认 mysql）；DBeaver/DataGrip 导出按 engine 选择 provider 字段/模板（MariaDB 复用 MySQL 模板；PG 生成 PostgreSQL 类型连接配置，仍不迁移秘密）。
- UI：`NodeModal` 增加引擎下拉（默认 MySQL；切换时若端口为旧默认值自动换成新默认端口）；节点卡/Popover 显示引擎名；A/B 槽选择跨引擎时明确拒绝并提示（不调用 compare）。
- 依赖：新增 `pg`（运行时依赖，仅 main；类型 `@types/pg` dev）。渲染层不引入。

### 2.2 离线快照（P1-2）

- 格式 `src-core/snapshot.ts`：`{ kind:'sqldiff-schema-snapshot', version:1, createdAt, engine, source:{ nodeAlias?, database, host?（可脱敏不含密码）}, metadata: DatabaseMetadata, visibility?: {...}, skips?: CoverageSkip[], stats?: {...} }`；严格校验；版本高于当前拒绝并提示升级；损坏/未知 kind 不写入覆盖。
- 存储：`userData/snapshots/<id>.json`，主进程 `snapshots.*` IPC（list/get/save/rename/delete）；快照不含秘密；自动脱敏连接信息（不存 password/privateKey/ssh）。
- 对比来源抽象：`CompareSource = { kind:'live', nodeId } | { kind:'snapshot', snapshotId }`（可扩展到 P1-3 文件 DSN）；`compare.run` 扩展为 `a`/`b` 描述（兼容旧 `aId/bId` 字段或新增 `compare.live`？设计在子任务中确定，原则：旧调用零破坏）。
- 采集：`snapshot.capture(nodeId, options)` 复用 `fetchMetadata` + visibility 采集；快照 vs 快照/库直接走 `compare-service`，不连数据库也能对比；数据对比能力若快照仅含结构 DDL 则禁用数据对比并明确提示（或快照带数据摘要/行级选项在子任务设计细化）。
- UI：节点库/对比配置区增加「快照」入口（列表、重命名、删除、从节点创建快照）；A/B 槽支持选择快照作为对比源（实时库或快照），任务板/报告管线复用。

### 2.3 CLI 与 CI（P1-3）

- 代码组织：优先 `apps/desktop/src-cli/`（tsc 编译到 `dist-cli`）复用 `src-core` + `src-main` 无 Electron 依赖模块（metadata/adapters/compare-run 需剥离 `BrowserWindow` 依赖，构建脚本 `npm run build:cli`）；或独立 npm workspace。子任务设计敲定，但必须不依赖 Electron GUI 可运行。
- 命令：`sqldiff snapshot --engine mysql --dsn/--a <env> --out file`；`sqldiff compare --a <dsn|snapshot> --b <dsn|snapshot> --format json|markdown|sql|html --out ... --fail-on drop|block|warn|never`；退出码 `0` 无阻断/`2` 发现阻断（具体约定写入子任务）。
- 凭据：仅从环境变量/参数引用读取（参数支持 `$ENV` 或专门字段），不写入报告/日志；DSN 支持脱敏显示。
- CI：`.github/workflows/schema-drift.yml` 示例（或仓库 `ci/` 模板 + docs）读取目标库 secrets，对基线快照生成报告 artifact 与 PR 评论（`gh pr comment` 可选，权限受限时上传 artifact）。
- 报告格式与桌面端审查 manifest/HTML 保持一致（P1-4/P1-6 可复用 exporter 接口）。

### 2.4 导出生态（P1-4）

- 纯函数导出器接口：`exportFormat(items, context) → files[]`；context 含 A/B 名称、引擎、方向、风险/Preflight 摘要（可选）、时间戳、版本；输出带风险提示注释与方向说明。
- 格式：Liquibase changelog（XML/YAML）、Flyway `V<ts>__<desc>.sql` + `U<ts>__<desc>.sql`/undo、golang-migrate up/down、dbmate up/down、普通 up/down SQL、DBML、Mermaid erDiagram、Prisma schema、JSON 清单。
- 逆向配对：从正向 DiffItem 生成 DROP/ADD 逆向语句，不可逆项（如 DROP TABLE/DROP COLUMN）显式注释；与 P1-6 共享 `src-core/rollback.ts`。
- 落盘复用 `file.save`（bundle 目录/多文件），不新增写盘路径。

### 2.5 后续批次接口预留

- P1-5：`data-export.ts` 负责 CSV/JSON/Excel 行级 diff 导出；同步 DML 生成复用 `escapeDataIdent`/方言模块；门控展示复用任务卡样式。
- P1-6：`report/html.ts` 输出自包含 HTML（内联 CSS/JS、CSP meta、严格 HTML 转义、无外链）；PDF 通过主进程 `webContents.printToPDF` 生成；`rollback.ts` 被 P1-4/P1-6 共用。
- P1-7：`preflight-config.ts` 存 `userData/preflight-rules.json`（可导出/导入 JSON，不含秘密），规则评估接收 `thresholds/rules` 参数，版本矩阵按引擎/版本选择规则；默认内置规则集保证零配置行为不变。
- P1-8：`shortcuts.ts` 纯逻辑（默认表、冲突校验、平台差异 `Mod` = Cmd/Ctrl）；命令面板组件 portal 在 App 顶层，注册动作表（节点/场景/操作），输入框/textarea/contenteditable 聚焦时不劫持单键快捷键。
- P1-9：`compare-history.ts` 记录摘要（hash/统计/覆盖/授权范围/场景快照，不存原始数据或秘密）；`compare-history.json` 分页/上限（如 200 条）与清理；两次结果差异按 item hash 对比。
- P1-10：`scheduler.ts` 仅主进程驻留应用运行期间执行（不做系统守护进程）；Webhook 仅允许 http/https（内网/公网可配），模板脱敏（不发送节点密码/连接串）；失败重试退避与历史记录。
- P1-11：抽象 `SyncProvider`（pull/push 文档、测试连接），`sync-manager` 改为 provider 无关；配置文件加密；Gist/WebDAV/S3 互斥选择（切换提示）；WebDAV/S3 使用原生 fetch/签名（不引入重型 SDK，必要时 `aws4` 手写签名纯函数测试）。
- P1-12：`node-library.ts` 纯函数扩展筛选/排序，store 增加标签过滤、批量选择状态（本地 UI state）、批量 IPC 串行/限并发（测试/删除/编辑）。

## 3. 依赖与实施顺序

```text
P1-1 多引擎 ──┬─→ P1-2 离线快照 ──→ P1-3 CLI/CI
              ├─→ P1-4 导出生态
              ├─→ P1-5 数据对比增强
              ├─→ P1-7 Preflight 规则
              └─→ P1-6 报告/回滚（可与 P1-4 共用 rollback）
P1-2 ──→ P1-9 历史审计（关联快照）
P1-2/P1-3 ──→ P1-10 定时巡检
P0-3 同步引擎 ──→ P1-11 WebDAV/S3（可与 P1-1 并行）
P0-2 节点库 ──→ P1-12 节点库效率（可较早并行）
P1-8 命令面板依赖 P0 顶部栏/设置入口命名稳定
```

父任务默认按子任务先后串行推进；无严格依赖的（如 P1-12、P1-11、P1-8）可按用户优先级插队。

## 4. 安全、兼容与回滚

- 所有新增持久化文件：`userData/snapshots/`、`compare-history.json`、`preflight-rules.json`、`schedule.json`、`sync-*.json`；写文件原子写（tmp+rename）或者沿用现有 safe 写模式；损坏则安全降级/提示。
- 快照/报告/历史/通知/日志/CLI 输出不允许出现密码、私钥、连接串凭据；测试需有秘密不泄露断言。
- 兼容：旧 `NodeMeta` 无 engine 视为 mysql；旧导出 JSON / 节点配置 / Gist 文档可继续导入同步；旧 `history.json` 与新结果历史分离互不影响。
- 回滚：每个子任务独立提交；跨子任务的共享模块（engine/dialect、snapshot、exporters）优先以新增模块+适配方式落地，降低对既有路径回归；功能开关/保守降级点在各子任务 design 中写明。

## 5. 测试策略

- 纯逻辑集中在 `src-core`，每个模块配 `tests/core/*.test.ts`，导出/报告/快照用 golden 样例对比；引擎/CLI 用注入 fake 数据库/连接（真实 PostgreSQL/MariaDB 集成测试标记为可选环境，不阻塞无 DB 环境）。
- 主进程 IPC 用注入 fake + 临时 userData 目录；renderer 仅 store/纯 helper 单测 + 无头 smoke（关键交互：快照、批量操作、命令面板、快捷键、历史、巡检配置、provider 配置）。
- 每批次完成后在 clean worktree 跑全量 `typecheck / lint / test / build`，并做一次集成无头冒烟（主题、顶部栏、设置抽屉新入口）。
