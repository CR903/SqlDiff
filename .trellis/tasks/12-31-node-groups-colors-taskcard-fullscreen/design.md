# 技术设计：节点库分组与颜色 + 任务卡内容全屏查看

## 1. 现状与边界

- 节点元数据 `NodeMeta` 已有可选 `group?: string`，主进程 `buildNodeMeta` 会保留非空 `group`；`nodes.json` 是节点真源，密钥在 Vault。
- 场景配置是参照：纯逻辑在 `src-core/scenario.ts`，renderer store 负责状态 + localStorage（`sqldiff.scenarios.v1`、`sqldiff.selectedScenarios.v1`），`App.tsx` 本地组件消费。
- 节点 JSON 导出当前为 `ExportJSON { version: 1, exportedAt, nodes: [{ meta, secretsEnc }] }`，由主进程 `vault.exportEncrypted` 生成；导入 `nodes.import` 由主进程解密并 upsert 节点。
- 任务卡 `TaskCard` 已自包含 SQL 分页、高亮、复制、导出、DROP 确认、Preflight 展示；任务卡位于单一横向滚动 `.task-board-track` 中，高度撑满内容区。

**边界决策：**

- 分组配置属于 renderer 持久化状态（与场景一致），不进入主进程 `nodes.json`，无秘密。
- `NodeMeta.group` 继续保存分组**名称**，保持与已有节点数据、DBeaver/DataGrip 导出及旧导出 JSON 兼容；分组定义（id/name/color）由 `NodeGroup` 描述。
- 主进程 `ExportJSON` 仅新增可选 `groups?: NodeGroup[]` 字段；主进程解密/加密逻辑不需要认识该字段，renderer 在导出时附上、导入时读取并合并。主进程测试验证旧版文件不受影响。

## 2. 共享纯逻辑：`src-core/node-groups.ts`

新增纯模块（浏览器/Node 双端安全），并在 `src-core/types.ts` 增加：

```ts
export interface NodeGroup {
  id: string;
  name: string;
  color: string; // 规范化 #rrggbb
}
```

导出常量与函数（名称可微调，语义冻结）：

- `DEFAULT_NODE_GROUP`: `{ id: 'default', name: '默认分组', color: '#64748b' }`。
- `NODE_GROUP_PALETTE`: 8 个高辨识度预设色（红/橙/黄/绿/青/蓝/紫/粉，均 `#rrggbb` 小写）。
- `normalizeGroupColor(raw, fallback)`: 接受 `#rrggbb`（大小写与首尾空白归一化）；非法值返回 fallback。
- `createNodeGroupId()`: 生成不与现有冲突的 id（store 侧或纯函数传入随机源；优先 `crypto.randomUUID`，回退时间戳+随机）。
- `parseStoredNodeGroups(raw, nodes)` / `serializeStoredNodeGroups(groups)`:
  - 解析 localStorage JSON `{ version: 1, groups }`；损坏/缺省回退默认分组；
  - 保证默认分组始终在首位且不可缺失，默认分组名称固定；
  - 去重（按名称，忽略首尾空格）、过滤空名称、修正非法颜色；
  - `reconcileNodeGroups(groups, nodes)`: 为节点上出现但分组配置缺失的非空 `group` 名称补建分组（按现有顺序取未用预设色/确定性色，id 唯一），用于旧数据/导入兼容。
- `resolveNodeGroup(nodeOrGroupName, groups)`: 空/未知分组回落默认分组。
- `groupVisibleNodes(nodes, groups)`: 先走既有 `visibleNodes` 结果（或由调用方传入已过滤节点），再按分组定义顺序分区返回 `{ group, nodes }[]`；丢弃空分区；分组内保持节点原顺序。
- `parseCollapsedGroupIds(raw)` / `serializeCollapsedGroupIds(ids)`: 解析/序列化折叠分组 id 列表（`{ version: 1, ids: string[] }`，去重、忽略非法值，损坏回退空）。
- `upsertNodeGroup(groups, group, options)` / `removeNodeGroup(groups, id)`:
  - 默认分组名称锁定；删除默认分组为 no-op；
  - 重名检查（忽略大小写/首尾空格）由 helper 返回结果供 UI 提示；
  - 重命名时返回需同步更新 `NodeMeta.group` 的旧名/新名，由 store 调 IPC。
