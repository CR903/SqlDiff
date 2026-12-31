# 设计：配置同步（GitHub Gist）

父设计见 `.trellis/tasks/12-31-theme-statusbar/design.md` §4。

## 1. 文件与模块

```text
src-core/sync.ts                 # schema/类型/校验/合并/tombstone/countChanges
src-main/secure-store.ts         # 通用加密 JSON 存取（safeStorage 优先，AES-GCM 主密钥回退）
src-main/sync-crypto.ts          # 口令派生 + 秘密加解密（node:crypto）
src-main/sync-github.ts          # GitHub Gist API 客户端（注入 fetchFn）
src-main/sync-manager.ts         # 状态/配置/指纹/执行、主进程编排、事件
src-main/main.ts                 # 注册 sync.* IPC、带上下文调用 sync-manager
src-main/preload.ts              # api.sync 契约
src-renderer/sync-settings-panel.tsx
src-renderer/store.ts            # 同步状态、自动调度、应用合并结果
src-renderer/settings-drawer.tsx # 注入 <SyncSettingsPanel/>
tests/core/sync.test.ts
tests/main/secure-store.test.ts
tests/main/sync-crypto.test.ts
tests/main/sync-github.test.ts
tests/main/sync-manager.test.ts
```

## 2. `src-core/sync.ts`

- 常量：`SYNC_SCHEMA='sqldiff-sync'`、`SYNC_VERSION=1`、`SYNC_FILE='sqldiff-sync.json'`、`SYNC_COLLECTIONS`。
- 类型：`SyncCollection`、`SyncEntry<T> = { updatedAt: string; value?: T; deleted?: true }`、`SyncCollections`、`SyncDocument`、`SyncItemFlags = { nodes; nodeGroups; scenarios; appearance; preflightHistory; secrets }`、`LocalSyncSnapshot`（nodeGroups/scenarios/selectedScenarioIds/appearance/preflightHistory）。
- 函数：
  - `parseSyncDocument(raw: unknown): SyncDocument`：严格校验 schema/version/collections/entry 结构；version>1 抛「同步数据来自更新版本的 SqlDiff，请先升级」；未知 schema 抛错；缺失 collections 容错为空对象。
  - `serializeSyncDocument(doc): string`。
  - `mergeSyncDocuments(local, remote, flags)`：仅合并 flags 为 true 的集合；每集合逐 id：本地无→远端；远端无→本地；都有时比较 `Date.parse(updatedAt)`（无效时间视为 0），大者胜出，相等取远端 entry（若值相同时任意）；`deleted` 与 `value` 一起参与比较；`secrets` 视为单条目集合 `current`；返回合并文档（保留远端未启用集合原样，保证 PATCH 不丢数据）。
  - `diffDocuments(before, after)`/`countChanges(local, merged)`：pushed/pulled/conflicts 计数（以 entry 引用/序列化比较）。
  - `pruneTombstones(doc, now, maxAgeDays=30)`。
- 单测覆盖边界：时间相等等权、tombstone 覆盖旧值、旧值不能复活 tombstone、flags 关闭时远端集合保留、坏数据抛错、序列化往返。

## 3. 主进程

### 3.1 `secure-store.ts`
- `saveSecureJson(userDataDir, name, value: unknown, safeStorage?: SafeStorageLike|null)`：`JSON.stringify`；safeStorage 可用 → `{provider:'safestorage', data: base64(encryptString(json))}`；否则 `{provider:'aes-gcm', ...aesGcmEncrypt(masterKey, json)}`（主密钥 `loadOrCreateMasterKey`）。写 `<name>.secure.json`（0600）。
- `loadSecureJson<T>(userDataDir, name, safeStorage)`：读文件、按 provider 解密+JSON.parse；不存在返回 null；解密/解析失败抛可读错误（调用方决定回退/提示）。
- `deleteSecureJson(userDataDir, name)`。
- 复用 `vault.ts` 导出的 `loadOrCreateMasterKey`/`aesGcmEncrypt`/`aesGcmDecrypt`/`SafeStorageLike`；不改 vault 既有行为。

### 3.2 `sync-crypto.ts`
- `PBKDF2_ITERATIONS = 310_000`。
- `deriveSyncKey(passphrase: string, salt: Buffer, iterations = PBKDF2_ITERATIONS): Buffer`（`pbkdf2Sync(passphrase, salt, iterations, 32, 'sha256')`）。
- `encryptSecrets(secrets: Record<string, SecretBundle|undefined>, passphrase: string): SyncSecretsBlock`：生成随机 salt 16B、iv 12B，AES-256-GCM 加密 `JSON.stringify(secrets)`；返回 `{ enc:'aes-256-gcm', kdf:'pbkdf2-sha256', iterations, salt: b64, iv: b64, data: b64(ct||tag) }`。
- `decryptSecrets(block, passphrase): Record<string, SecretBundle>`：校验字段/长度；失败抛「同步口令错误或加密数据损坏」。
- 口令为空/过短由上层校验（≥8 位）。
- 测试：往返、错口令、密文篡改、字段缺失、不同 salt/iv 每次不同。

