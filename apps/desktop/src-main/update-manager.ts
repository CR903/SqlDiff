// 检查更新与更新管理（主进程）。
//
// 三种模式：
// - updater：已打包且 Windows 或已签名 macOS（codesign 检出 Developer ID）→ electron-updater
//   走应用内下载 + quitAndInstall；失败自动降级到 GitHub Release API 检测（download 行为）。
// - download：已打包 macOS 未签名（及 Linux 等）→ GitHub Release API 检测；下载对应架构
//   dmg 安装包到下载目录，完成后由 install() 调 shell.openPath 打开，由用户拖入 Applications。
// - dev：未打包（开发模式）→ 仅检测与更新信息展示，禁用应用内下载/安装。
//
// 依赖均通过构造注入（fetch/autoUpdater/isMacSigned/shell/timers/now），便于纯单测；
// 偏好落盘为 userData/update-settings.json（设备级明文，不参与配置同步，不含秘密）。

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DOWNLOAD_MIRROR_AUTO,
  DOWNLOAD_MIRROR_DIRECT,
  RELEASE_API_URL,
  RELEASE_PAGE_URL,
  buildDownloadCandidates,
  isAllowedDownloadUrl,
  isNewerVersion,
  normalizeDownloadMirror,
  normalizeMirrorPrefix,
  normalizeVersion,
  parseAssetSha256,
  parseGithubRelease,
  pickReleaseAsset,
  type ReleaseInfo,
  type ReleasePlatform,
} from '../src-core/release';

export const UPDATE_PREFS_FILE = 'update-settings.json';
/** 启动后延迟自动检查（秒级，避免用户开窗后长时间看到未检查状态）。 */
export const UPDATE_STARTUP_DELAY_MS = 3_000;
/** 自动检查周期：GitHub 未认证 API 限流 60 次/小时，每小时一次足够及时且远低于限流。 */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const UPDATE_CHECK_TIMEOUT_MS = 15_000;

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export type UpdateMode = 'updater' | 'download' | 'dev';

export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
}

export interface UpdateState {
  phase: UpdatePhase;
  mode: UpdateMode;
  currentVersion: string;
  info?: ReleaseInfo;
  progress?: UpdateProgress;
  error?: string;
  checkedAt?: string;
  downloadedPath?: string;
  fallbackReason?: string;
}

export interface UpdatePrefs {
  autoCheck: boolean;
  ignoredVersion: string | null;
  /** 下载镜像配置：`auto`（预设镜像优先+直连回退）/ `direct`（仅官方直连）/ 自定义镜像前缀（https://…/）。 */
  downloadMirror: string;
}

export interface UpdatePrefsPatch {
  autoCheck?: boolean;
  ignoredVersion?: string | null;
  downloadMirror?: string;
}

export interface UpdateSnapshot {
  state: UpdateState;
  prefs: UpdatePrefs;
  platform: string;
  mode: UpdateMode;
}

/** electron-updater autoUpdater 的最小可注入接口（仅 main 使用）。 */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): unknown;
  downloadUpdate(): unknown;
  quitAndInstall(): void;
  on(event: string, cb: (...args: unknown[]) => void): unknown;
}

export interface UpdateShellLike {
  openPath(target: string): Promise<string>;
  openExternal(url: string): Promise<void>;
}

export interface UpdateHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json?: () => Promise<unknown>;
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export type UpdateFetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<UpdateHttpResponse>;

