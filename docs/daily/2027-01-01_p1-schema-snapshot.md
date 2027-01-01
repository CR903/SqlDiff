# 2027-01-01 p1-schema-snapshot

- **Trellis 任务**：`.trellis/tasks/12-31-p1-schema-snapshot/`
- **日期**：2027-01-01（任务创建于 2026-12-31）
- **类型**：feature（父任务 `12-31-p1-engineering-suite` 子任务 P1-2）

## 做了什么

- 新增 `src-core/metadata-types.ts`（`DatabaseMetadata`/`MetadataSnapshot` 纯类型共享，`metadata.ts` 重导出兼容）与 `src-core/snapshot.ts`：`SchemaSnapshot` v1（kind/version/id/name/createdAt/engine/source/metadata/visibility?/skipped?/serverVersion?）、`parseSnapshot` 严格校验（未知 kind/高版本提示升级/敏感字段名拒绝/非法 engine/source）、序列化、名称归一、标签、`CompareSource` 辅助；单测覆盖往返/校验/无秘密字段。
- 新增主进程 `src-main/snapshots.ts`：`userData/snapshots/<id>.json` 原子写，`list`（轻量 meta + `corruptCount`，损坏/高版本跳过不覆盖）、`get`、`capture`（复用 engine adapter `fetchMetadata`+`assessVisibility`，只读、finally 关池、失败不落盘、source 仅 alias/database/host/port）、`rename`（不改文件名）、`remove`、`import`（id 冲突生成新 id 不覆盖）；`preload.ts` 新增 `api.snapshots`，`main.ts` 注册 handlers；临时目录 + fake adapter 单测。
- 对比来源扩展：`CompareRequest` 新增可选 `aSource/bSource`（缺省由旧 `aId/bId` 构造，显式非法不回退）；`compare-run.ts` 支持 node/snapshot 解析（快照侧不建池/不访问 DB）；跨引擎拒绝、含 data 作用域+快照拒绝（文案「快照对比暂不支持数据对比，请选择仅结构场景或改用实时节点」）；快照缺 visibility 按 `reliable:false` 保守交集收窄（无假 CREATE/DROP）、`skipped` 并入 coverage；A/B 标签用节点别名或 `快照：<name>`；历史/`lastCombo` 兼容（快照槽写 null）；Preflight 仅两侧实时节点可用（任务卡禁用原因 + store 拦截）。
- 渲染层：`snapshot-modal.tsx`（列表/创建/重命名/删除确认/导入导出/空状态/损坏计数/同名提示）；Topbar 快照入口；`CompareSlots` A/B 来源切换（节点/快照下拉）、跨引擎与快照+数据提示并拦截 IPC；store 快照状态/actions/来源校验；样式仅 token、lucide 图标；无头 smoke 19+2 项断言 + 4 张深浅主题截图。
- 测试：新增 5 个测试文件 62 项（总 86 文件 / 1391 项）；spec 新增 `backend/snapshot.md` 并更新 backend/frontend 相关 spec。

## 为什么这么做

