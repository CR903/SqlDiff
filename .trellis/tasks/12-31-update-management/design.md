# 设计：检查更新与更新管理

父设计见 `.trellis/tasks/12-31-theme-statusbar/design.md` §5。

## 1. 文件与模块

```text
src-core/release.ts                # 版本比较/Release 解析/资产选择
src-main/update-manager.ts         # 更新状态机/模式/定时/偏好/下载/安装/事件
src-main/main.ts / preload.ts      # update.* IPC 接线
src-renderer/update-settings-panel.tsx  # 更新管理页 + 更新提示弹窗
src-renderer/store.ts / App.tsx    # updateSnapshot 状态、订阅 onState、检查/下载/安装动作
src-renderer/topbar.tsx / settings-drawer.tsx  # 接入状态与面板
package.json                       # + electron-updater
electron-builder.yml               # + publish github 配置
.github/workflows/release.yml      # tag v* → 构建并发布 Release
tests/core/release.test.ts
tests/main/update-manager.test.ts
```

## 2. `src-core/release.ts`

```ts
export interface ReleaseAsset { name: string; browser_download_url: string; size?: number }
export interface ReleaseInfo { version: string; tagName: string; name?: string; notes: string; htmlUrl: string; publishedAt?: string; assets: ReleaseAsset[] }
export function normalizeVersion(raw: unknown): string;      // trim、去前导 v，非法返回 '' 或抛错（明确约定：抛 ReleaseParseError）
export function parseVersion(raw: unknown): [number, number, number];
export function isNewerVersion(candidate: unknown, current: unknown): boolean;
export function parseGithubRelease(raw: unknown): ReleaseInfo; // 校验 tag_name/https html_url；notes=body ?? ''; assets 数组过滤合法项
export function pickReleaseAsset(info: ReleaseInfo, platform: 'win32'|'darwin'|'other', arch: string): ReleaseAsset | null;
export function isAllowedDownloadUrl(raw: unknown): boolean;   // https + 白名单 host（github.com/api.github.com/objects.githubusercontent.com/release-assets.githubusercontent.com）
```

- `parseVersion`：只接受 `v?x.y.z`（可带 `-pre` 后缀，比较时忽略预发布；缺失段/非数字抛错）。`isNewerVersion(a,b)` = 逐段比较，非法版本视为 `false`。
- `pickReleaseAsset`：`win32` → 找名称 `.exe`（优先含 version 或 `Setup`）；`darwin` → 找 `.dmg`，优先名称含 arch（`arm64`/`x64`，`x64` 也匹配 `x86_64`/`intel`? 保守：含 `x64` 或 `x86_64`），无架构匹配退回第一个 `.dmg`；其他 → null。
- 单测覆盖上述 + golden Release JSON 样例。

## 3. `src-main/update-manager.ts`

- 构造注入（默认实现走真实 Electron）：
  ```ts
  interface UpdateManagerDeps {
    currentVersion: string;               // app.getVersion()
    platform: 'win32'|'darwin'|'linux'|...; 
    arch: string;                          // process.arch
    isPackaged: boolean;
    userDataDir: string;
    fetchFn?: typeof fetch;                // 默认 globalThis.fetch
    isMacSigned?: () => boolean;           // 默认 codesign 检测
    autoUpdater?: UpdaterLike;             // 默认 electron-updater autoUpdater
    shell?: { openPath(p: string): Promise<string>; openExternal(url: string): Promise<void> };
    downloadsDir: string;                  // app.getPath('downloads')
    now?: () => number;
    setTimeout/clearTimeout/setInterval/clearInterval?: 可注入便于 fake timers；
    onStateChange?: (snapshot: UpdateSnapshot) => void; // main.ts 注入 webContents.send
  }
  ```
- `UpdaterLike` 最小接口：`autoDownload`、`autoInstallOnAppQuit`、`checkForUpdates()`、`downloadUpdate()`、`quitAndInstall()`、`on(event, cb)`（`update-available`/`update-not-available`/`update-downloaded`/`download-progress`/`error`）。
- 状态：
  ```ts
  type UpdatePhase = 'idle'|'checking'|'available'|'not-available'|'downloading'|'downloaded'|'error';
  type UpdateMode = 'updater'|'download'|'dev';
  interface UpdateState { phase: UpdatePhase; mode: UpdateMode; currentVersion: string; info?: ReleaseInfo; progress?: { percent: number; transferred: number; total: number }; error?: string; checkedAt?: string; downloadedPath?: string; }
  interface UpdatePrefs { autoCheck: boolean; ignoredVersion: string | null }
  interface UpdateSnapshot { state: UpdateState; prefs: UpdatePrefs; platform: string; mode: UpdateMode }
  ```
