# 验证记录：检查更新与更新管理（S4）

任务：`12-31-update-management`
环境：macOS 12.7.6 / x86_64 / Node v24.24.0 / Electron 34.5.8 / electron-builder 25.1.8

## 1. 改动清单

新增：

- `apps/desktop/src-core/release.ts` — 版本解析/比较、Release JSON 解析、平台/架构资产选择、下载 URL 白名单
- `apps/desktop/src-main/update-manager.ts` — 更新状态机、模式判定、GitHub API 检测、electron-updater 路径与降级、流式下载、安装/打开发布页、偏好持久化、自动检查定时器
- `apps/desktop/src-renderer/update-text.ts` — 更新管理/提示的纯展示助手
- `apps/desktop/src-renderer/update-settings-panel.tsx` — `UpdateSettingsPanel` + `UpdateDialog`
- `apps/desktop/tests/core/release.test.ts`（17）
- `apps/desktop/tests/main/update-manager.test.ts`（40，含复检补充 3 项）
- `apps/desktop/tests/renderer/update-ui.test.ts`（8）
- `apps/desktop/tests/renderer/store-update.test.ts`（15）
- `.github/workflows/release.yml`
- `.trellis/tasks/12-31-update-management/screenshots/*`（5 张）

修改：

- `apps/desktop/package.json` / `package-lock.json` — 新增运行时依赖 `electron-updater@^6.8.11`（仅主进程通过 `createRequire` 延迟加载）
- `apps/desktop/electron-builder.yml` — 增加 `publish: { provider: github, owner: CR903, repo: SqlDiff }`；为 `mac` / `win` 显式设置含 `${version}-${arch}` 的 `artifactName`
- `apps/desktop/src-main/main.ts` — 创建 `UpdateManager`、注册 `update.*` IPC、退出时 `dispose()`
- `apps/desktop/src-main/preload.ts` — `api.update`（`getState/check/download/install/setPrefs/openRelease/onState`）与类型导出
- `apps/desktop/src-renderer/store.ts` — `updateSnapshot` / `updateDialogOpen` 与 `refreshUpdateState/checkUpdate/downloadUpdate/installUpdate/setUpdatePrefs/openReleasePage`
- `apps/desktop/src-renderer/App.tsx` — 订阅 `update.onState`、启动刷新、顶部按钮接入 busy/badge、注入 `UpdateSettingsPanel`、渲染 `UpdateDialog`
- `apps/desktop/src-renderer/styles.css` — 更新面板/弹窗样式（仅主题 token；新增样式全部使用 `--bg-*`/`--text-*`/`--border-*`/`--accent*` 等）

未改动：并行任务未提交改动（节点拖拽排序、任务卡操作区样式/测试）均保留；未改 spec、`docs/daily`、其他任务目录；未执行 `git commit`。

## 2. 质量门禁

在 `apps/desktop` 下执行，全部通过：

```text
npm run typecheck   # 通过（tsc --noEmit）
npm run lint        # 通过（eslint .）
npm test            # 71 个测试文件 / 1195 项全绿（本次新增 4 文件 / 80 项）
npm run build       # 通过（tsc --noEmit && vite build && tsc -p tsconfig.main.json）
```

### 复检修复（trellis-check）

- `update-manager.ts`：`download()` 允许 `phase === 'error' && info` 时重试（对齐 UI「重试下载」标签，此前点击无效果）；`check()` 在 `downloading` 阶段单飞跳过（避免打断下载进度/并发状态写）；流式写盘改为循环写入直到整块写完（大文件部分写保护）。
- `update-settings-panel.tsx`：`UpdateDialog` 的 Esc 监听移到捕获阶段并 `stopPropagation()`，弹窗叠在设置抽屉之上时只关闭最上层弹窗。
- `tests/main/update-manager.test.ts`：新增 3 项回归（download 模式失败后重试、updater 模式失败后重试、下载中忽略新检查）。

## 3. 测试矩阵（新增 80 项）

### `tests/core/release.test.ts`（17）