- `parseGroupExportJSON(text)` / `serializeGroupExportJSON(groups)`:
  - 格式 `{ kind: 'sqldiff-node-groups', version: 1, exportedAt, groups: NodeGroup[] }`；
  - 校验 `kind`/`version`/`groups` 数组与字段类型；非法抛中文错误（不修改现有配置）；
  - 导入时忽略默认分组名称修改，仅合并名称与颜色；id 冲突时重新生成 id；
  - 同名分组更新颜色，新分组追加。
- `attachGroupsToExportDoc(doc, groups)` / `extractGroupsFromExportDoc(doc)`: 供 store 导出附带、导入读取，保持 `ExportJSON.version === 1`。

## 3. Renderer store 状态与动作

`src-renderer/store.ts`：

- 新常量 `NODE_GROUPS_KEY = 'sqldiff.nodeGroups.v1'`。
- `DesktopState` 新增：
  - `nodeGroups: NodeGroup[]`（初始化：读取 localStorage + 用当前 seed nodes reconcile；无存储时由 seed 节点分组自动补建，保留生产/预发/本地体验）。
  - `saveNodeGroup(input: { id?: string; name: string; color: string }): { ok: true; group: NodeGroup } | { ok: false; error: string }` 或等价结果——校验/写 localStorage/reconcile；重命名时同步调用 `nodes.update` 更新匹配节点的 `group`（有 IPC 时 await，无 IPC 预览模式仅更新本地 nodes）；失败返回错误并回滚。
  - `removeNodeGroup(id): Promise<boolean>`：默认分组拒绝；Removed 分组下节点通过 `nodes.update` 清空 `group`（patch `{ group: '' }`），本地状态同步回落默认；写 localStorage。
  - `importNodeGroups(groups: NodeGroup[], existingNodes?)`: 合并导入（同名更新颜色、新分组追加），写 localStorage，并 reconcile 现有节点分组。
  - `exportNodeGroups` 由组件直接用 `nodeGroups` + 纯函数序列化，无需 IPC。
- `refreshNodes`：拿到 IPC 节点后 `reconcileNodeGroups(currentGroups, nodes)` 并持久化，确保旧节点上的分组名有颜色定义；节点列表仍按原逻辑应用。
- `exportDoc`: 调用主进程 `api.nodes.export()` 后返回 `{ ...doc, groups: nodeGroups }`（不改变主进程通道）。
- `importDoc`: 调用 `api.nodes.import(doc)` 前/后读取 `doc.groups`；导入成功后合并分组、刷新节点、reconcile，最后返回 imported 数量。导入失败时不改动现有分组。
- `saveNode` 保持原样；`NodeCreateInput.group` 传空串时主进程忽略字段（现有行为），默认分组归位。

**localStorage 边界**：新增 `sqldiff.nodeGroups.v1`（只含 `{id,name,color}`）与 `sqldiff.collapsedNodeGroups.v1`（折叠分组 id 列表），不存节点或秘密。首次启动即把归一化后的 `nodeGroups` 写回 localStorage，保证分组 id 跨刷新稳定（折叠状态按 id 记忆）。更新 `docs`/spec 的 localStorage key 清单。

## 4. UI 设计

### 4.1 分组管理弹窗 `NodeGroupModal`（App.tsx 本地组件）