- 偏好文件 `update-settings.json`（明文 JSON，userData）：`{version:1, autoCheck:true, ignoredVersion:null, lastCheckedAt:null}`；`setPrefs(patch)` 校验并写盘。
- 模式判定 `resolveMode(deps)`：`!isPackaged` → dev；`platform==='win32'` → updater；`platform==='darwin'` → `isMacSigned()` ? updater : download；其他 → download（无资产时只打开 release）。
  - 默认 `isMacSigned`：`execFileSync('codesign', ['-dv', '--verbose=2', deps.execPath])` 输出包含 `Authority=Developer ID Application` 为 true，异常 false。测试注入。
- `check({manual})`：
  - 单飞（checking 中直接返回当前 snapshot）。
  - dev/download 或 updater 降级：`GET https://api.github.com/repos/CR903/SqlDiff/releases/latest`（headers Accept/User-Agent `SqlDiff/<version>`；不传 token）；解析 `parseGithubRelease`；`isNewerVersion(info.version, currentVersion)`；`manual=false && info.version === ignoredVersion` → 结果为 not-available 且不打扰；更新 state（available/not-available/error）；写 `lastCheckedAt`。
  - updater 模式：调用 `autoUpdater.checkForUpdates()` 并监听事件（一次检查注册一次或以构造时固定监听 + promise resolve）；`update-available` → 用其 `version`/`releaseNotes` 构造 ReleaseInfo（assets/htmlUrl 可另用 GitHub API 补全，失败也能提示版本与发布页）；`not-available` → not-available；`error`/超时（如 15s）→ 捕获并降级 GitHub API 检查（确保不会死循环：降级检查一次，mode 标记为 download/dev 或 state.error 含降级原因）。
- `download()`：
  - updater 模式：`autoUpdater.downloadUpdate()`；监听 `download-progress` 更新 progress；`update-downloaded` → phase `downloaded`。
  - download 模式：从 `state.info` 选择资产；校验 `isAllowedDownloadUrl`；用 `fetchFn` 跟随重定向（默认 fetch 已跟随）→ 读取 body stream 或 `arrayBuffer` 写临时文件 `<downloads>/<name>.part` 并定期报告 progress（有 content-length 时百分比，无则仅 bytes）；完成后 rename 为 `SqlDiff-${version}-${arch}.dmg`；phase `downloaded` + `downloadedPath`；失败清理 `.part` 并 phase error。若已下载（phase downloaded 且文件存在）→ 直接打开。
  - dev 模式：拒绝（返回 error snapshot 或抛错「当前为开发环境，请打开发布页下载」）。
- `install()`：updater 且 downloaded → `autoUpdater.quitAndInstall()` 返回 true；download 且 downloadedPath → `shell.openPath(path)` 返回 true；其他 → false。
- `setPrefs(patch)`：只接受 `autoCheck:boolean`、`ignoredVersion: string|null`（合法 semver 或 null）；更新内存 + 写盘 + 若 autoCheck 从 false→true 重新安排定时器。
- `openRelease()`：`shell.openExternal('https://github.com/CR903/SqlDiff/releases/latest')`（最新发布页；有 info 时用 info.htmlUrl？统一 releases/latest 或 info.htmlUrl 皆可，均在白名单）。
- 定时器：构造后若 autoCheck → `setTimeout(checkAuto, 10_000)` + `setInterval(checkAuto, 24h)`；`dispose()` 清理（窗口关闭/应用退出）；`checkAuto` 用 `check({manual:false})`。测试注入 fake timer 或调用私有 `scheduleAutoCheck` 断言。
- 状态推送：每次 state/prefs 变更调用 `onStateChange(snapshot)`；main 里 `win?.webContents.send('update.state', snapshot)`。`getState()` 返回 snapshot。

## 4. IPC 契约（preload）

按父设计 §5.2：`api.update = { getState, check({manual}), download, install, setPrefs, openRelease, onState }`。`onState` 包装 `ipcRenderer.on('update.state')` 并返回取消订阅。错误经 `sanitizeIpcError` 显示。

## 5. 渲染层

- `store.ts`：`updateSnapshot: UpdateSnapshot | null`、`updateBusy` 派生（phase checking/downloading）、动作 `refreshUpdateState()`、`checkUpdate({manual})`、`downloadUpdate()`、`installUpdate()`、`setUpdatePrefs(patch)`、`openReleasePage()`；`App` 启动 effect 订阅 `window.sqldiff.update.onState` 更新 store（清理订阅）并调用 `refreshUpdateState()`。
- `update-settings-panel.tsx`：
  - `UpdateSettingsPanel`（设置抽屉内）：
    - 当前版本 + 模式说明文案（updater：「将通过 GitHub Releases 自动更新」；download：「未签名 macOS 版本：下载 dmg 后打开安装包」；dev：「开发模式：仅检查与打开发布页」）。
    - 自动检查 checkbox、立即检查 button（checking 禁用）、上次检查时间、当前状态行（含进度条/百分比）、下载并安装 / 重启并安装按钮（按 phase/mode）、打开发布页、忽略版本选择/取消忽略、错误文本。
  - `UpdateDialog`（有新版时自动打开或由顶部按钮触发）：`role="dialog"` 遮罩 + 版本号/日期/更新日志（`pre-wrap` 文本，不渲染 HTML）/发布页/主操作（下载并安装或打开发布页）/忽略此版本/关闭；Esc/遮罩关闭；下载中显示进度不关闭（可关闭但后台继续，状态保留）。
  - App 本地状态 `updateDialogOpen`（或 store）：`checkUpdate({manual:true})` 返回 available 时打开；phase 变为 available 且非忽略也可自动打开（仅手动检查）；顶部栏 `updateBadge` = available（未忽略/未关）或 downloaded。
