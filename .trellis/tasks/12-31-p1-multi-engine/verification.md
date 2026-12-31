# P1-1 多引擎第一步（MariaDB / PostgreSQL）验证报告

日期：2026-12-31 · 任务：`12-31-p1-multi-engine`

## 1. 门禁结果

在 `apps/desktop` 下执行：

| 门禁 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npm run typecheck` | ✅ 通过 |
| ESLint | `npm run lint` | ✅ 通过 |
| Vitest | `npm test` | ✅ **81 test files / 1329 tests** 全部通过（基线 72 文件 / 1220 项，零回归；新增 9 个文件 / 109 项） |
| Build | `npm run build` | ✅ 通过（`tsc --noEmit` + Vite renderer + `tsc -p tsconfig.main.json`） |

依赖变更：`pg@^8.23.1`（dependencies）与 `@types/pg@^8.23.1`（devDependencies）已安装并更新 `package-lock.json`。

## 2. 实现范围清单

- **引擎核心**：`src-core/engine.ts`（`Engine` / `normalizeEngine` / `resolveEngine` / 默认端口 / 标签 / 同引擎校验 / 跨引擎文案 / 引擎切换端口规则 / 方言映射）。
- **节点全链路**：`NodeMeta.engine?: Engine`；主进程 `buildNodeMeta` 校验/归一（缺省 mysql、非法值报 `nodes: engine 仅支持 mysql/mariadb/postgres`）；`nodes.update` 切换引擎时关闭旧隧道；`nodes.import` 旧文件缺省 mysql；`nodes.import-legacy` 默认 mysql；导出 JSON / Gist 同步自动透传 engine。
- **引擎适配层**：`src-main/engines/{types,mysql-adapter,pg-adapter,index}.ts`；`getEngineAdapter` 分发 mysql/mariadb→MySQL 路径、postgres→pg 路径；`ensureTunnel` 默认端口按引擎（mysql/mariadb 3306、postgres 5432）。
- **主进程 handlers**：`nodes.test` / `conn.test` / `compare.run` / `data.tables` / `preflight:run` / `sql.format` 全部按引擎分发；`compare.run`/`data.tables`/`data-run` 在跨引擎时于建连前拒绝；`preflight:run` 对 PostgreSQL 抛 `Preflight/加速建议当前仅支持 MySQL 与 MariaDB`。
- **PostgreSQL 适配器**：`pg` 直连 + SSH 单跳隧道复用；连接错误中文映射（认证失败/数据库不存在/超时/连接拒绝/权限，且脱敏密码）；`schema=public` 元数据采集（表/列/约束/索引/视图/函数/过程，规范化 CREATE DDL）；批量/单对象失败按 `skipped` 记录；可见性保守探针；只读 SQL 仅 `SELECT pg_catalog ...`。
- **PostgreSQL 结构 diff**：`src-core/dialects/postgres-table.ts`（规范化表模型解析、列/约束/索引 diff、`DROP TABLE`/`CREATE TABLE` 输出）与 `postgres-routine.ts`（视图/函数/过程新增/删除/修改）；`compareRun` 支持 `dialect: 'postgres'`；`classify` / `aspectOf` / `scenario` 补齐 PG 语句动作派生；MySQL 默认路径保持原输出。
- **PostgreSQL 数据对比**：`src-core/dialects/sql.ts`（方言引号/占位/分页/计数 SQL）；`data-fetch` / `data-run` / `data-diff` 按方言生成 SQL、主键条件、DML 字面量与转义；`qualifyPgIdentity` 解析 PG 主键/唯一约束/唯一索引；无主键表沿用既有跳过策略。
- **导入导出**：DBeaver 按 engine 输出 provider/driver（mysql/mariadb→`mysql`/`mysql8`，postgres→`postgresql`/`postgres-jdbc`）；DataGrip 按 engine 输出 `driver-ref`/`jdbc-driver`/`jdbc-url`（mysql / mariadb / postgresql），仍为三件套、UUID 确定性、无秘密。
- **渲染层**：`NodeModal` 引擎下拉 + 切换默认端口联动（自定义端口保留）；节点行/Popover/A-B 槽显示引擎标签；A/B 跨引擎时显示提示并在 `runCompare` 前置拒绝（toast 同文案、不调用 IPC）；`runPreflight` 对 PostgreSQL 前置拦截并 toast；SQL 格式化按引擎选 `postgresql`/`mysql` 方言；样式仅用既有主题 token。

## 3. 新增测试矩阵（109 项）

| 测试文件 | 数量 | 覆盖 |
|---|---|---|
| `tests/core/engine.test.ts` | 11 | 归一/非法值/旧数据缺省 mysql、默认端口、标签、同引擎判断、跨引擎文案、端口切换规则、方言映射 |
| `tests/core/postgres-diff.test.ts` | 23 | 规范化 DDL 构建/解析/往返、列增删改（类型/NOT NULL/默认值/identity/生成列注释）、约束、索引、例程新增/删除/修改、`compareRun` dialect 集成、MySQL 默认路径回归、PG 语句 classify/aspect/scenario 动作派生 |
| `tests/core/data-dialect.test.ts` | 14 | 引号/占位/分页/计数 SQL MySQL 与 PG golden、`sqlLiteral` 方言差异、PG `diffDataRows` INSERT/DELETE/UPDATE golden、MySQL 默认输出回归、PG 行身份解析（PK/UNIQUE/可空原因） |
| `tests/main/pg-adapter.test.ts` | 25 | pg 配置/隧道、错误映射与密码脱敏、连通测试成功/失败/隧道/清理、连接池包装错误透传、fake 查询元数据映射（列 attnum 排序/约束/索引/视图/函数/过程）、skipped 失败矩阵、tableFilter、只读 SQL 断言、可见性探针、行映射辅助 |
| `tests/main/engines.test.ts` | 11 | 适配器分发、MariaDB 复用 MySQL 元数据路径、主进程跨引擎拒绝（compare/data-run）、PostgreSQL Preflight 拒绝、MariaDB Preflight 不被拒绝、旧 nodes.json 兼容与 `isNodeMeta` 兼容、连接默认端口按引擎回落（PG 5432 / MySQL 3306） |
| `tests/main/data-dialect-fetch.test.ts` | 6 | `data-fetch` PG 计数/首页/翻页/复合主键 SQL 与 MySQL 回归、`decideIdentity` PG 主键/无主键跳过 |
| `tests/converters/multi-engine.test.ts` | 10 | DBeaver/DataGrip MySQL 零回归、MariaDB、PostgreSQL、混排稳定排序、确定性、无秘密、非法 engine 拒绝 |
| `tests/renderer/engine.test.ts` | 5 | store 跨引擎拒绝（mysql↔postgres / mysql↔mariadb，不调用 IPC）、同引擎 mysql/postgres 正常发起、PostgreSQL Preflight 前置拒绝且不写假报告 |
| `tests/renderer/sql-engine.test.ts` | 4 | `formatSqlSafe` 方言选择（mysql/mariadb/postgres）、失败回落、`buildExportText` engine 透传 |

## 4. 无头浏览器 Smoke（Vite dev + 系统 Chrome / Playwright）

在 Vite dev（`http://127.0.0.1:5199`）上用 Playwright（系统 Chrome headless，`addInitScript` 注入最小 `window.sqldiff` IPC 桩，节点含 mysql/mariadb/postgres）执行真实交互：

