# 实施计划：节点库分组与颜色 + 任务卡内容全屏查看

## 前置检查

- 读取 `implement.jsonl` 列出的前端规范。
- 确认当前工作区既有未提交改动（`.qoder` 删除、`.mnemon/` 等）不属于本任务，不得回滚或混入提交；提交时只暂存本任务相关文件。
- 在 `apps/desktop` 先跑一遍基线 `npm test`（或至少 typecheck）确认起点。

## 步骤 1：共享分组纯逻辑与类型（核心层）

1. `apps/desktop/src-core/types.ts`
   - 新增 `NodeGroup` 接口。
   - `ExportJSON` 增加可选 `groups?: NodeGroup[]`（保持 `version: 1`，注释说明由 renderer 附带、主进程忽略）。
2. 新建 `apps/desktop/src-core/node-groups.ts`
   - 默认分组常量、预设色板、颜色归一化。
   - 存储 parse/serialize、reconcile、resolve、分组排序/分区。
   - 分组增改删 helper（含重名校验、重命名影响信息、默认分组保护）。
   - 分组独立导入/导出 JSON 的序列化/解析与校验。
   - 节点导出文档附加/读取 groups helper。
3. 新增 `apps/desktop/tests/core/node-groups.test.ts`，覆盖设计 §6 第 1 条纯逻辑用例；确认主进程 `vault` 导出导入旧文件兼容（可补充 `vault.test.ts` 一条断言 groups 可选）。

验证：`cd apps/desktop && npx vitest run tests/core/node-groups.test.ts tests/core/vault.test.ts`

回滚点：仅新增共享模块与类型，删除新文件并回退 types 可选字段即可。

## 步骤 2：Renderer store 分组状态与导入导出

1. `apps/desktop/src-renderer/store.ts`
   - 增加 `NODE_GROUPS_KEY`、初始化 `nodeGroups`（localStorage 解析 + seed 节点 reconcile）。
   - 增加 `saveNodeGroup` / `removeNodeGroup` / `importNodeGroups` 动作；重命名/删除时同步节点 `group`（有 IPC 调 `nodes.update`，预览模式更新本地状态；失败回滚/返回错误）。
   - `refreshNodes` 后 reconcile 并持久化。
   - `exportDoc` 给返回文档附 `groups: s.nodeGroups`。
   - `importDoc` 导入前解析 `doc.groups`，成功合并 + reconcile；失败保持原分组。
2. 新增 `apps/desktop/tests/renderer/store-node-groups.test.ts`（memoryStorage + fake `window.sqldiff`/预览模式），覆盖设计 §6 第 2 条。
3. 检查 `node-filter.ts` 是否复用 `visibleNodes`；分组分区 helper 放共享模块，补 `tests/renderer/node-filter.test.ts`（如需）。

验证：`cd apps/desktop && npx vitest run tests/renderer/store-node-groups.test.ts tests/renderer/node-filter.test.ts`

回滚点：store 新增动作独立于节点 CRUD，可单独回退。

## 步骤 3：分组管理 UI、节点库分组展示与节点表单

1. `apps/desktop/src-renderer/App.tsx`
   - `NodeLibrary` 接收 `groups`，头部增加「分组」按钮；非历史 Tab 使用 `groupVisibleNodes` 渲染分组分区；分组头支持折叠/展开并持久化折叠 id（`sqldiff.collapsedNodeGroups.v1`）。
   - `NodeCard` 接收解析后的 `NodeGroup`，加分组色强调与徽标。
   - 新增 `NodeGroupModal`（列表、新增/编辑名称+颜色、预设色板+自定义色、删除、导出/导入分组、错误提示；复用现有 modal 样式与 `saveTextFile`）。
   - `NodeModal` 接收 `groups`，分组字段改 `<select>`，默认分组 value=`''`，保存与测试草稿使用分组名。
   - `App` 接线：`nodeGroups`、groupModal 本地状态、导出/导入处理、toast。
2. `apps/desktop/src-renderer/styles.css`
   - 新增 `.node-group-section` / `.node-group-head` / `.node-group-swatch` / `.node-group-badge` / 节点卡 `--group-color` 强调边；
   - 新增分组管理弹窗样式（列表、色板、自定义颜色、工具行）；
   - 保持左栏无横向溢出、既有卡片 hover/拖拽/操作按钮行为。