- 常量指向 `CR903/SqlDiff` 的 `releases/latest` API / 发布页
- `parseVersion` / `normalizeVersion`：`1.2.3`、`v0.1.1`、多位数、`-pre` / `+build` 忽略预发布；空串/缺段/非数字/`null`/数字均抛 `ReleaseParseError`
- `isNewerVersion`：`0.2.0 > 0.1.1`、`0.10.0 > 0.9.9`、`0.1.10 > 0.1.9`、同版/降级 false、非法输入返回 false 不抛错
- `parseGithubRelease`：golden JSON；缺省 `notes=''`/`assets=[]`；非法 `tag_name`/`html_url`/非对象/非 github.com 域名均抛错；非法资产（非 https、空 name、非对象）被过滤
- `pickReleaseAsset`：Windows 优先 `Setup`/版本 `.exe`（大小写不敏感）；macOS 按 `arm64` / `x64`（含 `x86_64`）选择；无 arch 匹配回退首个 `.dmg`（保持顺序）；无匹配资产/不支持平台返回 `null`
- `isAllowedDownloadUrl`：4 个白名单 host 通过；其它 host、http、子域欺骗、userinfo、非 443 端口、空白、非字符串、`file:`/`javascript:` 全部拒绝

### `tests/main/update-manager.test.ts`（40）

注入 fake `fetch/autoUpdater/shell/isMacSigned/timers/now` + 临时 `userDataDir`/`downloadsDir`：

- 模式判定：win 打包→updater；mac 签名→updater；mac 未签名→download；`!isPackaged`→dev；其它平台→download；`isMacSigned` 抛错→download；`isDeveloperIdSignedOutput` 仅认 `Developer ID Application`；updater 模式设置 `autoDownload=false`/`autoInstallOnAppQuit=false`
- GitHub API 检测：available 解析（URL/User-Agent/无 Authorization）、`checkedAt` 写入 `update-settings.json`、`checking`→`available` 事件推送；同版/旧版→not-available；403/429 限流、404、500、网络拒绝、非法 JSON、`json()` 抛错均映射可读中文错误
- 忽略版本：自动检查 not-available（info 保留）、手动检查仍 available；取消忽略恢复 available；`checking` 中再次检查直接返回当前快照（单飞）
- 偏好：`autoCheck` + `ignoredVersion`（去 `v` 归一化）落盘与校验（类型/非法版本抛错）；损坏 JSON / 非法 ignoredVersion 容错回退默认；`lastCheckedAt` 载入初始 `checkedAt`；相同值不重复推送
- 定时器：默认注册启动 10s + 24h interval；`autoCheck=false` 不注册；回调触发自动检查；切换 autoCheck 启停定时器；`dispose()` 清理
- updater：`update-available`/`update-not-available` 状态映射；error 事件 / `checkForUpdates` reject / 超时（可注入超时 timer）均降级到 GitHub API 并带 `fallbackReason`，且只降级检测一次不死循环；自动检查忽略版本；下载进度（43% 取整）→ `update-downloaded` → `install()` 调 `quitAndInstall`；下载失败/reject→error 且不安装
- download 模式：arm64/x64 选择正确 dmg、流式进度、落盘 `SqlDiff-0.2.0-<arch>.dmg`、`.part` 清理、`install()` 调 `shell.openPath`；content-length 缺失回退资产 size；HTTP 500 / 流中断 / 连接失败均清理 `.part` 且报错；非白名单 URL 在 fetch 前拒绝；无匹配资产报错；dev 模式拒绝下载且不可安装；`openPath` 返回错误→error；`openRelease` 调 `shell.openExternal(RELEASE_PAGE_URL)` 及失败返回 false

### `tests/renderer/update-ui.test.ts`（8）

- 模式标签/说明、字节格式化、进度文本（含/不含 total）、时间格式化
- 各 phase 状态文案（含忽略版本显示、下载路径、错误兜底）
- `isUpdateBusy`、`resolveUpdateAction`（available/downloaded/error × updater/download/dev）、`updateActionLabel`

### `tests/renderer/store-update.test.ts`（15）

- `refreshUpdateState` 读取快照、预览模式无 IPC 容错、IPC 抛错容错
- 手动检查：available 打开弹窗；not-available toast「已是最新版本」；error toast 原因；IPC reject 脱敏 toast；自动检查静默；预览模式提示
- `downloadUpdate`：download 模式下载完成自动调 `install` 并 toast 拖入 Applications；updater 模式不自动安装并提示重启；下载失败 toast；`installUpdate` 成功/失败
- `setUpdatePrefs`：忽略版本转发/刷新快照/关闭弹窗；autoCheck 不关闭弹窗；**更新偏好不写 renderer localStorage**（键名/内容均无 `ignoredVersion`/`autoCheck`）
- `openReleasePage` 调用与失败 toast

