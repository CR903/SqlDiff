# Implementation Plan — 结构筛选任务板与场景脚本

## Preconditions

- 状态：planning，等待用户审阅最终规划摘要并明确批准后方可 `python3 ./.trellis/scripts/task.py start`。
- 实施前读取：`.trellis/spec/frontend/index.md`、`component-guidelines.md`、`state-management.md`、`type-safety.md`、`quality-guidelines.md`、`.trellis/spec/backend/manifest-export.md`、`preflight.md`。

## Ordered Checklist

### 1. Core 场景纯函数模块（无 UI 依赖）

- [ ] 新建 `apps/desktop/src-core/scenario.ts`：
  - 类型 `ScenarioObject` / `ScenarioAction` / `ScenarioRule` / `Scenario` / `ScenarioTaskCard`；
  - `SCENARIO_OBJECTS` / `SCENARIO_ACTIONS` 带 label；`DEFAULT_SCENARIOS`（表/字段/索引/视图/过程/函数/数据 7 组，动作按 add/modify/drop）；
  - `scenarioObjectOf`、`scenarioActionOf`（列/索引解析动作，回退 `changeType`；数据映射 dml）；
  - `itemsForRule`、`buildScenarioTaskCards`、`requiredScopesForScenarios`、`ruleLabel`、`scenarioSummary`；
  - `normalizeScenarios`、`resolveSelectedScenarioIds`、`createScenarioId`/`createRuleId`（稳定无碰撞 id 工具，可注入随机/时间或纯函数前缀）。
- [ ] 新建 `apps/desktop/tests/core/scenario.test.ts`：
  - 覆盖对象归类（table/column/index/primary/view/procedure/function/data）；
  - 覆盖动作归类（CREATE/DROP TABLE、ADD/DROP/CHANGE/MODIFY COLUMN、ADD/DROP INDEX、ADD/DROP PRIMARY KEY、视图/过程/函数 create/change/drop、DML INSERT/UPDATE/DELETE、未识别语句回退）；
  - 规则匹配不跨规则、空规则/重复规则处理；
  - `buildScenarioTaskCards` 顺序与空卡保留；
  - `requiredScopesForScenarios` 并集去重、纯数据场景、未选场景；
  - `normalizeScenarios` 合法/损坏/空数组/未知枚举/重复 id。

### 2. Store 改造

- [ ] `apps/desktop/src-renderer/store.ts`：
  - 引入 `src-core/scenario.ts`；移除旧 `scopes/includeData/diffFilter/objectTypeFilter/aspectFilter/verbFilter/selectedId` 及相关动作（确认无剩余引用；`tableFilter` 保留）。
  - 新增 `scenarios`、`selectedScenarioIds` 初始化（localStorage 读取 + fallback/default 全选）及持久化 helper（`sqldiff.scenarios.v1`、`sqldiff.selectedScenarios.v1`，try/catch）；
  - 新增场景动作：`toggleScenarioSelected`、`setSelectedScenarioIds`、`saveScenario`、`duplicateScenario`、`removeScenario`、`resetScenarios`；变更时写 localStorage、清空 `preflightResults` / `preflightRunningKey`；
  - `runCompare` 改为场景驱动范围推导；无场景/无规则拒绝并 toast；成功/demo/失败三分支清空 `preflightResults`、`preflightRunningKey`；
  - 用 `preflightResults: Record<string, PreflightReport>` + `preflightRunningKey` 替换 `lastPreflightResult`/`preflightRunning`；改造 `runPreflight(cardKey, cardItems)` 按卡表级项运行与存结果；
  - 保留 `lastComboText`、result source/coverage/visibility/resultError、data 配置与 `refreshDataTables` 等既有行为。
- [ ] 更新 `apps/desktop/tests/renderer/store-scopes.test.ts`（改名或改造为场景驱动断言）：
  - 无选中场景/无规则 → 拒绝；
  - 仅数据场景 → `scopes=[]`、`includeData=true` 放行；
  - 多场景并集（如字段 + 视图 + 数据）→ 请求 `scopes` 正确、includeData true、ranScopes 文案如实；
  - 新对比清空 `preflightResults`/`preflightRunningKey`；
  - 场景 CRUD 持久化与损坏回落（可 mock localStorage）。
- [ ] 更新 `apps/desktop/tests/renderer/store-source-split.test.ts` 等引用旧字段的测试。
- [ ] 新增按卡 Preflight store 单测（stub `api.preflight.run`）：仅表级项传入、按 cardKey 写入、无表级项拒绝、失败 toast、清 runningKey。

### 3. Renderer UI 重构（App.tsx + styles.css）