- 入口：`NodeLibrary` 头部操作区新增「分组」按钮（`pane-head-actions` 或 `lib-tools` 左侧），打开弹窗。
- 弹窗复用 `.modal-mask` / `.modal` / `.modal-head` / `.modal-close` 结构，`role="dialog" aria-label="节点分组管理"`。
- 内容：
  - 顶部工具行：导出分组（调用 `saveTextFile` 写 `sqldiff_node_groups_<ts>.json`，当前预览模式也走浏览器下载）、导入分组（隐藏 file input，读取文本交由纯解析函数，失败 toast/弹窗错误）。
  - 分组列表：每行色点 + 名称 + 节点数（可选）+ 编辑/删除按钮；默认分组标记「默认」且删除禁用、名称不可改。
  - 编辑/新增表单：名称输入 + 8 个预设色块（选中态）+ 自定义颜色 `<input type="color">` + 色值文本/预览；保存按钮；重名/空名错误就地提示。
- 颜色通过 CSS 变量 `--group-color` 传递；所有颜色先经 `normalizeGroupColor` 校验再写入 style，避免非法 CSS 值。

### 4.2 节点库与节点卡

- `NodeLibrary` 接收 `groups`，在非历史 Tab 中把 `visibleNodes` 结果经 `groupFilteredNodes` 分区：
  - 每组渲染 `.node-group-section`，头部为 `.node-group-head` 按钮（`▸` 箭头旋转动画 + `FolderIcon` 文件夹图标开/合 + 分组名 + `可见数/总数` 计数 + `aria-expanded` / `aria-label`），点击切换折叠；折叠时 `NodeLibrary` 本地 `Set<string>` 状态隐藏节点行但保留分组头与计数，并写 `sqldiff.collapsedNodeGroups.v1`。
  - 展开的子节点包在 `.node-group-children` 中带淡入下滑动画；空分组不显示分区；全部为空时保留原空态。
- `NodeCard` 改为图片式紧凑节点行 `.node-row`：
  - 左侧数据库图标 + 别名（单行省略），右侧状态点（已测试 ok 绿 / 延迟高 amber / 未测试灰）与收藏标记；整行设置 `--group-color`；
  - 行左侧保留常驻 `border-left: 2px solid var(--group-color)`；行内叠加 `.node-row-border` SVG 圆角矩形（`inset:-1px` 对齐边框盒，`pathLength=100`），`stroke` 取分组色，`stroke-dasharray:100` / `stroke-dashoffset:100→0` 实现 hover/focus 渐进描边；使用 SVG 默认顺时针路径：上边框向右 → 右边框向下 → 下边框向左 → 左边框向上，视觉上新描边在上/右/下绘制完成后于左下角与常驻左边框对接闭合；移开/失焦后 dashoffset 回 100 收起（左边框保留）；
  - 鼠标悬停或键盘聚焦（`focus-within`）时显示 `.node-row-actions`（收藏、测试、编辑、删除图标按钮），并弹出 `NodeInfoPopover`；
  - `NodeInfoPopover` 通过 portal 固定定位在行右侧（右侧空间不足翻到左侧，垂直视口夹取），展示连接信息：名称、URL（`mysql://user@host:port/db`，无密码）、主机、Port、用户名、数据库、类型 MySQL、分组、SSH、连接测试延迟、标签、使用次数；
  - 保留原有点击入槽、拖拽（`text/plain` 节点 id）、键盘 Enter/Space 入槽、`stopPropagation` 动作按钮隔离。
- `NodeModal`：
  - 接收 `groups`，分组字段由文本框改为 `<select>`，选项为各分组（默认分组 value=`''`），编辑旧值不在列表时兜底显示；
  - 保存时 `group: selected === '' ? '' : selected`，与 `NodeCreateInput` 兼容；表单状态与测试连接草稿同步使用所选分组名。

### 4.3 A/B 槽与任务卡颜色提醒

- `Slot` 增加 `group: NodeGroup`（由 `CompareSlots` 按 `resolveNodeGroup(node, groups)` 计算）：
  - 填充态边框使用 `var(--group-color)`，内部增加 `.slot-group-badge` 分组名（色点/色边框），空槽样式不变。