## 4. 无头浏览器 smoke（Vite + 系统 Chrome，Playwright）

- 方式：`vite --port 5199` + Playwright `chromium.launch({ channel: 'chrome', headless: true })`，通过 `addInitScript` 注入 `window.sqldiff.update` 可控 stub（含状态/事件推送/异步延迟）；脚本位于临时目录，仅截图落入本任务 `screenshots/`。
- 结果：`SMOKE OK`（全部断言通过）
- 覆盖断言：
  1. 顶部栏点击「检查更新」→ checking → available 打开 `role="dialog" aria-label="更新提示"`；弹窗包含 `发现新版本 v0.2.0`、当前版本、发布日期、更新日志（`<pre>` 纯文本，非 HTML）、`下载并安装`、`忽略此版本`、`打开发布页`、关闭
  2. Esc 关闭弹窗后顶部按钮保留红点；遮罩点击可关闭
  3. 点击「忽略此版本」→ 弹窗关闭、红点消失、stub 偏好 `ignoredVersion='0.2.0'`
  4. not-available → toast「已是最新版本」，无弹窗
  5. error → toast 包含「检查更新失败」与「无法连接 GitHub」
  6. 设置 → 更新管理：当前版本、更新方式、上次检查、当前状态、已忽略版本/取消忽略、自动检查开关往返（`prefs.autoCheck` 同步翻转）、模式说明（download 含 dmg / dev / updater 应用内自动更新）、更新日志 `<details>` 展开
  7. download 模式点击「下载并安装」：进度条 `aria-valuenow=45`、文本含 `45%` 与字节；完成后显示「安装包已下载」、按钮变「打开安装包」、自动 `install` 被调用（`installCalls=1`）、toast 提示拖入 Applications
  8. updater 模式 downloaded：按钮显示「重启并安装」，点击后 `installCalls=2`
  9. 深浅主题截图正常渲染
  10. 控制台/页面 0 error（仅过滤 Vite 无 favicon 的 `/favicon.ico` 404 环境噪声）
  11. renderer `localStorage` 不含 `ignoredVersion` / `autoCheck`

截图（`.trellis/tasks/12-31-update-management/screenshots/`）：

- `update-dialog-dark.png`
- `update-dialog-light.png`
- `update-settings-downloading-dark.png`
- `update-settings-downloaded-dark.png`
- `update-settings-light.png`

## 5. 发布配置与打包验证

