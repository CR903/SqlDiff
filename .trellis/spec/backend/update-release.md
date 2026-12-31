# Update & Release Contract

## 1. Scope / Trigger

- Trigger: cross-layer `update.*` IPC + `update.state` push, version/release parsing, invasive update behavior (downloads/installs), packaging publish config and GitHub release workflow.
- Owner modules: `src-core/release.ts` (pure version/release/asset/url logic), `src-main/update-manager.ts` (state machine, mode resolution, GitHub API + electron-updater paths, download/install, prefs, timers, events), `src-main/main.ts` + `preload.ts` (IPC), `src-renderer/update-text.ts` + `update-settings-panel.tsx` + `store.ts` + `App.tsx` (UI/state), `electron-builder.yml`, `.github/workflows/release.yml`.

## 2. Signatures

### IPC (`window.sqldiff.update`, channels `update.*`)

```ts
type UpdatePhase = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
type UpdateMode = 'updater' | 'download' | 'dev';
interface UpdateProgress { percent: number; transferred: number; total: number }
interface UpdateState { phase: UpdatePhase; mode: UpdateMode; currentVersion: string; info?: ReleaseInfo; progress?: UpdateProgress; error?: string; checkedAt?: string; downloadedPath?: string; fallbackReason?: string }
interface UpdatePrefs { autoCheck: boolean; ignoredVersion: string | null; downloadMirror: string } // downloadMirror: 'auto' | 'direct' | 规范化 https 镜像前缀
interface UpdateSnapshot { state: UpdateState; prefs: UpdatePrefs; platform: string; mode: UpdateMode }
interface UpdatePrefsPatch { autoCheck?: boolean; ignoredVersion?: string | null; downloadMirror?: string }

api.update = {
  getState(): Promise<UpdateSnapshot>;
  check(input: { manual: boolean }): Promise<UpdateSnapshot>;
  download(): Promise<UpdateSnapshot>;
  install(): Promise<boolean>;
  setPrefs(patch: UpdatePrefsPatch): Promise<UpdatePrefs>;
  openRelease(): Promise<boolean>;
  onState(cb: (snap: UpdateSnapshot) => void): () => void; // main -> renderer 'update.state'
};
```

### Pure logic (`src-core/release.ts`)

```ts
interface ReleaseAsset { name: string; browser_download_url: string; size?: number; digest?: string } // digest: GitHub API `sha256:<64hex>`（归一化小写）
interface ReleaseInfo { version: string; tagName: string; name?: string; notes: string; htmlUrl: string; publishedAt?: string; assets: ReleaseAsset[] }
parseVersion(raw: unknown): [number, number, number];   // v?x.y.z (ignores -pre for comparison); invalid throws
isNewerVersion(candidate: unknown, current: unknown): boolean; // invalid => false
parseGithubRelease(raw: unknown): ReleaseInfo;            // validates tag_name/https html_url; notes = body ?? ''
pickReleaseAsset(info, platform: 'win32'|'darwin'|'other', arch: string): ReleaseAsset | null;
isAllowedDownloadUrl(raw: unknown): boolean;
```

- Asset pick: win → `.exe` (prefer Setup/version name); mac → `.dmg` matching arch (`arm64` / `x64`/`x86_64`), fallback first dmg; none → null.
- Download/request URL allowlist: `https:` only, exact hostname in `github.com`, `api.github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`; reject userinfo, non-443 ports, whitespace/control chars (same hardening spirit as external-link). Non-allowlisted asset URLs are rejected before any fetch.

### Files

- `userData/update-settings.json`: `{version:1, autoCheck:true, ignoredVersion:null, lastCheckedAt:null, downloadMirror:'auto'}` (device-level, plaintext, **not** synced via config sync, never in renderer localStorage). Missing/invalid `downloadMirror` loads as `'auto'`.
- Downloads: `app.getPath('downloads')/SqlDiff-<version>-<arch>.dmg` (or `.exe` in download fallback), written to `<name>.part` then renamed on success; failure removes `.part`.

### Packaging / release

- `electron-builder.yml`: `publish: { provider: github, owner: CR903, repo: SqlDiff, releaseType: release }`; `releaseType: release` is required because electron-builder's GitHub publisher defaults to **draft** releases, and the app's update check uses `GET /releases/latest` which ignores drafts/pre-releases. Explicit `artifactName` with `${version}-${arch}` for mac/win so `pickReleaseAsset` can select by arch (verified: `SqlDiff-<v>-arm64.dmg`, `SqlDiff-<v>-x64.dmg`, `latest-mac.yml`).
- `.github/workflows/release.yml`: on push tag `v*`, `permissions: contents: write`, matrix windows-latest / macos-latest, Node 20, `npm ci` + `npm run build` in `apps/desktop`, `npx electron-builder --publish always --win` / `--mac` with `GH_TOKEN: secrets.GITHUB_TOKEN` and `CSC_IDENTITY_AUTO_DISCOVERY=false`; no signing certs/secrets in repo.

