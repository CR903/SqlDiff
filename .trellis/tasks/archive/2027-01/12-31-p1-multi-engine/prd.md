# P1-1 多引擎第一步：PostgreSQL 与 MariaDB

父任务：`12-31-p1-engineering-suite` · 批次：v0.3（第一批）· 依赖：无。

## Goal

在保持 MySQL 现有能力与回归零破坏的前提下，引入引擎抽象与节点引擎选择，支持 **MariaDB**（复用 MySQL 协议/语法）与 **PostgreSQL 12+** 的连接测试、元数据采集、结构与数据对比、导入导出适配；跨引擎对比明确拒绝。

## 背景

- 当前所有连接/元数据/diff/数据对比/Preflight/导出均假设 MySQL：`connection.ts` 固定 mysql2、默认端口 3306、`metadata.ts` 用 `SHOW CREATE`、`diff.ts` 生成 MySQL `ALTER TABLE ... CHANGE COLUMN`、`data-fetch.ts` 用反引号与 `LIMIT offset,count`。
- DBeaver/DataGrip 的核心竞争力之一是「多引擎一个工具」；`docs/roadmap.md` P1-1 为 P1 最高优先，且解锁后续快照/CLI/数据增强的引擎适配。

## Requirements

### 引擎模型与节点
- 新增 `Engine = 'mysql' | 'mariadb' | 'postgres'`（P1 只实现这三种）；`NodeMeta.engine?: Engine` 可选，缺省视为 `mysql`（旧 `nodes.json` / 旧导出 JSON / 旧 Gist 同步数据兼容）。
- 默认端口：mysql/mariadb `3306`，postgres `5432`；新建节点表单增加引擎选择（默认 MySQL），切换引擎时若端口仍为旧默认值自动改为新引擎默认端口；编辑已有节点保留原端口。
- 节点创建/更新/导入/导出（含 Gist 同步与 DBeaver/DataGrip 导出）携带 engine；旧文件无 engine 时按 mysql 导入；DBeaver/DataGrip 导出按引擎生成对应 provider 配置（MariaDB 复用 MySQL 或对应 provider；PostgreSQL 用 postgresql provider/模板），仍不迁移任何秘密。
- 节点卡/Popover/编辑弹窗/A-B 槽展示引擎类型（替换当前写死的 MySQL）；测试连接/延迟按引擎执行并返回可读错误。
- **跨引擎对比拒绝**：A/B 槽选择两节点引擎不同时，对比按钮/操作给出明确中文提示且不发起采集/对比；主进程 `compare.run` 同样校验并拒绝（防绕过）。

### MariaDB
- 复用 mysql2 驱动与现有 MySQL 采集/对比/数据/Preflight 路径；默认端口 3306；`SHOW CREATE`、`information_schema`、`SHOW GRANTS`、Preflight 规则与 MySQL 同语义（差异仅在引擎标识与导出 provider 字段）。
- 与 MySQL 节点同引擎对比（MySQL↔MySQL、MariaDB↔MariaDB）；MySQL↔MariaDB 视为跨引擎拒绝（P1-1 范围明确；后续如需跨兼容引擎对比另行评估）。

