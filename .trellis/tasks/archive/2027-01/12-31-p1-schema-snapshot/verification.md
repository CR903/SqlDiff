# P1-2 离线 Schema 快照与快照对比验证报告

日期：2027-01-01 · 任务：`12-31-p1-schema-snapshot`

## 1. 门禁结果

在 `apps/desktop` 下执行：

| 门禁 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npm run typecheck` | ✅ 通过 |
| ESLint | `npm run lint` | ✅ 通过 |
| Vitest | `npm test` | ✅ **86 test files / 1391 tests** 全部通过（基线 81 文件 / 1329 项，零回归；新增 5 文件 / 62 项，含 trellis-check 补充的 lastCombo 回归 1 项） |
| Build | `npm run build` | ✅ 通过（`tsc --noEmit` + Vite renderer + `tsc -p tsconfig.main.json`） |

## 2. 实现范围清单

- **快照 core**：新增 `src-core/snapshot.ts`（`SNAPSHOT_KIND='sqldiff-schema-snapshot'`、`SNAPSHOT_VERSION=1`、`SchemaSnapshot`/`SnapshotMeta`/`SnapshotSourceInfo`/`SnapshotListResult`、`parseSnapshot`/`serializeSnapshot`/`normalizeSnapshotName`/`defaultSnapshotName`/`snapshotLabel`/`snapshotSourceOf`/`snapshotMetaOf`/`assertSnapshotHasNoSecrets`/`compareSourceOfNode`/`compareSourceOfSlot`/`requestSourceOf`/`requestHasSnapshot`、`SNAPSHOT_NO_DATA_MESSAGE`）。
  - 严格校验 kind / version / engine / metadata（四类 name→string|null）/ source / visibility / skipped；未知 kind、高版本（「快照版本过高（vN），请升级 SqlDiff」）、损坏 JSON、缺元数据、非法 engine/source/visibility/skipped 均有可读中文错误；只产出白名单字段，顶层与 source 含密码/私钥/口令/Token 字段直接拒绝。
  - 新增 `src-core/metadata-types.ts`（`DatabaseMetadata`/`MetadataSnapshot` 纯类型），`src-main/metadata.ts` 重导出保持既有 import 兼容；`core/compare`、`core/compare-filter`、`renderer/demo` 改用 core 类型。
- **CompareSource**：`src-core/types.ts` 新增 `CompareSource = {kind:'node';nodeId} | {kind:'snapshot';snapshotId}`，`CompareRequest` 新增可选 `aSource`/`bSource`（缺省由旧 `aId`/`bId` 构造 node source，旧调用零破坏）。
- **主进程存储与采集**：新增 `src-main/snapshots.ts`
  - `userData/snapshots/<id>.json`（目录自动创建、原子写 tmp+rename、id 字符集校验防路径穿越）；
  - `listSnapshots`（轻量 meta + `corruptCount`，损坏/高版本文件安全跳过且不覆盖/不删除）、`getSnapshot`、`renameSnapshot`（只改文件内 name）、`removeSnapshot`、`importSnapshot`（非法/冲突 id 生成新 id，绝不覆盖）、`captureSnapshot`（复用 P1-1 `getEngineAdapter`：`fetchMetadata` + `assessVisibility`，`finally` 关池，失败不落部分文件；source 仅 `nodeAlias/database/host/port`，不存 user/密码/私钥）；`MAX_CONCURRENCY=10`。
  - IPC `snapshots.list/get/capture/rename/delete/import`（`main.ts` 注册、`preload.ts` `api.snapshots` + 类型重导出）。
- **对比来源扩展**：`src-main/compare-run.ts`
  - `sideSourceOf` 解析显式来源或旧 `aId/bId`（显式非法直接拒绝不回退）；
  - 快照侧本地读文件（无网络/无数据库），节点侧仅该侧建池采集；快照侧同样应用表过滤；
  - 跨引擎在取适配器/建连前拒绝（同文案 `不支持跨引擎对比：A ↔ B`）；
  - 含 data 作用域且任一侧为快照 → 建连前拒绝 `快照对比暂不支持数据对比…`；
  - 快照缺失 `visibility` → 保守按 `{byDatabase:{}, reliable:false}` 走 `narrowToSharedVisibility` 交集收窄，不产生假 CREATE/DROP；快照 `skipped` 合并进 `coverage`；`source='real'`；
  - 历史条目 `aAlias/bAlias` 使用「快照：name」，节点 id 仅在 node 来源时写入（快照无 aId/bId）；快照 B 侧不重写 DEFINER（`targetUser` undefined）；
  - 旧 node↔node 路径（aId/bId）行为保持不变。
- **渲染层 store**（`src-renderer/store.ts`）
  - 状态：`snapshots`/`snapshotsCorruptCount`/`snapshotsLoading`、`slotKindA/B`、`slotSnapA/B`（节点路径仍用 `slotA/slotB`，不改旧语义）；快照状态仅在内存，不写 localStorage；
  - actions：`refreshSnapshots`/`createSnapshot`/`renameSnapshot`/`removeSnapshot`/`importSnapshotDoc`/`exportSnapshotJson`/`setSlotKind`/`setSlotSnapshot`；`assignNode`/`setSlot`/`swapSlots`/`clearSlots` 兼容来源；删除被选快照时清空槽引用；
  - `runCompare`：来源校验、跨引擎/数据+快照前置拒绝（不调 IPC）、组装 `aSource/bSource` 与空 `aId/bId`、标签用节点别名或「快照：name」、仅对 node 来源递增 useCount；
  - `refreshDataTables` 对快照来源提示不支持数据对比且不调 IPC；`runPreflight` 对含快照的 `lastCompareRequest` 拒绝（不调 IPC、不产假报告）。
- **UI**
  - 新增 `src-renderer/snapshot-modal.tsx`：快照列表（名称/引擎/来源/时间/对象计数/文件大小）、从节点创建（节点+名称+可选表过滤、默认名 `<alias>-<YYYYMMDD-HHmm>`、同名快照提示且允许重名）、行内重命名、删除确认、导出 JSON（走 `file.save`）、导入 JSON（解析失败不改配置）、空状态、损坏文件计数提示、错误提示。
  - `topbar.tsx` 左侧操作组新增「快照」入口（lucide `Camera`，aria-label/title，窄窗口标签自动隐藏）。
  - `App.tsx`：`Slot` 来源类型切换（节点/快照）+ 快照下拉 + 「管理快照」链接、槽显示快照标签/引擎/来源/日期；`CompareSlots` 跨引擎警告复用 `.compare-engine-warn`，新增快照+数据场景互斥提示、折叠摘要快照信息；任务卡/全屏卡/审查 manifest A/B 标签使用 `sourceLabelOf`（节点别名或「快照：name」）；`compareEngine` 兼容快照来源；`cardPreflightDisabledReason` 增加「快照对比不支持 Preflight」；首屏加载 `refreshSnapshots`。
  - `styles.css`：仅新增 token 样式（`.slot-head`/`.slot-kind-select`/`.snapshot-*`），深浅主题截图验证。

## 3. 新增测试矩阵（62 项）

| 测试文件 | 数量 | 覆盖 |
|---|---|---|
| `tests/core/snapshot.test.ts` | 19 | 合法往返/JSON 文本与对象/三引擎/未知字段丢弃；未知 kind、高版本 vs 非法版本、损坏 JSON、缺 id/name/createdAt/source/metadata、metadata/source/visibility/skipped 非法、非法 engine；敏感字段拒绝（source.password/sshPassword/privateKey/passphrase）与序列化无秘密；名称归一/控制字符/长度、默认名、label/sourceOf/metaOf、CompareSource helper 与快照检测 |
| `tests/main/snapshots.test.ts` | 11 | capture 字段/路径/无秘密/池关闭/跳过明细；采集失败不落盘；名称/节点/参数错误；PostgreSQL 节点 engine；list 缺失目录/损坏与高版本计数且不覆盖、排序；get 正常/不存在/非法 id/高版本/损坏；rename 保 id、非法名不改动；remove 幂等不影响其它；import 冲突/非法 id 生成新 id、非法文档/高版本/敏感字段拒绝 |
| `tests/main/compare-run-snapshot.test.ts` | 9 | snapshot↔snapshot 与直接 compareRun 一致、covereage/visibility/source、历史标签无节点 id；同一快照零差异；表过滤生效；skipped 合并；跨引擎拒绝不写历史；data scope/includeData 拒绝；快照缺失/来源非法/缺来源错误；缺失 visibility 保守收窄（无假 DROP，单/双缺失） |
| `tests/main/compare-run-snapshot-live.test.ts` | 8 | mock 引擎适配器：快照↔实时只对实时侧建池采集、结果/coverage/历史；快照缺 visibility 收窄；快照+实时 skipped 合并；跨引擎建连前拒绝；data+快照建连前拒绝；显式来源非法；旧 aId/bId 节点↔节点零回归与同节点拒绝 |
| `tests/renderer/store-snapshot.test.ts` | 15 | 列表刷新/失败保缓存；create/rename/remove/import/export 同步列表与槽清理；快照不写 localStorage；预览模式可读错误；槽来源切换/交换/清空/assignNode/拖拽回 node；上次组合（lastCombo）只记录节点来源；快照↔节点与快照↔快照请求组装与标签；跨引擎与数据+快照前置拒绝（IPC 0 次）；槽未选全；refreshDataTables 拒绝；Preflight 快照门控 + 实时节点不回归 |

### trellis-check 复核修复（2027-01-01）

- `src-renderer/store.ts`：`assignNode` / `setSlot` / `swapSlots` 的 `lastCombo` 持久化改为只写节点来源槽（快照槽写 `null`），避免把被快照槽隐藏的旧节点 id 误记为上次组合；补充 1 项回归测试。
- `src-renderer/App.tsx`：`restoreHistory` 对不含节点 id 的历史条目（快照对比）给出准确提示「该历史条目不包含节点组合（如快照对比），仅展示」，不再误报节点不存在。
- `src-main/snapshots.ts`：移除未被引用的 `getSnapshotJson` 死代码（导出走 `getSnapshot` + `serializeSnapshot`）。

## 4. 无头浏览器 Smoke（Vite dev + 系统 Chrome + stub IPC）

在 Vite dev（`http://127.0.0.1:5199`）上用 Playwright 启动系统 Chrome headless（`addInitScript` 注入含 3 节点 + 可变快照列表/对比桩的 `window.sqldiff`），执行真实鼠标/选择交互，共 **19 项断言全部通过**：