## 3. Contracts

- **Mode resolution** (`resolveMode`): `!app.isPackaged` → `dev`; `win32` → `updater`; `darwin` → `isMacSigned()` (`codesign` output contains `Authority=Developer ID Application`) ? `updater` : `download`; other → `download`. `electron-updater` is loaded lazily in main via `createRequire` (renderer must never import it) and may be `null` (missing module → fallback to GitHub API).
- **Check**: `dev/download` and updater-fallback call `GET https://api.github.com/repos/CR903/SqlDiff/releases/latest` (no auth, `Accept`/`User-Agent: SqlDiff/<version>`) with `AbortController` + `checkTimeoutMs` (15s; timeout error 「连接 GitHub 超时，请检查网络后重试」); compare with `app.getVersion()`. `updater` calls `autoUpdater.checkForUpdates()` (`autoDownload=false`, `autoInstallOnAppQuit=false`) and maps `update-available` / `update-not-available` / `error` / timeout (degrade to GitHub API once with `fallbackReason`, no loop).
- **Single-flight**: `check()` is ignored while `checking` **or** `downloading`; `download()` is ignored while `downloading`; retry after `error` with `info` is allowed on both updater and download paths.
- **Ignored version**: auto checks (`manual:false`) treat a matching `ignoredVersion` as `not-available` silently; manual checks always report `available`. `setPrefs` validates `autoCheck:boolean`, `ignoredVersion: string | null` (non-empty valid version) and `downloadMirror` (`'auto'`, `'direct'`, or a valid mirror prefix normalized by `normalizeMirrorPrefix`: https only, no credentials/query/hash/whitespace, trailing `/` added; invalid throws 「update: downloadMirror 须为 auto / direct 或合法的 https 镜像前缀」), writes `update-settings.json`, reschedules/stops timers, emits state on any change (including mirror-only changes).
- **Auto check timers**: when `autoCheck` is true, check **3s** after startup and every **1h** (GitHub unauthenticated API limit is 60/h; hourly is timely and safe); `dispose()` clears timers; disabling `autoCheck` stops future timer checks. Auto check results are pushed via `update.state`; the renderer keeps the topbar check button highlighted (`.topbar-btn-update-available`, visible label 「有更新」, title includes the detected version, pulsing badge) while phase is `available`/`downloaded`. Clicking the highlighted button opens the existing update dialog immediately without re-checking.
- **Download**: updater → `autoUpdater.downloadUpdate()` + `download-progress` / `update-downloaded`; download mode → candidates from `buildDownloadCandidates(asset, prefs.downloadMirror)`: when the GitHub API asset has a valid `digest` (`sha256:<hex>`), `downloadMirror='auto'` tries `UPDATE_MIRROR_PRESETS` in order (`https://gh-proxy.org/`, `https://gh-proxy.com/`, `https://ghproxy.cfd/`) then direct GitHub, `downloadMirror='direct'` uses direct only, and any configured preset/custom prefix (`https://…/`) tries that mirror then direct; stream to `.part`, loop writes until whole chunk written, hash chunks with SHA-256 and require a match before renaming to final; mirror failure/timeout/checksum mismatch discards `.part` and falls back to the next candidate (all fail → checksum or last error, no file installed); no digest → direct GitHub only (never unverified third-party bytes); progress state emission is throttled (~200ms) to avoid per-chunk IPC/React overhead; response-header timeout uses `checkTimeoutMs` + AbortController; after download mode completes, `store.downloadUpdate()` calls `api.update.install()` (main calls `shell.openPath(file)`) and toasts to drag into Applications; dev mode refuses download/install.
- **Install**: updater → `autoUpdater.quitAndInstall()`, download → `shell.openPath(downloadedPath)`, others false. `openRelease()` → `shell.openExternal('https://github.com/CR903/SqlDiff/releases/latest')` via main only.
- **UI**: manual `checkUpdate({manual:true})` sets `updateDialogOpen: true` and an optimistic `checking` snapshot synchronously before awaiting IPC, so slow networks never leave the click without feedback; `UpdateDialog` renders `checking` (spinner + 正在检查…), `not-available` (已是最新版本), check `error` (error + 重新检查 + 打开发布页), and `available`/`downloading`/`downloaded` (release notes, ignore, primary action, and a 下载源 `DownloadMirrorPicker` so users can freely switch auto/direct/preset/custom mirror before downloading) states; Settings → 更新管理 has the same 下载镜像 picker that persists the default `downloadMirror`; top-level modal `role=dialog`, Esc capture-phase closes only itself even over the settings drawer, mask close, `<pre>` plain-text notes. Manual `not-available`/`error` keep the dialog open (toast may also appear); topbar button shows busy while `checking` and highlighted 「有更新」+ pulsing badge while `available`/`downloaded`. `UpdateSettingsPanel` shows version, mode explanation, auto-check switch, check now, status/progress, download/install, release page, ignored-version management, notes. Update state lives in Zustand (`updateSnapshot`, `updateDialogOpen` + actions); renderer localStorage stores none of it.
- **Release notes/errors**: notes rendered as text only (`<pre>`, no HTML injection); errors are readable Chinese strings from main and sanitized in renderer via `sanitizeIpcError`.

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| `parseVersion` invalid / missing segments | throws; `isNewerVersion` returns false |
| GitHub API non-200 / invalid JSON / timeout | phase `error` with readable Chinese message; manual check toasts failure; app unaffected |
| updater throws / rejects / times out | fallback to GitHub API check once (`fallbackReason`), no infinite degrade loop |
| Manual check while downloading | ignored (state unchanged, download progress preserved) |
| Auto check matches `ignoredVersion` | silently `not-available`; manual check still reports `available`; user can un-ignore in settings |
| Download URL not allowlisted | rejected before fetch; phase `error` |
| Partial write failure / stream error | `.part` cleaned up; phase `error`; retry allowed |
| No matching arch asset | readable error; user can still open release page |
| Dev (`!isPackaged`) | check works via GitHub API; download/install disabled with clear toast; release page allowed |
| Preview mode (no `api.update`) | actions toast unavailable; no crash |

