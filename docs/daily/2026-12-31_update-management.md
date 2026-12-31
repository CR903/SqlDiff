# 2026-12-31 update-management

- **Trellis 任务**：`.trellis/tasks/12-31-update-management/`
- **日期**：2026-12-31
- **类型**：feature（父任务 `12-31-theme-statusbar` 子任务 S4）

## 做了什么

- 新增纯逻辑 `src-core/release.ts`：`parseVersion`（`v?x.y.z`，预发布忽略用于比较）、`isNewerVersion`、`parseGithubRelease`（校验 tag/html_url/assets）、`pickReleaseAsset`（win `.exe`；mac `.dmg` 按 arm64/x64 匹配，无匹配回退首个 dmg）、`isAllowedDownloadUrl`（仅 https + `github.com`/`api.github.com`/`objects.githubusercontent.com`/`release-assets.githubusercontent.com` 精确 host，拒绝 userinfo/异常端口/空白控制字符）。
- 新增主进程 `src-main/update-manager.ts`：状态机（idle/checking/available/not-available/downloading/downloaded/error）、模式判定（`!packaged→dev`、`win32→updater`、`darwin→签名检测?updater:download`、其他→download）、GitHub Release 检测（dev/download 或 updater 降级）、`electron-updater` 事件映射与错误/超时降级（不死循环）、流式下载 `.part`→重命名 `SqlDiff-<version>-<arch>.dmg|exe`（失败清理、允许失败后重试）、install（updater→quitAndInstall，download→openPath）、`update-settings.json` 设备级偏好、启动 10s + 每 24h 自动检查与 dispose、状态事件推送。
- IPC 与依赖：`preload.ts` 暴露 `api.update`（`getState/check/download/install/setPrefs/openRelease/onState`）；`main.ts` 创建管理器、注册 `update.*`、推送 `update.state`；`package.json` 增加 `electron-updater@^6.8.11`（主进程通过 `createRequire` 延迟加载，渲染包不包含）；`electron-builder.yml` 增加 GitHub publish 配置与含 `${version}-${arch}` 的 `artifactName`；新增 `.github/workflows/release.yml`（`v*` tag → windows/macos 构建并发布）。
- 渲染层：新增 `update-text.ts`（模式/状态/进度文案纯函数）与 `update-settings-panel.tsx`（`UpdateSettingsPanel` + `UpdateDialog`：版本/模式说明/自动检查/立即检查/状态进度/下载并安装/重启并安装/发布页/忽略与取消忽略/日志纯文本 `<pre>`；Esc 捕获阶段只关最上层弹窗）；`store.ts` 增加 update 状态与动作；`App.tsx` 订阅 `update.state`（清理）、手动检查打开弹窗、顶部栏 busy/badge、注入 `updatePanel`；`styles.css` 更新弹窗/面板 token 样式。
- 测试与验证：新增 `release.test.ts`(17)、`update-manager.test.ts`(40)、`update-ui.test.ts`(8)、`store-update.test.ts`(15) 共 80 项；无头浏览器 stub smoke 全部通过（5 张截图）；`electron-builder.yml`/`release.yml` YAML 校验通过；本机 `electron-builder --mac --arm64 --x64` 打包验证产出 `SqlDiff-0.1.1-arm64.dmg`/`SqlDiff-0.1.1-x64.dmg` 与 `latest-mac.yml`（使用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 回退）。

## 为什么这么做