export interface UpdateManagerDeps {
  currentVersion: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  userDataDir: string;
  downloadsDir: string;
  execPath?: string;
  fetchFn?: UpdateFetchLike;
  isMacSigned?: () => boolean;
  autoUpdater?: UpdaterLike | null;
  shell?: UpdateShellLike;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  setIntervalFn?: (cb: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
  onStateChange?: (snapshot: UpdateSnapshot) => void;
  checkTimeoutMs?: number;
}

interface UpdaterOutcomeAvailable {
  kind: 'available';
  info: unknown;
}
interface UpdaterOutcomeNotAvailable {
  kind: 'not-available';
}
interface UpdaterOutcomeError {
  kind: 'error';
  message: string;
}
type UpdaterOutcome = UpdaterOutcomeAvailable | UpdaterOutcomeNotAvailable | UpdaterOutcomeError;

/** codesign --verbose=2 输出是否表明存在 Developer ID Application 签名。 */
export function isDeveloperIdSignedOutput(output: string): boolean {
  return output.includes('Authority=Developer ID Application');
}

/** 模式判定（纯函数，可测试）：main 构造时调用一次，updater 失败时再降级。 */
export function resolveUpdateMode(input: {
  isPackaged: boolean;
  platform: string;
  isMacSigned: () => boolean;
}): UpdateMode {
  if (!input.isPackaged) return 'dev';
  if (input.platform === 'win32') return 'updater';
  if (input.platform === 'darwin') {
    try {
      return input.isMacSigned() ? 'updater' : 'download';
    } catch {
      return 'download';
    }
  }
  return 'download';
}

function defaultIsMacSigned(execPath: string | undefined): boolean {
  if (!execPath) return false;
  try {
    // codesign 把签名详情写到 stderr；stdout 与 stderr 合并检测。
    const result = spawnSync('codesign', ['-dv', '--verbose=2', execPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) return false;
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    return isDeveloperIdSignedOutput(output);
  } catch {
    return false;
  }
}

function defaultFetch(url: string, init?: { headers?: Record<string, string> }): Promise<UpdateHttpResponse> {
  const fn = (globalThis as unknown as { fetch?: (u: string, i?: unknown) => Promise<unknown> }).fetch;
  if (typeof fn !== 'function') {
    return Promise.reject(new Error('fetch unavailable'));
  }
  return fn(url, init) as Promise<UpdateHttpResponse>;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return '未知错误';
  }
}

function clampPercent(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function totalForProgress(transferred: number, assetSize: number | undefined): number {
  const size = typeof assetSize === 'number' && Number.isFinite(assetSize) && assetSize > 0 ? assetSize : 0;
  return Math.max(transferred, size);
}

function toNonNegativeNumber(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function releaseNotesToText(notes: unknown): string {
  if (typeof notes === 'string') return notes;
  if (Array.isArray(notes)) {
    return notes
      .map((n) => {
        if (n && typeof n === 'object' && typeof (n as { note?: unknown }).note === 'string') {
          return (n as { note: string }).note;
        }
        return '';
      })
      .filter((s) => s.trim() !== '')
      .join('\n\n');
  }
  return '';
}

function githubStatusMessage(status: number): string {
  if (status === 403 || status === 429) {
    return 'GitHub API 请求受限（可能触发限流），请稍后重试';
  }
  if (status === 404) return '尚未找到已发布的版本';
  if (status >= 500) return `GitHub 服务暂时不可用（HTTP ${status}）`;
  return `检查更新失败（HTTP ${status}）`;
}

class CheckFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckFailure';
  }
}

interface StoredPrefsFile {
  version: 1;
  autoCheck: boolean;
  ignoredVersion: string | null;
  lastCheckedAt: string | null;
  downloadMirror: string;
}

export class UpdateManager {
  private readonly deps: UpdateManagerDeps;
  private readonly platform: string;
  private readonly arch: string;
  private readonly fetchFn: UpdateFetchLike;
  private readonly shell: UpdateShellLike | undefined;
  private readonly nowFn: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly setIntervalFn: (cb: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;
  private readonly checkTimeoutMs: number;
  private readonly autoUpdater: UpdaterLike | null;

  private mode: UpdateMode;
  private prefs: UpdatePrefs;
  private lastCheckedAt: string | null = null;
  private state: UpdateState;
  private fallbackReason: string | undefined;
  private startupTimer: unknown = null;
  private intervalTimer: unknown = null;
  private resolveUpdaterCheck: ((outcome: UpdaterOutcome) => void) | null = null;
  private disposed = false;

  constructor(deps: UpdateManagerDeps) {
    this.deps = deps;
    this.platform = deps.platform;
    this.arch = deps.arch;
    this.fetchFn = deps.fetchFn ?? defaultFetch;
    this.shell = deps.shell;
    this.nowFn = deps.now ?? Date.now;
    this.setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimeoutFn =
      deps.clearTimeoutFn ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.setIntervalFn = deps.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms));
    this.clearIntervalFn =
      deps.clearIntervalFn ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
    this.checkTimeoutMs = deps.checkTimeoutMs ?? UPDATE_CHECK_TIMEOUT_MS;
    this.autoUpdater = deps.autoUpdater ?? null;

