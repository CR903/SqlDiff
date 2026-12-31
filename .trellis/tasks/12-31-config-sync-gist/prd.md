# 配置同步（GitHub Gist 私有）

父任务：`12-31-theme-statusbar` · 前置：S1（appearance 数据）、S2（设置抽屉注入位）。S4 不构成依赖。

## Goal

提供基于 GitHub 私有 Gist 的多设备配置同步：用户填 PAT（及可选 Gist ID）连接；同步项可勾选（节点、分组、场景、界面偏好、Preflight 历史、可选的节点秘密）；默认自动双向合并（启动 + 变更防抖）+ 手动立即同步；秘密用同步口令端到端加密；提供状态、日志与可读错误；不破坏本地数据、不泄露 token/口令/秘密。

## Requirements

### 连接与凭据
- 设置-配置同步页可输入 GitHub PAT（password 输入；已保存后只显示「已保存」状态，不回显明文；可替换/清除）与可选 Gist ID（留空 = 自动创建私有 Gist；填写 = 绑定已有 Gist）。
- 「测试连接」：校验 token（`GET /user` 获取 login）、校验/拉取指定 Gist；失败给可读中文错误（401 token 无效/过期、403 权限不足或限流、404 Gist 不存在、网络错误）。
- 保存后：`configure` 持久化加密配置并生成/保存 gistId；状态显示连接状态（未配置/已连接 + login + Gist ID）与上次同步时间。
- PAT 仅存主进程加密文件；不得进入 localStorage、日志、错误文本或 IPC 回传给渲染层；remote Gist 为 `public:false`。
- 「断开连接」：二次确认后清除本地 PAT/gistId/口令等配置与绑定（不删除远端 Gist、不改本地数据）。

### 同步内容（同步项可勾选）
- `nodes` 节点元数据（NodeMeta，不含秘密）与 `nodeGroups` 分组配置：默认勾选。
- `scenarios` 场景配置 + `selectedScenarios` 勾选状态：默认勾选。
- `appearance` 主题模式 + 强调色：默认勾选。
- `preflightHistory` Preflight 历史：默认不勾选。
- `secrets` 节点秘密（密码/私钥/口令）：默认不勾选；勾选必须设置同步口令（至少 8 位，界面校验），未设口令禁止勾选/保存。
- 不包含：节点本地密钥库 master key、同步 token、同步口令明文以外的敏感信息、界面折叠状态等纯本地 UI 状态。
- `secrets` 使用口令派生密钥（PBKDF2-SHA256，随机 salt ≥16B，迭代 ≥310,000）+ AES-256-GCM 加密；密文块随同步数据写入 Gist；换设备输入相同口令可解密恢复，不依赖本机主密钥。错口令/密文损坏时给出明确错误、跳过秘密应用，不影响其他同步项。
- 同步口令在主进程加密保存（可选记住；默认记住，以便自动同步解密；设置页可清除/更换口令；更换口令需重新加密上传）。口令、明文秘密、token 不得出现在日志/远端除加密块外的任何位置。

### 合并与同步策略
- 远端文档：私有 Gist 中单文件 `sqldiff-sync.json`，schema `sqldiff-sync`、version 1，包含各集合条目 `{ updatedAt, value | deleted }`。
- 自动同步：默认开启；应用启动后自动执行一次；本地配置变更（节点/分组/场景/外观/Preflight 历史/秘密）后防抖（约 2s）执行双向同步；单飞锁（同步中不重入）；失败退避、不阻塞 UI、不弹阻塞错误（写日志 + 状态错误）。
- 手动操作：立即同步（双向合并）；上传到云端（本地覆盖远端，二次确认）；从云端下载（远端覆盖本地，二次确认，先拉取再应用）。显式覆盖结果写日志。
- 冲突：条目级按 `updatedAt` 较新者胜出，时间相同取远端；删除使用 tombstone（30 天后清理）；未启用的同步项不参与合并、不删除远端对应集合内容。
- 合并结果：主进程写回 nodes.json/秘密/preflight-history 并更新指纹；返回渲染层快照（nodeGroups/scenarios/selectedScenarioIds/appearance/preflightHistory），渲染层写 localStorage、刷新 store/nodes/preflight 状态；应用合并结果不得再次触发无意义的自动同步循环。
- 首次连接：远端为空 → 创建/上传；远端已有数据 → 先合并（本地缺失则拉取远端；双方均有按时间）；校验失败不写入本地。