实时对比只能连接两个在线库；P1-2 用不含秘密的版本化 JSON 快照固化解构结果，支持离线/跨时间对比，并为 P1-3 CLI/CI 与 P1-9 快照历史提供格式基础。快照侧绝不需要数据库连接，数据对比明确拒绝而不是静默空结果；缺失授权信息时保守收窄避免假 DROP；快照只本地存储，不污染节点组合历史与 localStorage/Gist。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/metadata-types.ts` | 新建：纯 metadata 类型共享 |
| `apps/desktop/src-core/snapshot.ts` | 新建：快照 schema/解析/序列化/CompareSource 辅助 |
| `apps/desktop/src-core/{types,compare,compare-filter}.ts` | 修改：CompareSource/aSource/bSource、metadata 类型引用 |
| `apps/desktop/src-main/snapshots.ts` | 新建：快照存储/capture/import 等 |
| `apps/desktop/src-main/{compare-run,main,preload,metadata}.ts` | 修改：来源解析、IPC、类型重导出 |
| `apps/desktop/src-renderer/{snapshot-modal.tsx,store.ts,App.tsx,topbar.tsx,demo.ts,styles.css}` | 新建/修改：快照管理弹窗、来源切换、提示与样式 |
| `apps/desktop/tests/{core,main,renderer}/*` | 新建：5 个测试文件 62 项 |
| `.trellis/spec/backend/snapshot.md` 及 backend/frontend spec | 新建/修改：快照/来源契约与测试要求 |
| `.trellis/tasks/12-31-p1-schema-snapshot/` | verification + 4 张截图 |

## 踩到的坑

- **坑位**：快照槽位（A/B 选择快照）时 `assignNode`/`setSlot`/`swapSlots` 会把旧节点 id 写入 `sqldiff.lastCombo`，污染节点组合历史。
  **根因**：`lastCombo` 写入直接取槽 id，未区分来源类型。
  **通用解法**：`lastCombo` 只写节点来源槽 id，快照槽写 `null`；补回归测试。check 阶段发现并修复。
- **坑位**：点击快照对比产生的历史记录（无 `aId/bId`）原提示「节点已不存在」有误导性。
  **根因**：历史条目处理只按节点组合假设。
  **通用解法**：区分无节点组合条目，提示「不包含节点组合（如快照对比），仅展示」。
- **坑位**：外部导入/旧快照缺 `visibility` 时如果按不可靠为空处理，可能让单侧对象变成假 CREATE/DROP；导入含敏感字段的快照会破坏无秘密边界。
  **根因**：快照是外部文件，需不可信输入校验与保守语义。
  **通用解法**：解析严格拒绝敏感字段名；缺 visibility 按 `reliable:false` 走现有交集收窄；`skipped` 并入 coverage；不产生假 DROP/CREATE。已写入 `backend/snapshot.md`。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/backend/snapshot.md`（快照 schema/错误矩阵/存储/IPC/CompareSource/无秘密/保守收窄/Preflight 门控/测试与未实测）并更新 `backend/index.md`、`directory-structure.md`、`database-guidelines.md`、`error-handling.md`、`frontend/{state-management,component-guidelines,directory-structure,quality-guidelines}.md`；不另建知识文件

## 遗留 / 后续

- [ ] 真实 MySQL/MariaDB/PostgreSQL 快照采集与快照对比未实测（本机无 DB/Docker），仅 fake adapter/fixture 契约测试。
- [ ] 真实 Electron 端到端（preload 桥接、`userData/snapshots/` 真实落盘、系统保存对话框）未实测；smoke 为 Vite dev + stub IPC。
- [ ] 快照无行数据；表数据快照、快照云同步、大库压缩/分片留后续任务。
- [ ] Preflight 快照门控目前在 renderer 禁用+store 拦截；`preflight:run` IPC 本体未接收来源信息（后续可加纵深防御字段）。
- [ ] 下一步：P1-3 `p1-cli-ci`（CLI 与 CI schema drift 门禁；依赖本任务快照格式 + P1-1 引擎适配）。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 86 文件 / 1391 项全绿（新增 62 项；既有 1329 项零回归）
npm run build       # 通过
```

无头 Chrome（Vite dev + Playwright，stub IPC）：快照弹窗创建/重命名/删除/空状态/导入、列表大小与损坏计数/同名提示；A=快照↔B=节点与快照↔快照请求组装、跨引擎/数据+快照提示并拦截 IPC、节点↔节点旧路径零回归（发送 aId/bId + sources 并渲染任务卡）、localStorage 不含快照数据；4 张深浅主题截图见 `screenshots/`，详见 `verification.md`。

复核（trellis-check）：可提交；自查修复 lastCombo 快照槽污染（+回归测试）、历史无节点 id 提示、删除死代码，测试总数 1391。