    const isMacSigned = deps.isMacSigned ?? (() => defaultIsMacSigned(deps.execPath));
    this.mode = resolveUpdateMode({
      isPackaged: deps.isPackaged,
      platform: deps.platform,
      isMacSigned,
    });
    const stored = this.loadStored();
    this.prefs = {
      autoCheck: stored.autoCheck,
      ignoredVersion: stored.ignoredVersion,
      downloadMirror: stored.downloadMirror,
    };
    this.lastCheckedAt = stored.lastCheckedAt;
    this.state = {
      phase: 'idle',
      mode: this.mode,
      currentVersion: deps.currentVersion,
      ...(this.lastCheckedAt ? { checkedAt: this.lastCheckedAt } : {}),
    };

    this.bindUpdater();
    if (this.prefs.autoCheck) this.scheduleAutoCheck();
  }

  // -- 偏好持久化 -----------------------------------------------------------

  private prefsPath(): string {
    return path.join(this.deps.userDataDir, UPDATE_PREFS_FILE);
  }

  private loadStored(): StoredPrefsFile {
    const fallback: StoredPrefsFile = {
      version: 1,
      autoCheck: true,
      ignoredVersion: null,
      lastCheckedAt: null,
      downloadMirror: DOWNLOAD_MIRROR_AUTO,
    };
    try {
      const text = fs.readFileSync(this.prefsPath(), 'utf8');
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return fallback;
      const autoCheck = typeof parsed.autoCheck === 'boolean' ? parsed.autoCheck : true;
      let ignoredVersion: string | null = null;
      if (typeof parsed.ignoredVersion === 'string' && parsed.ignoredVersion.trim() !== '') {
        try {
          ignoredVersion = normalizeVersion(parsed.ignoredVersion);
        } catch {
          ignoredVersion = null;
        }
      }
      const lastCheckedAt =
        typeof parsed.lastCheckedAt === 'string' && parsed.lastCheckedAt.trim() !== ''
          ? parsed.lastCheckedAt
          : null;
      const downloadMirror =
        typeof parsed.downloadMirror === 'string'
          ? normalizeDownloadMirror(parsed.downloadMirror)
          : DOWNLOAD_MIRROR_AUTO;
      return { version: 1, autoCheck, ignoredVersion, lastCheckedAt, downloadMirror };
    } catch {
      return fallback;
    }
  }

  private persistPrefs(): void {
    const doc: StoredPrefsFile = {
      version: 1,
      autoCheck: this.prefs.autoCheck,
      ignoredVersion: this.prefs.ignoredVersion,
      lastCheckedAt: this.lastCheckedAt,
      downloadMirror: this.prefs.downloadMirror,
    };
    try {
      fs.mkdirSync(this.deps.userDataDir, { recursive: true });
      fs.writeFileSync(this.prefsPath(), JSON.stringify(doc, null, 2), 'utf8');
    } catch {
      // 偏好落盘失败不阻塞更新流程（下次启动回落默认）。
    }
  }