- `electron-builder.yml`、`.github/workflows/release.yml` 均由 `js-yaml` 成功解析（顶层键校验通过）。
- `npm run pack:mac` 首次因从 GitHub 下载 Electron 超时失败；按仓库既定回退设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` + `CSC_IDENTITY_AUTO_DISCOVERY=false` 后成功：
  - 仅 x64：`release/SqlDiff-0.1.1-x64.dmg`、`latest-mac.yml` 生成
  - 双架构（与 CI 相同参数 `electron-builder --mac --arm64 --x64`）：生成 `SqlDiff-0.1.1-arm64.dmg` 与 `SqlDiff-0.1.1-x64.dmg`；`latest-mac.yml` 同时列出两份 dmg（x64 + arm64）
- 说明：默认 mac artifactName 为 `${productName}-${version}.${ext}`（不含架构，双架构易歧义），已显式在 `electron-builder.yml` 的 `mac` / `win` 设置 `artifactName` 含 `${version}-${arch}`，与 `pickReleaseAsset` 的匹配规则一致：
  - Windows：`SqlDiff-Setup-<version>-x64.exe`（含 Setup/版本/.exe）
  - macOS：`SqlDiff-<version>-arm64.dmg` / `SqlDiff-<version>-x64.dmg`
- CI workflow：tag `v*` 触发，`windows-latest` / `macos-latest` 矩阵，Node 20，`npm ci` + `npm run build` + `npx electron-builder --win --x64 --publish always` / `--mac --arm64 --x64 --publish always`；`permissions: contents: write`、`GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`、mac `CSC_IDENTITY_AUTO_DISCOVERY=false`，无任何签名证书秘密。

## 6. 安全与边界核对

- 下载/检查仅访问常量 URL 与白名单 host（`github.com` / `api.github.com` / `objects.githubusercontent.com` / `release-assets.githubusercontent.com`，仅 https、无 userinfo、无非 443 端口）；非白名单资产 URL 在发起请求前拒绝（单测断言仅 1 次 API 请求）。
- 检查请求不携带 token / Authorization；偏好文件 `update-settings.json` 仅 `{version, autoCheck, ignoredVersion, lastCheckedAt}`，位于主进程 userData，不入 renderer localStorage、不参与配置同步。
- 更新日志以 `<pre>` 纯文本渲染，无 `dangerouslySetInnerHTML`。
- 渲染层仅通过 `api.update` IPC 交互，不直接 fetch GitHub / 不调 `window.open`；`update-*.tsx` / `update-text.ts` 无 `node:*` / `electron` / `mysql2` / `ssh2` 导入。
- 下载流写入 `<downloads>/<final>.part`，成功后覆盖重命名为 `SqlDiff-<version>-<arch>.dmg|exe`；失败/流异常均清理 `.part`；下载内容不被执行（仅 `shell.openPath` 打开安装包或 updater 安装流程）。

## 7. 未覆盖项 / 限制（需在后续环境验证）

- **Windows 真实构建与安装/自动更新**：本机为 macOS x86_64，未运行 Windows NSIS 打包与实机安装；`electron-updater` 的 Windows `checkForUpdates/downloadUpdate/quitAndInstall` 仅经注入 fake updater 单测覆盖，未在 Windows 上连真实 GitHub Release 验证。
- **已签名 macOS 的 electron-updater 路径**：本机构建为未签名；`isMacSigned` 默认 `codesign` 检测与签名 updater 真实下载安装未在签名包上执行（`isDeveloperIdSignedOutput` 与模式判定有单测）。
- **真实 GitHub Release/tag 发布**：未打 tag、未执行 `.github/workflows/release.yml`（需 push 到 GitHub 并使用 `GITHUB_TOKEN`）；仅本地校验 YAML 解析与 `electron-builder --publish` 配置产物命名（未带 `--publish always`）。
- **真实 GitHub API 检测与真实网络下载**：单测全部使用 fake fetch；smoke 使用 stub IPC。未在 Electron 打包态实测 `releases/latest` 未认证请求与 GitHub API 限流（60 次/小时）真实响应；相关错误映射已由 fake 响应覆盖。
- **Windows download 模式降级**（updater 失败后按 `.exe` 下载）仅单测覆盖资产选择/下载实现，未在 Windows 实机验证。
- **`npm run pack` Windows 产物**未在本机构建（避免 Wine/NSIS 依赖）；Windows artifactName 规则已按 electron-builder 配置设置，未实测生成的 `.exe` 文件名。
- **取消下载按钮**未实现（PRD 明确可选，至少失败可重试；当前失败后重新检查/下载即可重试）。
- `fallbackReason`（updater 降级说明）仅存在于当前进程状态并在状态面板展示，重启后会重新尝试 updater，不落盘日志文件。

## 8. 建议 spec 更新要点（主会话负责写入）

- `backend/index.md` / `backend/directory-structure.md`：登记 `src-main/update-manager.ts`、`src-core/release.ts`、`tests/{core,main}` 对应测试与 `update.*` IPC / `update.state` 推送；新增 `backend/update-release.md` 记录状态机、模式判定（updater/download/dev）、降级、偏好文件、资产命名与发布流程（打 `v*` tag → GitHub Actions）。
- `backend/quality-guidelines.md`：补充 `electron-updater` 仅主进程延迟加载、`artifactName` 含 `${version}-${arch}`、发布 workflow 需 `contents: write` 与 `CSC_IDENTITY_AUTO_DISCOVERY=false`；保留 `pack:mac` 的 Electron 镜像回退命令。
- `frontend/component-guidelines.md`：登记 `UpdateSettingsPanel`（设置抽屉 update 面板）、`UpdateDialog`（更新提示弹窗；日志 `<pre>` 纯文本、Esc/遮罩关闭、忽略版本/主按钮按模式变化）与 `update-text.ts` 纯文案助手。
- `frontend/state-management.md`：登记 `updateSnapshot` / `updateDialogOpen` 与动作、`App` 订阅 `update.onState` 并在卸载时取消、更新偏好只在主进程 `update-settings.json`（renderer localStorage 不存更新偏好）。
- `frontend/quality-guidelines.md`：补充更新功能 CDP/smoke 场景（手动检查四种结果、忽略/取消忽略、下载进度/自动打开、两主题截图、更新偏好不进 localStorage）。