### PostgreSQL 12+
- 连接：使用 `pg` 驱动（仅主进程/CLI 使用），支持直连与现有 SSH 单跳隧道（`ensureTunnel` 按节点引擎默认端口转发）；支持密码认证；连接超时与结构化中文错误（连接失败、认证失败、数据库不存在等）；连接测试返回延迟。
- 元数据：从 `pg_catalog`/`information_schema` 采集 schema `public`（P1 约定；数据库名取 `node.database`）的表、视图、函数、过程（PG 11+ `prokind`），由 adapter 生成规范的 `CREATE TABLE/VIEW/FUNCTION/PROCEDURE` DDL 字符串填入既有 `DatabaseMetadata` 形状；标识符双引号、类型用 `format_type`、约束/索引用 `pg_get_constraintdef`/`pg_get_indexdef`；DDL 仅用于展示与对比输入，**不执行生成 SQL**。
- 结构对比：表（新增/删除/列新增/删除/类型/默认值/可空/主键/索引/约束/表注释等可对比项）、视图、函数、过程的新增/删除/修改；生成 PostgreSQL 方言语句（`ALTER TABLE ... ALTER COLUMN ... TYPE` / `SET/DROP DEFAULT` / `SET/DROP NOT NULL`、`ADD/DROP COLUMN`、`ADD/DROP CONSTRAINT`、`CREATE/DROP INDEX` 等），方向仍为 A→B（A 来源、B 待升级）；拆分为任务卡（场景规则）复用现有 `compareRun`/`classify`/`risk` 管线。
- 数据对比：主键/唯一键识别、行数统计、按主键分页拉取（PostgreSQL `LIMIT ... OFFSET ...` / 参数占位 `$1`、双引号标识符）、行级 diff 与 DML 生成（INSERT/UPDATE/DELETE）适配 PG 语法；无主键表沿用现有跳过/提示策略。
- 可见性：P1 对 PostgreSQL 做保守处理——无法证明全量可见时标记 unreliable 并按既有「授权范围无法确认/按最保守范围收窄」语义提示，不产生假 DROP；不实现完整 PG 权限解析。
- Preflight：MySQL/MariaDB 沿用现有；PostgreSQL 调用 Preflight 时返回明确可读提示「Preflight/加速建议当前仅支持 MySQL 与 MariaDB」，UI 对应按钮/提示不误导（不崩溃、不产出假报告）。
- SQL 格式化（`sql.format`）按节点/引擎选用 sql-formatter 对应方言（PostgreSQL 用 `postgresql`，MySQL/MariaDB 用 `mysql`）或保持明确降级；不阻断编辑。

### 约束与兼容
- MySQL 现有全部单测、golden 输出、Preflight、导出、场景任务板、节点密钥存储行为零回归（`MySQL↔MySQL` 既有用例全部通过）。
- 旧 `NodeMeta` 无 `engine` 视为 `mysql`；`ExportJSON` 保持 `version:1` 兼容，新增字段可选；`nodes.json` / Gist 同步文档向后兼容。
- 渲染层不 import `pg` / `mysql2` / `node:*` / `electron`；`pg` 仅主进程使用（TypeScript 类型可 `import type`）。
- 不执行任何生成的 SQL/DDL；只读查询仅 `SELECT`/`information_schema`/`pg_catalog`/`SHOW`（只读）。
- 不引入组件库/第二套样式；新增/修改 UI 使用现有 token、lucide 图标、深浅主题正常。
- 新增依赖 `pg`（dependencies）+ `@types/pg`（devDependencies）；更新 lock。

## 验收标准

- [ ] `src-core/engine.ts` 纯逻辑：引擎归一/默认端口/标签/resolveEngine/跨引擎校验，Vitest 覆盖非法值、缺省 mysql、旧数据兼容。
- [ ] `NodeMeta.engine` 全链路：新建/编辑/导入/导出/Gist 同步/节点卡/Popover/A-B 槽显示正确；旧数据默认 MySQL；切引擎默认端口规则生效；DBeaver/DataGrip 导出按引擎生成且无秘密。
- [ ] 跨引擎选择在 UI 与主进程均被拒绝并给出可读提示；不发起元数据采集/数据对比。
- [ ] MariaDB：使用 mysql2 路径完成连接测试、结构+数据对比、Preflight、导出（与 MySQL 行为一致，engine 标记正确）。
- [ ] PostgreSQL：连接测试（直连+SSH 隧道可选，注入 fake pool 单测覆盖协议生成/错误映射）、元数据规范化、结构 diff（至少列/PK/索引/表、视图、函数/过程的新增/删除/修改）、数据对比（PK 分页/行级 diff/同步 DML 生成）、任务卡展示按场景规则工作；生成语句为 PostgreSQL 方言且有单测/golden。
- [ ] PostgreSQL Preflight 明确提示暂不支持；不产出假报告、不崩溃。
- [ ] MySQL 全量既有测试零回归；新增纯逻辑/主进程/渲染层单测；无头/Electron smoke 覆盖引擎选择、跨引擎拒绝、节点展示、对比流程（MariaDB/PostgreSQL 可用 fake/预览或真实本地库，未实测环境在 `verification.md` 明确列出）。
- [ ] 清理门禁：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通过；spec 更新（新增 `backend/engines.md` 契约或在相关 spec 记录）；开发日志与索引完成。