  setPrefs(patch: UpdatePrefsPatch): UpdatePrefs {
    if (!patch || typeof patch !== 'object') {
      throw new Error('update: 偏好参数非法');
    }
    const next: UpdatePrefs = { ...this.prefs };
    const p = patch as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(p, 'autoCheck') && p.autoCheck !== undefined) {
      if (typeof p.autoCheck !== 'boolean') throw new Error('update: autoCheck 须为布尔值');
      next.autoCheck = p.autoCheck;
    }
    if (Object.prototype.hasOwnProperty.call(p, 'ignoredVersion') && p.ignoredVersion !== undefined) {
      if (p.ignoredVersion === null) {
        next.ignoredVersion = null;
      } else if (typeof p.ignoredVersion === 'string') {
        try {
          next.ignoredVersion = normalizeVersion(p.ignoredVersion);
        } catch {
          throw new Error('update: ignoredVersion 版本号非法');
        }
      } else {
        throw new Error('update: ignoredVersion 须为版本号或 null');
      }
    }

    let mirrorChanged = false;
    if (Object.prototype.hasOwnProperty.call(p, 'downloadMirror') && p.downloadMirror !== undefined) {
      const rawMirror = p.downloadMirror;
      if (rawMirror === DOWNLOAD_MIRROR_AUTO || rawMirror === DOWNLOAD_MIRROR_DIRECT) {
        next.downloadMirror = rawMirror;
      } else {
        const prefix = normalizeMirrorPrefix(rawMirror);
        if (!prefix) {
          throw new Error('update: downloadMirror 须为 auto / direct 或合法的 https 镜像前缀');
        }
        next.downloadMirror = prefix;
      }
      mirrorChanged = next.downloadMirror !== this.prefs.downloadMirror;
    }

    const autoCheckChanged = next.autoCheck !== this.prefs.autoCheck;
    const ignoredChanged = next.ignoredVersion !== this.prefs.ignoredVersion;
    if (!autoCheckChanged && !ignoredChanged && !mirrorChanged) return { ...this.prefs };