| 断言 | 结果 |
|---|---|
| 顶部栏「快照」打开管理弹窗；列表展示名称/引擎/来源/时间/对象计数 | ✅ |
| 从节点创建快照 → 列表新增行（名称归一/toast） | ✅ |
| 行内重命名 → 列表与 store 更新 | ✅ |
| 删除确认（dialog accept）→ 行移除 | ✅ |
| 全部删除后显示「暂无快照」空状态 | ✅ |
| 导入两份快照 JSON → 列表出现 `prod` + `imported-snap` | ✅ |
| 切换浅色/深色主题并截快照弹窗（两主题） | ✅ |
| A 槽切「快照」并选 `snap-prod`：槽显示「快照：prod-2026-12-31」+ MySQL + 来源 | ✅ |
| A 快照 / B 节点对比：调用 `compare.run` 1 次；请求 `aId=''`、`bId='n2'`、`aSource={snapshot}`、`bSource={node}` | ✅ |
| 上次组合标签显示「快照：prod-2026-12-31 → staging-验证库」，任务卡渲染 | ✅ |
| B 槽切快照并选 `imported-snap`：快照↔快照请求两侧 snapshot、`aId/bId=''` | ✅ |
| 勾选「数据变更」场景：出现「快照对比暂不支持数据对比…」警告；点击对比 toast 同文案且 IPC 不增加 | ✅ |
| B 槽切 PostgreSQL 节点：出现「不支持跨引擎对比：MySQL ↔ PostgreSQL」；点击对比被拦截（IPC 不增加） | ✅ |
| 浅色主题下快照↔快照对比截图 | ✅ |
| 节点↔节点旧路径仍发送 `aId='n1'` / `bId='n2'` + node sources 并渲染任务卡 | ✅ |
| localStorage 不含 `sqldiff-schema-snapshot` 内容且无快照列表键 | ✅ |

