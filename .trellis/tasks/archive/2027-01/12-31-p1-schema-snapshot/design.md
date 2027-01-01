# 设计：P1-2 离线 Schema 快照与快照对比

父设计见 `.trellis/tasks/12-31-p1-engineering-suite/design.md` §2.2。

## 1. 快照格式（`src-core/snapshot.ts`，新增，纯逻辑）

```ts
export const SNAPSHOT_KIND = 'sqldiff-schema-snapshot';
export const SNAPSHOT_VERSION = 1;
export interface SnapshotSourceInfo { nodeAlias?: string; database: string; host?: string; port?: number }
export interface SchemaSnapshot {
  kind: typeof SNAPSHOT_KIND;
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  engine: Engine;
  source: SnapshotSourceInfo;
  metadata: DatabaseMetadata;           // tables/views/procedures/functions：name → DDL
  visibility?: VisibilityAssessment;    // 采集时的授权可见性（可缺省）
  skipped?: CoverageSkip[];
  serverVersion?: string;
}
export function parseSnapshot(raw: unknown): SchemaSnapshot;      // 严格校验：kind/version/engine/metadata 结构；高版本错误区分
export function serializeSnapshot(s: SchemaSnapshot): string;
export function normalizeSnapshotName(raw: unknown): string;       // trim、非空、长度 ≤ 80、去控制字符
export function snapshotLabel(s: Pick<SchemaSnapshot,'name'>): string; // 「快照：name」
export function snapshotSourceOf(s: SchemaSnapshot): CompareSource;
export function assertSnapshotHasNoSecrets(s: SchemaSnapshot): void; // 可选扫描 metadata 不含密码字段？（不存 Secret 字段，source 仅 alias/host/port）
```

- `DatabaseMetadata` 来自现有 `src-main/metadata.ts`，P1-2 需把它（或纯类型副本）移入 `src-core` 或由 snapshot 模块直接声明同名结构（避免 renderer/main 循环依赖）；方案：`src-core/metadata-types.ts` 定义 `DatabaseMetadata`/`MetadataSnapshot` 等纯类型，main/renderer 共享；实际实现可先 type-only 引用并保持单一源。
- `CompareSource`：`{ kind: 'node'; nodeId: string } | { kind: 'snapshot'; snapshotId: string }`（定义在 `src-core/snapshot.ts` 或 `src-core/types.ts`；设计选择放 snapshot.ts 并在 types 中 re-export，避免破坏旧类型）。
- 非法输入错误：`SnapshotParseError`（或复用 `Error` 带中文消息）：「快照文件格式无效」「快照版本过高（vN），请升级 SqlDiff」「快照缺少元数据」。

## 2. 主进程存储与 IPC（`src-main/snapshots.ts`）

- 目录 `path.join(userDataDir, 'snapshots')`；文件名 `<safeId>.json`（id 由 `randomUUID()`；对 rename 只改文件内 name，不重命名文件，避免路径问题）；列表扫描 `*.json`，逐个 parse，损坏条目跳过并记录 `corruptCount`（IPC 返回 `{ items, corruptCount }` 或在 list 结果中带 warning）。
- 原子写：写 `<file>.tmp` 后 `fs.renameSync`；写前确保目录存在。
- IPC `api.snapshots`（preload.ts）：
  ```ts
  list(): Promise<{ items: SchemaSnapshotMeta[]; corruptCount: number }>  // meta 不含 metadata 全量？或 list 返回全量（体积小）？设计：list 返回 light meta：id,name,createdAt,engine,source, tableCount...; get(id) 返回全量
  get(id): Promise<SchemaSnapshot>
  capture(input: { nodeId: string; name: string; tableFilter?: string }): Promise<SchemaSnapshot>
  rename(id: string, name: string): Promise<SchemaSnapshot>
  remove(id: string): Promise<boolean>
  export?(id: string): Promise<{ fileName: string; json: string }>   // 走 renderer file.save 落盘（可选）
  import?(doc: unknown): Promise<SchemaSnapshot>                     // 可选
  ```
