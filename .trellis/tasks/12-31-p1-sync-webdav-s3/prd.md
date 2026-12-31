# P1-11 配置同步扩展：WebDAV / S3

父任务：`12-31-p1-engineering-suite` · 批次：v0.5 · 依赖：P0-3 GitHub Gist 同步引擎（文档 schema、合并/tombstone、指纹、口令加密秘密、日志）已落地。

## Goal

在既有 Gist 同步引擎上抽象 provider，新增 **WebDAV** 与 **S3 兼容对象存储** 两类同步后端（与 Gist 并列，按设置二选一/互斥），复用同一同步文档 schema/合并/加密/日志，支持连接测试、配置加密、自动与手动同步、日志脱敏。

## Requirements

- **Provider 抽象**：从 `sync-manager` 抽出 `SyncProvider`（读取远端文档/写入远端文档/测试连接/标识与展示名），Gist 改为该接口实现且行为零回归；WebDAV/S3 实现该接口（否则 `sync.status` 等不破坏）。
- **WebDAV**：配置项：服务地址（https）、账号、应用密码/密码、远程根目录/文件路径（默认 `sqldiff-sync.json`，可配置目录）；连接测试（PROPFIND/HEAD/PUT 最小请求）；读写同步文档；支持自签证书？默认严格 TLS，提供明确错误（不静默忽略）；URL 校验 https（localhost http 可选？保持安全默认 https）。
- **S3 兼容**：配置项：endpoint（https）、region、bucket、accessKeyId、secretAccessKey、前缀/对象键（默认 `sqldiff-sync.json`）；实现 AWS Signature V4（纯函数签名 + 可注入 fetch，支持 MinIO/阿里云 OSS/腾讯 COS 等 S3 兼容端点路径风格可配）；GET/PUT/HEAD 对象与连接测试（HEAD bucket 或 GET object）；错误映射（403/404/签名失败/网络）。
- **配置与互斥**：同步设置页 provider 选择（GitHub Gist / WebDAV / S3 兼容），同一时间仅启用一种（切换时提示将停用另一种；保留配置或清除明确提示）；配置名称（可选）；自动同步开关/同步项/口令/日志沿用现有；凭据（token/密码/AK/SK）加密存储于主进程（复用 secure-store），不落 localStorage/Gist/日志/错误文本；同步项与合并/秘密加密逻辑 provider 无关。
- **同步行为**：启动/变更防抖自动同步/手动双向/上传/下载/断开与 Gist 一致；WebDAV/S3 缺失远端文档处理（首次创建/上传；pull 缺失报错）；日志记录 provider 动作与错误（脱敏）；错误不破坏本地数据。
- **兼容**：既有 Gist 配置与同步数据/Gist 文件格式完全兼容；新增 provider 配置不影响旧配置加载；`docs/plan.md` 中 WebDAV/S3 二选一规划在本任务实现为通用 provider 选择（可同时保留 Gist 作为第三选项，或按产品口径二选一——设计需明确：本次允许三种 provider 互斥选择，Gist 作为开发者默认）。

## 约束

- 不引入重型 AWS SDK（可用原生 fetch + 手写 V4 签名纯函数；或评估轻量库但需说明并仅主进程）；不把 WebDAV/S3 密钥明文落盘；网络请求仅 https（WebDAV 可选允许本地测试 http://127.0.0.1/localhost 但需显式、文档说明）。
- 渲染层只经 IPC；新 provider 契约/错误矩阵更新 spec；不改变 Gist 现有测试语义。

## 验收标准

- [ ] `sync-provider` 抽象后 Gist 既有 1115+ 相关单测零回归（`sync-manager` 等）。
- [ ] WebDAV provider 单测（注入 fetch：PROPFIND/GET/PUT 成功/401/403/404/网络错误、首次创建、pull 缺失、路径拼接安全、https 校验）；连接测试与配置加密落盘断言无明文。
- [ ] S3 provider 单测：SigV4 签名 golden（GET/PUT/HEAD、空 payload、不同 region/service）、endpoint/bucket/key 组合、成功/403/404/网络错误、连接测试、配置加密无明文。
- [ ] 互斥切换与配置保存/断开、自动/手动同步/日志脱敏测试；provider 无关的同步项/秘密加密/冲突合并回归通过。
- [ ] 设置-配置同步 UI 可切换/配置/测试三类 provider（Gist 保持现状），错误提示可读，两主题截图与无头 smoke（stub IPC/不真实联网）。
- [ ] `typecheck/lint/test/build` 全通过；spec 更新（`backend/config-sync.md` 扩展 provider 契约 + 新文档如需要）；日志索引完成。