| 断言 | 结果 |
|---|---|
| 节点行引擎标签渲染为 `MySQL` / `MariaDB` / `PostgreSQL` / `PostgreSQL` | ✅ |
| 新增节点弹窗：默认引擎 mysql、默认端口 3306 | ✅ |
| 切换 PostgreSQL → 端口自动 5432；切 MariaDB → 3306 | ✅ |
| 自定义端口 6543 后切换引擎 → 保持 6543 | ✅ |
| 保存调用 `nodes.create` 载荷含 `{ engine: 'postgres', port: 6543 }` | ✅ |
| 节点 hover Popover 显示「类型 → PostgreSQL」 | ✅ |
| A=MySQL / B=PostgreSQL：出现警告 `不支持跨引擎对比：MySQL ↔ PostgreSQL` | ✅ |
| 跨引擎点击对比：toast 同文案，`compare.run` 调用次数 0 | ✅ |
| 同引擎（PostgreSQL ↔ PostgreSQL）：警告消失，点击对比调用 `compare.run` 1 次并渲染任务卡（含 `orders`） | ✅ |
| 深/浅主题截图 | ✅ 4 张 |

截图（`.trellis/tasks/12-31-p1-multi-engine/screenshots/`）：

- `p1-1-dark-compare.png`（深色 · 同引擎 PG 对比结果任务卡）
- `p1-1-light-compare.png`（浅色 · 同引擎 PG 对比结果任务卡）
- `p1-1-dark-node-modal-engine.png`（深色 · 新增节点弹窗引擎下拉）
- `p1-1-light-node-modal-engine.png`（浅色 · 新增节点弹窗引擎下拉）

