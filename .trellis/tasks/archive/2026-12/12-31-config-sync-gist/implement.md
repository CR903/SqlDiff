# 实施计划：配置同步（GitHub Gist）

前置：S1、S2 已归档（存在 appearance 状态与设置抽屉注入位）。

## 执行清单

1. **契约与纯逻辑**：新增 `src-core/sync.ts` + `tests/core/sync.test.ts`（schema/校验/合并/tombstone/flags/count/prune/序列化）。
2. **安全存储**：新增 `src-main/secure-store.ts` + `tests/main/secure-store.test.ts`（注入 safeStorage 两种路径、损坏处理）；复用 `vault.ts` 加密原语。
3. **秘密加密**：新增 `src-main/sync-crypto.ts` + `tests/main/sync-crypto.test.ts`。
4. **GitHub 客户端**：新增 `src-main/sync-github.ts` + `tests/main/sync-github.test.ts`（注入 fetch，覆盖 200/401/403/404/网络错误、create/update payload、public:false）。
5. **同步管理**：新增 `src-main/sync-manager.ts` + `tests/main/sync-manager.test.ts`（临时目录 + 注入假 GitHub/Vault/now，覆盖配置/测试连接/首次建 Gist/绑定/双向合并/冲突时间、push/pull 覆盖、tombstone、禁用集合保留、秘密加密往返与错口令、断开、日志、单飞与错误）。在主进程模块边界允许注入 fetch（默认 `globalThis.fetch`）。
6. **IPC**：`preload.ts` 增加 `api.sync` 类型与实现；`main.ts` 初始化 SyncManager 并注册 `sync.status/testConnection/configure/disconnect/run/logs/clearLogs`，状态变化 `webContents.send('sync.status', status)`。
7. **渲染层**：`store.ts` 同步状态/动作/调度（防抖自动同步、启动同步、应用合并结果、订阅 onStatus）；在节点/分组/场景/外观/Preflight 历史变更点调用 `scheduleSync()`；`sync-settings-panel.tsx` 完整 UI；`settings-drawer.tsx` 用真实面板替换占位；`App.tsx` 启动同步与 onStatus 订阅清理。
8. **验证**：
   - `npm run typecheck && npm run lint && npm test && npm run build`。
   - 无头浏览器 smoke（预览模式无 IPC 时页面层应提示未配置/不可用且不崩溃；有 IPC 的 Electron 冒烟可选）+ 单测覆盖主流程；设置页真实 UI 在 mock IPC（或在 Electron 里预置假配置？）——至少保证面板渲染与错误态可截图；配置页截图两主题。
   - 秘密/安全审计：grep 确认 token/口令/secret 未写入日志与 localStorage；检查 `sync-config.json` 落盘内容为密文（测试断言）。
   - 大 payload 限制与错误提示测试。
   - `verification.md` 记录门禁、测试矩阵、未覆盖项（真实 GitHub 网络路径若未跑需说明）。
9. **spec 更新**：新增 `backend/config-sync.md`（schema/合并规则/IPC 契约/安全边界/文件位置），`backend/index.md` 与目录结构登记；`frontend/state-management.md`（同步状态、自动同步调度、localStorage 不存 secrets/token）、`frontend/component-guidelines.md`（SyncSettingsPanel）。
10. **收尾**：`docs/daily/YYYY-MM-DD_config-sync-gist.md` + 索引行；知识沉淀（如加密/合并经验）；`task.py archive`。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 门槛与回滚

- 任何 token/口令/秘密明文进入日志、localStorage、IPC 返回或明文磁盘文件即不归档。
- 自动同步循环触发或覆盖用户本地数据（非预期）即不归档。
- 回滚：删除新增文件 + 还原 preload/main/store/settings 面板接线 + 用户数据中 `sync-config.json`/`sync-state.json` 可按需删除。