### 3.3 `sync-github.ts`
- `createGithubClient(token, fetchFn = globalThis.fetch)`：`headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }`。
  - `getUser(): Promise<{ login: string }>`（`GET https://api.github.com/user`）。
  - `getGistFile(gistId, filename): Promise<{ content: string | null; gistId: string; exists: boolean }>`（`GET /gists/:id`，404 → clear error）。
  - `createGist(doc, filename): Promise<{ gistId: string }>`（`POST /gists`，`{ description: 'SqlDiff sync config', public: false, files: { [filename]: { content } } }`）。
  - `updateGist(gistId, doc, filename): Promise<void>`（`PATCH /gists/:id`，files object；Gist 内可能还有其他文件，PATCH 只传本文件名会保留其他文件；用 `{ files: { [filename]: { content } } }`）。
  - 错误映射：401 → 「GitHub Token 无效或已过期」；403 → 「GitHub 权限不足或请求被限流（请确认 Token 含 gist 权限）」；404 → 「Gist 不存在或无权访问」；其他 → `GitHub 请求失败（HTTP n）`；网络异常 → 「网络错误，无法连接 GitHub」。不把 token 拼进错误文本。
- 测试注入 fake fetch 覆盖成功与各错误码、payload 中 `public:false`/filename/content、无 token 泄露。

### 3.4 `sync-manager.ts`
- 依赖注入（便于测试）：`userDataDir`、`vault`、`safeStorage`、`fetchFn`、`now()`、`openExternal` 不需要。
- 磁盘：
  - `sync-config.json`（encrypted，见 secure-store）：`{ version:1, token:string, gistId?:string, login?:string, autoSync:boolean, items:SyncItemFlags, passphrase?:string }`。
  - `sync-state.json`（明文 JSON）：`{ version:1, deviceId, fingerprints: Record<collection, Record<id, { hash:string; updatedAt:string }>>, logs: SyncLogEntry[] }`。
- 指纹：`hash = sha256(stableStringify(value))`；每次 `run`：
  1. 读配置；未配置抛「尚未配置同步」。
  2. 两个串行队列/单飞锁（进行中直接拒绝或复用进行中 promise；IPC 返回 `{ syncing:true }` 或等待——建议等待进行中后返回同一结果；自动同步调用失败则记录日志）。
  3. 构建本地文档：主进程读取 `nodes.json`（`NodeMeta[]`）、`preflight-history`（可选）、secrets（仅当 items.secrets 且口令存在时用 `vault.get` 逐个读取有效秘密；无秘密的节点跳过）；合并渲染层入参 `local`（nodeGroups/scenarios/selectedScenarioIds/appearance/preflightHistory）。用 `sync-state.fingerprints` 计算每项 `updatedAt`：指纹变 → now，未变沿用旧时间；本地消失 → tombstone（now）；新项 → now。节点分组中 `nodeGroups` 为数组，按 id；`selectedScenarios`/`appearance` 单条目 key `current`。
  4. 远端读取：gistId 不存在时若有 gistId 则 fetch；远端 404 → 错误；gistId 未配置 → 本地文档即远端初始（稍后创建）。
  5. 合并：`mergeSyncDocuments(localDoc, remoteDoc, flags)`；模式：`bidirectional` 正常合并；`push` 直接用本地集合覆盖远端启用集合（未启用保留远端）；`pull` 用远端覆盖本地启用集合（本地没有的远端条目写入，远端缺失的本地保留？显式下载 = 用云端覆盖本地，启用集合以远端为准，包含 tombstone 删除；未启用不动）。
  6. 写远端：若为 push 或合并后与远端有差异（序列化比较）→ `updateGist` 或首次 `createGist`（保存 gistId/login）。
  7. 应用本地：写回 nodes（仅变化时 `saveNodes`）、secrets（仅解密成功且 items.secrets 且合并后与本地不同；逐节点 `vault.set/remove`，deleted/tombstone 节点删除秘密；节点不存在于 nodes 时跳过）、preflight-history（写文件，若可 inject）；更新 fingerprints（以合并文档为基线，记录 `value` 指纹与 `updatedAt`），写 `sync-state.json`；生成返回 snapshot（渲染层应用）。
  8. 日志：`{ at: ISO, action: 'connect'|'disconnect'|'merge'|'push'|'pull'|'error', summary: string, error?: string }`；最多 100 条；`lastSyncAt` 可取最近成功日志时间。
  9. 返回 `{ status, snapshot, nodesChanged, summary, message }`。
- 配置方法：`status()`、`testConnection(input?)`、`configure(input)`（token 缺省保留；`''` 清除；先测试 token；自动创建/校验 gistId；保存 passphrase；若 items.secrets 且无口令抛错）、`disconnect()`（删 config；保留 state deviceId/logs? 清 logs 可选——设计：清 config 与 gistId，保留 deviceId 与 logs 并追加 disconnect 日志）、`logs()`、`clearLogs()`、`onStatus` 事件（`sync.status` 推送 syncing/lastSyncAt/lastError/status 全量）。
- 首次连接若没有 gistId：`configure` 阶段只测试 token（可测试已有 gistId）；首次 `run` 时 `createGist` 保存 gistId + login + 日志 `connect`。
- 秘密口令更换：设置页改口令后 `configure` 存新口令；下次同步 secrets 条目时间戳因密文改变而更新并推送；旧密文被覆盖。清除口令需先取消勾选 secrets 或同时取消勾选。
- `onStatus` 推送节流：状态变化即推；渲染层只读。