    this.prefs = next;
    this.persistPrefs();
    if (autoCheckChanged) {
      if (next.autoCheck) this.scheduleAutoCheck();
      else this.stopAutoCheck();
    }
    if (ignoredChanged && this.state.info && isNewerVersion(this.state.info.version, this.deps.currentVersion)) {
      const matchesIgnored = next.ignoredVersion === this.state.info.version;
      if (matchesIgnored && this.state.phase === 'available') {
        this.state = { ...this.state, phase: 'not-available' };
      } else if (!matchesIgnored && this.state.phase === 'not-available') {
        this.state = { ...this.state, phase: 'available' };
      }
    }
    this.emit();
    return { ...this.prefs };
  }

  // -- 状态读取/推送 ---------------------------------------------------------

  getSnapshot(): UpdateSnapshot {
    return {
      state: { ...this.state, mode: this.mode },
      prefs: { ...this.prefs },
      platform: this.platform,
      mode: this.mode,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    try {
      this.deps.onStateChange?.(this.getSnapshot());
    } catch {
      // 窗口关闭/销毁时忽略推送失败。
    }
  }

  private setState(patch: Partial<UpdateState>): void {
    this.state = {
      ...this.state,
      ...patch,
      mode: this.mode,
      ...(this.fallbackReason ? { fallbackReason: this.fallbackReason } : {}),
    };
    this.emit();
  }

  private recordChecked(): string {
    const checkedAt = new Date(this.nowFn()).toISOString();
    this.lastCheckedAt = checkedAt;
    this.persistPrefs();
    return checkedAt;
  }

  // -- 自动检查定时器 --------------------------------------------------------

  private scheduleAutoCheck(): void {
    this.stopAutoCheck();
    if (!this.prefs.autoCheck) return;
    this.startupTimer = this.setTimeoutFn(() => {
      this.startupTimer = null;
      if (!this.disposed) void this.check({ manual: false });
    }, UPDATE_STARTUP_DELAY_MS);
    this.intervalTimer = this.setIntervalFn(() => {
      if (!this.disposed) void this.check({ manual: false });
    }, UPDATE_CHECK_INTERVAL_MS);
  }

  private stopAutoCheck(): void {
    if (this.startupTimer != null) {
      this.clearTimeoutFn(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer != null) {
      this.clearIntervalFn(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopAutoCheck();
  }

  // -- updater 事件绑定 ------------------------------------------------------

  private bindUpdater(): void {
    const updater = this.autoUpdater;
    if (!updater || this.mode !== 'updater') return;
    try {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
    } catch {
      // 忽略只读属性赋值失败（fake/版本差异）。
    }
    updater.on('update-available', (info: unknown) => {
      if (this.resolveUpdaterCheck) {
        this.resolveUpdaterCheck({ kind: 'available', info });
        return;
      }
      if (this.mode !== 'updater') return;
      const release = this.releaseInfoFromUpdater(info);
      if (release) this.finishAvailableCheck(release, false);
    });
    updater.on('update-not-available', () => {
      if (this.resolveUpdaterCheck) {
        this.resolveUpdaterCheck({ kind: 'not-available' });
        return;
      }
      if (this.mode !== 'updater') return;
      this.setState({
        phase: 'not-available',
        info: undefined,
        progress: undefined,
        error: undefined,
        checkedAt: this.recordChecked(),
      });
    });
    updater.on('download-progress', (payload: unknown) => {
      if (this.mode !== 'updater') return;
      const p = (payload ?? {}) as Record<string, unknown>;
      this.setState({
        phase: 'downloading',
        progress: {
          percent: clampPercent(Number(p.percent)),
          transferred: toNonNegativeNumber(p.transferred),
          total: toNonNegativeNumber(p.total),
        },
      });
    });
    updater.on('update-downloaded', () => {
      if (this.mode !== 'updater') return;
      this.setState({
        phase: 'downloaded',
        progress: { percent: 100, transferred: 0, total: 0 },
        error: undefined,
      });
    });
    updater.on('error', (err: unknown) => {
      if (this.resolveUpdaterCheck) {
        this.resolveUpdaterCheck({ kind: 'error', message: errorMessage(err) });
        return;
      }
      if (this.mode === 'updater' && this.state.phase === 'downloading') {
        this.setState({
          phase: 'error',
          error: `下载更新失败：${errorMessage(err)}`,
          progress: undefined,
        });
      }
    });
  }

  private releaseInfoFromUpdater(raw: unknown): ReleaseInfo | null {
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    let version: string;
    try {
      version = normalizeVersion(rec.version);
    } catch {
      return null;
    }
    const notes = releaseNotesToText(rec.releaseNotes);
    const publishedAt =
      typeof rec.releaseDate === 'string' && rec.releaseDate.trim() !== ''
        ? rec.releaseDate
        : undefined;
    return {
      version,
      tagName: `v${version}`,
      notes,
      htmlUrl: RELEASE_PAGE_URL,
      assets: [],
      ...(publishedAt ? { publishedAt } : {}),
    };
  }

  private runUpdaterCheck(): Promise<UpdaterOutcome> {
    return new Promise<UpdaterOutcome>((resolve) => {
      let settled = false;
      let timer: unknown = null;
      const finish = (outcome: UpdaterOutcome): void => {
        if (settled) return;
        settled = true;
        if (timer != null) {
          this.clearTimeoutFn(timer);
          timer = null;
        }
        this.resolveUpdaterCheck = null;
        resolve(outcome);
      };
      this.resolveUpdaterCheck = finish;
      timer = this.setTimeoutFn(
        () => finish({ kind: 'error', message: '检查更新超时' }),
        this.checkTimeoutMs,
      );
      try {
        const result = this.autoUpdater?.checkForUpdates() as unknown;
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          (result as Promise<unknown>).then(
            () => undefined,
            (err) => finish({ kind: 'error', message: errorMessage(err) }),
          );
        }
      } catch (err) {
        finish({ kind: 'error', message: errorMessage(err) });
      }
    });
  }

  private markUpdaterFallback(reason: string): void {
    this.fallbackReason = `自动更新通道不可用（${reason}），已切换为 GitHub Release 检测`;
    this.mode = this.deps.isPackaged ? 'download' : 'dev';
  }

  private finishAvailableCheck(info: ReleaseInfo, manual: boolean): void {
    const checkedAt = this.recordChecked();
    const ignored = !manual && this.prefs.ignoredVersion === info.version;
    this.setState({
      phase: ignored ? 'not-available' : 'available',
      info,
      progress: undefined,
      error: undefined,
      downloadedPath: undefined,
      checkedAt,
    });
  }

  // -- 检查更新 --------------------------------------------------------------

  async check(opts: { manual?: boolean } = {}): Promise<UpdateSnapshot> {
    const manual = opts.manual === true;
    // 单飞：检查中或下载中不做第二次检查（避免打断下载进度/并发状态写）。
    if (this.state.phase === 'checking' || this.state.phase === 'downloading') {
      return this.getSnapshot();
    }
    if (this.disposed) return this.getSnapshot();
    this.setState({ phase: 'checking', error: undefined, progress: undefined });

    if (this.mode === 'updater') {
      if (!this.autoUpdater) {
        this.markUpdaterFallback('自动更新组件不可用');
      } else {
        const outcome = await this.runUpdaterCheck();
        if (outcome.kind === 'available') {
          const info = this.releaseInfoFromUpdater(outcome.info);
          if (info) {
            this.finishAvailableCheck(info, manual);
            return this.getSnapshot();
          }
          this.markUpdaterFallback('更新信息格式异常');
        } else if (outcome.kind === 'not-available') {
          this.setState({
            phase: 'not-available',
            info: undefined,
            progress: undefined,
            error: undefined,
            checkedAt: this.recordChecked(),
          });
          return this.getSnapshot();
        } else {
          this.markUpdaterFallback(outcome.message);
        }
      }
    }

    await this.checkViaGithubApi(manual);
    return this.getSnapshot();
  }

  private async checkViaGithubApi(manual: boolean): Promise<void> {
    let info: ReleaseInfo;
    try {
      let res: UpdateHttpResponse;
      const controller = new AbortController();
      let timedOut = false;
      const timer = this.setTimeoutFn(() => {
        timedOut = true;
        controller.abort();
      }, this.checkTimeoutMs);
      try {
        res = await this.fetchFn(RELEASE_API_URL, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `SqlDiff/${this.deps.currentVersion}`,
          },
          signal: controller.signal,
        });
      } catch {
        throw new CheckFailure(
          timedOut ? '连接 GitHub 超时，请检查网络后重试' : '无法连接 GitHub，请检查网络后重试',
        );
      } finally {
        this.clearTimeoutFn(timer);
      }
      if (!res.ok) throw new CheckFailure(githubStatusMessage(res.status));
      let json: unknown;
      try {
        json = res.json ? await res.json() : null;
      } catch {
        throw new CheckFailure('Release 信息解析失败');
      }
      try {
        info = parseGithubRelease(json);
      } catch {
        throw new CheckFailure('Release 信息解析失败');
      }
    } catch (err) {
      const message = err instanceof CheckFailure ? err.message : '检查更新失败，请稍后重试';
      this.setState({
        phase: 'error',
        error: message,
        progress: undefined,
        checkedAt: this.recordChecked(),
      });
      return;
    }
    if (!isNewerVersion(info.version, this.deps.currentVersion)) {
      this.setState({
        phase: 'not-available',
        info: undefined,
        progress: undefined,
        error: undefined,
        checkedAt: this.recordChecked(),
      });
      return;
    }
    this.finishAvailableCheck(info, manual);
  }

  // -- 下载与安装 ------------------------------------------------------------

  private platformKind(): ReleasePlatform {
    if (this.platform === 'win32') return 'win32';
    if (this.platform === 'darwin') return 'darwin';
    return 'other';
  }

  async download(): Promise<UpdateSnapshot> {
    if (this.state.phase === 'downloading') return this.getSnapshot();
    // 失败后可重试：error 仍持有发现的新版信息（info）时允许再次下载（「重试下载」）。
    const retryAfterError = this.state.phase === 'error' && Boolean(this.state.info);
    if (this.state.phase !== 'available' && !retryAfterError) return this.getSnapshot();

    if (this.mode === 'dev') {
      this.setState({ phase: 'error', error: '当前为开发环境，请打开发布页下载' });
      return this.getSnapshot();
    }

    if (this.mode === 'updater') {
      const updater = this.autoUpdater;
      if (!updater) {
        this.setState({ phase: 'error', error: '自动更新组件不可用，请打开发布页手动下载' });
        return this.getSnapshot();
      }
      this.setState({
        phase: 'downloading',
        progress: { percent: 0, transferred: 0, total: 0 },
        error: undefined,
      });
      try {
        const result = updater.downloadUpdate() as unknown;
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          await (result as Promise<unknown>);
        }
      } catch (err) {
        this.setState({
          phase: 'error',
          error: `下载更新失败：${errorMessage(err)}`,
          progress: undefined,
        });
      }
      return this.getSnapshot();
    }

    await this.downloadViaGithub();
    return this.getSnapshot();
  }

  private async downloadViaGithub(): Promise<void> {
    const info = this.state.info;
    if (!info) return;
    const platform = this.platformKind();
    const asset = pickReleaseAsset(info, platform, this.arch);
    if (!asset) {
      this.setState({
        phase: 'error',
        error: '未找到适配当前平台/架构的安装包，请打开发布页手动下载',
        progress: undefined,
      });
      return;
    }
    if (!isAllowedDownloadUrl(asset.browser_download_url)) {
      this.setState({
        phase: 'error',
        error: '下载地址不在允许的域名白名单内，已拒绝下载',
        progress: undefined,
      });
      return;
    }
    const candidates = buildDownloadCandidates(asset, this.prefs.downloadMirror);
    if (candidates.length === 0) {
      this.setState({
        phase: 'error',
        error: '下载地址不在允许的域名白名单内，已拒绝下载',
        progress: undefined,
      });
      return;
    }
    const expectedSha = parseAssetSha256(asset.digest);

    const ext = platform === 'win32' ? '.exe' : '.dmg';
    const finalPath = path.join(
      this.deps.downloadsDir,
      `SqlDiff-${info.version}-${this.arch}${ext}`,
    );
    const tempPath = `${finalPath}.part`;
    this.setState({
      phase: 'downloading',
      progress: { percent: 0, transferred: 0, total: asset.size ?? 0 },
      error: undefined,
      downloadedPath: undefined,
    });

    // 有官方 sha256 摘要时优先尝试国内加速镜像并校验完整性，失败/不匹配自动回退官方直连。
    let lastError: unknown = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const url = candidates[i];
      if (i > 0) {
        this.setState({
          phase: 'downloading',
          progress: { percent: 0, transferred: 0, total: asset.size ?? 0 },
          error: undefined,
        });
      }
      try {
        const transferred = await this.downloadFromUrl(url, tempPath, asset.size ?? 0, expectedSha);
        await fs.promises.rm(finalPath, { force: true });
        await fs.promises.rename(tempPath, finalPath);
        this.setState({
          phase: 'downloaded',
          downloadedPath: finalPath,
          progress: {
            percent: 100,
            transferred,
            total: totalForProgress(transferred, asset.size),
          },
          error: undefined,
        });
        return;
      } catch (err) {
        lastError = err;
        try {
          await fs.promises.rm(tempPath, { force: true });
        } catch {
          // 忽略清理失败。
        }
      }
    }

    try {
      await fs.promises.rm(tempPath, { force: true });
    } catch {
      // 忽略清理失败。
    }
    const message = errorMessage(lastError);
    this.setState({
      phase: 'error',
      error:
        message.startsWith('下载') || message.startsWith('无法') || message.startsWith('安装包')
          ? message
          : `下载更新失败：${message}`,
      progress: undefined,
    });
  }

  private async downloadFromUrl(
    url: string,
    tempPath: string,
    fallbackTotal: number,
    expectedSha: string | null,
  ): Promise<number> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = this.setTimeoutFn(() => {
      timedOut = true;
      controller.abort();
    }, this.checkTimeoutMs);
    let res: UpdateHttpResponse;
    try {
      res = await this.fetchFn(url, {
        headers: { 'User-Agent': `SqlDiff/${this.deps.currentVersion}` },
        signal: controller.signal,
      });
    } catch {
      throw new Error(
        timedOut
          ? '无法连接下载服务器（超时），请检查网络后重试'
          : '无法连接下载服务器，请检查网络后重试',
      );
    } finally {
      this.clearTimeoutFn(timer);
    }
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);

    const headerLength = Number(res.headers.get('content-length'));
    const total =
      Number.isFinite(headerLength) && headerLength > 0 ? headerLength : fallbackTotal;
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(tempPath, 'w');
      const hash = expectedSha ? createHash('sha256') : null;
      let transferred = 0;
      let lastEmitAt = Number.NEGATIVE_INFINITY;
      const writeChunk = async (chunk: Uint8Array): Promise<void> => {
        if (!handle) throw new Error('下载写入句柄已关闭');
        // 循环写入直到整块写完（大文件单次 write 可能只写一部分）。
        let offset = 0;
        while (offset < chunk.byteLength) {
          const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
          if (bytesWritten <= 0) throw new Error('下载写入失败');
          offset += bytesWritten;
        }
        hash?.update(chunk);
        transferred += chunk.byteLength;
        const now = this.nowFn();
        // 进度事件节流（约 200ms 一次）：避免每块都跨进程推送/触发 UI 重渲染拖慢下载。
        if (now - lastEmitAt >= 200) {
          lastEmitAt = now;
          const percent =
            total > 0 ? Math.min(100, Math.floor((transferred / total) * 100)) : 0;
          this.setState({
            phase: 'downloading',
            progress: { percent, transferred, total },
          });
        }
      };

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        for (;;) {
          const step = await reader.read();
          if (step.done) break;
          if (step.value && step.value.byteLength > 0) await writeChunk(step.value);
        }
      } else if (typeof res.arrayBuffer === 'function') {
        const buf = await res.arrayBuffer();
        await writeChunk(new Uint8Array(buf));
      } else {
        throw new Error('下载响应为空');
      }

      await handle.close();
      handle = null;
      if (expectedSha && hash) {
        const actual = hash.digest('hex');
        if (actual !== expectedSha) throw new Error('安装包校验失败（SHA-256 不匹配）');
      }
      return transferred;
    } catch (err) {
      try {
        await handle?.close();
      } catch {
        // 忽略关闭失败。
      }
      handle = null;
      throw err;
    }
  }

  async install(): Promise<boolean> {
    if (this.mode === 'updater') {
      if (this.state.phase !== 'downloaded' || !this.autoUpdater) return false;
      try {
        this.autoUpdater.quitAndInstall();
        return true;
      } catch (err) {
        this.setState({ phase: 'error', error: `启动安装失败：${errorMessage(err)}` });
        return false;
      }
    }
    if (this.mode === 'download') {
      const target = this.state.downloadedPath;
      if (this.state.phase !== 'downloaded' || !target || !this.shell) return false;
      try {
        const err = await this.shell.openPath(target);
        if (err) {
          this.setState({ phase: 'error', error: `打开安装包失败：${err}` });
          return false;
        }
        return true;
      } catch (err) {
        this.setState({ phase: 'error', error: `打开安装包失败：${errorMessage(err)}` });
        return false;
      }
    }
    return false;
  }

  async openRelease(): Promise<boolean> {
    if (!this.shell) return false;
    try {
      await this.shell.openExternal(RELEASE_PAGE_URL);
      return true;
    } catch {
      return false;
    }
  }
}