未签名 macOS 无法走 `electron-updater`（签名校验失败），所以按模式分流：Windows 与已签名 macOS 用 electron-updater 应用内下载安装，未签名 macOS/开发环境用 GitHub API 检测 + 下载 dmg 后打开挂载；所有检测/下载/安装在主进程做并校验白名单，渲染层只经 IPC 与事件订阅，更新偏好留在主进程设备级配置不参与配置同步。发布资产名显式含版本与架构，避免默认 mac dmg 名不含 arch 造成资产选择歧义。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-core/release.ts` | 新建：版本/Release 解析、资产选择、下载 URL 白名单 |
| `apps/desktop/src-main/update-manager.ts` | 新建：更新状态机/检测/下载/安装/偏好/定时器/事件 |
| `apps/desktop/src-main/main.ts` / `preload.ts` | 修改：`update.*` IPC、事件推送、延迟加载 electron-updater |
| `apps/desktop/src-renderer/update-text.ts` / `update-settings-panel.tsx` | 新建：更新文案纯函数、更新管理面板与更新提示弹窗 |
| `apps/desktop/src-renderer/store.ts` / `App.tsx` / `styles.css` | 修改：update 状态/动作、订阅、顶部栏与设置接入、弹窗样式（提交仅含 S4 改动） |
| `apps/desktop/package.json` / `package-lock.json` | 修改：新增 `electron-updater@^6.8.11` |
| `apps/desktop/electron-builder.yml` | 修改：GitHub publish（含 `releaseType: release`，避免默认 Draft）+ `artifactName`（含版本/架构） |
| `.github/workflows/release.yml` | 新建：tag `v*` 构建并发布 Releases |
| `apps/desktop/tests/{core,main,renderer}/…` | 新建：release/update-manager/update-ui/store-update 80 项测试 |
| `.trellis/spec/backend/update-release.md` 及 backend/frontend spec | 新建/修改：更新发布契约与测试/打包说明 |
| `.trellis/tasks/12-31-update-management/` | 任务验证记录与 5 张截图 |

## 踩到的坑

- **坑位**：`electron-builder` 默认 mac dmg 产物名为 `SqlDiff-<version>.dmg`（不含架构），而 `pickReleaseAsset` 需要按 arm64/x64 选资产；下载失败后再次点击下载被 `phase === 'error'` 直接短路；下载中触发检查会打断进度；流式写盘单次 `FileHandle.write` 可能部分写入。
  **根因**：默认产物命名不含架构；状态机单飞只覆盖 checking；Node `write()` 返回字节数需循环处理。
  **通用解法**：`electron-builder.yml` 显式设置含 `${version}-${arch}` 的 `artifactName` 并在打包验证中核对；`download()` 允许 `error + info` 重试；`check()` 同时保护 checking 与 downloading；写入循环直到整块写完（`bytesWritten <= 0` 报错）。均已写入 `backend/update-release.md` 并有单测覆盖。
- **坑位**：设置抽屉内触发检查打开的更新弹窗 Esc 会同时关闭抽屉。
  **根因**：抽屉与弹窗都在 window keydown 上监听 Esc。
  **通用解法**：最上层弹窗用捕获阶段监听 Esc 并 `stopPropagation()` 后关闭，只关一层；写入组件契约。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/backend/update-release.md`（新增跨层契约：版本/Release/资产/URL 白名单、模式判定、`update.*` IPC、状态机、下载/安装、偏好、发布配置与 workflow、错误矩阵、测试要求、Wrong/Correct）并更新 `backend/index.md`、`backend/directory-structure.md`、`backend/quality-guidelines.md`（unsigned 更新说明与打包要求）、`frontend/state-management.md`、`component-guidelines.md`、`directory-structure.md`、`quality-guidelines.md`；不另建知识文件

## 遗留 / 后续

- [ ] Windows NSIS 实机安装/更新流程、已签名 macOS 的真实 electron-updater 路径仅由 fake 单测覆盖，未实机验证。
- [ ] 真实 tag 触发 GitHub Actions 发布与真实 GitHub API/网络下载未执行（需用户推送 `v*` tag 并确认发布）；当前仅校验 YAML 与本地打包产物命名。
- [ ] 下载取消按钮未实现（PRD 标注可选）；`fallbackReason` 仅存于当前进程状态未落盘。
- [ ] 工作树中并行的节点拖拽排序、任务卡操作区样式/测试改动保持未提交，未包含在本任务提交中。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 71 文件 / 1195 项全绿（本任务新增 80 项）
npm run build       # 通过
```

- YAML 解析：`electron-builder.yml`、`.github/workflows/release.yml` 解析通过。
- 本地打包：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npx electron-builder --mac --arm64 --x64` 通过，产出 `SqlDiff-0.1.1-arm64.dmg`、`SqlDiff-0.1.1-x64.dmg` 与 `latest-mac.yml`。
- 无头 Chrome（Playwright + Vite dev + `window.sqldiff.update` stub）：手动检查 checking→available 弹窗（版本/更新日志纯文本/Esc/遮罩/忽略）、not-available/error toast、设置-更新管理页全部控件、忽略与取消忽略、自动检查开关、三模式说明、下载进度→完成自动打开安装包 toast、updater「重启并安装」、红点状态、深浅主题截图、localStorage 无更新偏好、控制台无页面错误；5 张截图见任务 `screenshots/`，详见 `verification.md`。

S4 独立提交（不含并行改动）在临时 clean worktree 复跑通过：typecheck / lint / 1186 项测试 / build。

复核（trellis-check）：可提交；自查修复 3 处边界（下载失败重试被短路、下载中检查打断进度、分片写入未循环）并补 3 项回归测试，另修弹窗 Esc 分层关闭。
