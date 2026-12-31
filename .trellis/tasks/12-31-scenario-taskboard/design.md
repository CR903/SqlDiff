# Technical Design — 结构筛选任务板与场景脚本

## 1. Architecture & Boundaries

- **新增纯函数核心模块** `apps/desktop/src-core/scenario.ts`（浏览器/主进程双端安全，不依赖 Node API）：
  - 场景/规则类型与默认场景；
  - `DiffItem → (逻辑对象, 动作)` 派生；
  - 规则匹配、任务卡派生、所需 compare scope 推导；
  - 标签文案与校验/归一（供 localStorage 反序列化用）。
- **渲染层** `src-renderer/`：
  - `store.ts`：场景列表、选中场景 ID 持久化；`runCompare` 改由场景推导请求范围；新增按卡 Preflight 状态。
  - `App.tsx`：移除 `DiffTable`、`SqlPreview` 及旧过滤链；`CompareSlots` 增加场景选择与管理入口；新增 `ScenarioTaskBoard` / `TaskCard` / `ScenarioModal` / `ReviewPreviewModal`。
  - `styles.css`：布局改两栏、任务板横向卡片、左栏溢出修复。
- **不改主进程 / IPC**：`CompareRequest`、`CompareResult`、`PreflightReport`、`ReviewManifest` 契约不变；场景配置只在 renderer localStorage。
- **不改核心对比/Preflight/报告算法**：只消费既有 `DiffItem` / `CompareRequest` / manifest / preflight 入口。

## 2. Data Model & Contracts

### 2.1 场景与规则（`src-core/scenario.ts`）

```ts
export type ScenarioObject =
  | 'table' | 'column' | 'index' | 'view' | 'procedure' | 'function' | 'data';
export type ScenarioAction = 'add' | 'modify' | 'drop';
export interface ScenarioRule { id: string; object: ScenarioObject; action: ScenarioAction; }
export interface Scenario { id: string; name: string; rules: ScenarioRule[]; }
export interface ScenarioTaskCard {
  key: string;            // `${scenarioId}:${ruleId}`，稳定用于 Preflight 结果映射
  scenarioId: string;
  scenarioName: string;
  rule: ScenarioRule;
  items: DiffItem[];      // 已按规则匹配，保持输入顺序（items 已排序）
}
```

- 常量：`SCENARIO_OBJECTS`（含 label）、`SCENARIO_ACTIONS`（含 label）、`DEFAULT_SCENARIOS`。
- 默认场景（均可编辑/删除；`resetDefaultScenarios()` 恢复）：
  - 表变更：table add / modify / drop
  - 字段变更：column add / modify / drop
  - 索引变更：index add / drop
  - 视图变更：view add / modify / drop
  - 过程变更：procedure add / modify / drop
  - 函数变更：function add / modify / drop
  - 数据变更：data add / modify / drop
- 持久化校验 `normalizeScenarios(raw: unknown): Scenario[] | null`：非数组/结构不合法返回 `null`（调用方回落默认）；未知 object/action 丢弃；丢弃后无有效规则的场景丢弃；合法场景保留 id/name/rules；重复 id 去重。空数组是合法持久化结果（用户删光了场景），与解析失败 `null` 区分。
- 选中场景持久化：`resolveSelectedScenarioIds(ids, scenarios)` 过滤不存在 ID；未存过时默认全选。

### 2.2 对象/动作派生

- `scenarioObjectOf(item: DiffItem): ScenarioObject`：
  - `data` → `data`；`view`/`procedure`/`function` → 同名；
  - `table`：`aspects` 含 `column` → `column`；含 `index` 或 `primary` → `index`；否则 `table`（`aspects` 为空的旧数据按 `table`）。
- `scenarioActionOf(item: DiffItem): ScenarioAction`：
  - 数据：`dml` 优先（INSERT→add / UPDATE→modify / DELETE→drop），无 `dml` 时回退 `changeType` 映射；
  - `table` 且对象为 `column`：SQL 先判 `DROP COLUMN`→drop、`ADD COLUMN`→add、`CHANGE|MODIFY COLUMN`→modify，未识别回退 `changeType`；
  - `table` 且对象为 `index`：先判 `DROP (PRIMARY KEY|INDEX|KEY)`→drop、`ADD (PRIMARY KEY|UNIQUE ... INDEX|FULLTEXT|SPATIAL|INDEX|KEY)`→add，未识别回退 `changeType`；主键并入索引；
  - 其余（整表/视图/过程/函数）：`changeType` 映射 CREATE→add、DROP→drop、CHANGE→modify。
