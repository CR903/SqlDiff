# 设计：P1-1 多引擎第一步（MariaDB / PostgreSQL）

父设计见 `.trellis/tasks/12-31-p1-engineering-suite/design.md` §1/§2.1。

## 1. 引擎核心（`src-core/engine.ts`，新增）

```ts
export type Engine = 'mysql' | 'mariadb' | 'postgres';
export const DEFAULT_ENGINE: Engine = 'mysql';
export const ENGINES: ReadonlyArray<{ id: Engine; label: string; defaultPort: number; supportsPreflight: boolean }>;
export function normalizeEngine(raw: unknown): Engine;         // 非法/缺失 → 'mysql'（旧数据兼容）
export function resolveEngine(node: { engine?: unknown } | null | undefined): Engine;
export function engineDefaultPort(engine: Engine): number;      // mysql/mariadb 3306, postgres 5432
export function engineLabel(engine: Engine): string;            // MySQL / MariaDB / PostgreSQL
export function isSameEngine(a: unknown, b: unknown): boolean;
export function crossEngineMessage(a: Engine, b: Engine): string; // 「不支持跨引擎对比：MySQL ↔ PostgreSQL」
export function defaultPortForEngineChange(previousEngine: Engine, nextEngine: Engine, currentPort: number): number;
// 若 currentPort === engineDefaultPort(previousEngine) 则返回新默认端口，否则保持 currentPort
```

- 纯逻辑、浏览器安全；renderer/主进程/CLI 共用。测试 `tests/core/engine.test.ts`。

## 2. 类型与持久化

- `src-core/types.ts`：`NodeMeta.engine?: Engine`；`ExportJSON` 无需改版本，节点条目可选 engine；`CompareRequest` 扩展可选 `aEngine/bEngine`？不需要——主进程按 node id 查节点即可；跨引擎校验基于 `resolveEngine(node)`。
- 主进程 `buildNodeMeta`：校验/归一 engine（缺省 mysql；非法值报可读错误或归一？设计：新建/更新非法值拒绝 `nodes: engine 仅支持 mysql/mariadb/postgres`；导入旧 JSON 缺省 mysql）；`nodes.create/update` 写入 engine 仅当非 mysql 或始终写（建议始终写规范化值，loadNodes 归一旧文件）；`nodes.import` 兼容缺省。
- `NodeCreateInput`/`NodeUpdateInput`（`src-main/preload.ts`）：增加 `engine?: Engine`（update patch 允许改 engine，改后旧连接池/隧道按 nodeId 复用需清理？切换 engine 时调用 `closeTunnel(nodeId)` 并确保 pool 每次 compare 新建并在 finally end，无缓存；节点更新时清隧道即可）。
- `store.ts`：`saveNode` 透传 engine；`NodeModal` 表单增加引擎 select（选项来自 `ENGINES`），维护 port 自动切换规则；`NodeInfoPopover`/`NodeCard` 类型行显示 `engineLabel`；A/B 槽填充/对比前校验 `isSameEngine(slotA, slotB)`，不同则 toast `crossEngineMessage` 且不调用 `runCompare`；主进程 `compare.run` 早校验并抛同文案。
- `compare-run.ts`：`resolveEngine` 两节点不一致即 `throw new Error(crossEngineMessage(...))`（在建立连接/采集之前，避免无谓网络）。
- 导出：`converters/dbeaver.ts` / `converters/datagrip.ts` 接收节点 engine 并输出对应 provider 配置（仍 topology-only 无秘密）；`ExportJSON` 导出/导入与 Gist 同步（`src-core/sync.ts` 只透传 NodeMeta，无需改 schema）自动携带 engine。
- 现有 `metadata.ts`/`grants.ts`/`data-fetch.ts` 的 MySQL 导出保持签名兼容。

## 3. 引擎适配层（`src-main/engines/`，新增）

```ts
// src-main/engines/types.ts
export interface DbPoolLike { query(sql: string, params?: unknown[]): Promise<unknown>; end(): Promise<void>; }
export interface EngineAdapter {
  engine: Engine;
  validateNode(node: NodeMeta): void;
  createPool(node: NodeMeta, secret: SecretBundle): Promise<DbPoolLike>;
  testConnection(node: NodeMeta, secret: SecretBundle): Promise<ConnTestResult>;
  fetchMetadata(db: DbPoolLike, node: NodeMeta, opts?: FetchMetadataOptions): Promise<MetadataSnapshot>;
  assessVisibility(db: DbPoolLike, node: NodeMeta): Promise<VisibilityAssessment>;
  supportsPreflight: boolean;
  defaultPort: number;
}
export function getEngineAdapter(engine: Engine): EngineAdapter; // 懒加载：mysql → mysql2；postgres → pg
```