- [ ] `CompareSlots`：删除 `SCOPES` 范围勾选；新增场景多选区（勾选场景名 + 规则数摘要）与「管理场景」按钮；`canRun` 基于选中场景；未选提示；保留 A/B/表名过滤/进度/取消/快捷键。
- [ ] 新增 `ScenarioModal`：场景列表、名称、规则行（对象/动作 select + 删除）、添加规则、新建/复制/删除/恢复默认/保存；校验（名称非空、至少 1 规则、禁止同场景重复对象×动作）；渲染错误与成功 toast；renderer-local state 放 `App`。
- [ ] 新增 `ScenarioTaskBoard` + `TaskCard`：
  - 按 `buildScenarioTaskCards` 分组；`.task-cards` 横向滚动；
  - 卡片标题（规则标签）、命中数、DROP 警示、限量 SQL 预览（`highlightSql`，30 条上限）、空态、风险/回滚摘要（限高滚动）；
  - 操作：复制（`copyText` + `buildExportText`，含 DROP confirm，全量 effective items）、导出 `.sql`（`saveTextFile`，文件名含规则/场景信息）、审查（打开预览弹窗）、Preflight（门控：卡内 table 项 + real + lastCompareRequest + !comparing + !preflightRunningKey；非表级禁用并给原因 tooltip）；
  - 卡内 Preflight verdict + 导出 Preflight 报告按钮 + `PreflightSuggestions`（复用并适配卡片内展示，应用到全局 `suggestedSqlOverrides`）。
- [ ] 新增 `ReviewPreviewModal`：标题（场景/规则）、`manifestToMarkdown` 预览（文本节点渲染，不注入 raw HTML）、导出 JSON+MD（`saveTextFiles` + `manifestFileNames`）、关闭；仅 real 可打开；按卡 effective items 构建 manifest（`recountStats` 重算 stats，request 用上次真实请求，coverage/visibility/dataStatus 沿用）。
- [ ] 移除 `DiffTable`、`SqlPreview`、旧过滤链与未使用 imports/常量（`SCOPES`/`DIFF_TABS`/`OBJ_CHIPS`/旧 `PreflightSuggestions` 调用位置等）；`effectiveItems` 统一 `suggestedSqlOverrides`；`DataSection` 显示条件改为 `needsData`（所选场景含 data 规则）。
- [ ] 保留覆盖/授权明细卡、footer、Preflight 历史弹窗、NodeModal/ExportModal/LegacyImportModal、toast。
- [ ] `styles.css`：
  - `.layout` 两栏 `280px minmax(0, 1fr)`；主区 `min-width:0`；
  - 任务板/分组/横向卡片/卡片内 SQL 限高；
  - 左栏溢出修复（`.pane-left`/`.node-list`/`.node-card`/`.node-meta`/`.node-sub`/`.node-alias`/`.hist-row` 的 min-width:0、overflow-x:hidden、overflow-wrap:anywhere）。
- [ ] 检查复制/导出/审查/Preflight 对 demo 与真实比较的门禁与原行为一致；确认 `window.confirm`、toast、保存对话框回落路径未回归。

### 4. E2E 与文档同步

- [ ] 更新 `apps/desktop/e2e/specs/export-ui.spec.ts`（选场景 → 对比 → 卡上运行 Preflight/导出 → 审查预览导出）及其他引用旧 UI 的选择器；无真机 env 时保持 skip。
- [ ] 更新 `.trellis/spec/frontend/index.md`、`component-guidelines.md`、`state-management.md`、`quality-guidelines.md`（去掉三栏/SqlPreview/DiffTable 描述，写入两栏 + 场景任务板 + 按卡 Preflight/审查规则）。
- [ ] 写开发日志 `docs/daily/2026-12-31_scenario-taskboard.md` 并更新 `docs/index.md`（归档门禁前必须完成）。

## Validation Commands

在 `apps/desktop` 下执行：

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

- 观察基线：当前单元测试（改前）全绿；改后新增/更新测试必须全绿。
- 手动/CDP 检查：场景增删改与刷新保留；多选场景驱动范围；任务板横向滚动；长 host 无横向滚动条；卡片复制/导出/审查预览+导出/Preflight/建议应用与撤销；demo 门禁；覆盖/授权 footer 与 Preflight 历史入口。

## Review Gates & Rollback

- Review gate 1（核模块完成后）：`scenario.ts` 单测覆盖全部动作映射与范围推导，再进入 store。
- Review gate 2（store 完成后）：场景持久化、runCompare 三分支清状态、按卡 preflight 单测全绿，再改 UI。
- Review gate 3（UI 完成后）：typecheck/lint/test/build 全绿 + 手动/CDP 走查 + spec 更新 + 日志门禁，再提交。
- 回滚点：`scenario.ts` 与 store 改造、UI 改造分别独立提交；若 UI 出现阻断，可先回滚 UI 提交而不动 core/store；旧 `DiffTable`/`SqlPreview` 组件可从 git 历史恢复。

## Follow-ups Before `task.py start`

- 用户审阅最终规划摘要并明确批准。
- 确认 `implement.jsonl` / `check.jsonl` 已含真实 spec/research 条目（非占位）。
