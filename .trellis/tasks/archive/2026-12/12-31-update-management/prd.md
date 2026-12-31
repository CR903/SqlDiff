# 检查更新与更新管理（electron-updater + 未签名 macOS 降级）

父任务：`12-31-theme-statusbar` · 前置：S2（顶部栏检查更新按钮与设置抽屉注入位）。

## Goal

实现可用的检查更新与更新管理：以 GitHub Releases 为更新源；Windows 安装版（及已签名 macOS）走 `electron-updater` 应用内下载安装/重启；未签名 macOS 也能检测更新、点击后由应用下载对应 `.dmg` 到下载目录并打开挂载（用户拖入 Applications 覆盖）；提供更新提示弹窗、更新管理设置页、自动检查（启动后 + 每 24h）、忽略版本、更新日志与发布工作流。

## Requirements

### 检查更新
- 顶部栏「检查更新」按钮：点击立即检查（手动）；检查中按钮禁用并有进行中状态；有新版打开更新提示弹窗；已是最新 toast「已是最新版本」；失败 toast 可读中文原因。
- 自动检查：默认开启；应用启动后延迟约 10s 检查一次，之后每 24h 一次；自动检查遇到 `ignoredVersion` 时静默跳过；失败静默（不弹阻塞提示，仅记录状态/上次错误可查）。
- 版本比较：semver（去 `v` 前缀，按 x.y.z 数值比较；当前版本来自 `app.getVersion()`；发布版本来自最新 Release 的 `tag_name`，`prerelease`/`draft` 不作为最新稳定版——使用 `releases/latest` 天然排除 draft/prerelease）。
- 更新源：`https://api.github.com/repos/CR903/SqlDiff/releases/latest`；发布页 `https://github.com/CR903/SqlDiff/releases/latest`。检查/下载仅访问 GitHub 域名（api.github.com / github.com / objects.githubusercontent.com / release-assets.githubusercontent.com），拒绝其他 URL。

### 更新分发与安装
- 模式判定：
  - **updater**：`app.isPackaged` 且（Windows 或 已签名 macOS（codesign 检测到 Developer ID））→ `electron-updater`：`autoDownload=false`；检查 → 发现新版 → 下载（展示进度）→ 下载完成 → 「重启并安装」（`quitAndInstall`）。
  - **download（未签名 macOS）**：`app.isPackaged` 且 macOS 未签名 → GitHub Release API 检测；发现新版后点击「下载并安装」→ 主进程下载对应架构 `.dmg` 到 `app.getPath('downloads')`（进度事件）→ 完成后 `shell.openPath` 打开安装包并提示拖入 Applications 覆盖；也可「打开发布页」手动下载。
  - **dev**：`!app.isPackaged` → 使用 GitHub Release API 检测可展示更新信息，禁用应用内下载/安装，仅提供「打开发布页」。
  - updater 路径失败（feed 未配置/网络/错误）自动降级到 GitHub API 检测（download/dev 行为），并在状态/日志中标注。
- 资产选择：Windows → 名称含 `.exe`；macOS → 名称含 `.dmg` 且匹配当前 `process.arch`（`arm64`/`x64`），无架构匹配则取任一 dmg 并提示；无匹配资产时提示只能打开发布页。
- 安装包下载：流式写入临时文件后原子重命名为 `SqlDiff-<version>-<arch>.dmg`（Windows updater 路径由 electron-updater 管理）；展示百分比与已下载/总量；取消/失败清理临时文件（可选取消按钮，至少失败可重试）。
- 更新提示弹窗：版本号、发布日期、更新日志（纯文本展示 Release body，不渲染 HTML）、发布页链接、主按钮（按平台：下载并安装 / 重启并安装 / 打开发布页）、「忽略此版本」、关闭；关闭后顶部按钮保留「有可用更新」红点提示。

### 更新管理（设置抽屉分类页）
- 显示：当前版本、平台与更新方式说明（自动更新启用 / 未签名 macOS 将下载 dmg / 开发模式仅检查）、自动检查开关（默认开）、上次检查时间、当前状态（空闲/检查中/已是最新/有新版/下载中百分比/已下载/错误）。
- 操作：立即检查、下载并安装 / 重启并安装（按状态与模式）、打开发布页、取消忽略（若已忽略某版本）、查看/展开更新日志。
- 偏好：`{ autoCheck, ignoredVersion }` 持久化到主进程 `update-settings.json`（设备级，不参与配置同步）；忽略版本后自动检查静默，手动检查仍提示；设置页可取消忽略或忽略新版本。
- 关闭自动检查后不再有定时网络请求（启动/24h 定时器停止或跳过）。