说明：smoke 使用的 IPC 桩为前端渲染验证，不连接任何真实数据库；`window.sqldiff` 与 Electron 的桥接签名在单元测试 `typecheck` 中已对齐。

## 5. 明确未实测项 / 已知限制

1. **真实数据库未实测**：当前环境没有 MariaDB / PostgreSQL 实例，也没有 Docker；因此以下均未做真实库联调，仅通过注入 fake pool/query rows 的契约测试与 golden 验证：
   - MariaDB 10.6+ 真实连接测试 / 结构+数据对比 / Preflight / 导出导入；
   - PostgreSQL 12+ 真实连接、SSH 隧道、`pg_catalog` 查询实际返回（不同版本 `format_type`/`pg_get_*def` 文本细节可能略有差异）、结构 diff 与数据对比、真实 `has_table_privilege`/`has_function_privilege` 返回。
2. **PostgreSQL Preflight 不支持**：`supportsPreflight=false`；主进程 `runPreflight` 与渲染层 store 均明确提示「Preflight/加速建议当前仅支持 MySQL 与 MariaDB」，不产出假报告、不崩溃。
3. **PostgreSQL 元数据范围约定**：P1 固定 `schema = public`（`PG_SCHEMA`），不处理其它 schema；物化视图不在表/视图清单内；`aggregate`/`window` 函数（`prokind a/w`）被过滤，不出现在函数清单；表注释/owner/权限/ACL 不在 DDL 中（忽略）。
4. **PostgreSQL 重载例程**：函数/过程按名称进 `DatabaseMetadata` 映射；同名多签名重载会在同一 key 冲突，生成的 `DROP FUNCTION "name";` 不带参数签名（真实重载场景需人工确认）。
5. **PostgreSQL 生成列/身份列变更**：identity 变化生成 `ADD GENERATED ... AS IDENTITY` / `DROP IDENTITY IF EXISTS`；生成列表达式变化不自动生成危险的列重建语句，只输出 `[需人工确认]` 注释。
6. **表定义解析失败兜底**：非常规 `CREATE TABLE` 文本无法解析为规范模型时，输出 `[需人工确认]` 注释而非危险 ALTER，避免误执行。
7. **PostgreSQL 可见性为保守探针**：批量查询表/视图 SELECT + 例程 EXECUTE 权限；任一被拒即 `partial`（下游按 A/B 交集收窄，单侧对象记入 `visibility.excluded`，不产生假 DROP）；查询失败 → `reliable:false`。未实现完整 PG 角色/继承权限解析。
8. **MariaDB 导出 provider**：DBeaver 复用 MySQL `provider: mysql` / `driver: mysql8`（PRD 允许）；DataGrip 使用 `mariadb` / `org.mariadb.jdbc.Driver` / `jdbc:mariadb://`。
9. **渲染层真实 Electron 进程**：本次 smoke 通过 Vite 预览 + stub IPC 完成，未启动 electron-builder 安装包验证 `pg` 在打包后主进程的动态 `import('pg')`（已通过 `npm run build` 的 CommonJS 编译校验）；真实打包 smoke 留待有安装环境时补测。
10. **SQL 格式化**：主进程 `sql.format` 已接受可选 engine（postgres→postgresql），渲染层 `formatSqlSafe` / `buildExportText` 已按引擎选方言；但历史上没有组件调用 `api.sql.format`（一直是本地 formatter），本次保持该现状，仅按当前对比引擎透传方言。
11. **旧 `nodes.json` 不主动回写 engine**：加载时缺失 engine 仍按 mysql 解析；新建/更新/导入后写入规范化 engine 字段（向后兼容旧文件与旧 Gist 文档）。
12. **数据对比无主键表**：PostgreSQL 沿用既有跳过策略（`no-pk` 并给出替代建议），未新增 PG 特有处理。

