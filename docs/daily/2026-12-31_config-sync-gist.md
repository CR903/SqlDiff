# 2026-12-31 config-sync-gist

- **Trellis 任务**：`.trellis/tasks/12-31-config-sync-gist/`
- **日期**：2026-12-31
- **类型**：feature（父任务 `12-31-theme-statusbar` 子任务 S3）

## 做了什么

- 新增纯逻辑 `src-core/sync.ts`：`sqldiff-sync` v1 文档 schema 与类型、`parseSyncDocument`（严格校验、未知 schema 拒绝、高版本提示升级）、`serializeSyncDocument`、`mergeSyncDocuments`（仅启用集合逐 id 按 `updatedAt` 新者胜、相同取远端、tombstone 30 天）、`diffDocuments`/`countChanges`、`pruneTombstones`（仅清理启用集合）、`parseLocalSyncSnapshot`/`normalizeSyncItemFlags`。
- 主进程新增：`secure-store.ts`（safeStorage 优先/AES-256-GCM 主密钥回退加密 JSON，0600，复用 `vault.ts` 原语）、`sync-crypto.ts`（PBKDF2-SHA256 310,000 次 + 随机 salt/iv + AES-256-GCM 加解密秘密）、`sync-github.ts`（注入 fetch 的 Gist 客户端：`GET /user`、`GET/POST/PATCH /gists`，`public:false`，仅更新 `sqldiff-sync.json`，401/403/404/422/网络中文错误映射）、`sync-manager.ts`（配置/指纹/状态/日志/同步编排，push/pull/bidirectional 语义、首次建 Gist、秘密 Vault 读写、900KB 上限、单飞与状态推送）。
- IPC：`preload.ts` 新增 `api.sync`（`status/testConnection/configure/disconnect/run/logs/clearLogs/onStatus`）与类型；`main.ts` 注册 `sync.*` 处理器并推送 `sync.status`；`store-json.ts` 增加 `savePreflightHistory` 供合并写回。
- 渲染层：`store.ts` 增加同步状态/动作、`applySyncSnapshotToStore`（应用快照不触发回环、`nodesChanged` 时不以旧节点 reconcile）、自动同步调度（2s 防抖、启动 2s、最小间隔 10s、失败退避 30s、单飞+pending）及各变更触发点；新增 `sync-settings-panel.tsx` 完整面板（连接状态、PAT/Gist ID、测试连接、同步项、口令、自动同步、立即同步/上传/下载/断开、日志），替换 `settings-drawer.tsx` 占位；`App.tsx` 启动同步与 `sync.onStatus` 订阅清理。
- 测试与验证：新增 6 个测试文件 101 项（core 22、secure-store 9、sync-crypto 8、sync-github 20、sync-manager 28+、store-sync 7）与无头 smoke 36 项断言、3 张深浅主题/预览模式截图；新增 `backend/config-sync.md` 契约并更新前后端 spec。

## 为什么这么做

