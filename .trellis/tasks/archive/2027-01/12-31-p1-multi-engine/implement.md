# 实施计划：P1-1 多引擎第一步

父任务：`12-31-p1-engineering-suite`。前置：无（P1 第一项）。建议按 2-3 个逻辑提交推进，保持 MySQL 零回归。

## 执行清单

1. **引擎核心**：新增 `src-core/engine.ts` + `tests/core/engine.test.ts`（归一/默认端口/标签/跨引擎消息/端口切换规则）。
2. **类型与节点全链路**：
   - `src-core/types.ts` `NodeMeta.engine?: Engine`；`src-main/main.ts` `buildNodeMeta`/`nodes.create/update/import` 校验与默认值；`loadNodes`/旧数据兼容。
   - `preload.ts` 输入类型；`store.ts` saveNode/import；`App.tsx` `NodeModal` 引擎下拉 + 端口联动 + `NodeInfoPopover`/节点行显示；A/B 槽与 `runCompare` 前跨引擎拒绝；`compare-run.ts` 主进程早校验拒绝。
   - 导出 JSON / Gist 同步透传 engine（验证旧文件无 engine 默认 mysql）。
3. **MariaDB**：`src-main/engines/{types,mysql-adapter}.ts` 复用现有 connection/metadata/grants/data-fetch/preflight；`ensureTunnel` 默认端口按引擎；main handlers 走 adapter 分发；DBeaver/DataGrip 导出按 engine；MariaDB 单测（fake）+ 既有 MySQL 测试全过。
4. **PostgreSQL 基础**：
   - `apps/desktop` 安装 `pg` + `@types/pg`（更新 package.json/lock）。
   - `src-main/engines/pg-adapter.ts`：池/连接测试/SSH 隧道/错误映射/元数据规范化（表/列/约束/索引/视图/函数/过程，`skipped` 容错，保守可见性）+ fake pool 单测。
   - `preflight:run` PG 拒绝提示；`sql.format` engine 方言；`data.tables` PG 表清单。
5. **PostgreSQL diff/数据/导出**：
   - `src-core/dialects/`：PG 表模型解析与 `diffPgTable`、PG 例程/视图 diff、方言 SQL（quote/分页/计数/DML 转义）；`compareRun` dialect 选项与 `classify`/`scenario` 动作适配；golden 单测。
   - `data-fetch.ts`/`data-run.ts` 按 engine 生成 SQL；`data-diff` DML 转义按方言。
   - DBeaver/DataGrip 导出 PG/MariaDB 适配与测试。
6. **验证**：
   - `cd apps/desktop && npm run typecheck && npm run lint && npm test && npm run build`。
   - 无头浏览器 smoke：引擎下拉与端口联动、节点卡/Popover、跨引擎拒绝、同引擎 demo 对比、深/浅主题截图写 `verification.md`。
   - 可选：本地/Docker MariaDB 与 PostgreSQL 真实连接/对比 smoke（若可用则记录；不可用则在 `verification.md` 明确未实测项）。
   - 秘密/安全核查：导出与日志无密码/私钥；PG 只读查询均 `SELECT`/catalog；不执行生成 SQL。
7. **spec 与收尾**：新增 `backend/engines.md` 并在 `backend/index.md`/`directory-structure.md` 登记；更新 database/export/frontend spec；写 `docs/daily/YYYY-MM-DD_p1-multi-engine.md` + `docs/index.md`；`task.py archive`。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 回滚点

- 引擎核心/节点字段与 UI 一个 commit；MariaDB/adapter 分发一个 commit；PostgreSQL driver + diff/data/export 一个 commit；可分别 revert。
- 任何阶段破坏 MySQL 既有测试即回退该阶段修改后重做；不改动既有 `diff.ts` MySQL 输出、`metadata.ts` MySQL SQL、`preflight-*` MySQL 行为。
- 若真实 PG/MariaDB 环境不可用，不阻塞基于 fake 的契约验收，但须在 `verification.md` 列明未实测范围，且不得宣称真实库已验证。