补充 smoke（快照列表大小/损坏提示/同名提示）：列表显示 `2.0 KB`、`corruptCount` 显示「检测到 N 个损坏或版本过高的快照文件」、输入同名快照时显示「已存在同名快照（允许重名，请留意区分）」，并重拍两主题快照弹窗截图。

截图（`.trellis/tasks/12-31-p1-schema-snapshot/screenshots/`）：

- `p1-2-dark-snapshot-modal.png`（深色 · 快照管理弹窗：列表/导入/创建区）
- `p1-2-light-snapshot-modal.png`（浅色 · 快照管理弹窗）
- `p1-2-dark-snapshot-compare.png`（深色 · A=快照 / B=MySQL 节点对比结果任务卡）
- `p1-2-light-snapshot-compare.png`（浅色 · 快照↔快照对比结果）

说明：smoke 的 IPC 桩仅用于前端渲染验证，不连接任何真实数据库；契约/类型由 `npm run typecheck` 与主进程单测对齐。

## 5. 明确未实测项 / 已知限制

1. **真实数据库未实测**：当前环境没有 MySQL/MariaDB/PostgreSQL 实例，也没有 Docker；`snapshots.capture` 的真实建连采集（含 PostgreSQL `pg` 适配器真实元数据）仅通过 fake adapter 契约测试验证，未做真实库快照采集/对比联调。
2. **真实 Electron 进程未实测**：smoke 通过 Vite dev + stub IPC 完成；`snapshots.*` IPC 通道的 Electron 端到端（preload 桥接、`userData/snapshots/` 真实落盘、系统保存对话框导出）留待有 Electron 环境时补测（`npm run build` 已编译 main/preload）。
3. **快照不含数据**：快照对比仅支持结构（表/列/索引/视图/例程）；含 data 作用域/`includeData` 时在渲染层与主进程均明确拒绝，不假装无差异。表数据快照留待后续任务。
4. **快照缺失 visibility**：导入的旧/外部快照没有 `visibility` 时按 `reliable:false` 最保守收窄（双方交集），单侧对象列入 `visibility.excluded`，不产生假 CREATE/DROP；这比实时库更保守，用户会看到「授权范围无法确认」提示。
5. **Preflight**：仅两侧为实时节点时可用；快照对比（含单侧快照）的任务卡 `Preflight` 按钮禁用并提示「快照对比不支持 Preflight」，store 前置拦截，不访问数据库、不产假报告。
6. **快照侧 DEFINER 归一**：快照来源不记录连接用户名（避免敏感信息）；快照作为 B 时 `compareRun` 不传 `targetUser`，保留来源 DDL 的 DEFINER。
7. **快照同步/云备份**：快照仅本地 `userData/snapshots/` 存储，不进入 Gist 配置同步、不写 localStorage；JSON 导入导出由用户手动经 `file.save` 完成（未实现自动备份）。
8. **快照体积**：完整 DDL 全量 JSON 落盘；列表仅返回轻量 meta（对象计数）避免一次载入大 metadata；未实现压缩/分片。
9. **快照名称**：重名允许（UI 无去重提示，PRD 允许）；`rename` 只改文件内 `name`，文件名保持 id 不变。
10. **快照导出文件名**：使用 `sqldiff_snapshot_<id>.json`（id 为安全字符），不直接使用用户名称避免非法文件名字符。