## 6. 建议 spec 更新要点（由主会话执行）

- 新增 `backend/engines.md` 契约：
  - `Engine = 'mysql' | 'mariadb' | 'postgres'`、`resolveEngine` 缺省 mysql、默认端口、Preflight 能力矩阵；
  - `NodeMeta.engine?: Engine` 全链路（`buildNodeMeta` 校验/缺省、非法值错误文案、切引擎清隧道、导入旧文件兼容、导出/Gist 透传）；
  - `EngineAdapter` 接口与 `getEngineAdapter` 分发；mysql/mariadb 复用 mysql2 路径；`ensureTunnel` 默认端口按引擎；
  - `pg-adapter` 只读 SQL 清单（全部 `SELECT pg_catalog ...`，schema 固定 public）、元数据规范化与 skipped 语义、连接错误码映射（`PG_AUTH` / `PG_DATABASE_NOT_FOUND` / `PG_TIMEOUT` / `PG_CONNECT`）、保守可见性探针；
  - 跨引擎拒绝文案 `不支持跨引擎对比：<A> ↔ <B>`（renderer store + 主进程 `compare.run` + `data.tables`/`data-run` 同文案）；
  - PostgreSQL 方言 diff 契约（`diffPgTable` / `diffPgRoutine`、`compareRun({ dialect })`、`classify`/`aspect`/`scenario` PG 动作派生）、数据 SQL/字面量/转义与行身份解析；
  - 测试要求与未实测项说明；Preflight 对 PG 的明确拒绝。
- 更新 `backend/index.md`（指南表新增 engines 行 + Pre-Dev Checklist 增加 engine 分发/跨引擎拒绝/导出按引擎项）。
- 更新 `backend/directory-structure.md`（`src-main/engines/*`、`src-core/engine.ts`、`src-core/dialects/*`）。
- 更新 `backend/database-guidelines.md`（PG 只读 SQL 清单、schema public 约定、PG 可见性保守语义、`data-fetch` 方言参数化）。
- 更新 `backend/error-handling.md`（PG 连接错误映射、PG Preflight 拒绝、跳过策略）。
- 更新 `backend/dbeaver-export.md` / `backend/datagrip-export.md`（按 engine 的 provider/driver/jdbc-url 规则，MariaDB 复用策略，非法 engine 校验）。
- 更新 `backend/preflight.md`（PostgreSQL 拒绝；Preflight 仅 MySQL/MariaDB 的能力矩阵）。
- 更新 `frontend/state-management.md`（节点 engine 字段/跨引擎拒绝不调用 IPC/Preflight PG 拦截/SQL 方言透传）。
- 更新 `frontend/component-guidelines.md`（NodeModal 引擎下拉与端口联动、节点行/Popover/槽位引擎标签、跨引擎警告样式）。
- 更新 `frontend/quality-guidelines.md`（多引擎冒烟清单与未实测项说明）。
- 开发日志：`docs/daily/2026-12-31_p1-multi-engine.md` + `docs/index.md` 索引（由主会话归档前完成）。
