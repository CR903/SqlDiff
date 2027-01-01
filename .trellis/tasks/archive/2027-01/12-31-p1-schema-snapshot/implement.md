# 实施计划：P1-2 离线 Schema 快照

前置：P1-1 引擎适配（至少 MySQL/MariaDB 可用；PG 按 P1-1 实际落地）。建议按 core → main → compare → UI 顺序，保持既有对比路径零回归。

## 执行清单

1. **纯逻辑**：`src-core/snapshot.ts`（SchemaSnapshot/CompareSource 类型、parse/serialize/normalize/label/校验错误）+ `tests/core/snapshot.test.ts`；纯类型抽离（如需要 `src-core/metadata-types.ts`）并保持 main/renderer 类型兼容。
2. **主进程存储**：`src-main/snapshots.ts`（userData/snapshots 原子读写、list meta/corrupt 计数、get/capture/rename/remove，可选 export/import）+ fake adapter/临时目录单测；`preload.ts` 增加 `api.snapshots.*` 类型与实现；`main.ts` 注册 handlers 与注入 context（adapter/vault/userData）。
3. **对比来源**：扩展 `CompareRequest` 可选 `aSource/bSource`（兼容 `aId/bId`）；`compare-run.ts` `resolveCompareSource` 支持 node/snapshot、引擎校验、快照无网络采集、数据作用域+快照拒绝、visibility/skipped 处理、label/Preflight 门控；`runCompare`/store 传入 sources；`history.append` 兼容快照标签；补 main/core 单测与既有对比测试回归。
4. **渲染层**：
   - store：`snapshots` 列表/刷新/创建/重命名/删除 actions（IPC）；对比来源状态（`slotSourceA/B` 或按设计的最小侵入方案）与快照对比校验 helper；`runCompare` 组装请求。
   - `SnapshotModal`（新建/列表/重命名/删除/错误与空状态）+ 入口（顶部栏或节点库，注意最小宽度不溢出）；`CompareSlots` A/B 来源切换与快照选择/跨引擎/数据场景提示；`App` 接入。
   - 样式用 token/现有 modal 样式；两主题。
5. **验证**：`npm run typecheck && npm run lint && npm test && npm run build`；无头 smoke（stub IPC 创建/列表/重命名/删除快照、A/B 选择快照演示对比/提示、两主题截图）写 `verification.md`；秘密扫描快照 JSON 不含密码字段；未实测项（真实大库、Electron 真机）列明。
6. **spec/收尾**：新增 `backend/snapshot.md` + 登记；更新 compare/export/frontend spec（如 manifest/审查报告标签变化）；写 `docs/daily/YYYY-MM-DD_p1-schema-snapshot.md` + 索引；归档。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 回滚点

- core snapshot/main snapshots IPC 与 UI 入口可独立回退；compare 来源扩展为可选字段，旧 aId/bId 调用保持默认路径。
- 若来源状态改动导致既有对比回归，回退到仅新增 `aSource/bSource` 由 App 组装、保留原 slotA/slotB 语义的方案。
