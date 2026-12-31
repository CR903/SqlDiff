# 2026-12-31 scenario-taskboard

- **Trellis 任务**：`.trellis/tasks/12-31-scenario-taskboard/`
- **日期**：2026-12-31
- **类型**：refactor（结构筛选 → 场景任务板）

## 做了什么

- 新增 `src-core/scenario.ts`：场景/规则模型（对象 × 动作）、`DiffItem` 逻辑对象与真实动作派生、规则匹配、任务卡派生、场景驱动 `scopes/includeData` 推导、localStorage 归一与默认场景。
- 重写渲染层状态与布局：`store.ts` 移除旧范围/差异过滤状态，新增 `scenarios`/`selectedScenarioIds` 持久化与按卡 `preflightResults`/`preflightRunningKey`；`App.tsx` 移除 `DiffTable` + `SqlPreview` 与右栏，新增场景多选、`ScenarioModal`、`ScenarioTaskBoard`（每规则一卡横向滚动）、`ReviewPreviewModal`，每卡支持复制 / 导出 / 审查 / Preflight。
- 布局与样式：两栏 `280px minmax(0,1fr)`；左栏 `min-width:0` + `overflow-wrap:anywhere` 修复长 host 撑出横向滚动条；任务板/卡片/场景管理/审查预览样式。
- 测试：新增 `tests/core/scenario.test.ts`、`tests/renderer/store-scenarios.test.ts`、`tests/renderer/store-preflight-card.test.ts`；更新 `store-scopes` / `store-source-split` 为场景驱动断言；`export-ui.spec.ts` 改为任务卡 Preflight + 审查预览导出流程。
- 文档：同步 `.trellis/spec/frontend/*` 与 `.trellis/spec/backend/{manifest-export,preflight,e2e-harness,quality-guidelines,directory-structure,error-handling}.md` 为两栏 + 场景任务板契约。

## 为什么这么做

原三栏把全部差异堆在一张表 + 右侧全量预览，用户实际按场景（新增表/新增字段/索引变更/视图/数据等）找脚本时噪音大、复制/导出/审查/preflight 都绑在整次过滤结果上；同时左栏长 host 让面板出现横向滚动条。改为“场景配置 → 对比时选场景 → 任务卡按规则出脚本”，每个动作随卡隔离。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/scenario.ts` | 新建：场景模型、动作/对象派生、任务卡/范围推导、持久化解析、默认场景 |
| `apps/desktop/src-renderer/store.ts` | 改：场景 CRUD/选中持久化；`runCompare` 场景驱动；按卡 Preflight 结果 map；移除旧范围/过滤状态 |
| `apps/desktop/src-renderer/App.tsx` | 改：移除 DiffTable/SqlPreview；新增 CompareSlots 场景选择、ScenarioModal、ScenarioTaskBoard/TaskCard、ReviewPreviewModal；按卡审查/Preflight |
| `apps/desktop/src-renderer/styles.css` | 改：两栏布局、任务板横向卡片、场景管理、审查预览、左栏溢出修复 |
| `apps/desktop/tests/core/scenario.test.ts` | 新建：对象×动作映射、规则匹配、范围推导、持久化归一（19 项） |
| `apps/desktop/tests/renderer/store-scopes.test.ts` | 改：场景驱动范围/清 Preflight 状态（8 项） |
| `apps/desktop/tests/renderer/store-source-split.test.ts` | 改：测试 reset 适配场景状态 |
| `apps/desktop/tests/renderer/store-preflight-card.test.ts` | 新建：按卡 Preflight 门控/隔离（5 项） |
| `apps/desktop/tests/renderer/store-scenarios.test.ts` | 新建：场景 CRUD + localStorage 持久化（6 项） |
| `apps/desktop/e2e/specs/export-ui.spec.ts` | 改：任务卡 Preflight + 审查预览弹窗导出选择器/流程 |
| `.trellis/spec/frontend/*.md`、`.trellis/spec/backend/*.md` | 改：同步两栏布局、场景模型、按卡审查/Preflight 契约 |

## 踩到的坑

- **坑位**：用脚本删除旧差异表/过滤大段时，连带删掉了 `aliasOf`、`restoreHistory`、覆盖/授权计数等夹在中间的共享定义。
  **根因**：按起止注释切片替换时，起止区间内含了后续相邻逻辑。
  **通用解法**：大段删除前先按函数/常量列出区间并只删目标定义；改完立刻 `typecheck` 用未定义符号清单反推遗漏。
- **坑位**：场景默认若全选，会把纯「数据」场景也默认勾上，导致首次对比自动跑数据拉取。
  **根因**：默认全选未区分结构/数据场景的成本差异。
  **通用解法**：`resolveSelectedScenarioIds(null)` 默认只选非纯数据场景，数据场景需显式勾选。

## 可沉淀知识

- [x] 已写入 [`docs/knowledge/common/best-practices/refactor-guardrails.md`](../knowledge/common/best-practices/refactor-guardrails.md)（两条通用规则：脚本化大段删除按符号边界切片 + `typecheck` 反推遗漏；改默认选中集与旧行为等价、高成本路径留给显式勾选）；已同步 `docs/knowledge/common/best-practices/index.md`。
- [x] 场景模型与按卡状态约束属于任务契约，已写入 `.trellis/spec/frontend/state-management.md` 与 `component-guidelines.md`（不另开 knowledge 文件）。

## 遗留 / 后续

- [ ] 真机 E2E（`E2E_RUN_EXPORT_UI=1`，需 `192.168.5.8:3306` 可达）未执行：check 阶段探测该端口不可达，整套 spec 保持 skip。
- [ ] `reliable === false` / 覆盖与授权 footer 的 CDP 断言、真实 MySQL 的 Preflight 导出未在本轮重跑（沿用 09-29 / 10-05 记录）。
- [ ] 场景规则的语句动作解析基于现有 SQL 文本正则；若后续 diff 引擎新增语句形态，需同步扩展 `scenarioActionOf` 与单测。

## check 复核补充

- 修复：`ScenarioModal` 恢复默认后草稿仍留在旧值（内置场景 id 未变，再保存会覆盖默认）；`readStoredSelectedIds` 异常兜底统一走 `resolveSelectedScenarioIds(null, scenarios)`；`scenario.test.ts` 补 7 对象 × 3 动作完整映射矩阵（含跨规则不泄漏）。
- 无头浏览器 smoke（Vite dev + Chrome，headless）：24/24 断言通过（两栏、旧组件移除、默认 6/7 场景、选中持久化、演示任务板与横向滚动、demo 下审查/Preflight 禁用与 tooltip、场景管理恢复默认/新建/删除）。
- Electron smoke（构建产物 + 临时 `nodes.json`，长 host）：11/11 断言通过（长 host 不撑宽左栏 / 无横向滚动条、`overflow-wrap: anywhere`、真实比较失败错误卡、失败时无任务板与示例 diff）。

## 验证

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 55 文件 / 941 项全绿
npm run build       # 通过（vite build + main tsc）
```