- `capture`：通过 engine adapter（P1-1）取 `getNodeOrThrow` + secret（vault），`fetchMetadata` + `assessVisibility`，构造 snapshot（`source` 只保存 alias/database/host/port；不保存连接用户？用户名可放 source? 避免敏感可只 alias/database；记录 `serverVersion` 可来自 adapter 查询 `SELECT version()` 可选）；不写入任何 `SecretBundle`/SSH/密码。
- 失败：节点不存在/采集失败 → 可读错误（沿用现有 sanitize 风格）；无部分写入。
- `main.ts` 注册 handlers（用户数据目录/secret 通过 context）。单测用临时目录 + fake adapter/注入 deps。

## 3. 对比来源扩展（`compare.run` 与 `compare-run.ts`）

- 现有 `CompareRequest` 保留 `aId/bId` 兼容；扩展：
  ```ts
  interface CompareRequest {
    ...existing;
    aSource?: CompareSource; // 缺省 { kind:'node', nodeId: aId }
    bSource?: CompareSource;
  }
  ```
  或新增可选 `aSnapshotId`/`bSnapshotId`；设计采用 `aSource`/`bSource`（可读、未来 CLI 复用）。
- `resolveCompareSource(source, ctx)`：node → 加载 node + adapter 采集（metadata + visibility），snapshot → 读文件解析（无网络）；返回 `{ label, engine, meta, visibility, skipped, isLive, node? }`。
- 引擎校验：两侧 `engine` 不一致 → `crossEngineMessage`（P1-1 已有）拒绝。
- 数据作用域：`requiredScopesForScenarios` 含 `data` 时，若任一侧为快照 → 抛出可读错误「快照对比暂不支持数据对比，请选择仅结构场景或改用实时节点」；UI 在来源为快照时给提示（不选中数据场景或点击对比前拦截）。只读结构场景正常。
- `compareRun` 调用沿用现有：用 `meta`/visibility 收窄（快照 visibility 缺失：`visibilityFor` 需要 assessment；缺失时设计为 `{reliable:false,...}` 或跳过收窄？为了不假 DROP：快照采集时保存 visibility；导入的旧/外部快照缺失 visibility → 标记 unreliable 走最保守收窄或至少提示。设计：快照必须保存 `visibility`（capture 时获得；解析兼容缺省 → `reliable:false, excluded:[]` 以触发最保守提示/收窄；`narrowToSharedVisibility` 对 unreliable 会怎么处理？需按现有实现：reliable false 时收窄为双方可见对象，若没有 exclusion 信息可能仍按原样；实现时确保缺失 visibility 时提示「快照缺少授权信息」并不产生假 DROP 的保守策略，具体在实现步骤中读 `narrowToSharedVisibility` 逻辑并单测）。
- 覆盖/跳过：快照 `skipped` 与实时 `skipped` 合并进 coverage（`mergeCoverage` 接受 snapshot 包装；`compareRun` 结果 `coverage` 使用统一来源）。
- `runCompare` 存储：`lastCompareRequest` 需包含 sources（用于 Preflight 门控/审查 manifest 的 A/B 信息）；`resultSource` 对快照对比为 `'real'`（非 demo），但历史/标签使用 snapshot 名；Preflight 仅当两侧都是实时节点时允许，否则按钮禁用并提示（可沿用现有 gate 文案）。
- 历史：`history.append` 使用 `aAlias = 节点别名或快照名`，`aId/bId` 可空（快照无 nodeId）；兼容旧字段；`lastCombo` 只保存节点 id（快照不写 lastCombo）。
- 审查报告/导出复用现有 manifest（A/B 名称来自来源 label）；SQL 导出/任务卡相同。

## 4. UI 设计