### 状态、日志与安全
- 状态：configured、hasToken、login、gistId、autoSync、items、hasPassphrase、syncing、lastSyncAt、lastError。
- 日志：时间、动作（connect/merge/push/pull/error 等）、摘要（条目数/冲突数/错误），保留最近 100 条；设置页展示最近约 20 条并可清空；日志不包含 token/口令/秘密明文。
- 错误处理：所有失败给可读中文提示并 `sanitizeIpcError` 风格净化；网络/权限/损坏数据均不破坏本地已有配置与数据。
- 安全：严格校验远端文档 schema/类型；拒绝未知 schema 或更高版本并提示升级；不把远端未知字段写入本地；渲染层不直接访问 GitHub。

### 与既有规划的关系
- 本次只做 GitHub Gist 后端；WebDAV/S3 在 `docs/roadmap.md` P1-11，复用同步引擎（文档 schema/合并/指纹/加密/日志）。

## 约束

- 渲染层不 import 主进程；同步 IPC 全部经 `preload.ts` + `main.ts` + 类型契约；共享纯逻辑放 `src-core/sync.ts`。
- 新增依赖仅限 Node 内置 `crypto`（口令派生/AES）与主进程 fetch（Node/Electron 内置），不引入第三方 GitHub SDK。
- 节点秘密只能由主进程 Vault 读取/写入；`sync.run` 的渲染层入参不得包含任何秘密。
- 同步配置/状态/日志存于 `userData`：`sync-config.json`（加密）、`sync-state.json`；不把同步状态/secret/指纹放 localStorage（除同步产生的业务配置仍按原 key 存储）。
- 不修改节点导出 JSON / DBeaver / DataGrip 契约；不改变现有 localStorage key 语义（仅新增 appearance 已由 S1 定义）。
- 更新 frontend/backend spec，新增 `backend/config-sync.md` 契约文档并在 `backend/index.md` 登记。

## Acceptance Criteria

- [ ] 单测（Vitest）：`sync.ts`（文档校验/序列化、合并算法含时间戳冲突/同时间取远端、删除 tombstone 不复活、未启用项不覆盖远端、计数、prune）；`sync-crypto.ts`（口令派生、加解密往返、错口令失败、密文篡改失败、随机盐/IV）；`sync-github.ts`（注入 fetch：成功、401/403/404、创建/更新 payload）；`sync-manager` / IPC 层（注入假 GitHub + 假 Vault：配置保存、自动/手动同步、首次绑定、推送/拉取、错误路径）；`secure-store.ts`（safeStorage 与 AES 回退读写、删除）。
- [ ] 远端文件 `sqldiff-sync.json` 结构正确（schema/version/collections/updatedAt）；不含明文 token/口令/秘密；`public:false`。
- [ ] 勾选 `secrets` 且设置口令后，远端 `secrets` 为密文块；用同一口令在第二份用户数据目录可解密恢复；错口令提示错误且不覆盖本地秘密/其他配置。
- [ ] 自动同步：启动触发、变更防抖触发、单飞、无循环触发；手动双向/上传/下载行为正确（覆盖操作有确认）；失败日志与状态可见。
- [ ] 设置-配置同步页：PAT/Gist ID/测试连接/同步项/口令/自动同步开关/状态/按钮/日志全部可用；token 不回显；所有错误有可读中文提示；深/浅两主题正常。
- [ ] `sync-config.json` 落盘加密（无明文 token）；日志、IPC 返回、错误信息不含 token/口令/秘密明文；`sync.run` 入参不含秘密。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通过；spec 更新（含 `backend/config-sync.md`）；无头/Electron smoke 与截图写入 `verification.md`；开发日志 + 索引完成。

## 非目标

- WebDAV / S3 / 团队共享同步（路线图 P1-11 / P2-8）。
- 同步历史版本回滚（路线图 P1-11 扩展）。
- 不实现 GitHub OAuth Device Flow（本次用 PAT）。