- 回退原则：任何无法解析的语句不会丢失，按 `changeType` 归入对应动作；每个 item 恒有唯一 `(object, action)`。
- 规则匹配 `itemsForRule(items, rule)` 用 `scenarioObjectOf`/`scenarioActionOf` 过滤；因唯一归类，不同规则之间不重叠（重复规则除外，编辑器保存时去重/禁止重复）。
- 任务卡派生：`buildScenarioTaskCards(items, scenarios, selectedIds)` 按场景配置顺序、规则配置顺序生成卡片（保留空卡片，用于展示无命中空态）。
- 范围推导：`requiredScopesForScenarios(scenarios, selectedIds): { scopes: ObjectType[]; includeData: boolean }`：
  - 遍历所选场景所有规则的 object：
    - table/column/index → `table`；
    - view/procedure/function → 对应；
    - data → `includeData = true`；
  - 去重并保持稳定顺序（table → view → procedure → function）；
  - 无规则/未选任何场景 → `{ scopes: [], includeData: false }`，store 拒绝并 toast。

### 2.3 标签

- 对象标签：表 / 字段 / 索引 / 视图 / 过程 / 函数 / 数据。
- 动作标签：新增 / 修改 / 删除。
- 规则卡片标题 = 动作 + 对象（如「新增字段」「修改索引」「删除数据」）；场景分组标题 = 场景名称。

## 3. Renderer State & Data Flow

### 3.1 Store (`src-renderer/store.ts`)

新增：
- `scenarios: Scenario[]`（初始化从 localStorage 读取，`normalizeScenarios`，失败回落 `DEFAULT_SCENARIOS`）；
- `selectedScenarioIds: string[]`（初始化读取后 `resolveSelectedScenarioIds`）；
- 动作：`toggleScenarioSelected(id)`、`setSelectedScenarioIds(ids)`、`saveScenario(scenario)`（新增/更新，均走可预测更新）、`duplicateScenario(id)`、`removeScenario(id)`、`resetScenarios()`；每次场景配置变更同步写 localStorage，并清空 `preflightResults`（避免规则改后旧报告错位）。
- 移除/停用旧状态：`scopes`、`includeData`、`toggleScope`、`toggleIncludeData`、`diffFilter`、`objectTypeFilter`、`aspectFilter`、`verbFilter`、`selectedId`、相关 setter/toggle（`DiffTable` 已移除；`tableFilter` 保留给 compare 请求与表名过滤）。
- `runCompare`：
  - 从 `scenarios + selectedScenarioIds` 计算 `{ scopes, includeData }`；
  - 守卫：无 A/B、无 selected scenario 或无任何规则 → toast 拒绝（保留原 A/B 提示；范围提示文案改为场景相关，如「请至少选择一个场景（含规则）再对比」）；
  - 构造 `CompareRequest`：`scopes: includeData ? [...scopes, 'data'] : scopes`、`includeData`、`tableFilter` 等沿用；
  - 实际执行范围文案 `ranScopes = [...scopes, ...(includeData ? ['data'] : [])].join('/')` 保持如实；
  - 三条路径（成功/demo/真实失败）都清空 `preflightResults: {}`、`preflightRunningKey: null`；
  - 成功路径继续写 `lastCompareRequest`、`items`、`stats`、`dataStatus`、`coverage`、`visibility`、`lastComboText` 等原有字段。
- Preflight 状态（替代旧 `lastPreflightResult` / `preflightRunning`）：
  - `preflightResults: Record<string, PreflightReport>`（key = task card key，仅内存不落盘）；
  - `preflightRunningKey: string | null`；
  - `runPreflight(cardKey, cardItems)`：门禁（非 running/comparing、真实比较、lastCompareRequest、目标 B 节点存在、cardItems 含 table 项）；调用 `api.preflight.run({ bId, items: cardItems.filter(i => i.objectType === 'table'), bAlias, bDatabase })`；成功写入 map，失败 toast；清 runningKey。
  - 导出报告：由组件把该卡 `PreflightReport` 传给导出 handler（文件名/序列化复用 `preflightFileNames` / `serializePreflight` / `preflightToExecutiveMarkdown` / `preflightToDetailMarkdown`）。

### 3.2 localStorage Keys

- `sqldiff.scenarios.v1`：`{ version: 1, scenarios: Scenario[] }`；
- `sqldiff.selectedScenarios.v1`：`{ version: 1, ids: string[] }`；
- 全部 try/catch；只存场景名称/规则，不存任何秘密或差异结果。沿用 `sqldiff.lastCombo` 的 renderer 持久化边界。

### 3.3 组件结构