- `mysql-adapter.ts`：封装现有 `connection.ts`/`metadata.ts`/`grants.ts`，engine mysql/mariadb 共用（MariaDB 标识仅影响 label/导出/默认端口，SQL 与 SHOW CREATE 一致）。`connection.ts` 的 `ensureTunnel` 默认端口改为按 `resolveEngine(node)` 取默认值（MySQL 3306 / PG 5432）；保留 `createMysqlPool` 等导出供既有测试/调用，内部可委托 adapter。
- `pg-adapter.ts`：
  - 依赖 `pg`（`Pool`），仅在此文件 import；SSH 节点走 `ensureTunnel` 后连接 `127.0.0.1:localPort`；连接参数 `host/port/user/password/database`，`connectionTimeoutMillis` 复用 8s；`Pool.query` 结果 `{ rows, fields }` → wrapper 返回 `rows`（适配 `rowsOf`）或自定义 pg 路径。
  - 错误映射为 `ConnectionError` 可读中文（连接被拒/认证失败/数据库不存在/超时；不泄露密码）。
  - `fetchMetadata`：
    - 表：`information_schema.tables`/`pg_class` join `pg_namespace` where `nspname='public'` and `relkind='r'`（普通表；分区表按表处理）。
    - 列：`pg_attribute` + `pg_type` `format_type(atttypid, atttypmod)` + `attnotnull` + `pg_get_expr(adbin, adrelid)` 默认值 + identity/generated 信息，按 `attnum` 排序 → 生成规范 `CREATE TABLE "schema"."table" (...)` 文本（含列定义、`PRIMARY KEY`、`UNIQUE`/`CHECK` 约束以 `CONSTRAINT` 子句）。
    - 索引：`pg_index` + `pg_get_indexdef(indexrelid)`（排除主键约束自带索引或标记）；生成独立 `CREATE [UNIQUE] INDEX` 语句；对比时可按名称纳入。
    - 视图：`pg_get_viewdef(oid, true)` → `CREATE OR REPLACE VIEW "v" AS ...` 规范化文本；物化视图可选（P1 可按视图处理/跳过并记录 skipped）。
    - 函数/过程：`pg_proc` join `pg_namespace`，`prokind` in ('f','p','w','a')，用 `pg_get_functiondef(oid)`（函数/过程通用，11+ 支持 `pg_get_functiondef` 对 procedure）生成 DDL；聚合/窗口函数尽量跳过/容错记录 skipped。
    - 表/视图/函数/过程任一查询/权限失败：按现有 `classifyCoverageReason` 语义记录 `skipped`（`CoverageSkip`），不抛整个对比失败（除非连接级失败）。
    - 授权可见性：P1 保守实现——检查 `has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'SELECT')` 之类；无法可靠判定或非全量时返回 `reliable:false`/excluded 供现有收窄语义使用；不得产生假 DROP。
  - `preflight`：`supportsPreflight=false`；`preflight:run` 在 engine=postgres 时抛可读错误「Preflight/加速建议当前仅支持 MySQL 与 MariaDB」；renderer Preflight 按钮点击后 toast 该错误，不崩溃。
  - SQL 格式化：`sql.format` IPC 可选 engine 参数（postgres → `postgresql`，mysql/mariadb → `mysql`）；调用方传入当前节点引擎（或默认 mysql）；保持失败回退原文。
- `main.ts`：`nodes.test`/`conn.test` 使用 `getEngineAdapter(resolveEngine(node)).testConnection`；`compare.run` 通过 adapter 建池并 end；`data.tables` 通过 adapter 列 A/B 表名；`sql.format` 透传 engine；`preflight:run` 预检 engine 并拒绝 PG。

## 4. 结构 diff 与方言生成