### 3.5 IPC 契约（preload）
按父设计 §4.3 实现 `api.sync`（`status/testConnection/configure/disconnect/run/logs/clearLogs/onStatus`）；类型从 `preload.ts` 导出给 renderer `import type`。`main.ts` 延迟创建 `SyncManager`（userDataDir + vault + safeStorage，与 getContext 同源）并注册 `ipcMain.handle('sync.*')`。错误经既有 `sanitizeIpcError` 在 renderer 显示。

## 4. 渲染层

- `store.ts`：新增 `syncStatus: SyncStatus | null`、`syncLogs: SyncLogEntry[]`、`syncBusy`、`refreshSyncStatus()`、`runSync(mode)`（调用 IPC、应用返回 snapshot：`setAppearance(snapshot.appearance)` 静默/无循环、写 nodeGroups/scenarios/selectedScenarioIds localStorage 与 store、`refreshNodes`、刷新 preflight 历史事件（S3 若 preflight 历史面板未打开可只写 localStorage? 它来自主进程 IPC，调用已有刷新方式））、`scheduleSync()`（防抖 2s + 自动开关 + 单飞 + 退避）。
- 触发点：`saveNodeGroup/removeNodeGroup/importNodeGroups`、节点 CRUD/导入/星标/使用次数、`saveScenario/removeScenario/selected`、`setAppearance`、preflight 历史 append 后调用 `scheduleSync()`；App 启动 effect 在 2s 后若 autoSync→`runSync('bidirectional')`；订阅 `window.sqldiff.sync.onStatus` 更新 store（清理订阅）。
- 应用合并结果时避免循环：同步动作内部直接写状态/localStorage（不通过会触发 scheduleSync 的公开动作，或用 `suppressSyncUntil = Date.now()+2000`）；指纹机制本身保证多数场景无新变化，但需显式防抖保护。
- `sync-settings-panel.tsx`：
  - 本地草稿：token（空=不改）、gistId、passphrase、items（复选框）、autoSync。
  - 显示：已连接 login/gistId、上次同步、syncing、错误；日志列表（最近 20）+ 清空。
  - 按钮：测试连接（用草稿 token/gistId）、保存并连接（`configure`）、立即同步（双向）、上传到云端（confirm）、从云端下载（confirm）、断开连接（confirm）、清除日志。
  - 口令输入：password 类型；已设置时显示「已设置（不回显），可重新输入替换」+「清除口令」；勾选 secrets 时若没有口令则禁用保存并提示。
  - 每次操作后刷新 status/logs 并 toast 结果；错误显示面板内 `.form-err` + toast。
- `settings-drawer.tsx`：S2 占位替换为 `<SyncSettingsPanel/>`（S3 落地后在 S3 commit 修改）。

## 5. 自动同步细节

- 调度：`scheduleAutoSync()` 模块级 timer；每次调用清/重置 2000ms 定时；到时检查 `syncStatus?.configured && autoSync && !syncing`；失败后设 `retryAfter = now + 30_000`；最小触发间隔 10s（若 `lastSyncAt` 距今 < 10s 则延后）。
- 启动：`App` mount 后 `setTimeout(() => runSync('bidirectional', { silent:true }), 2000)`，仅当已配置且 autoSync。
- 并发：`syncBusy` 状态 + 主进程单飞；自动同步进行中又触发变更 → 结束后再补一次（pending 标志）。
- 应用快照：不触发额外自动同步（用内部 set 或 suppress 标记）。

## 6. 迁移与测试策略

- 所有磁盘文件新增，无既有数据迁移。损坏的 `sync-config.json` → status `configured:false` + 记录错误，允许重新配置覆盖。
- 单测优先纯函数 + 注入 fake（fetch/vault/safeStorage/now）；`sync-manager` 测试用临时目录（`fs.mkdtemp`）+ 假 Vault/假 GitHub 客户端（或注入 fetch）跑完整流程。真实 GitHub 手动 smoke 可选（需用户 PAT，不写入 CI/产物）。
- 脚本依赖：不新增 npm 包。

## 7. 风险与边界

- 首次同步本地时间戳全为 now，可能覆盖远端同名条目：UI 在首次连接提示「首次同步将以本机配置为主合并，建议先确认云端是否有重要配置」（文案）；仍按规则合并。
- Gist 大小限制（单文件建议 < 1MB）：文档含 Preflight 历史可能较大；序列化前计算大小，超过 ~900KB 时提示/自动不勾选？设计：`run` 前若 payload > 900_000 字符，返回错误提示关闭 Preflight 历史同步；不静默截断。
- Gist API 限流：自动同步防抖与最小间隔，错误提示含「限流」。
- 令牌权限：说明需 fine-grained token（Gists: Read and write）或 classic token（gist scope）。