- **`CompareSlots`**（改造）：
  - 保留 A/B 槽、交换/清空、表名过滤输入、对比/取消按钮、进度条、`compare-meta`；
  - 删除 `SCOPES` 范围复选框（表/视图/过程/函数/数据）；
  - 新增场景选择区：展示所有场景，多选勾选（checkbox/chip），显示每条规则数量或名称摘要；提供「管理场景」按钮打开 `ScenarioModal`；
  - `canRun = !comparing && !!slotA && !!slotB && selectedScenarioIds.length > 0 && selectedScenarios.some(s => s.rules.length > 0)`；
  - 提示文案：未选场景时提示「请选择至少一个场景」。
- **`DataSection`**：保留；渲染条件从 `includeData` 改为 `selectedScenarioIds` 推导出的 `needsData`（即所选场景含 data 规则）。其余 props/行为不变。
- **`ScenarioModal`**（新增，renderer-local UI 状态在 App）：
  - 场景列表 + 选中编辑；
  - 场景名输入；规则行（对象 select + 动作 select + 删除规则按钮）；添加规则按钮；
  - 新建场景 / 复制场景 / 删除场景 / 恢复默认 / 保存；
  - 保存前校验：名称非空（去重可提示）、至少 1 条规则、同一场景内不允许重复 `(object, action)`；错误内联显示；
  - 保存通过 store 动作落盘并 toast；关闭不清草稿由 Modal 内部 state 管理。
- **`ScenarioTaskBoard`**（新增）：
  - 输入：`cardsByScenario`（按场景分组）、`resultSource`、`lastCompareRequest`、`comparing`、`preflightResults`、`preflightRunningKey`、`effectiveItems`（已叠加 `suggestedSqlOverrides`）、`aName/bName`、回调（copy/export/review/preflight/exportPreflight/apply/revert suggestion）；
  - 空态：无对比结果/未选场景/对比失败时给明确提示（错误卡沿用既有 `resultError` 渲染）；
  - 每个场景一个分组标题（名称 + 规则数），下方 `.task-cards` 横向滚动容器；
  - 每个规则一张 `TaskCard`：
    - 标题（规则名）、命中条数 `items.length`、DROP 警示；
    - SQL 预览：限量 `TASK_SQL_PREVIEW_CAP = 30` 条高亮（`highlightSql` + `formatSqlSafe` 或 `buildExportText` 预览文本），超出提示「前 30 条预览，复制/导出含全部」；无命中显示空态；
    - 风险/回滚说明：可按卡内命中项去重展示（保留原 `riskBox` 信息，但限制高度/滚动，避免撑爆卡片）；
    - 操作行：复制、导出 .sql、审查、Preflight；
    - Preflight 区（若该卡有结果）：verdict 徽标 + 计数 + 导出 Preflight 报告按钮 + `PreflightSuggestions`（按卡结果过滤/应用到全局 `suggestedSqlOverrides`）。
  - 复用 `PreflightSuggestions` 但改为卡片内渲染（可加 `compact` 样式或复用现有 markup 放进卡片）。
- **`ReviewPreviewModal`**（新增，App-local state）：
  - 打开时由 App 用该卡 effective items 构建 manifest：`buildManifest({ result: { items: cardItems, stats: recountStats(cardItems), source: 'real', ...(dataStatus/coverage/visibility) }, request: lastCompareRequest, aAlias, bAlias, appVersion })`；
  - 显示标题（场景名 / 规则名）、`manifestToMarkdown(m)` 渲染（转义后 `<pre>` 文本，不注入 HTML）；
  - 按钮：导出 JSON + Markdown（`saveTextFiles` + `manifestFileNames`，复用现有 `handleExportManifest` 逻辑改为接受 manifest/别名参数）、关闭；
  - 门控：仅 `resultSource === 'real' && lastCompareRequest != null && !comparing`；demo 禁用按钮并说明原因。
- **`NodeLibrary` 溢出修复**：CSS 为主（见 §4）；无需改结构。
- **保留**：`NodeModal`、`ExportModal`、`LegacyImportModal`、`PreflightHistoryModal`、覆盖/授权明细卡、footer 状态栏、toast、⌘/Ctrl+Enter 对比快捷键、Preflight 历史入口。

### 3.4 删除/清理