### 发布配套
- `electron-updater` 加入 `apps/desktop/package.json` 依赖（运行时，仅主进程引用）。
- `electron-builder.yml` 增加 GitHub publish 配置（owner `CR903`, repo `SqlDiff`）；确认打包产物命名可被资产选择逻辑识别（Windows nsIS exe / mac dmg 含版本与架构）。
- 新增 `.github/workflows/release.yml`：push tag `v*` 触发，Windows 与 macOS 两个 job 分别构建并发布到 GitHub Release（`--publish always`；mac 设置 `CSC_IDENTITY_AUTO_DISCOVERY=false` 以未签名构建）；生成 electron-updater 需要的元数据（latest.yml 等）；不包含任何签名证书秘密。
- README/文档或 spec 中写明发布流程（打 tag → CI 发布；或本地 `npm run pack` 手动上传并说明现有包无法自动更新）。

## 约束

- 主进程负责网络/下载/安装/偏好/定时器；渲染层只经 `api.update` IPC 与 `update.state` 事件交互；渲染层不直接请求 GitHub 或打开任意 URL。
- 状态机与下载/安装逻辑可注入/可单测（autoUpdater、fetch、shell、exec、定时器/now、下载流）；版本比较与 Release 解析为 `src-core/release.ts` 纯函数。
- 不引入除 `electron-updater` 外的新运行时依赖；不执行下载内容（只打开 dmg 或运行 electron-updater 安装流程）。
- 更新日志/状态/错误不回显 token（本功能不使用 PAT；GitHub API 未认证）或本地路径以外的敏感信息（下载路径可展示）。
- 更新失败、离线、限流（GitHub API 60 次/小时未认证）均给可读中文提示，不影响应用其他功能。
- 更新 `frontend`/`backend` spec（IPC 契约、更新组件、发布流程文档 `backend/update-release.md` 并在 `backend/index.md` 登记）。

## Acceptance Criteria

- [ ] `src-core/release.ts` 单测：版本解析/比较（0.1.1 vs 0.2.0、v 前缀、多位数、非法/缺段）、Release JSON 解析（缺字段/非法 → 抛错/回退）、win/mac/arch 资产选择（有/无匹配、大小写、多 dmg 选对架构）。
- [ ] `update-manager` 单测（注入 fake）：模式判定（win 打包→updater；mac 未签名→download；dev→dev；签名检测异常回退）、手动/自动检查与忽略版本、updater 失败降级 GitHub API、下载进度/完成/失败/临时文件清理、host 白名单、偏好读写、定时器注册与清理（可注入 fake timers）、事件推送。
- [ ] 顶部栏检查更新按钮与更新弹窗：检查中/已最新/有新版/错误四种结果可验证；弹窗展示版本与更新日志、主按钮按模式变化、忽略版本、关闭；两主题样式正常。
- [ ] 更新管理页：当前版本、模式说明、自动检查开关、立即检查、下载/安装/重启/打开发布页、上次检查时间、忽略版本管理、取消忽略、更新日志；手动/自动行为符合偏好。
- [ ] macOS 未签名降级路径可实测/可验证：mock GitHub Release + 本地文件下载 URL（或真实下载经用户确认）→ 下载到下载目录、进度事件、完成后调用 `shell.openPath`（注入断言）；dev 模式禁用下载。
- [ ] `electron-builder.yml` publish 配置与 `.github/workflows/release.yml` 完成；资产名匹配 `pickReleaseAsset`；workflow 语法有效（yaml 审阅/解析）；未在 Windows/签名机实测的部分在 `verification.md` 明确列出。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通过；`npm run pack:mac`（可选，若时间/环境允许）产物名核对；spec 更新；开发日志 + 索引完成。

## 非目标

- macOS 签名/公证、Windows 代码签名、增量/delta 更新、灰度分渠道（见 `docs/roadmap.md` P3-5）。
- 应用内更新历史记录列表/自动回滚。
- 不做强制更新或阻断旧版本使用。
