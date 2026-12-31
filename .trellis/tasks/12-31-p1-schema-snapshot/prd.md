# P1-2 离线 Schema 快照与快照对比

父任务：`12-31-p1-engineering-suite` · 批次：v0.3 · 依赖：P1-1 引擎适配（可实现为至少支持 MySQL/MariaDB；PostgreSQL 复用 adapter）。

## Goal

把一次结构采集固化为**不含秘密的版本化本地快照**，支持库 vs 库、快照 vs 库、快照 vs 快照的结构对比，复用现有任务板/SQL/审查导出管线；无数据库连接也可对两份快照生成 diff，为 P1-3 CLI/CI 与 P1-9 历史审计提供基础。

## Requirements

### 快照格式与存储
- 快照 JSON 版本化：`kind: 'sqldiff-schema-snapshot'`、`version: 1`、`id`、`name`、`createdAt`、`engine`（mysql/mariadb/postgres）、`source`（节点别名、数据库名、host/port 可脱敏；**绝不包含密码/私钥/passphrase/SSH 秘密**）、`metadata: DatabaseMetadata`（name→DDL）、`visibility?`（授权可见性评估）、`skipped?`（未取到对象明细）、可选 `serverVersion?`。
- 主进程存 `userData/snapshots/<id>.json`（原子写/目录自动创建）；IPC：`snapshots.list`、`get`、`capture(nodeId)`、`rename(id,name)`、`delete(id)`（或 `save/import` 可选）；`snapshot.capture` 复用 adapter 元数据采集（表过滤选项可复用；不做数据采集）。
- 校验：未知 `kind` / 高版本（`version > 1`）拒绝并给「快照由更新版本生成，请升级」；损坏 JSON 列表可容错跳过并提示，不得覆盖现有文件/污染配置；快照名必填、长度限制；重名允许但 UI 提示。
- 快照仅供本地使用，不自动上传/同步（可选同步列 P1-11 之后）。

### 快照对比来源
- 对比来源支持四种组合：库↔库（现有）、快照↔库、库↔快照、快照↔快照；结果进入现有 `compareRun` → 任务板/场景规则/SQL 导出/审查报告（任务板任务卡、复制/导出 .sql、审查 manifest 正常；Preflight 仅对实时库+对应引擎可用，快照侧不运行 Preflight 并明确提示）。
- 快照对比**结构**（表/列/索引/视图/例程）与实时对比一致（同一 `compareRun` 引擎/dialect）；**数据对比**：P1 快照不包含行数据，选择含 data 作用域的场景时明确提示「快照对比暂不支持数据对比」并阻止/忽略（不得假装无差异）；实时库对实时库数据对比保持现状。
- 使用快照时无需访问其原始数据库；引擎取快照 `engine`，与另一侧引擎不同则拒绝（`crossEngineMessage`）。
- 对比结果中 A/B 标签使用节点别名或快照名（如 `快照：prod-2026-12-31`），历史记录（现有 history.json）可记录别名。
- 快照侧授权/覆盖：快照携带 `visibility`/`skipped` 时按现有 `narrowToSharedVisibility`/`mergeCoverage` 语义处理；缺失时按不可靠/无跳过处理（保守，不产生假 DROP）。

### UI
- 顶部栏/节点库/对比区提供快照入口（具体位置见 design）：快照列表（名称、引擎、来源、创建时间、大小）、从节点创建快照（可选节点、名称）、重命名、删除（确认）、导入/导出快照 JSON（可选但建议，便于备份/CLI）；无快照时明确空状态。
- 对比配置区 A/B 来源可选择「节点」或「快照」；选中快照显示名称/引擎/来源，切换来源时保持另一侧；跨引擎提示；数据场景与快照互斥提示。
- 快照操作/错误以 toast/面板错误提示；快照数据仅从主进程 IPC 读，不进 localStorage（列表可缓存内存）。
- 深浅主题正常，使用现有 token、modal/列表样式与 lucide 图标。

### 约束
- 快照文件/导出不包含任何秘密；不把节点/秘密/历史/结果写入 localStorage。
- 快照格式为新增独立模块（`src-core/snapshot.ts`），不改变既有节点 `ExportJSON`、`nodes.json`、Gist 同步文档结构（P1-1 engine 字段除外）。
- 不执行生成 SQL；只读采集。
- 渲染层不 import 主进程/node 模块；IPC 同步更新 preload/main/类型。

## 验收标准

- [ ] `src-core/snapshot.ts`：快照类型/校验/序列化/解析/来源与标签 helper；单测覆盖合法/缺字段/未知 kind/高版本/损坏 JSON/非法 engine/名称校验/无秘密断言。
- [ ] 主进程 `snapshots.*` IPC 与存储：capture/list/get/rename/delete（+可选导入导出）落盘 `userData/snapshots/`，损坏文件安全忽略，不覆盖/不泄露秘密；单测用临时目录 + fake adapter。
- [ ] 对比来源扩展：库↔库行为零回归；快照↔快照、快照↔库均可生成结构 diff（单测用固定快照 vs fake/live metadata 或两份快照），任务板/SQL/审查导出正常；跨引擎拒绝；含 data 场景时明确提示且不伪装结果。
- [ ] 快照采集支持已实现引擎（MySQL/MariaDB 必测；PostgreSQL 复用 adapter，按 P1-1 实际支持情况验收）；表过滤选项（若实现）与元数据一致。
- [ ] UI：快照管理入口（创建/列表/重命名/删除/来源展示）与 A/B 来源选择可用；跨引擎/数据场景提示清晰；两主题截图与无头 smoke 记录。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全通过；spec 更新（新增 `backend/snapshot.md` 或对应契约文档并登记）；开发日志与索引完成。