配置分散在主进程（nodes/secrets/preflight-history）与渲染层 localStorage（nodeGroups/scenarios/appearance），同步必须跨两条存储边界。做法是主进程持有同步引擎与秘密/指纹，渲染层把本地业务配置作为快照传入并把合并结果写回，token/口令/秘密永不到渲染层持久化。合并用条目级 updatedAt + tombstone 而不是整文件覆盖，才能支持多设备自动双向同步不互相丢数据；禁用同步项时不清理/不覆盖远端集合，避免关闭一项同步导致远端数据被删。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/sync.ts` | 新建：同步文档 schema/校验/合并/tombstone/计数 |
| `apps/desktop/src-main/secure-store.ts` | 新建：加密 JSON 存取（safeStorage/AES 回退） |
| `apps/desktop/src-main/sync-crypto.ts` | 新建：PBKDF2 + AES-256-GCM 秘密加解密 |
| `apps/desktop/src-main/sync-github.ts` | 新建：GitHub Gist 客户端（注入 fetch） |
| `apps/desktop/src-main/sync-manager.ts` | 新建：同步编排/指纹/日志/状态/模式语义 |
| `apps/desktop/src-main/preload.ts` / `main.ts` / `store-json.ts` | 修改：`sync.*` IPC 与 `savePreflightHistory` |
| `apps/desktop/src-renderer/sync-settings-panel.tsx` | 新建：设置-配置同步面板 |
| `apps/desktop/src-renderer/settings-drawer.tsx` | 修改：配置同步占位替换为真实面板 |
| `apps/desktop/src-renderer/store.ts` | 修改：同步状态/动作、快照应用、自动同步调度与触发点（本任务提交仅含 S3 改动） |
| `apps/desktop/src-renderer/App.tsx` | 修改：启动同步、状态订阅、注入面板（本任务提交仅含 S3 改动） |
| `apps/desktop/src-renderer/styles.css` | 修改：同步面板样式（仅 S3 改动与 token） |
| `apps/desktop/tests/{core/main,main,renderer}/…` | 新建：sync/secure-store/sync-crypto/sync-github/sync-manager/store-sync 共 101 项测试 |
| `.trellis/spec/backend/config-sync.md` 及 backend/frontend spec | 新建/修改：同步契约、安全边界、调度与测试要求 |
| `.trellis/tasks/12-31-config-sync-gist/` | 任务验证记录与截图 |

## 踩到的坑

- **坑位**：已绑定 Gist 但云端 `sqldiff-sync.json` 缺失时，执行「从云端下载」且同步项全关时曾不报错并写出空文档。
  **根因**：只有读到远端文档后才做缺失判断，空集合合并路径跳过了校验。
  **通用解法**：读取远端后、合并前统一校验 `mode === 'pull' && !remoteDoc` 并抛出「云端同步文件不存在，无法下载」；单测覆盖。
- **坑位**：同步应用快照时用尚未刷新的旧 `nodes` 做分组 reconcile，远端已删除的分组被本地旧节点引用而“复活”。
  **根因**：主进程已写回节点，但渲染层 `current.nodes` 还是旧值，reconcile 把旧分组名合并回配置。
  **通用解法**：`nodesChanged` 为真时不拿 `current.nodes` reconcile，等 `refreshNodes()` 后用新节点 reconcile；已回归测试。
- **坑位**：Preflight 历史读取失败时以空数组上报，可能被主进程当作“本地清空历史”而误删远端条目。
  **根因**：读失败与空列表语义未区分。
  **通用解法**：`LocalSyncInput.preflightHistory` 可为省略，失败时不传字段，主进程回退读取自己的历史文件；`pruneTombstones` 需传入同步项 flags 仅清理启用集合。均已写入 `backend/config-sync.md` 契约与单测。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/backend/config-sync.md`（新增跨层契约：文档 schema、合并/tombstone/指纹、加密参数、`sync.*` IPC、push/pull/disconnect 语义、错误矩阵、测试要求、Wrong/Correct）并更新 `backend/index.md`、`backend/directory-structure.md`、`frontend/state-management.md`、`component-guidelines.md`、`quality-guidelines.md`、`directory-structure.md`；不另建知识文件

## 遗留 / 后续

- [ ] 真实 GitHub PAT 与真实 Gist 的联调（需要用户在设置页填写 fine-grained PAT，含 Gists 读/写权限）；当前由 fake fetch/客户端与管理器单测覆盖协议与编排。
- [ ] 真实 Electron safeStorage 钥匙串路径与真实 preload IPC 点击未在 Electron 内验证（主进程单测覆盖两种加密路径，AES 回退已测）。
- [ ] WebDAV/S3 同步属路线图 P1-11，复用本同步引擎；`nodeOrder` 等纯本地 UI 状态不参与同步。
- [ ] 工作树中并行的节点拖拽排序（`node-groups.ts`/`store.ts`/`App.tsx`/`styles.css` 相关）与任务卡操作区样式/测试改动保持未提交，未包含在本任务提交中。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 67 文件 / 1115 项全绿（本任务新增 101 项）
npm run build       # 通过
```

无头 Chrome（Playwright + Vite dev，stub `window.sqldiff`）：36 项断言通过——连接状态区、同步项默认值、口令 <8 禁止勾选秘密与保存、测试连接、保存（不传空 token、清空输入框）、立即同步/上传/下载（确认框）/清空日志/断开连接、预览模式不可用提示不崩溃；`localStorage` 无 gist/口令/token；控制台 0 error；3 张截图见任务 `screenshots/`，详见 `verification.md`。

S3 独立提交（不含并行改动）在临时 clean worktree 复跑通过：typecheck / lint / 1106 项测试 / build。

复核（trellis-check）：可提交；自查修复 4 处同步边界（未启用集合 tombstone 清理、pull 缺文件校验、旧节点 reconcile 复活分组、Preflight 历史读取失败误删）并补 7 项回归测试。