- 保留既有 `src-core/diff.ts` 的 MySQL 实现与所有 golden 输出不变（`diffTable`/`diffTableField`/`changeProcedure`/`diffProcedure` 维持行为）；MySQL/MariaDB 继续走该路径，避免回归风险。
- 新增 `src-core/dialects/`:
  - `types.ts`：`Dialect` 接口（quoteIdent、分页 SQL、表 diff、例程 diff 等）；`Dialects = mysql | postgres`（mariadb 复用 mysql）。
  - `postgres-table.ts`：解析本 adapter 生成的规范 `CREATE TABLE` 文本（确定性语法：列定义 + `CONSTRAINT ... PRIMARY KEY/UNIQUE/CHECK` + 表尾约束）为结构化模型 `PgTableModel { columns: ColumnDef[]; primaryKey: string[]; constraints: string[]; }`；`diffPgTable(name, ddlA, ddlB): string` 生成 PostgreSQL `ALTER TABLE` 语句：
    - 新增表/删除表：直接使用规范 `CREATE TABLE ...` / `DROP TABLE "name";`（`compareRun` 对缺失侧走既有 create/drop 分支，需要 dialect 的 create/drop 规范化：PG 的 `CREATE TABLE` 文本已可直接用；DROP 语句由 `diffTable` 生成，需要 PG 版本 `DROP TABLE IF EXISTS "name";` 或沿用既有 DROP TABLE + 引号风格——设计中统一 `DROP TABLE "name";` 由 dialect.dropTableSql 决定）。
    - 列新增：`ALTER TABLE "t" ADD COLUMN "c" <definition>;`；列删除：`ALTER TABLE "t" DROP COLUMN "c";`；
    - 列修改：类型变化 `ALTER COLUMN "c" TYPE <type> USING "c"::<type>`（注释标记需人工确认）；NOT NULL 变化 `SET/DROP NOT NULL`；默认值 `SET/DROP DEFAULT`；identity/generated 变化按 add/drop 处理或标注；同一列多项变化可合并为多条语句（任务卡按语句拆分）。
    - 主键/唯一/CHECK 约束变化：`ALTER TABLE "t" DROP CONSTRAINT "<name>"` / `ADD CONSTRAINT ...`（基于规范约束名/定义差异；匿名约束由 adapter 生成稳定名或按定义匹配）。
    - 索引：adapter 把索引以带稳定名字的语句/表尾纳入模型；新增 `CREATE [UNIQUE] INDEX ...`，删除 `DROP INDEX "idx";`，变更按 DROP+CREATE 或标注。
    - 表注释/owner 等可选项：P1 仅在 adapter 能稳定生成时纳入；否则记录为 skipped/忽略并在设计记录中说明。
  - `postgres-routine.ts`：视图/函数/过程的新增/删除/修改：用 `diffProcedure` 风格但生成 PG 语义（视图 `CREATE OR REPLACE VIEW`；函数/过程变化时 `CREATE OR REPLACE FUNCTION/PROCEDURE`（签名不变时）或 `DROP ...; CREATE ...;`；删除 `DROP VIEW/FUNCTION/PROCEDURE ...;`）；语句按现有 `splitStatements`/任务卡拆条；`classify`/`risk`/`scenario` 对 PG 语句的动作派生需补测试（如 `ALTER TABLE ... ALTER COLUMN ...` 归为修改列/表、`CREATE INDEX` 归为索引新增、`DROP INDEX` 索引删除、`CREATE OR REPLACE FUNCTION` 归为函数修改）。
- `compareRun` 扩展 `CompareRunOptions { dialect?: 'mysql' | 'postgres' }`（默认 mysql）：按 dialect 调用对应表/例程 diff；`classify`/`risk` 保持通用并针对 PG 语句补充动作/风险文案（不误判 DROP）。
- `compare-run.ts`（main）根据 A/B 节点 engine（校验相同）选择 dialect 传给 `compareRun`；`metadata` 内容来自 PG adapter，MySQL 路径完全不变。
- 数据对比：
  - 现有 `data-fetch.ts` 的 `escapeIdent`/`buildPkRangeWhere`/`fetchPageByPK`/`getRowCount` 是 MySQL 语法；新增 `src-core/dialects/sql.ts`（或在方言目录）提供 `quoteIdent(engine)`、`buildPkRangeWhere(engine, pkCols, start)`、`buildCountSql`/`buildPageSql`；`data-fetch.ts` 接受 `engine` 参数（默认 mysql，保证现有调用/单测不变），PostgreSQL 分支生成 `COUNT(*)::bigint`、`WHERE ("pk" > $1)` 或元组比较、`ORDER BY "pk" LIMIT $n OFFSET $m`/keyset；`data-run.ts` 透传 engine。
  - 行数据规范化为现有 `DataRow` 形状（`Record<string, string|null>` 等，复用现有值归一逻辑）。
  - 同步 DML 生成（`src-core/data-diff.ts`）标识符转义/占位按引擎切换（保持 MySQL 输出不变，新增 PG golden）。