验证：`cd apps/desktop && npm run typecheck && npm run lint`

回滚点：UI 组件可独立回退；store/纯逻辑保留不受影响。

## 步骤 4：A/B 槽与任务卡颜色提醒

1. `CompareSlots` / `Slot` 接收 `groups`，填充槽显示分组色边框 + 分组名徽标。
2. `ScenarioTaskBoard` / `TaskCard` 接收 `aGroup` / `bGroup`，任务卡顶部加 A/B 分色条与分组徽标；`App` 计算并透传。
3. 样式：`.slot.filled` 使用 `var(--group-color, #3b82f6)`；任务卡分色条与徽标使用已校验 `--a-group-color` / `--b-group-color`。

验证：`cd apps/desktop && npm run typecheck && npm run lint`

## 步骤 5：任务卡全屏弹窗

1. `TaskCard` 标题栏右上角增加全屏按钮（`aria-label`/title），新增 `onFullscreen`、`expanded` props；`expanded` 时不重复显示全屏按钮。
2. `App` 增加 `fullscreenCardKey` 状态，从 `scenarioGroups` 查找当前卡；结果/场景变化卡不存在时自动关闭。
3. 新增 `TaskCardFullscreenModal`（复用 `TaskCard`，传入与主任务板一致的 props 和回调），支持关闭按钮、遮罩点击、Esc；弹窗内保留 A/B 分组色提示、SQL 分页加载与全部操作/Preflight。
4. `styles.css` 增加 `.task-fullscreen-btn`、`.task-card-fullscreen-modal`、`.task-card.expanded` 布局，SQL 区占据主要空间并内部滚动；不影响主任务板全高/横向滚动布局。

验证：`cd apps/desktop && npm run typecheck && npm run lint && npm test`

## 步骤 6：交互验证与全量门禁

1. 运行 `cd apps/desktop && npm run typecheck && npm run lint && npm test && npm run build`。
2. 做交互验证（Electron CDP 或可用无头浏览器 smoke，参考 `quality-guidelines.md`）：
   - 分组管理新增/重命名/删除/颜色；节点分组选择；节点库分区、A/B 槽与任务卡颜色；
   - 节点 JSON 导出含 groups 且无秘密、导入恢复；分组独立导出/导入与非法文件；
   - 任务卡全屏按钮、SQL 大区域与滚动加载、操作可用、Esc/遮罩关闭。
   - 如环境无法启动 Electron，记录原因并至少用 `vite` 预览/无头浏览器验证可视与交互路径。
3. 将结果写入任务目录报告（如 `verification.md`），保留必要的截图/断言记录。

## 步骤 7：文档与日志收尾

1. 更新 `.trellis/spec/frontend/state-management.md`、`component-guidelines.md`、`quality-guidelines.md`。
2. 写 `docs/daily/2026-12-31_node-groups-colors-taskcard-fullscreen.md`，并在 `docs/index.md` 2026-12 表格追加一行。
3. 对照 `docs/knowledge/common/best-practices/daily-to-knowledge.md` 三问检查是否需要沉淀知识；有则更新 `docs/knowledge/` 与索引。
4. 检查 `git status`，仅暂存本任务相关文件（不要带入 `.qoder`/`.mnemon` 等其他改动）；完成后引导用户提交。

## 验证命令汇总

```bash
cd apps/desktop
npm run typecheck
npm run lint
npm test
npm run build
```

## 风险与注意事项

- **重命名分组需要批量更新节点**：`nodes.update` 逐节点 patch，注意失败时的错误提示与本地状态一致性；预览模式无 IPC 只更新本地。
- **删除分组后刷新复活**：删除流程必须先清空节点 `group` 再移除分组定义，reconcile 不应重新创建已删除分组。
- **旧数据兼容**：`group` 任意字符串与旧导出 JSON 必须安全补建/忽略；localStorage 损坏必须回退。
- **颜色注入**：所有动态颜色先过 `normalizeGroupColor`，不得把用户原始字符串直接写入 CSS 变量。
- **全屏复用**：不要让全屏弹窗和主任务板维护两套复制/导出/Preflight 逻辑；`TaskCard` 必须作为唯一实现。
- **工作区脏文件**：`.qoder/*` 删除和 `.mnemon/` 与本任务无关，不要恢复或提交。