- `CompareSlots` 增加 `groups` prop，向两个 `Slot` 传递解析后的分组。
- `TaskCard` 增加 `aGroup` / `bGroup` props：
  - 标题栏下方或顶部展示分色条（A 色 50% / B 色 50%）与 `A · 分组名` / `B · 分组名` 小徽标；
  - 任务板 `ScenarioTaskBoard` 接收 `aGroup` / `bGroup` 并透传；`App` 用 `resolveNodeGroup(nodes.find(id), nodeGroups)` 计算（未选节点时使用默认分组/占位）。
  - 复制/导出/审查/风险/Preflight 逻辑不改。

### 4.4 任务卡全屏

- `TaskCard` 新增 `onFullscreen?: () => void`、`expanded?: boolean`：
  - 标题行右侧新增全屏按钮（`.task-fullscreen-btn`，图标 `⛶`，`aria-label="全屏查看任务卡"`，title 同步）；`stopPropagation` 避免触发卡片其它交互。
  - 按钮放在 `.task-card-title` 内 `margin-left:auto`，保持标题换行时仍靠右上角。
  - 复制/导出等按钮与预检逻辑完全复用。
- `App` 新增 renderer-only 状态 `fullscreenCardKey: string | null`：
  - 从 `scenarioGroups` 扁平化查找当前 key 对应 `card`；找不到（结果刷新/场景变更）自动关闭。
  - 渲染 `TaskCardFullscreenModal`（可复用 `TaskCard` 或抽共享内容；推荐直接渲染带 `expanded` 的 `TaskCard`，避免复制业务逻辑）。
- 弹窗结构：
  - `.modal-mask` 遮罩 + `.modal.task-card-fullscreen-modal`，宽度 `min(1400px, 96vw)`，高度 `92vh`，flex 纵向；
  - 顶部 `.modal-head`：标题（场景名 · 规则名 + 条数）+ 关闭按钮 `×`；
  - 内容区：带 `expanded` 的 `TaskCard`，`.task-card` 覆盖为宽度 100%、max-width none、flex:1、height:auto；SQL 预览 `.task-sql-view` flex:1 且可滚动，保持 30 条分页加载；
  - `useEffect` 监听 `Escape` 关闭（仅弹窗挂载时注册、卸载清理）；遮罩点击关闭（`e.target === e.currentTarget`）；
  - 传入与主任务板相同的 `preflightReport`/`preflightRunning`/`preflightDisabledReason`/`overrides`/回调，实时同步。
- CSS 新增：
  - `.task-card-color-split`、`.task-card-group-badge`、`.node-group-section` / `.node-group-head`、`.node-group-swatch`、`.slot-group-badge`、`.node-group-manage*`、`.task-fullscreen-btn`、`.task-card-fullscreen-modal`、`.task-card.expanded`；
  - 保持深色配色与现有滚动条；不改变 `.task-board-track` 单横向滚动与卡片全高行为。

## 4.5 图标系统（lucide-react）

- 依赖：`apps/desktop/package.json` 增加 `lucide-react`（随 Vite 打包、tree-shaking 只引入使用到的图标）。
- 使用原则：所有图标组件从 `lucide-react` 按需导入；装饰性图标保持默认 `aria-hidden="true"`，图标按钮继续提供 `aria-label` + `title`，带文字按钮保留原文字；不改变既有按钮的 role/名称（如任务卡「复制/导出/审查/风险/Preflight」）。
- 覆盖范围：Topbar 品牌与历史、节点库标题/搜索/工具/标签页、分组文件夹/箭头/管理弹窗、节点行动作（收藏/测试/编辑/删除）与 Popover、A/B 槽（交换/清空/管理场景/对比/取消）、场景管理弹窗、任务板/任务卡（全屏/复制/导出/审查/风险/Preflight）、数据表映射、导出/节点/老串/Preflight 历史弹窗、左侧折叠按钮。
- 样式：`.btn` / `.link-btn` / `.mini-btn` / `.ltab` / `.modal-title` / `.pane-head h2` / `.task-group-head h3` 统一 `inline-flex` 居中与 gap；`.node-search-wrap` 提供搜索图标内边距；保持既有深色配色。