- 移除 `DiffTable`、`SqlPreview`、旧 `SCOPES`/`DIFF_TABS`/`OBJ_CHIPS`、旧过滤链（`kwNow`/`searchIndex`/`byKw`/`byObj`/`byAspect`/`byTab`/`verbCounts`/`tabItems` 等）；`row-window.ts` 若不再被生产代码引用，可保留模块与单测（不做无谓删除）或评估清除；至少 App 不再 import 未使用符号。
- `SQL_PREVIEW_CAP` 改名/改为任务卡预览上限（30），保留性能注释。
- `effectiveItems`：全局 `items.map(apply override)` 作为所有卡片的统一来源（copy/export/review 均用 effective card items；Preflight 仍用原始 card items 以沿用现有门禁/分析口径）。

## 4. Layout & CSS

- `.layout`：`grid-template-columns: 280px minmax(0, 1fr);`（去掉第三列 380px）；删除/保留 `.pane-right` 未用样式可清。
- 左栏溢出：
  - `.pane-left { min-width: 0; }`
  - `.node-list { overflow-y: auto; overflow-x: hidden; min-width: 0; }`
  - `.node-card { min-width: 0; max-width: 100%; overflow: hidden; }`
  - `.node-meta, .node-sub, .node-alias { overflow-wrap: anywhere; word-break: break-word; }`（host 可见且不撑宽）
  - `.node-head` 允许缩小（`min-width: 0`），alias 可换行/省略；`.hist-row` 同样 `overflow-wrap:anywhere`。
- 主区：
  - `.pane-center { min-width: 0; overflow: hidden; }`，内部滚动由任务板负责；
  - `.task-board { flex: 1; overflow-y: auto; display:flex; flex-direction:column; gap:12px; min-height:0; }`
  - `.task-group { flex: none; }`；
  - `.task-cards { display:flex; gap:12px; overflow-x:auto; padding-bottom:4px; align-items:stretch; }`
  - `.task-card { flex: 0 0 380px; max-width: 380px; display:flex; flex-direction:column; gap:8px; }`
  - `.task-card .sql-view { max-height: 220px; overflow:auto; }`（或任务卡专用类）
  - `.task-card-actions { display:flex; gap:6px; flex-wrap:wrap; }`
  - 防止页面横向滚动：主区/卡片 `min-width:0`，SQL `word-break: break-all`（沿用现有 `.sql-view`）。
- 保留深色主题风格、现有 `.btn` / `.chip` / `.badge` 等复用。

## 5. Compatibility / Migration

- **数据兼容**：旧 localStorage 只有 `sqldiff.lastCombo`；新 key 不存在回落默认场景 + 默认全选。旧场景配置损坏不阻塞启动。
- **契约兼容**：`CompareRequest` 构造完全符合现有 schema（`scopes` 可为 `[]`，`includeData: true` 对应纯数据场景，与 `normalizeScopes` 的显式空语义一致）。
- **报告兼容**：manifest schema/版本不变；按卡构建时 `stats` 用 `recountStats(cardItems)` 重算，`request` 仍为上次真实请求，`items` 为该卡子集；覆盖/授权信息沿用整次比较的 `coverage/visibility`（报告里如实反映整次比较范围）。
- **Preflight 兼容**：主进程 `preflight.run` 入参/出参不变；renderer 仅把传入 items 改为卡内表级项并按键存 map；历史持久化路径不变（`PreflightHistoryModal` 继续读历史）。
- **旧代码清理**：旧 store 字段/旧组件删除后，更新单测（`store-scopes.test.ts` 改为场景驱动断言）与 e2e spec 选择器（`export-ui.spec.ts` 改为选场景→对比→卡上 Preflight/审查流程；受 env 控制默认 skip）。
- **spec 文档更新**：`.trellis/spec/frontend/index.md`、`component-guidelines.md`、`state-management.md`、`quality-guidelines.md` 中三栏/`SqlPreview`/`DiffTable`/旧过滤链描述改为两栏 + 场景任务板；`quality-guidelines.md` 的 manifest/preflight UI 流程指向新入口；`AGENTS.md` 开发日志门禁照常执行。

## 6. Trade-offs

- 场景配置放 localStorage 而非主进程：零 IPC 改动、离线可用；代价是不支持跨机器同步（明确 Out of Scope）。
- 规则动作按 SQL 文本解析：符合直觉，但需正则覆盖测试；无法识别回退 `changeType` 保证不丢项。
- 每规则一卡：卡片数量可能多，采用场景分组 + 每组横向滚动 + SQL 预览限量，避免性能与版面爆炸；复制/导出/审查按需算全量。
- 审查/Preflight 结果按卡隔离：用户可分别对表级卡操作；非表级明确禁用而非假装成功。
- 移除独立全局「导出审查报告 / 运行 Preflight」按钮：能力迁移到每张任务卡，保持 Preflight 历史入口在顶栏。
