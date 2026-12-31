# 结构筛选任务板与场景脚本

## Goal

将结构差异筛选重构为「可配置场景 → 对比时选场景 → 任务板按规则出脚本」的工作流：用户按对象 × 动作配置场景，对比时多选场景自动推导对比范围，结果区以任务板横向卡片展示每个场景规则的 SQL 脚本，每张卡可复制 / 导出 / 审查 / Preflight；去掉右侧 SQL 预览栏与旧的差异筛选表，并修复左侧节点库横向滚动条。

## Background（已确认事实）

- 现有桌面端为三栏布局（`apps/desktop/src-renderer/App.tsx` + `styles.css`）：
  - 左栏 `NodeLibrary`：节点库（搜索 / 全部·历史·我的·常用 / 导入导出 / DBeaver / DataGrip）；
  - 中栏 `CompareSlots` + 可选 `DataSection` + `DiffTable`：A/B 槽、范围勾选（表/视图/过程/函数/数据）、表名过滤、对比按钮、差异表（Tab / 对象 / 切面 / 动词 / 关键字过滤）；
  - 右栏 `SqlPreview`：当前过滤结果的 SQL 预览 + 复制 / 导出 `.sql` + 风险说明 / 回滚建议。
- `DiffItem` 已有维度：`objectType`（table/view/procedure/function/data）、`changeType`（CREATE/DROP/CHANGE）、`aspects`（column/primary/index/table/routine/data）、`dml`（INSERT/DELETE/UPDATE）、`sql`（表级差异已拆为单语句，视图/过程/函数为原子条目）。
- 可复用能力：
  - 脚本：`src-renderer/sql.ts` 的 `buildExportText` / `copyText` / `saveTextFile` / `saveTextFiles` / `highlightSql`；
  - 审查报告：`src-core/manifest.ts` 的 `buildManifest` / `serializeManifest` / `manifestToMarkdown`（仅真实比较可导出，JSON+Markdown，数据行值脱敏，schema 不改）；
  - Preflight：`store.runPreflight()` + `src-core/preflight.ts`（v1 仅处理 `objectType === 'table'` 项，需真实比较 + `lastCompareRequest`，报告按卡隔离）；
  - 过滤：`src-core/compare-filter.ts` 的 `recountStats` 等纯函数。
- 项目当前没有“场景 / 任务板”概念，需要新增纯函数模块、状态和 UI。
- 左侧节点库 `host` 过长时会撑开卡片/列表，出现横向滚动条。
- 现有测试/文档中仍引用三栏布局与旧筛选（`store-scopes.test.ts`、`export-ui.spec.ts`、`.trellis/spec/frontend/*`），实现时需同步更新。

## Requirements

1. **场景配置**：支持配置多个场景，灵活可编辑。
   - 场景 = 名称 + 多条规则；规则 = 对象（单选）+ 动作（单选）。
   - 对象取值：表、字段、索引、视图、过程、函数、数据。
   - 动作取值：新增（create、add 等）、修改（modify、update 等）、删除（drop、delete 等）。
   - 支持新增 / 复制 / 编辑 / 删除场景，增删规则；内置默认场景并允许修改；配置本地持久化，可恢复默认。
2. **对比选场景**：对比时多选场景，场景驱动对比范围。
   - 移除现有「表 / 视图 / 过程 / 函数 / 数据」范围勾选。
   - 由所选场景规则自动推导 `CompareRequest.scopes` 与 `includeData` 的并集：
     - 表/字段/索引规则 → `table`；视图 → `view`；过程 → `procedure`；函数 → `function`；数据 → `includeData=true`。
   - 选中的数据规则触发数据对比，数据映射 / 阈值 / 分批等 `DataSection` 配置继续保留。
   - 未选任何场景（或所选场景无规则）时禁止对比并给出提示。
3. **规则命中口径**（按语句真实动作派生，已确认）：
   - 对象归类：表 = table 且切面 `table`；字段 = table 且切面 `column`；索引 = table 且切面 `index` 或 `primary`（主键归索引）；视图 / 过程 / 函数 / 数据按 `objectType`。
   - 动作归类：
     - 字段：`ADD COLUMN` → 新增；`MODIFY/CHANGE COLUMN` → 修改；`DROP COLUMN` → 删除；
     - 索引：`ADD INDEX/KEY/PRIMARY KEY` → 新增；`DROP INDEX/KEY/PRIMARY KEY` → 删除；
     - 表：`CREATE TABLE` → 新增；`DROP TABLE` → 删除；其余 `ALTER TABLE` → 修改；
     - 视图 / 过程 / 函数：`CREATE` → 新增；`DROP` → 删除；重建 / `CREATE OR REPLACE`（`changeType=CHANGE`）→ 修改；
     - 数据：`INSERT` → 新增；`UPDATE` → 修改；`DELETE` → 删除。
   - 同一差异项只归入一个对象 × 动作规则；不同规则不重叠。
4. **任务板展示**：
   - 去掉右侧 `SqlPreview` 右栏；去掉中央下方旧的 `DiffTable` 差异筛选表（Tab / 对象 / 切面 / 动词 chips）。
   - 对比完成后，中央下方改为任务板：按所选场景分组，场景内**每条规则一张任务卡**；卡片多时横向滚动选择。
   - 卡片展示：规则名（如「新增表」「修改字段」）、命中条数、SQL 预览（限量高亮，复制/导出仍为全量）、DROP 风险提示；无命中时展示空态。
   - 旧覆盖/授权盲区明细卡、状态栏、顶部 Preflight 历史入口保持可用。