## 5. 兼容性与错误处理

- 旧 `nodes.json` 中 `group` 为任意字符串：加载后 reconcile 自动补建分组；若用户删除分组，store 先清空节点 `group` 再移除定义，避免刷新后“复活”。
- 旧版节点导出 JSON 无 `groups`：导入成功，仅导入节点；节点分组名经 reconcile 补建。
- 新版节点导出 JSON 含 `groups`：主进程 `vault.importDecrypted` 忽略未知字段（当前位置不校验未知字段）；renderer 读取并合并。
- 分组独立导入文件非法：纯解析函数抛中文错误，弹窗展示错误条，现有 `nodeGroups` 与原 localStorage 不变。
- localStorage 损坏/版本不符：回退默认分组 + reconcile 节点分组。
- 预览模式（无 IPC）：分组配置仍可在 localStorage 工作并影响种子节点展示；节点增删改仍按现有逻辑提示无主进程。
- 全屏弹窗卡片在对比结果/场景变更后消失时，`App` 自动清除 `fullscreenCardKey` 并关闭，防止渲染陈旧卡。

## 6. 测试设计

新增/更新测试（纯函数为主，尽量不引入组件测试框架）：

1. `apps/desktop/tests/core/node-groups.test.ts`（或 `tests/renderer` 视导入边界，共享模块放 core）：
   - 颜色归一化/非法回退；预设色板合法；
   - 默认分组兜底：空 group、未知 group、删除分组；
   - 存储解析：缺省/损坏/重复名称/默认分组缺失修复；
   - reconcile：旧节点分组自动补建、删除后不复活；
   - 分组排序与 `groupVisibleNodes` 分区；
   - 分组独立导出/导入往返、同名合并、非法 JSON/形状报错；
   - `ExportJSON` 附带/读取 groups 的兼容行为。
2. `apps/desktop/tests/renderer/store-node-groups.test.ts`（参考 store-scenarios 的 memoryStorage 模式）：
   - 新增/重命名/删除分组写 localStorage；
   - 重命名同步节点 `group`（用 fake `window.sqldiff` 或预览模式本地状态）；
   - 删除分组节点回落默认；
   - 导入分组合并/失败不改状态；
   - exportDoc 附带 groups（fake IPC）。
3. 更新 `tests/renderer/node-filter.test.ts`（若新增过滤 helper 在此测）与必要的主进程/核心测试证明 `ExportJSON` 旧形状兼容。
4. 交互验证（Electron CDP 或可用无头浏览器，参考 `quality-guidelines.md`）：
   - 打开分组管理 → 新增彩色分组 → 编辑节点选择分组 → 左侧节点分区/颜色、A/B 槽颜色、任务卡 A/B 颜色提示；
   - 导出节点 JSON 断言包含 groups 且无秘密；导入恢复；分组独立导出/导入；
   - 任务卡右上角全屏按钮 → 弹窗尺寸/SQL 滚动加载更多/操作按钮可用/Esc 与遮罩关闭。

## 7. 文档与收尾

- 更新 `.trellis/spec/frontend/state-management.md`（新增 `nodeGroups` 状态与 `sqldiff.nodeGroups.v1`；导出附加 groups 说明）、`component-guidelines.md`（分组弹窗/全屏弹窗模式）、`quality-guidelines.md`（新增测试与交互验证条目）。
- 按门禁更新根 `docs/daily/2026-12-31_node-groups-colors-taskcard-fullscreen.md` 与 `docs/index.md`；若有可沉淀知识同步 `docs/knowledge/`。
- 最终验证命令（`apps/desktop`）：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build`。