## 6. 建议 spec 更新要点（由主会话执行）

- 新增 `backend/snapshot.md` 契约：
  - `SchemaSnapshot` schema（kind/version/id/name/createdAt/engine/source/metadata/visibility?/skipped?/serverVersion?）、`SnapshotMeta` 轻量列表、错误文案（未知 kind / 高版本提示升级 / 缺元数据 / 敏感字段拒绝）；
  - 存储路径 `userData/snapshots/<id>.json`、原子写、id 安全字符集、list 损坏计数与 `sizeBytes`、rename 不改文件名、import 冲突重新生成 id（不覆盖）、无秘密边界（source 仅 alias/database/host/port，不含 user/密码/私钥/passphrase）；
  - IPC `snapshots.list/get/capture/rename/delete/import` 契约与 `capture` 复用引擎适配器（只读 `fetchMetadata`+`assessVisibility`，失败不落盘）；
  - 对比来源 `CompareSource`、`CompareRequest.aSource/bSource` 兼容语义、快照↔库/库↔快照/快照↔快照、跨引擎拒绝、data scope 拒绝文案、缺失 visibility 保守收窄、skipped/coverage 合并、历史标签与无节点 id、Preflight 仅实时节点可用；
  - 测试清单与未实测项。
- 更新 `backend/index.md`（指南表新增 snapshot 行 + Pre-Dev Checklist 增加快照来源/数据互斥/Preflight 门控/无秘密边界）。
- 更新 `backend/directory-structure.md`（`src-core/snapshot.ts`、`src-core/metadata-types.ts`、`src-main/snapshots.ts`、`src-renderer/snapshot-modal.tsx`）。
- 更新 `backend/database-guidelines.md`（快照采集只读边界与引擎适配器复用；快照无数据）。
- 更新 `backend/error-handling.md`（快照错误文案、跨引擎/数据互斥、Preflight 门控）。
- 更新 `frontend/state-management.md`（`snapshots`/`slotKindA/B`/`slotSnapA/B` 状态、快照不进 localStorage、来源校验、`lastCompareRequest` 含 sources）。
- 更新 `frontend/component-guidelines.md`（Topbar 快照入口、Slot 来源切换/快照下拉、SnapshotModal、快照数据互斥提示与 `.compare-engine-warn` 复用、`.snapshot-*` 样式）。
- 更新 `frontend/quality-guidelines.md`（P1-2 smoke 清单：弹窗 CRUD/空状态/导入、快照对比请求、跨引擎/数据提示、旧节点路径、localStorage 无快照、两主题截图；明确真实 DB/Electron 未实测）。
- 开发日志：`docs/daily/2027-01-01_p1-schema-snapshot.md` + `docs/index.md` 索引（由主会话归档前完成）。
