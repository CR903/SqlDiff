# 2027-01-01 p1-multi-engine

- **Trellis 任务**：`.trellis/tasks/12-31-p1-multi-engine/`
- **日期**：2027-01-01（任务创建于 2026-12-31）
- **类型**：feature（父任务 `12-31-p1-engineering-suite` 子任务 P1-1）

## 做了什么

- 新增 `src-core/engine.ts`：`Engine = 'mysql' | 'mariadb' | 'postgres'`、默认 mysql、归一/默认端口（3306/5432）/标签/同引擎校验/跨引擎提示文案/切引擎端口联动/格式化方言映射；`NodeMeta.engine?: Engine` 全链路（旧数据缺省 mysql，创建/更新/导入校验与导出/Gist 透传）。
- 新增 `src-main/engines/` 适配层：`mysql-adapter`（MariaDB 复用 mysql2 路径）、`pg-adapter`（`pg` 驱动、SSH 隧道复用、`pg_catalog` 只读元数据规范化 DDL、保守可见性、错误映射脱敏）、`getEngineAdapter` 分发；`connection.ts` 隧道默认端口按引擎；main handlers（节点测试/连通测试/compare/data.tables/preflight/sql.format）按引擎分发；PG Preflight 明确拒绝。
- 新增 `src-core/dialects/`：PostgreSQL 方言表 DDL 解析与 `diffPgTable`、视图/函数/过程 diff；`compare.ts` 支持 `dialect` 选项（默认 mysql 零回归）；`classify`/`scenario` 补齐 PG 语句动作派生；数据对比 SQL/分页/计数/PK 条件/DML 转义按引擎参数化（MySQL 默认输出逐字不变）。
- 导出适配：DBeaver/DataGrip 按 engine 输出 provider/JDBC/driver（无秘密、确定性）；`sql.format` 按引擎选方言；`test` 新增 10 个文件 109 项（总 81 文件/1329 项）。无头 smoke 覆盖引擎下拉/端口联动、节点/Popover 引擎标签、跨引擎拒绝（0 次 IPC）、同引擎 PG 对比渲染与两主题截图。
- 更新 spec：新增 `backend/engines.md` 并更新 `backend/{index,directory-structure,database-guidelines,error-handling,dbeaver-export,datagrip-export,preflight}.md` 与 `frontend/{state-management,component-guidelines,quality-guidelines}.md`。

## 为什么这么做

原实现从连接、元数据、diff、数据分页到 Preflight/导出全部写死 MySQL；直接把 MySQL 逻辑改造成多引擎风险高。因此保留既有 MySQL 路径与输出不变（`diff.ts` 零改动），MariaDB 复用 mysql2 同语义路径，PostgreSQL 走独立 adapter + PG 方言 diff/数据 SQL；renderer 与主进程双重校验跨引擎，避免任何跨引擎连接/采集。真实 MariaDB/PostgreSQL 因本机无实例/Docker 未实测，已明确记录。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/engine.ts` | 新建：引擎注册表与纯逻辑 |
| `apps/desktop/src-core/dialects/*` | 新建：方言 SQL / PostgreSQL 表与例程 diff |
| `apps/desktop/src-main/engines/*` | 新建：EngineAdapter、mysql/mariadb、PostgreSQL 适配器 |
| `apps/desktop/src-core/{types,classify,compare,scenario,data-diff,data-pk}.ts` | 修改：engine 字段与方言/PG 支持（MySQL 默认路径不变） |
| `apps/desktop/src-main/{connection,metadata,compare-run,data-fetch,data-run,preflight-run,main,preload}.ts` | 修改：引擎分发、隧道默认端口、PG 拒绝/错误映射 |
| `apps/desktop/src-main/converters/{dbeaver,datagrip}.ts` | 修改：多引擎导出适配 |
| `apps/desktop/src-renderer/{App,store,sql}.ts` + `styles.css` | 修改：引擎下拉/端口联动/标签/跨引擎拒绝/PG Preflight 拦截/方言格式化 |
| `apps/desktop/package.json` / `package-lock.json` | 修改：新增 `pg` 与 `@types/pg` |
| `apps/desktop/tests/{core,main,converters,renderer}/*` | 新建：10 个测试文件 109 项 |
| `.trellis/spec/**` | 新增 `backend/engines.md`，更新 10 个 spec |
| `.trellis/tasks/12-31-p1-multi-engine/` | verification + 4 张 smoke 截图 |

## 踩到的坑

- **坑位**：PostgreSQL 生成列/身份列变更、无法解析的规范 `CREATE TABLE` 若盲目生成 `ALTER` 可能产生危险/错误语句。
  **根因**：DDL 文本解析覆盖有限，PG 类型/identity/生成列语义复杂。
  **通用解法**：无法安全生成时只输出 `-- [需人工确认]` 注释，不猜测 ALTER；类型变更附人工确认注释；check 阶段补齐该注释并补测试。已写入 `backend/engines.md`。
- **坑位**：MySQL 现有输出/Diff 若被方言重构影响会破坏既有 golden/用户交付物。
  **根因**：diff.ts 历史输出是契约（任务卡/审查/导出依赖）。
  **通用解法**：MySQL 路径保持不变，新增 PG 方言模块与 `dialect` 选项（默认 mysql）；以全量既有测试零回归作为硬门禁。
- **坑位**：跨引擎若只在 UI 拦截，渲染层异常或直接调用 IPC 仍可能触发连接；PG Preflight 若不拦截会走 MySQL SHOW GRANTS 采集。
  **根因**：校验点单一、主进程默认按 MySQL 采集。
  **通用解法**：renderer 与主进程双重拒绝（同文案、建连前），PG Preflight 主进程 + store 双重拦截；已写入 `backend/engines.md` 契约与测试。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/backend/engines.md`（Engine/Adapter/Dialect 契约、PG 只读 SQL 清单与限制、错误矩阵、测试要求、Wrong/Correct）并更新 backend/frontend 相关 spec；不另建知识文件

## 遗留 / 后续

- [ ] 真实 MariaDB 10.6+ / PostgreSQL 12+ 连接、SSH 隧道、`pg_catalog` 实际返回与权限探针未实测（本机无 DB/Docker）；需后续有环境时补联调并更新验证记录。
- [ ] PostgreSQL 仅覆盖 `schema=public`；聚合/窗口函数、物化视图、表注释/owner 忽略；同名重载例程按名称匹配有限制；生成列/无法解析 DDL 需人工确认。
- [ ] PostgreSQL Preflight/加速建议与规则矩阵留 P1-7（`p1-preflight-rules`）。
- [ ] 打包后 Electron 主进程动态 `import('pg')` 的安装包 smoke 未执行。
- [ ] 下一步：P1-2 `p1-schema-snapshot`（依赖本任务引擎适配，已具备 planning 文档）。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 81 文件 / 1329 项全绿（新增 10 文件 109 项；既有 MySQL 零回归）
npm run build       # 通过
```

无头 Chrome（Vite dev + Playwright，stub IPC）：节点行/Popover 引擎标签、NodeModal 引擎下拉默认 mysql/3306、切 postgres→5432 / MariaDB→3306、自定义端口 6543 保留、保存载荷含 engine/port、跨引擎警告与点击对比 toast 同文案且 `compare.run` 0 次、同引擎 PG 对比调用 1 次并渲染任务卡、深浅主题 4 张截图（`screenshots/`）；详见 `verification.md`。

复核（trellis-check）：可提交；自查补齐 PG 类型变更 `[需人工确认]` 注释与断言、去除 A/B 槽重复引擎标签、补旧数据 `isNodeMeta`/默认端口契约断言（总 1329 项）。