## 5. Good / Base / Bad Cases

- Good: unsigned macOS packaged build detects `v0.2.0`, manual check opens dialog with release notes, click download → progress → dmg downloaded to Downloads → opens installer; next app start auto check silently no-ops if latest.
- Base: dev mode → check works, only 打开发布页; autoCheck off → no startup/hourly requests; no digest → direct GitHub download only.
- Bad: updater rejects check because app is unsigned → must fall back to GitHub API and show available, not stay stuck in error; checking while downloading must not reset progress.

## 6. Tests Required

- `tests/core/release.test.ts`: version parse/compare matrix (`v` prefix, multi-digit, prerelease, invalid), `parseGithubRelease` valid/invalid/filtered assets + digest normalization, `parseAssetSha256`, `normalizeMirrorPrefix`, `normalizeDownloadMirror`, `UPDATE_MIRROR_PRESETS`, `buildDownloadCandidates` (digest gating, auto/preset/custom/direct configs, invalid config → auto, no digest → direct only, invalid URL → []), `pickReleaseAsset` win/mac/arch/fallback/null, `isAllowedDownloadUrl` allow/deny matrix.
- `tests/main/update-manager.test.ts` (inject fake fetch/autoUpdater/shell/exec/isMacSigned/now/timers): mode resolution, manual/auto check, ignored version, updater event mapping + fallback once, timeout (updater + GitHub API AbortSignal), download progress/rename/cleanup/whitelist/no-asset, mirror-first + SHA-256 verification + mirror failure/mismatch fallback to direct + all-candidates mismatch error + no-digest direct-only, `downloadMirror` = direct/preset/custom config behavior, retry after error (download + updater), ignore check while downloading, install both modes, prefs validation/persistence (autoCheck/ignoredVersion/downloadMirror + legacy/invalid fallback), timer registration/cleanup/dispose (startup 3s / 1h), state events.
- `tests/renderer/update-ui.test.ts`: mode/status/progress text helpers plus topbar button label/title highlight helpers.
- `tests/renderer/store-update.test.ts`: check/ignore/dialog/download/install/prefs actions with injected `window.sqldiff.update` stub; manual check opens dialog + optimistic `checking` synchronously before IPC resolves, keeps dialog open for not-available/error, surfaces IPC rejection as error state; no localStorage writes for update prefs; preview-mode toasts.
- Publish check: YAML parse of `electron-builder.yml` + `.github/workflows/release.yml`; `electron-builder --mac --arm64 --x64` output names match `pickReleaseAsset`; artifacts include `latest-mac.yml`. Windows/signed-mac real updater flows remain manual/unverified and must be listed in task verification.

## 7. Wrong vs Correct

#### Wrong
```ts
// Renderer fetches GitHub or opens URLs directly; updater errors are fatal; check during download resets state
const res = await fetch('https://api.github.com/repos/CR903/SqlDiff/releases/latest');
window.open(info.htmlUrl);
// check() only guards phase === 'checking' -> wipes downloading progress
```

#### Correct
```ts
// Main owns network/download/install; renderer uses typed IPC; check/download single-flight; parse/select pure logic tested
unsub = window.sqldiff.update.onState((snap) => setUpdateSnapshot(snap));
await window.sqldiff.update.check({ manual: true });
// UpdateManager: check() ignores checking/downloading; updater error -> GitHub API fallback once;
// download() validates isAllowedDownloadUrl, streams to .part, renames, cleans up on failure.
```