- **快照管理**：在顶部栏左侧操作组或节点库头部增加「快照」入口（建议顶部栏「导出」附近/节点库 `pane-head` 一个 link-btn；最终在实现中按窄宽度不溢出选一处）→ `SnapshotModal`（复用 `.modal` 样式）：
  - 列表：名称、引擎（engineLabel）、来源（alias·database 或「导入」）、创建时间、对象数（表/视图/例程计数）、操作：重命名（inline/小表单）、删除（confirm）、导出 JSON（走 `file.save`，可选）、下载/查看。
  - 顶部「从节点创建」：节点 select（已加载 nodes）+ 名称输入（默认 `<alias>-<YYYYMMDD-HHmm>`）+ 创建按钮（busy 状态/错误提示）。
  - 空状态/损坏提示（corruptCount）。
- **对比来源选择**：`CompareSlots` A/B 槽保留现有节点拖放/点击；新增每侧「来源」切换：`节点` / `快照`（小型 toggle/select 或槽下方链接）。选择「快照」时显示快照下拉（列表来自 store.snapshots）；槽展示快照标签 + engine；若两侧选择跨引擎或含快照 + 数据场景，在槽/对比按钮附近显示明确提示，点击对比时 toast 错误且不调用 IPC。
  - Store：新增 `snapshots` 元数据列表与刷新 action（IPC `snapshots.list`）；`slotSourceA/B: CompareSource | null`（或复用 slotA/slotB 并在对比时根据来源切换——具体实现需保持现有 `assignNode`/拖放/测试逻辑不回归；设计建议新增 `slotSnapshots`/`slotSource` 状态，节点路径保持原 slotA/slotB；对比请求按 sources 组装）。此部分在实现 `implement.md` 里分步改并跑回归。
- 深/浅主题 token；lucide 图标；避免与顶部栏 `导入/导出/快照` 宽度溢出（若放顶部栏需测试最小宽度）。

## 5. 测试与验证

- `tests/core/snapshot.test.ts`：parse/serialize 往返、kind/version/engine/metadata 校验、高版本/未知 kind 错误、名称归一、标签、CompareSource helper、parse 后续对象不含 secret 字段（快照 JSON 不含 `password/privateKey/sshPassword/passphrase` 文本）。
- `tests/main/snapshots.test.ts`：临时 userData 目录 + fake adapter：capture/list/get/rename/remove、损坏文件跳过、旧版本/高版本拒绝、原子写/非法名称错误、无秘密落盘。
- `tests/main/compare-run-snapshot.test.ts`（或扩展 compare-run 测试）：snapshot↔snapshot 使用两份固定 metadata 跑 `compareRun` 结构结果与直接 compareRun 一致；snapshot↔live 用 fake adapter/live metadata；跨引擎拒绝；数据场景+快照错误；visibility/skipped 合并语义。
- `tests/renderer/`：store 快照刷新、来源选择/跨引擎提示纯逻辑（如 helper）、快照 modal 渲染不崩溃（源码级或抽纯 helper 测试）；无头 smoke：创建（无 IPC 时提示或 stub IPC）/列表/重命名/删除、A/B 选择快照对比/demo/跨引擎提示、两主题截图。
- 文档：新增 `backend/snapshot.md`（schema、存储、IPC、对比来源契约、安全边界），登记 `backend/index.md`、directory-structure；更新 frontend spec。

## 6. 风险与回滚

- 现有 `slotA/slotB` 被很多组件依赖：优先新增来源状态而非改动旧字段语义；如改动必须全量回归拖放/点击/测试/历史。
- 快照与实时对比的 `lastCompareRequest`/Preflight 门控：只在两侧实时节点时才允许 Preflight；快照对比不要触发 preflight-collect 访问数据库。
- 快照体积（大库 DDL 全部存 JSON）：P1 接受；列表轻量元数据避免一次加载全部大 metadata；必要时未来压缩。
- 回滚：快照模块/IPC/UI 独立；`compare.run` 扩展为可选字段（旧请求路径不变），可单独禁用 UI 入口回退。