- `topbar.tsx`：检查更新按钮 onClick → `checkUpdate({manual:true})`；`updateBusy` 时图标旋转禁用；`updateBadge` 显示红点；title 显示当前版本/状态。
- `settings-drawer.tsx`：用真实 `<UpdateSettingsPanel/>` 替换 S2 占位。

## 6. 发布配套

- `package.json`：`"electron-updater": "^6.x"`（与 electron 34 兼容版本以安装时实际为准，锁 file 更新）。
- `electron-builder.yml`：
  ```yaml
  publish:
    provider: github
    owner: CR903
    repo: SqlDiff
  ```
  （可能需要 `releaseType: draft` 或默认；实现时用 electron-builder 文档校验字段，确保 `latest.yml` / `latest-mac.yml` 生成。）保留 icon/target 配置。
- `.github/workflows/release.yml`：
  ```yaml
  name: Release
  on: { push: { tags: ['v*'] } }
  permissions: { contents: write }
  jobs:
    build:
      strategy: { matrix: { include: [ { os: windows-latest, target: win }, { os: macos-latest, target: mac } ] } }
      runs-on: ${{ matrix.os }}
      steps:
        - uses: actions/checkout@v4
        - uses: actions/setup-node@v4 { node-version: 20 }
        - run: npm ci
          working-directory: apps/desktop
        - run: npm run build
          working-directory: apps/desktop
        - run: npx electron-builder --publish always --${{ matrix.target == 'win' && 'win' || 'mac' }}
          working-directory: apps/desktop
          env: { GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
  ```
  （最终以 electron-builder CLI 语法与仓库实际目录结构为准；若 mac 双架构用 `--universal` 或分别 `--x64`/`--arm64` 需匹配 pickReleaseAsset；注意当前 mac target 配置了 arm64+x64 两 dmg，CI 用 macos-latest 可构建两者。）
- 文档：`backend/update-release.md` 记录 IPC/状态机/发布流程/资产命名/未签名降级说明；在 `backend/index.md` 登记。更新 `backend/quality-guidelines.md` 若涉及打包说明。

## 7. 测试策略

- `tests/core/release.test.ts`：纯函数矩阵。
- `tests/main/update-manager.test.ts`：构造 fake deps（fakeUpdater 可触发事件/抛错；fake fetch 返回 Release JSON 与下载流；fake shell 记录 openPath/openExternal；fake isMacSigned；临时目录 userDataDir/downloadsDir；now 固定值）。用例：
  1. 模式判定（win packaged→updater；darwin signed→updater；darwin unsigned→download；!packaged→dev）。
  2. GitHub 检查：新版→available（info 解析正确）、同版/新版本低于当前→not-available、HTTP 失败→error、非法 JSON→error。
  3. 自动检查忽略版本静默；手动检查仍 available。
  4. updater：update-available/not-available/error 到 state 映射；error 降级 GitHub API；downloadUpdate 进度→downloaded→install 调 quitAndInstall。
  5. download 模式下载：进度事件、文件落盘命名为 `SqlDiff-<v>-<arch>.dmg`、完成后 install 调 shell.openPath；失败清理 .part；非法/非白名单资产 URL 拒绝；无匹配资产报错。
  6. prefs 读写与 setPrefs 校验；disable autoCheck 后不注册定时器（或 skip）；定时器可注入验证。
- renderer：纯 helper 测试（状态文案/进度格式化）放 `tests/renderer/update-ui.test.ts`（若抽出纯函数）；UI 交互 smoke 无头浏览器用 mock `window.sqldiff.update`（页面预览模式下注入 stub）或 Electron CDP（真实 IPC 下用开发模式 dev 检测只读行为）。截图两主题。
- 验证记录：Windows 真实安装/更新流程与已签名 mac 自动化无法在本机（macOS）验证，明确写入 `verification.md` 未覆盖项；可静态/单测覆盖逻辑。

## 8. 风险与回滚

- electron-updater 对未签名/无 `app-update.yml` 的包会抛错 → 所有 updater 路径 try/catch 并降级 GitHub API；不阻塞启动。
- GitHub API 未认证限流（60/h）→ 自动检查 24h + 手动；错误文案提示稍后重试。
- 下载大文件：显示进度；不阻塞主进程 UI（异步流）；失败清理临时文件。
- 回滚：移除 update 模块接线与依赖即可恢复 S2 占位；不影响其他功能。