5. **每卡操作**：每张任务卡的 SQL 脚本支持：
   - **复制**：复制该卡全量 SQL（沿用 `buildExportText` 头注释；含 DROP 时保留二次确认）；
   - **导出**：导出该卡全量 `.sql`（沿用保存对话框 / 浏览器回落）；
   - **审查**：仅真实比较可用；点击打开该卡审查报告预览弹窗，可再从弹窗导出 JSON + Markdown（复用 manifest 契约，范围收窄到该卡命中项；数据行值脱敏、无秘密）；
   - **Preflight**：每卡独立运行与保存结果，仅当该卡含表级 DDL（`objectType === 'table'`）时可运行；视图/过程/函数/数据卡禁用并提示「Preflight 仅支持表级 DDL」；结果展示 verdict 与导出 Preflight 报告（JSON + 结论 Markdown + 详细 Markdown）；原有加速建议（`PreflightSuggestions`）按卡结果保留可应用 / 可撤销能力。
   - demo 结果下审查与 Preflight 禁用（沿用 real-only 门禁）。
6. **左侧节点库溢出修复**：`host` 等长文本在卡片内换行/截断，`.node-list` 不出现横向滚动条，左栏 `min-width: 0`，卡片不被撑宽。
7. **交付约束**：创建并维护 Trellis 任务（本任务）；不新增/修改主进程 IPC 契约（场景配置仅 localStorage，安全内容，不含秘密）；不修改 manifest / Preflight 报告 schema。

## Acceptance Criteria

- [ ] **AC1 场景配置**：可新增/编辑/复制/删除场景及各条规则（对象 7 项 × 动作 3 项）；配置写入 localStorage 并刷新后保留；损坏/缺失配置回落默认场景；内置默认场景覆盖表/字段/索引/视图/过程/函数/数据；可恢复默认。
- [ ] **AC2 场景驱动对比**：对比卡展示场景多选并移除旧范围勾选；选定场景按并集推导 `scopes` 与 `includeData`（含纯数据场景 `scopes=[]` 合法）；未选场景拒绝运行并提示；数据场景自动展示数据映射区；所选场景 ID 持久化。
- [ ] **AC3 命中口径**：单元测试覆盖表/字段/索引/视图/过程/函数/数据 × 新增/修改/删除的映射（尤其 `ADD COLUMN`→新增、`DROP COLUMN`→删除、`CHANGE/MODIFY COLUMN`→修改、主键归索引、视图重建→修改、DML 三态映射），并验证 `itemsForRule` 不跨规则泄漏。
- [ ] **AC4 任务板布局**：右栏 `SqlPreview` 与旧 `DiffTable` 不再渲染；任务板按场景分组、每规则一张卡、卡多时横向滚动；布局为左栏 + 主区两栏且无页面横向溢出。
- [ ] **AC5 每卡操作**：复制/导出使用该卡全量去重后的 SQL 与头注释；审查按钮仅 real 可用，打开预览弹窗并可导出 JSON+MD（脱敏、无秘密、manifest schema 不变）；Preflight 按卡独立，仅含表级 DDL 的卡可运行，非表级卡禁用且有原因提示，结果按卡展示/导出；加速建议可应用/撤销；demo 下审查与 Preflight 禁用。
- [ ] **AC6 左栏溢出**：超长 host 节点卡片不撑宽左栏，节点列表无横向滚动条。
- [ ] **AC7 回归与门禁**：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全绿；相关 renderer/store 单测更新；`.trellis/spec/frontend/*` 等文档同步为两栏 + 场景任务板；`docs/daily/` 日志与索引按门禁补齐。

## Key Decisions

- 场景模型：内置预设 + 用户自定义（可增删改、可恢复默认），规则 = 对象单选 + 动作单选，localStorage 持久化。
- 卡片粒度：一个场景一组，场景内每条规则一张任务卡；卡片横向排列，多则横向滚动。
- 对比范围：场景驱动，移除旧范围勾选；`table/column/index` 规则映射到 `table` 范围，数据规则映射 `includeData`。
- 动作语义：按语句真实动作派生（不沿用 `changeType` 对 ALTER 的 CHANGE 归类）。
- 审查：弹窗预览 + 可导出，复用现有 manifest（JSON + Markdown），按卡收窄 items 并重算 stats；不改 schema。
- Preflight：每卡独立，仅表级 DDL 可运行；结果存 store 内存（不落盘），新对比清空。
- 场景配置仅存 renderer localStorage，不新增 IPC；不改变主进程对比/Preflight/报告契约。

## Out of Scope

- 场景配置的跨设备同步 / 导入导出 / 主进程文件持久化。
- Preflight 引擎对视图、过程、函数、数据 DML 的支持扩展。
- 在任务卡中执行 SQL、逐卡重新运行数据库对比、修改 manifest/Preflight schema。
- 旧 `DiffTable` 的筛选交互（Tab / 对象 / 切面 / 动词 chips）保留；这些由场景规则替代。

## Risks / Deferred

- 一次对比可能产生多个场景多张卡：卡片 SQL 预览必须限量高亮（沿用 `SQL_PREVIEW_CAP` 思路），复制/导出按需算全量，避免 3000+ 条 SQL 阻塞主线程。
- 场景规则匹配依赖语句文本动作解析：新增 `src-core/scenario.ts` 纯函数并单测锁住，无法识别的语句给出稳定回退（按 `changeType`），不静默丢失。
- 旧 E2E（`export-ui.spec.ts`）依赖旧按钮位置/文案，需在实现阶段同步为场景任务板流程；真正机 E2E 受环境变量控制，默认 skip。

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria. Technical design lives in `design.md`; execution checklist in `implement.md`.
