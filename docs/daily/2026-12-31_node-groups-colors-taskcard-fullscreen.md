# 2026-12-31 node-groups-colors-taskcard-fullscreen

- **Trellis 任务**：`.trellis/tasks/12-31-node-groups-colors-taskcard-fullscreen/`
- **日期**：2026-12-31
- **类型**：feature（节点库分组/颜色 + 任务卡全屏）

## 做了什么

- 新增共享纯逻辑 `src-core/node-groups.ts` 与 `NodeGroup` 类型：默认分组兜底、预设色板 + 自定义色归一化、存储/导入解析校验、reconcile/merge/upsert/remove、独立分组 JSON 导出导入；`ExportJSON` 增加可选 `groups` 字段保持 v1 兼容。
- renderer store 增加 `nodeGroups` 状态与 `sqldiff.nodeGroups.v1` 持久化；`saveNodeGroup` 重命名同步节点 `group`、`removeNodeGroup` 清空节点分组回落默认、`importNodeGroups` 合并导入；`exportDoc` 附带 groups、`importDoc` 导入前校验并合并 groups。
- 节点库增加「分组」管理弹窗（增删改、颜色、独立导入导出）与图片式分组展示：分组头含旋转箭头 + 开/合文件夹图标 + 名称 + `可见/总数` 计数并支持折叠/展开及持久化（`sqldiff.collapsedNodeGroups.v1`）；节点为紧凑行（数据库图标 + 别名 + 状态点），左侧边框常驻分组色，hover/focus 时以分组色沿圆角边框顺时针渐进描边并在左下角与左边框对接闭合（SVG stroke-dashoffset 动画，上→右→下→左），并显示收藏/测试/修改/删除按钮与连接信息 Popover（无秘密、视口夹取）；节点表单分组改为下拉选择；A/B 槽、任务卡增加分组颜色/名称提醒。
- 任务卡标题栏右上角增加全屏按钮；新增 `TaskCardFullscreenModal` 复用同一 `TaskCard`（SQL 分页、复制/导出/审查/风险/Preflight 全部一致），支持 Esc/遮罩/关闭按钮，近全屏展示。
- 引入 `lucide-react` 图标库，为节点库/分组管理/对比区/任务卡/弹窗/工具栏补充语义化图标（图标按钮保留 aria-label/title，装饰图标 aria-hidden）；统一按钮与标题的图标对齐样式。
- 更新前端 spec（state-management / component-guidelines / quality-guidelines / directory-structure）与任务验证报告。

## 为什么这么做

多环境节点仅靠别名/host 容易看错，分组与颜色把环境归属直接显示在节点卡、对比槽和任务卡 A→B 方向提示上；默认分组兜底保证旧数据/删除分组后节点不会丢失。任务卡区域较窄，全屏弹窗复用同一卡片实现扩大核对区域，同时避免复制/导出/Preflight 行为分叉。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/types.ts` | 新增 `NodeGroup`；`ExportJSON` 增加可选 `groups` |
| `apps/desktop/src-core/node-groups.ts` | 新建：分组纯逻辑与导入导出解析 |
| `apps/desktop/src-renderer/store.ts` | 新增 `nodeGroups` 状态/动作、持久化、导出附带与导入合并 |
| `apps/desktop/src-renderer/App.tsx` | 分组管理弹窗、图片式分组/节点行/连接信息 Popover、节点表单分组下拉、任务卡全屏弹窗与颜色提示、全站 lucide 图标 |
| `apps/desktop/src-renderer/preflight-history.tsx` | Preflight 历史弹窗图标与关闭按钮 |
| `apps/desktop/package.json` / `package-lock.json` | 新增 `lucide-react` 依赖 |
| `apps/desktop/src-renderer/styles.css` | 分组分区/徽标/弹窗/全屏任务卡样式 |
| `apps/desktop/tests/core/node-groups.test.ts` | 新建：分组纯逻辑 15 项回归 |
| `apps/desktop/tests/renderer/store-node-groups.test.ts` | 新建：store 分组与导入导出 11 项回归 |
| `.trellis/spec/frontend/*.md` | 同步分组/全屏契约与验证要求 |
| `.trellis/tasks/12-31-node-groups-colors-taskcard-fullscreen/` | PRD/design/implement/verification 与 smoke 截图 |

## 踩到的坑

- **坑位**：预览模式首次启动未把归一化分组写入 localStorage，分组 id 每次刷新重新生成，按 id 记忆的折叠状态刷新后失效。
  **根因**：`nodeGroups` 只在分组增改/删除或 `refreshNodes` 时才持久化，首次启动 seed 分组 reconcile 仅存在内存。
  **通用解法**：任何按稳定 id 记忆的 UI 状态，必须保证该 id 在首次启动即持久化/确定性生成；本任务在 store 初始化时写回 `sqldiff.nodeGroups.v1` 并在折叠 smoke 中验证刷新保持。
  **沉淀判断**：属于「状态 id 稳定性」通用规则，但现有前端 spec 已补充「初始加载即持久化归一化分组」契约，不另建知识文件。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/frontend/state-management.md`（初始加载持久化分组 id 稳定性 + 折叠状态持久化契约），不新建知识文件

## 遗留 / 后续

- [ ] 无
- [ ] 真实 Electron + MySQL 环境下可补一次节点重命名/删除的端到端点击验证（当前由 fake IPC 单测覆盖）

## 验证

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 57 文件 / 975 项全绿
npm run build       # 通过
```

无头 Chrome smoke：lucide 图标（初始 41 个，分组/节点/任务卡/弹窗关键入口全覆盖）、图片式分组头（文件夹图标/箭头/计数）与节点行、hover 分组色边框渐进描边（dashoffset 100→中间态→0→移开恢复 100）、hover 操作按钮与连接信息 Popover（无秘密）、测试/编辑/收藏动作、分组新增/重命名/删除/独立导入导出、节点表单下拉、A-B 槽/任务卡颜色、任务卡全屏（1400×874、Esc/遮罩关闭、全部操作可用）、分组折叠与刷新持久化（3→2→刷新仍 2→展开 3），0 console error；详见任务 `verification.md` 与 `screenshots/`。
