# 验证记录：配置同步（GitHub Gist 私有）

日期：2026-12-31
环境：macOS，Node 24.24，`apps/desktop`，无头 Google Chrome（Playwright，1440×900）

## 自动化门禁

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 67 文件 / 1115 项全绿（本任务新增 6 个测试文件 101 项；另有并行改动新增 1 项）
npm run build       # 通过（tsc --noEmit + vite build + tsc -p tsconfig.main.json）
```

> 工作树中同时存在其它并行用户指令的未提交改动（节点库拖拽分组/排序、任务卡按钮文案等）；
> 本任务未覆盖这些改动，仅在 `store.ts` / `App.tsx` / `styles.css` 上做增量编辑。门禁在包含这些改动的当前工作树上运行通过。

## 新增/修改文件

新增：

- `src-core/sync.ts` — 同步文档 schema/类型/严格校验/序列化/合并/tombstone/countChanges/diff/本地快照归一化（纯逻辑、浏览器安全）
- `src-main/secure-store.ts` — 通用加密 JSON 存取（safeStorage 优先，AES-256-GCM 主密钥回退，`<base>.secure.json` 0600）
- `src-main/sync-crypto.ts` — PBKDF2-SHA256（310,000 次）+ AES-256-GCM 秘密加解密
- `src-main/sync-github.ts` — GitHub Gist 客户端（注入 fetch；401/403/404/422/网络错误中文映射；`public:false`；单文件 PATCH）
- `src-main/sync-manager.ts` — 状态/加密配置/指纹/合并/应用/日志/单飞/事件
- `src-renderer/sync-settings-panel.tsx` — 设置-配置同步完整面板（含预览模式不可用提示）
- 测试：`tests/core/sync.test.ts`、`tests/main/secure-store.test.ts`、`tests/main/sync-crypto.test.ts`、`tests/main/sync-github.test.ts`、`tests/main/sync-manager.test.ts`、`tests/renderer/store-sync.test.ts`

修改：

- `src-main/preload.ts` — `api.sync` 契约与实现（status/testConnection/configure/disconnect/run/logs/clearLogs/onStatus）
- `src-main/main.ts` — 注册 `sync.*` IPC；延迟创建 `SyncManager`（userDataDir + vault + safeStorage）；状态经 `sync.status` 推送
- `src-main/store-json.ts` — 新增 `savePreflightHistory`（合并结果覆盖写回；非法条目过滤）
- `src-renderer/store.ts` — `syncStatus/syncLogs/syncBusy` + 同步动作；应用合并快照（不触发循环）；自动同步防抖/最小间隔/退避/单飞/pending；各变更点 `scheduleAutoSync()`
- `src-renderer/settings-drawer.tsx` — 配置同步占位替换为 `<SyncSettingsPanel/>`（保留 `syncPanel` 注入接口）
- `src-renderer/App.tsx` — 启动读取同步状态、订阅 `sync.onStatus`（含清理）、启动 2s 后触发启动同步、向 SettingsDrawer 传入真实面板
- `src-renderer/styles.css` — 同步面板样式（仅使用现有 token，深/浅两主题自适应）

## 单测矩阵（101 项新增）

| 文件 | 项数 | 覆盖要点 |
|---|---|---|
| `tests/core/sync.test.ts` | 23 | strict schema/version（version>1 提示升级、未知 schema/未知字段丢弃）、entry 校验、序列化往返、合并（本地新胜/远端新胜/同时间取远端/非法时间按 0/tombstone 覆盖旧值/未启用集合保留远端/深拷贝）、countChanges（pushed/pulled/conflicts）、diffDocuments、pruneTombstones（30 天/自定义天数/非法时间/flags 仅清理已启用集合）、同步项默认值与 selectedScenarios 跟随 scenarios、local snapshot 归一化与非法输入 |
| `tests/main/secure-store.test.ts` | 9 | 文件名归一化与非法名拒绝、AES-GCM 回退往返/权限 0600/落盘无明文、safeStorage 优先路径、损坏 JSON/结构非法/未知 provider/密文篡改/钥匙串不可用/解密失败错误、循环引用序列化失败、删除幂等 |
| `tests/main/sync-crypto.test.ts` | 8 | PBKDF2 派生确定性/差异/长度/非法参数、默认 310,000 次迭代与字段校验、加密不含明文、随机 salt/IV 每次不同、空秘密往返、错口令/空口令、密文/tag/IV 篡改、字段缺失/类型非法/盐过短/tag 截断统一报错 |
| `tests/main/sync-github.test.ts` | 20 | 空 token/gistId 校验、状态码中文映射、GET /user 认证头与缺 login、401/403/404/500/网络异常/JSON 解析失败、getGistFile（存在/缺失/截断/404/非法 id 不发请求）、createGist payload（public:false/description/单文件/字符串与自定义文件名/缺 id）、updateGist PATCH 仅本文件且保留其他文件、错误不泄露 token |
| `tests/main/sync-manager.test.ts` | 30 | 未配置状态与默认项；configure 校验/加密落盘无明文 token 口令 login/绑定已有 Gist 校验/GitHub 失败不落盘/token `''` 清除；testConnection 校验与错误；配置损坏恢复；首次建 Gist 并保存 gistId/二次同步不重复 PATCH；第二台设备绑定拉取；时间戳冲突计数与合并结果；远端 tombstone 删除本地节点；本地删除 tombstone 稳定且 30 天后 prune；禁用集合不合并/不应用/保留远端；Preflight 历史上传/拉取写回文件；push 覆盖启用集合且保留禁用集合；pull 覆盖本地且不写远端；未绑定 pull 报错；已绑定但云端文件缺失时 pull 报错（含全关闭同步项）；未启用集合过期 tombstone 不清理、不改写远端；secrets 密文块（enc/kdf/iterations/salt/iv/data，无明文）；同口令第二设备解密恢复 Vault 且不循环；错口令跳过秘密（本地秘密与远端密文不变、其他项继续、可读警告/日志）；更换口令重新加密上传且旧口令失败；删除全部秘密 tombstone 与远端设备清理；错误日志/lastError；错误文本 token 口令脱敏为 `***`；日志上限 100；单飞并发返回同一 promise 且只创建一次；>900KB 拒绝；disconnect 清理配置且不动远端/本地数据；clearLogs |
| `tests/renderer/store-sync.test.ts` | 11 | runSync 应用快照写 store 与业务 localStorage（仅 4 个业务 key，无 gist/login）、local 入参不含秘密字段、nodes 被远端更新时不复用旧节点 reconcile（已删除分组不复活）、Preflight 历史读取失败时不传该字段（避免误删远端）、应用快照不触发循环、预览模式容错、失败路径 toast 与状态刷新、自动同步防抖 2s（连续变更合并一次、静默无 toast）、autoSync 关闭/未配置不触发、runStartupSync 已配置且 autoSync 执行一次静默双向同步、关闭 autoSync/未配置不执行、距上次同步不足 10s 延后 |

## 无头浏览器 smoke（Vite dev + Playwright 系统 Chrome）

方式：`npm run dev -- --host 127.0.0.1 --port 5193` + Playwright；共 **36 项断言全部通过**；控制台 0 error（忽略无关 favicon 404）。截图见 `screenshots/`。

断言摘要：

1. 注入 `window.sqldiff` stub（模拟 Electron preload）打开设置 → 配置同步：状态区显示「已连接 / octocat / gist-demo / 上次同步 / 口令未设置」；6 个同步项复选框渲染，默认勾选节点/分组/场景/界面偏好，不勾选 Preflight 历史与节点秘密；日志渲染 3 条（含 1 条错误行与脱敏原因）；DOM 不含明文 token。
2. 口令校验：未设口令（及口令 <8 位）时「节点秘密」复选框禁用；输入短口令显示「同步口令至少 8 位」且保存按钮禁用；输入 ≥8 位后复选框启用，勾选 secrets 无错误。
3. 测试连接：显示成功提示；IPC 入参携带 gistId。
4. 保存并连接：调用 `configure` 传入 `items.secrets=true` 与口令，留空 token 时**不传 token 字段**（保留已存值）；提交后 token/口令输入框清空；状态区显示口令已设置；`localStorage` 仅含业务配置 key（`sqldiff.nodeGroups.v1` 等），不含 gist/口令/token，也不存在任何同步配置/状态 key。
5. 立即同步：`run` 入参 `mode=bidirectional`，`local` 快照字段仅 `appearance,nodeGroups,preflightHistory,scenarios,selectedScenarioIds`（无秘密字段）；完成提示可见。
6. 上传到云端 / 从云端下载：确认框接受后分别以 `push` / `pull` 调用 `run`。
7. 清空日志：日志区变为「暂无同步日志」。
8. 主题：切换浅色 `data-theme=light` 后截图正常；切回深色。
9. 断开连接：确认框接受后调用 `disconnect`，状态显示未配置，同步操作按钮禁用。
10. 预览模式（无 `window.sqldiff`）：面板显示「当前为预览模式（无主进程），配置同步不可用；请在 Electron 桌面端使用。」无崩溃、无控制台错误。

## 截图索引（`screenshots/`）

- `01-sync-panel-dark.png` — 设置-配置同步（深色，已连接状态，含 3 条日志与错误行）
- `02-sync-panel-light.png` — 设置-配置同步（浅色）
- `03-sync-panel-preview.png` — 预览模式不可用提示

## 安全审计

- **token / 口令不回显、不入 localStorage、不进日志**：
  - `src-renderer/sync-settings-panel.tsx` 无 `localStorage` 调用；token/口令为组件内瞬态 `useState`，密码框 `type="password"`，保存后清空；状态只接收 `hasToken/hasPassphrase/login/gistId`。
  - `src-renderer/store.ts` 仅持久化既有业务 key（`sqldiff.lastCombo` / 场景 / 节点分组 / 节点顺序 / 外观），无任何同步配置/状态 key（单测与 smoke 均断言）。
  - `sync-manager.ts` 日志/错误经 `safeMessage` 脱敏（已保存 token 与口令替换为 `***`）；单测断言错误消息、日志、`sync-state.json` 不含 token/口令/秘密明文。
- **配置文件加密落盘**：`secure-store` 写 `<name>.secure.json`；`sync-config.json` 经 `secureFilePath` 归一为 `sync-config.secure.json`，内容仅为 `{provider, data, iv?}` 密文包装（0600）。单测断言文件中不含 token / 口令 / login 明文（AES-GCM 回退路径与 safeStorage 路径均验证）。
- **远端 Gist**：`public:false`（单测断言 payload）；`secrets` 仅为 `{enc:'aes-256-gcm', kdf:'pbkdf2-sha256', iterations:310000, salt, iv, data}` 密文块，单测断言远端原文不含口令/秘密明文；错口令时跳过秘密应用、不覆盖本地秘密、不覆盖远端密文；更换口令才（在已有口令被替换时）重新加密上传。
- **IPC 边界**：`api.sync` 的 `run` 入参只含 `mode + local`（无秘密；`local` 字段白名单在单测与 smoke 中断言）；节点秘密仅主进程经 Vault 读写；`sync.*` 返回值/状态不含 token/口令/秘密。
- **代码 grep 审计**：
  - `grep -rn "console\." src-main/sync-*.ts src-main/secure-store.ts src-renderer/sync-settings-panel.tsx` → 空
  - `grep -rn "localStorage" src-renderer/sync-settings-panel.tsx` → 仅注释
  - 渲染层新增代码无 `node:*` / `electron` / `mysql2` / `ssh2` 导入（`src-core/sync.ts` 仅依赖 core 纯模块）
- **不引第三方依赖**：仅用 Node 内置 `node:crypto` 与全局 `fetch`。

## 关键设计决策 / 与设计的偏差说明

1. **加密配置文件名**：设计 §3.1 约定 `secure-store` 写 `<name>.secure.json`，因此实际落盘为 `sync-config.secure.json`（调用名 `sync-config.json` 经归一化）；内容为加密 JSON，无明文 token。
2. **口令更换判定**：仅当已有已保存口令被替换为新口令时置 `reencryptSecrets` 强制重新加密上传；首次在设备上设置口令不会强制覆盖远端（避免新设备输错口令把远端密文冲掉）。错口令时 `secrets` 集合跳过合并且不写远端、不删本地/远端秘密，其他同步项继续并返回可读警告（同时写入日志与 `lastError`）。
3. **secrets 单条目语义**：本地无秘密且从未同步过秘密（新设备）→ 不带本地 secrets 条目，远端可解密则拉取写入 Vault；本机曾同步过秘密且现已全部删除 → 推送 tombstone，其他已同步设备拉取后清除本地秘密；远端 tombstone 覆盖本地旧秘密。
4. **push / pull 语义**：`push` 用本地覆盖启用集合、未启用集合保留远端；`pull` 用远端覆盖启用集合（远端缺失该集合时保留本地，避免旧远端误清空本地），未启用集合不动；`pull` 在未绑定 Gist 时报错。
5. **token 清除**：`configure({ token: '' })` 等同断开连接（清除本地 Token/Gist 绑定/口令，保留远端与本地数据、记录 disconnect 日志）。
6. **大小保护**：序列化文档超过 900,000 字符直接报错并提示关闭「Preflight 历史」同步，不静默截断。
7. **日志顺序与上限**：新 → 旧存储，最多 100 条；设置页展示最近 20 条。
8. **合并顺序**：本地条目顺序在前、远端独有条目追加（保持分组/场景数组顺序）；相同时间取远端。
9. **自动同步**：渲染层 2s 防抖、启动延迟 2s、最小间隔 10s、失败退避 30s、单飞（主进程也单飞并复用进行中 promise）、pending 补跑；应用合并快照直接写 state/localStorage，不经过会触发的公开动作，且刷新 `nodes` 不调度同步（单测覆盖无循环）。

## check 阶段复核修复（trellis-check，2026-12-31）

复核期间发现并直接修复 4 处边界问题，均补回归测试：

1. **未启用集合的过期 tombstone 被清理并改写远端**（违反「未启用项不删除远端对应集合内容」）：
   `src-core/sync.ts` 的 `pruneTombstones` 增加可选 `flags` 参数（只清理已启用集合），`src-main/sync-manager.ts` 传入 `flags`。测试：`tests/core/sync.test.ts`「传入 flags 时只清理已启用集合…」、`tests/main/sync-manager.test.ts`「未启用集合的过期 tombstone 不清理、不改写远端」。
2. **`pull` 在已绑定 Gist 但云端文件缺失时（全同步项关闭）会继续写远端空文档**：
   `sync-manager.ts` 读取远端后统一校验 `mode === 'pull' && !remoteDoc` 抛「云端同步文件不存在，无法下载」。测试：`tests/main/sync-manager.test.ts`「已绑定 Gist 但云端同步文件缺失时 pull 报错…」。
3. **应用同步快照时用未刷新的旧节点 reconcile，可能把远端已删除的分组重新“复活”**：
   `src-renderer/store.ts` `applySyncSnapshotToStore` 在 `nodesChanged` 为真时不再用旧 `current.nodes` reconcile（改由随后的 `refreshNodes` 用新节点 reconcile）。测试：`tests/renderer/store-sync.test.ts`「nodes 被远端更新时…已删除分组不复活」。
4. **渲染层读取 Preflight 历史失败时以空数组上报，可能被当成“本地已清空历史”而误删远端**：
   `LocalSyncSnapshot.preflightHistory` 输入类型改为可选（新增 `LocalSyncInput`；输出快照仍必填），`store.ts` 的 `runSync` 读取失败时不传该字段，主进程回退读取自己的历史文件。测试：`tests/renderer/store-sync.test.ts`「读取 Preflight 历史失败时不传 preflightHistory…」。

额外补充 `runStartupSync` 的 2 项单测（已配置+autoSync 触发一次静默双向同步；关闭 autoSync/未配置不执行）。

复核后重跑门禁：`npm run typecheck`、`npm run lint`、`npm test`（67 文件 / 1115 项全绿）、`npm run build` 全部通过。

## 未覆盖 / 说明

- **真实 GitHub 网络路径**：未使用真实 PAT 访问 GitHub（不把任何真实 token 写入测试/产物）；GitHub 客户端用注入 fake fetch 覆盖成功与 401/403/404/422/500/网络异常/截断等，管理器用假 GitHub 客户端跑完整编排流程。真实 Gist 创建/更新需用户提供 PAT 手动验证。
- **真实 Electron 进程 IPC / safeStorage 钥匙串**：无头 smoke 使用 `window.sqldiff` stub 验证渲染层，真实 preload `sync.*` 通道与 Electron safeStorage 路径未在 Electron 内点击验证；主进程编排与两套加密通道由 Vitest（临时目录 + 假 safeStorage）覆盖。AES-GCM 回退路径为无钥匙串环境的主路径。
- **双设备真实并发**：多设备合并/冲突/秘密恢复用同一 fake GitHub + 两个临时 userData 目录的同步管理器实例模拟验证，未在真实网络并发下验证。
- **服务端限流细节**：403 统一提示「权限不足或请求被限流」，未区分 GitHub 响应头 rate-limit 细分文案。
- **`pull` 时本地未在本地快照中的节点节点顺序**：`nodeOrder`（拖拽排序）不在同步范围（纯本地 UI 状态，按设计不同步）。
- 真实 Electron 打包/签名不在本任务范围。

## 建议 spec 更新要点（主会话负责落盘）

1. 新增 `.trellis/spec/backend/config-sync.md`：同步文档 schema（`sqldiff-sync` v1 / `sqldiff-sync.json`）、集合与单条目 key（`selectedScenarios/appearance/secrets` 用 `current`）、合并规则（时间新者胜/相同取远端/tombstone 30 天/未启用集合保留远端）、指纹机制（sha256(stableStringify(value))，变则 now 否则沿用）、主进程模块职责（`secure-store` / `sync-crypto` / `sync-github` / `sync-manager`）、加密参数（PBKDF2-SHA256 310,000 次、salt≥16B、iv 12B、AES-256-GCM）、文件位置（`sync-config.secure.json` 加密、`sync-state.json` 明文仅 deviceId/指纹/状态/日志）、`sync.*` IPC 契约与安全边界（token/口令/秘密永不进日志/状态/IPC 返回；`sync.run` 入参不含秘密；渲染层不直连 GitHub；`public:false`）、错误映射与 900KB 上限、push/pull/disconnect 语义、首次建 Gist 流程。
2. `.trellis/spec/backend/index.md` 与 `directory-structure.md`：登记 `config-sync.md` 指南与新增模块/测试文件。
3. `.trellis/spec/frontend/state-management.md`：同步状态（`syncStatus/syncLogs/syncBusy`）、同步动作、应用合并快照不触发循环、自动同步调度规则（防抖 2s / 启动 2s / 最小间隔 10s / 退避 30s / 单飞+pending）、localStorage 不存同步配置/token/口令。
4. `.trellis/spec/frontend/component-guidelines.md`：`SyncSettingsPanel` 行为（token/口令瞬态、不回显、口令≥8 未设时禁用 secrets 复选框与保存、二次确认操作、预览模式不可用提示、日志最近 20 条）。
5. `.trellis/spec/frontend/quality-guidelines.md`：同步面板的 smoke 断言与秘密/token 检查项（本文件作为证据）。