- 授权/覆盖：PG `assessVisibility` 保守；`CoverageSkip` 记录无法读取的视图/函数等；`mergeCoverage` 无需改。

## 5. 导入导出适配

- `converters/dbeaver.ts`：按 engine 生成 provider 与配置字段（mysql/mariadb 复用现有 mysql provider；postgres 生成 `"provider": "postgresql"` 及 host/port/database/username 字段）；仍无密码/私钥；保持现有 MySQL 导出的确定性测试不变（新增 PG/MariaDB 用例）。
- `converters/datagrip.ts`：dataSources XML 中 JDBC URL 按引擎（`jdbc:mysql://...` / `jdbc:mariadb://...` / `jdbc:postgresql://host:port/database`）、driver 类型与 SSH 配置复用；仍三件套与 UUID 确定性；无秘密。
- `nodes.export`/`import` 和 Gist 同步：NodeMeta 增加 engine 自动透传；`buildNodeMeta` 校验导入的 engine（缺失默认 mysql）；导入后连接测试/对比按 engine 走 adapter。

## 6. 测试与验证

- `tests/core/engine.test.ts`：归一/默认端口/标签/跨引擎判断/端口切换规则。
- `tests/core/postgres-diff.test.ts`（或 dialects 目录）：规范 DDL 解析 + 表列/PK/索引/约束 diff golden（新增/删除/修改列、类型/可空/默认值、注释与语句拆分）、视图/函数/过程 diff、`classify`/`scenario` 动作派生回归。
- `tests/core/data-dialect.test.ts`：MySQL 输出与现有一致 + PG SQL 生成 golden（分页/计数/PK 条件/DML 转义）。
- `tests/main/engines.test.ts` / `pg-adapter.test.ts`：fake pool 覆盖 metadata 查询映射（表/列/索引/视图/函数/过程、错误/权限失败 skipped）、连接错误映射、SSH 默认端口、跨引擎拒绝。
- `tests/main/connection`/`metadata`/`compare-run` 既有测试保持通过；新增 MariaDB 分支与导出适配用例。
- `tests/renderer/`：`engine` 归一与 NodeModal 纯逻辑（若有 helper）、store 跨引擎拒绝（fake IPC）、现有 node/export tests 回归。
- 无头 smoke：节点弹窗引擎选择（切换端口）、节点卡/Popover 引擎显示、A/B 跨引擎拒绝 toast、同引擎正常进入 demo 对比（无法在无头验证真实 DB 时说明）；深/浅主题截图。
- 真实数据库（可选环境）：本地/Docker MariaDB 10.6+ 与 PostgreSQL 12+ 各做一次连接测试 + 结构/数据对比 smoke，写入 `verification.md`；若无环境，明确记录仅 fake/契约测试覆盖项。
- spec：新增 `backend/engines.md`（Engine/Adapter/Dialect 契约、错误矩阵、能力表、测试要求），更新 `backend/index.md`、`backend/directory-structure.md`、`backend/database-guidelines.md`、`backend/dbeaver-export.md`、`backend/datagrip-export.md`、`frontend/state-management.md`、`component-guidelines.md`、`quality-guidelines.md`。

## 7. 风险与回滚

- MySQL 回归风险：不改动既有 MySQL diff 生成与元数据 SQL；新代码走新增模块与 `engine` 分支；每阶段跑全量测试，PG 路径可独立回滚。
- `pg` 依赖：仅 main 引入；若打包/下载问题，可延迟 require pg adapter 并在 `verification.md` 记录；渲染层不引用。
- PostgreSQL 元数据 DDL 生成复杂度高：以 `pg_catalog` 系统函数（`format_type`/`pg_get_constraintdef`/`pg_get_indexdef`/`pg_get_viewdef`/`pg_get_functiondef`）为主，单元测试用固定 fake 行覆盖；真实库结果可能随版本略有差异，用规范化与 golden 测试约束。
- 若时间/环境限制导致 PostgreSQL 无法一次验收：先在子任务内拆成 MariaDB+引擎基础（可独立验收）与 PostgreSQL（后续 commit/task），但不得破坏 MySQL 行为。
