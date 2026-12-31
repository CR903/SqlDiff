// update-manager 主进程单测（全注入 fake：fetch/autoUpdater/shell/timers/now/isMacSigned + 临时目录）。
// 覆盖：模式判定、GitHub API 检查/错误/限流、忽略版本、updater 事件与降级、超时降级、
// 下载进度/落盘/失败清理/白名单/无匹配资产、install/openRelease、偏好读写与校验、定时器注册清理。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RELEASE_PAGE_URL, UPDATE_MIRROR_PREFIXES } from '../../src-core/release';
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_PREFS_FILE,
  UPDATE_STARTUP_DELAY_MS,
  UpdateManager,
  isDeveloperIdSignedOutput,
  resolveUpdateMode,
  type UpdateFetchLike,
  type UpdateHttpResponse,
  type UpdateManagerDeps,
  type UpdateSnapshot,
  type UpdateShellLike,
  type UpdaterLike,
} from '../../src-main/update-manager';

const TMP_DIRS: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  TMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  while (TMP_DIRS.length > 0) {
    fs.rmSync(TMP_DIRS.pop() as string, { recursive: true, force: true });
  }
});

interface FakeTimer {
  id: number;
  cb: () => void;
  ms: number;
  kind: 'timeout' | 'interval';
  cleared: boolean;
}

class FakeTimers {
  readonly timers: FakeTimer[] = [];
  private seq = 0;
  setTimeoutFn = (cb: () => void, ms: number): unknown => {
    const t: FakeTimer = { id: ++this.seq, cb, ms, kind: 'timeout', cleared: false };
    this.timers.push(t);
    return t;
  };
  clearTimeoutFn = (handle: unknown): void => {
    (handle as FakeTimer).cleared = true;
  };
  setIntervalFn = (cb: () => void, ms: number): unknown => {
    const t: FakeTimer = { id: ++this.seq, cb, ms, kind: 'interval', cleared: false };
    this.timers.push(t);
    return t;
  };
  clearIntervalFn = (handle: unknown): void => {
    (handle as FakeTimer).cleared = true;
  };
  active(): FakeTimer[] {
    return this.timers.filter((t) => !t.cleared);
  }
  activeByKind(kind: 'timeout' | 'interval'): FakeTimer[] {
    return this.active().filter((t) => t.kind === kind);
  }
}

class FakeUpdater implements UpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checkCalls = 0;
  downloadCalls = 0;
  quitCalls = 0;
  private handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  onCheck: ((self: FakeUpdater) => unknown) | null = null;
  onDownload: ((self: FakeUpdater) => unknown) | null = null;

  on(event: string, cb: (...args: unknown[]) => void): unknown {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }

  checkForUpdates(): unknown {
    this.checkCalls += 1;
    if (this.onCheck) return this.onCheck(this);
    return Promise.resolve();
  }

  downloadUpdate(): unknown {
    this.downloadCalls += 1;
    if (this.onDownload) return this.onDownload(this);
    return Promise.resolve();
  }

  quitAndInstall(): void {
    this.quitCalls += 1;
  }
}

interface FakeShell extends UpdateShellLike {
  openedPaths: string[];
  openedUrls: string[];
  openPathResult: string;
  openPathError: Error | null;
  openExternalError: Error | null;
}

function makeFakeShell(): FakeShell {
  const shell: FakeShell = {
    openedPaths: [],
    openedUrls: [],
    openPathResult: '',
    openPathError: null,
    openExternalError: null,
    async openPath(target: string): Promise<string> {
      shell.openedPaths.push(target);
      if (shell.openPathError) throw shell.openPathError;
      return shell.openPathResult;
    },
    async openExternal(url: string): Promise<void> {
      shell.openedUrls.push(url);
      if (shell.openExternalError) throw shell.openExternalError;
    },
  };
  return shell;
}

function releaseJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v0.2.0',
    name: 'SqlDiff v0.2.0',
    body: '## 更新\n- 新功能',
    html_url: 'https://github.com/CR903/SqlDiff/releases/tag/v0.2.0',
    published_at: '2026-12-30T10:00:00Z',
    assets: [
      {
        name: 'SqlDiff-0.2.0-arm64.dmg',
        browser_download_url:
          'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg',
        size: 12,
      },
      {
        name: 'SqlDiff-0.2.0-x64.dmg',
        browser_download_url:
          'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-x64.dmg',
        size: 12,
      },
      {
        name: 'SqlDiff-Setup-0.2.0.exe',
        browser_download_url:
          'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-Setup-0.2.0.exe',
        size: 12,
      },
    ],
    ...over,
  };
}

function jsonResponse(data: unknown, status = 200): UpdateHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => data,
    body: null,
  };
}

interface StreamOptions {
  status?: number;
  contentLength?: number | null;
  failAfterChunks?: number;
}

function streamResponse(chunks: string[], opts: StreamOptions = {}): UpdateHttpResponse {
  const bytes = chunks.map((c) => Buffer.from(c, 'utf8'));
  let index = 0;
  const status = opts.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() !== 'content-length') return null;
        if (opts.contentLength === null || opts.contentLength === undefined) return null;
        return String(opts.contentLength);
      },
    },
    body: {
      getReader() {
        return {
          async read() {
            if (opts.failAfterChunks !== undefined && index >= opts.failAfterChunks) {
              throw new Error('stream broken');
            }
            if (index >= bytes.length) return { done: true };
            return { done: false, value: new Uint8Array(bytes[index++]) };
          },
        };
      },
    },
  };
}

interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

function makeFetch(
  handler: (url: string, callIndex: number) => Promise<UpdateHttpResponse> | UpdateHttpResponse,
): { fetchFn: UpdateFetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: UpdateFetchLike = async (url, init) => {
    calls.push({ url, headers: { ...(init?.headers ?? {}) } });
    return handler(url, calls.length - 1);
  };
  return { fetchFn, calls };
}

interface ManagerHarness {
  manager: UpdateManager;
  timers: FakeTimers;
  shell: FakeShell;
  updater: FakeUpdater | null;
  snapshots: UpdateSnapshot[];
  userDataDir: string;
  downloadsDir: string;
}

interface HarnessOptions {
  platform?: string;
  arch?: string;
  isPackaged?: boolean;
  isMacSigned?: boolean | (() => boolean);
  currentVersion?: string;
  fetchFn?: UpdateFetchLike;
  shell?: FakeShell;
  timers?: FakeTimers;
  autoUpdater?: UpdaterLike | null;
  now?: number;
  autoCheck?: boolean;
  checkTimeoutMs?: number;
  userDataDir?: string;
  downloadsDir?: string;
}

function makeHarness(opts: HarnessOptions = {}): ManagerHarness {
  const userDataDir = opts.userDataDir ?? makeTmpDir('sqldiff-update-user-');
  const downloadsDir = opts.downloadsDir ?? makeTmpDir('sqldiff-update-dl-');
  const timers = opts.timers ?? new FakeTimers();
  const shell = opts.shell ?? makeFakeShell();
  const snapshots: UpdateSnapshot[] = [];
  const updater = (
    opts.autoUpdater === undefined ? new FakeUpdater() : opts.autoUpdater
  ) as FakeUpdater | null;
  const { fetchFn } = opts.fetchFn ? { fetchFn: opts.fetchFn } : makeFetch(() => jsonResponse(releaseJson()));

  if (opts.autoCheck === false && !fs.existsSync(path.join(userDataDir, UPDATE_PREFS_FILE))) {
    fs.writeFileSync(
      path.join(userDataDir, UPDATE_PREFS_FILE),
      JSON.stringify({ version: 1, autoCheck: false, ignoredVersion: null, lastCheckedAt: null }),
    );
  }

  const isMacSignedOption = opts.isMacSigned;
  const deps: UpdateManagerDeps = {
    currentVersion: opts.currentVersion ?? '0.1.1',
    platform: opts.platform ?? 'darwin',
    arch: opts.arch ?? 'arm64',
    isPackaged: opts.isPackaged ?? true,
    userDataDir,
    downloadsDir,
    execPath: '/Applications/SqlDiff.app/Contents/MacOS/SqlDiff',
    fetchFn,
    ...(isMacSignedOption !== undefined
      ? {
          isMacSigned:
            typeof isMacSignedOption === 'function' ? isMacSignedOption : () => isMacSignedOption,
        }
      : {}),
    autoUpdater: updater,
    shell,
    now: () => opts.now ?? Date.parse('2026-12-31T08:00:00.000Z'),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
    ...(opts.checkTimeoutMs !== undefined ? { checkTimeoutMs: opts.checkTimeoutMs } : {}),
    onStateChange: (snap) => snapshots.push(snap),
  };
  const manager = new UpdateManager(deps);
  return { manager, timers, shell, updater: updater ?? null, snapshots, userDataDir, downloadsDir };
}

function updaterHarness(over: Partial<HarnessOptions> = {}): ManagerHarness {
  return makeHarness({ platform: 'win32', isPackaged: true, autoUpdater: new FakeUpdater(), ...over });
}

function downloadHarness(over: Partial<HarnessOptions> = {}): ManagerHarness {
  return makeHarness({
    platform: 'darwin',
    arch: 'arm64',
    isPackaged: true,
    isMacSigned: false,
    autoUpdater: null,
    ...over,
  });
}

function downloadFetch(dmgChunks = ['AAAA', 'BBBB', 'CCCC']): {
  fetchFn: UpdateFetchLike;
  calls: FetchCall[];
} {
  return makeFetch((url) => {
    if (url.includes('api.github.com')) return jsonResponse(releaseJson());
    if (url.endsWith('.dmg') || url.endsWith('.exe')) {
      return streamResponse(dmgChunks, { contentLength: 12 });
    }
    return jsonResponse({}, 404);
  });
}

// ---------------------------------------------------------------------------

describe('resolveUpdateMode / isDeveloperIdSignedOutput', () => {
  it('detects packaged win and signed mac as updater, unsigned mac as download, unpackaged as dev', () => {
    expect(resolveUpdateMode({ isPackaged: true, platform: 'win32', isMacSigned: () => false })).toBe(
      'updater',
    );
    expect(resolveUpdateMode({ isPackaged: true, platform: 'darwin', isMacSigned: () => true })).toBe(
      'updater',
    );
    expect(
      resolveUpdateMode({ isPackaged: true, platform: 'darwin', isMacSigned: () => false }),
    ).toBe('download');
    expect(resolveUpdateMode({ isPackaged: false, platform: 'win32', isMacSigned: () => true })).toBe(
      'dev',
    );
    expect(resolveUpdateMode({ isPackaged: false, platform: 'darwin', isMacSigned: () => true })).toBe(
      'dev',
    );
    expect(resolveUpdateMode({ isPackaged: true, platform: 'linux', isMacSigned: () => true })).toBe(
      'download',
    );
  });

  it('falls back to download when isMacSigned throws', () => {
    expect(
      resolveUpdateMode({
        isPackaged: true,
        platform: 'darwin',
        isMacSigned: () => {
          throw new Error('codesign missing');
        },
      }),
    ).toBe('download');
  });

  it('only treats Developer ID Application authority as signed', () => {
    expect(isDeveloperIdSignedOutput('Authority=Developer ID Application: Foo (TEAM)')).toBe(true);
    expect(isDeveloperIdSignedOutput('Signature=adhoc\nAuthority=Ad Hoc')).toBe(false);
    expect(isDeveloperIdSignedOutput('')).toBe(false);
  });

  it('sets manager mode and disables electron-updater auto download/install in updater mode', () => {
    const h = updaterHarness({ autoCheck: false });
    expect(h.manager.getSnapshot().mode).toBe('updater');
    expect(h.manager.getSnapshot().state.mode).toBe('updater');
    expect(h.updater?.autoDownload).toBe(false);
    expect(h.updater?.autoInstallOnAppQuit).toBe(false);
  });
});

describe('GitHub API check (dev / download mode)', () => {
  it('reports available with parsed release info and records checkedAt', async () => {
    const { fetchFn, calls } = downloadFetch();
    const h = downloadHarness({ fetchFn, autoCheck: false });
    const snap = await h.manager.check({ manual: true });
    expect(snap.state.phase).toBe('available');
    expect(snap.state.info?.version).toBe('0.2.0');
    expect(snap.state.info?.notes).toContain('新功能');
    expect(snap.state.checkedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/repos/CR903/SqlDiff/releases/latest');
    expect(calls[0].headers['User-Agent']).toBe('SqlDiff/0.1.1');
    expect(calls[0].headers.Accept).toBe('application/vnd.github+json');
    expect(calls[0].headers.Authorization).toBeUndefined();
    const persisted = JSON.parse(
      fs.readFileSync(path.join(h.userDataDir, UPDATE_PREFS_FILE), 'utf8'),
    ) as Record<string, unknown>;
    expect(persisted.lastCheckedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(h.snapshots.some((s) => s.state.phase === 'checking')).toBe(true);
    expect(h.snapshots.some((s) => s.state.phase === 'available')).toBe(true);
  });

  it('reports not-available for same or older versions', async () => {
    const same = makeHarness({
      platform: 'darwin',
      isMacSigned: false,
      isPackaged: true,
      autoUpdater: null,
      autoCheck: false,
      fetchFn: makeFetch(() => jsonResponse(releaseJson({ tag_name: 'v0.1.1' }))).fetchFn,
    });
    expect((await same.manager.check({ manual: true })).state.phase).toBe('not-available');

    const older = makeHarness({
      platform: 'darwin',
      isMacSigned: false,
      isPackaged: true,
      autoUpdater: null,
      autoCheck: false,
      fetchFn: makeFetch(() => jsonResponse(releaseJson({ tag_name: 'v0.1.0' }))).fetchFn,
    });
    expect((await older.manager.check({ manual: true })).state.phase).toBe('not-available');
  });

  it('maps HTTP and network/parse failures to readable Chinese errors', async () => {
    const cases: Array<{
      name: string;
      fetchFn: UpdateFetchLike;
      expected: string;
    }> = [
      {
        name: '403 rate limit',
        fetchFn: makeFetch(() => jsonResponse({}, 403)).fetchFn,
        expected: '限流',
      },
      {
        name: '429 rate limit',
        fetchFn: makeFetch(() => jsonResponse({}, 429)).fetchFn,
        expected: '限流',
      },
      {
        name: '404 no release',
        fetchFn: makeFetch(() => jsonResponse({}, 404)).fetchFn,
        expected: '尚未找到已发布的版本',
      },
      {
        name: '500 server error',
        fetchFn: makeFetch(() => jsonResponse({}, 500)).fetchFn,
        expected: '暂时不可用',
      },
      {
        name: 'network reject',
        fetchFn: async () => {
          throw new Error('fetch failed');
        },
        expected: '无法连接 GitHub',
      },
      {
        name: 'invalid release json',
        fetchFn: makeFetch(() => jsonResponse({ tag_name: 'bad' })).fetchFn,
        expected: 'Release 信息解析失败',
      },
      {
        name: 'json parse throws',
        fetchFn: makeFetch(() => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => {
            throw new Error('bad json');
          },
        })).fetchFn,
        expected: 'Release 信息解析失败',
      },
    ];
    for (const c of cases) {
      const h = downloadHarness({ fetchFn: c.fetchFn, autoCheck: false });
      const snap = await h.manager.check({ manual: true });
      expect(snap.state.phase, c.name).toBe('error');
      expect(snap.state.error ?? '', c.name).toContain(c.expected);
    }
  });

  it('ignores the ignored version on automatic checks but still notifies on manual checks', async () => {
    const { fetchFn } = downloadFetch();
    const h = downloadHarness({ fetchFn, autoCheck: false });
    const prefs = h.manager.setPrefs({ ignoredVersion: 'v0.2.0' });
    expect(prefs.ignoredVersion).toBe('0.2.0');

    const auto = await h.manager.check({ manual: false });
    expect(auto.state.phase).toBe('not-available');
    expect(auto.state.info?.version).toBe('0.2.0');

    const manual = await h.manager.check({ manual: true });
    expect(manual.state.phase).toBe('available');
  });

  it('clears ignored state back to available when the ignored version is un-ignored', async () => {
    const h = downloadHarness({ fetchFn: downloadFetch().fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    expect(h.manager.getSnapshot().state.phase).toBe('available');
    h.manager.setPrefs({ ignoredVersion: '0.2.0' });
    expect(h.manager.getSnapshot().state.phase).toBe('not-available');
    h.manager.setPrefs({ ignoredVersion: null });
    expect(h.manager.getSnapshot().state.phase).toBe('available');
  });

  it('returns the current snapshot without a second request while checking', async () => {
    const holder: { resolve?: (res: UpdateHttpResponse) => void } = {};
    const fetchFn: UpdateFetchLike = () =>
      new Promise<UpdateHttpResponse>((resolve) => {
        holder.resolve = resolve;
      });
    const h = downloadHarness({ fetchFn, autoCheck: false });
    const first = h.manager.check({ manual: true });
    const second = await h.manager.check({ manual: true });
    expect(second.state.phase).toBe('checking');
    holder.resolve?.(jsonResponse(releaseJson()));
    expect((await first).state.phase).toBe('available');
  });
});

describe('update prefs', () => {
  it('persists and validates autoCheck + ignoredVersion', () => {
    const h = downloadHarness({ autoCheck: false });
    const prefs = h.manager.setPrefs({ autoCheck: true, ignoredVersion: 'v0.2.0' });
    expect(prefs).toEqual({ autoCheck: true, ignoredVersion: '0.2.0', downloadMirror: 'auto' });
    const file = JSON.parse(
      fs.readFileSync(path.join(h.userDataDir, UPDATE_PREFS_FILE), 'utf8'),
    ) as Record<string, unknown>;
    expect(file).toMatchObject({ version: 1, autoCheck: true, ignoredVersion: '0.2.0' });

    expect(() => h.manager.setPrefs({ autoCheck: 'yes' as unknown as boolean })).toThrow(/autoCheck/);
    expect(() => h.manager.setPrefs({ ignoredVersion: 'not-semver' })).toThrow(/ignoredVersion/);
    expect(() =>
      h.manager.setPrefs({ ignoredVersion: 12 as unknown as string }),
    ).toThrow(/ignoredVersion/);
    expect(prefs).toEqual({ autoCheck: true, ignoredVersion: '0.2.0', downloadMirror: 'auto' });
  });

  it('reloads stored prefs and returns lastCheckedAt into the initial state', () => {
    const userDataDir = makeTmpDir('sqldiff-update-prefs-');
    fs.writeFileSync(
      path.join(userDataDir, UPDATE_PREFS_FILE),
      JSON.stringify({
        version: 1,
        autoCheck: false,
        ignoredVersion: 'v0.3.0',
        lastCheckedAt: '2026-12-01T00:00:00.000Z',
      }),
    );
    const h = makeHarness({ userDataDir, isPackaged: false, checkTimeoutMs: undefined });
    const snap = h.manager.getSnapshot();
    expect(snap.prefs).toEqual({ autoCheck: false, ignoredVersion: '0.3.0', downloadMirror: 'auto' });
    expect(snap.state.checkedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(h.timers.active()).toHaveLength(0);
  });

  it('tolerates corrupted prefs files and invalid ignoredVersion', () => {
    const corruptDir = makeTmpDir('sqldiff-update-corrupt-');
    fs.writeFileSync(path.join(corruptDir, UPDATE_PREFS_FILE), '{not-json');
    const corrupt = makeHarness({ userDataDir: corruptDir, isPackaged: false });
    // autoCheck 默认开启，因此会注册两个定时器
    expect(corrupt.manager.getSnapshot().prefs).toEqual({ autoCheck: true, ignoredVersion: null, downloadMirror: 'auto' });
    expect(corrupt.timers.active()).toHaveLength(2);

    const badVersionDir = makeTmpDir('sqldiff-update-badver-');
    fs.writeFileSync(
      path.join(badVersionDir, UPDATE_PREFS_FILE),
      JSON.stringify({ version: 1, autoCheck: false, ignoredVersion: 'bad-version', lastCheckedAt: 5 }),
    );
    const badVersion = makeHarness({ userDataDir: badVersionDir, isPackaged: false });
    expect(badVersion.manager.getSnapshot().prefs).toEqual({
      autoCheck: false,
      ignoredVersion: null,
      downloadMirror: 'auto',
    });
    expect(badVersion.manager.getSnapshot().state.checkedAt).toBeUndefined();
  });

  it('persists and validates downloadMirror preference (auto / direct / custom prefix)', () => {
    const h = downloadHarness({ autoCheck: false });
    expect(h.manager.getSnapshot().prefs.downloadMirror).toBe('auto');

    expect(h.manager.setPrefs({ downloadMirror: 'direct' }).downloadMirror).toBe('direct');
    expect(h.manager.setPrefs({ downloadMirror: 'https://Mirror.Example/gh' }).downloadMirror).toBe(
      'https://mirror.example/gh/',
    );
    const file = JSON.parse(
      fs.readFileSync(path.join(h.userDataDir, UPDATE_PREFS_FILE), 'utf8'),
    ) as Record<string, unknown>;
    expect(file.downloadMirror).toBe('https://mirror.example/gh/');

    expect(h.manager.setPrefs({ downloadMirror: 'auto' }).downloadMirror).toBe('auto');
    expect(() => h.manager.setPrefs({ downloadMirror: 'http://insecure.example/' })).toThrow(
      /downloadMirror/,
    );
    expect(() => h.manager.setPrefs({ downloadMirror: 'not a url' })).toThrow(/downloadMirror/);
    expect(() => h.manager.setPrefs({ downloadMirror: 'https://user:pass@mirror.example/' })).toThrow(
      /downloadMirror/,
    );

    // 旧配置文件无 downloadMirror → 默认 auto；非法存储值也回退 auto
    const legacyDir = makeTmpDir('sqldiff-update-legacy-');
    fs.writeFileSync(
      path.join(legacyDir, UPDATE_PREFS_FILE),
      JSON.stringify({ version: 1, autoCheck: false, ignoredVersion: null, lastCheckedAt: null }),
    );
    expect(makeHarness({ userDataDir: legacyDir, isPackaged: false }).manager.getSnapshot().prefs.downloadMirror).toBe(
      'auto',
    );
    const badMirrorDir = makeTmpDir('sqldiff-update-badmirror-');
    fs.writeFileSync(
      path.join(badMirrorDir, UPDATE_PREFS_FILE),
      JSON.stringify({ version: 1, autoCheck: false, ignoredVersion: null, downloadMirror: 'ftp://bad' }),
    );
    expect(makeHarness({ userDataDir: badMirrorDir, isPackaged: false }).manager.getSnapshot().prefs.downloadMirror).toBe(
      'auto',
    );
  });

  it('emits state changes on pref updates', () => {
    const h = downloadHarness({ autoCheck: false });
    const before = h.snapshots.length;
    h.manager.setPrefs({ autoCheck: false });
    expect(h.snapshots.length).toBe(before);
    h.manager.setPrefs({ autoCheck: true });
    expect(h.snapshots.length).toBe(before + 1);
    expect(h.manager.getSnapshot().prefs.autoCheck).toBe(true);
    // 相同值不重复推送
    h.manager.setPrefs({ autoCheck: true });
    expect(h.snapshots.length).toBe(before + 1);
  });
});

describe('auto check timers', () => {
  it('registers startup (3s) + 1h interval timers when autoCheck is enabled', () => {
    const h = downloadHarness();
    const timeouts = h.timers.activeByKind('timeout');
    const intervals = h.timers.activeByKind('interval');
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0].ms).toBe(UPDATE_STARTUP_DELAY_MS);
    expect(intervals).toHaveLength(1);
    expect(intervals[0].ms).toBe(UPDATE_CHECK_INTERVAL_MS);
  });

  it('registers no timers when autoCheck is false', () => {
    const h = downloadHarness({ autoCheck: false });
    expect(h.timers.active()).toHaveLength(0);
  });

  it('runs automatic check from startup timer and interval without manual flag', async () => {
    const { fetchFn, calls } = downloadFetch();
    const h = downloadHarness({ fetchFn });
    const startup = h.timers.activeByKind('timeout')[0];
    startup.cb();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(h.manager.getSnapshot().state.phase).toBe('available');

    const interval = h.timers.activeByKind('interval')[0];
    interval.cb();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toHaveLength(2);
  });

  it('stops and restarts timers when autoCheck toggles and clears them on dispose', () => {
    const h = downloadHarness();
    expect(h.timers.active()).toHaveLength(2);
    h.manager.setPrefs({ autoCheck: false });
    expect(h.timers.active()).toHaveLength(0);
    h.manager.setPrefs({ autoCheck: true });
    expect(h.timers.active()).toHaveLength(2);
    h.manager.dispose();
    expect(h.timers.active()).toHaveLength(0);
  });
});

describe('updater mode (electron-updater)', () => {
  it('maps update-available / update-not-available events into state', async () => {
    const h = updaterHarness({ autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', {
          version: '0.2.0',
          releaseNotes: '## 更新\n- 自动更新',
          releaseDate: '2026-12-30T10:00:00Z',
        });
        return Promise.resolve();
      };
    }
    const avail = await h.manager.check({ manual: true });
    expect(avail.state.phase).toBe('available');
    expect(avail.state.info?.version).toBe('0.2.0');
    expect(avail.state.info?.notes).toContain('自动更新');
    expect(avail.state.info?.htmlUrl).toBe(RELEASE_PAGE_URL);
    expect(avail.state.checkedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(h.updater?.checkCalls).toBe(1);

    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-not-available');
        return Promise.resolve();
      };
    }
    const none = await h.manager.check({ manual: true });
    expect(none.state.phase).toBe('not-available');
    expect(none.state.info).toBeUndefined();
  });

  it('downgrades to GitHub API when electron-updater emits an error (without looping)', async () => {
    const { fetchFn, calls } = downloadFetch();
    const h = updaterHarness({ fetchFn, autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('error', new Error('feed not configured'));
        return Promise.resolve();
      };
    }
    const snap = await h.manager.check({ manual: true });
    expect(calls).toHaveLength(1);
    expect(snap.mode).toBe('download');
    expect(snap.state.mode).toBe('download');
    expect(snap.state.phase).toBe('available');
    expect(snap.state.info?.version).toBe('0.2.0');
    expect(snap.state.fallbackReason ?? '').toContain('feed not configured');

    // 后续检查直接走 GitHub API，不再调用 updater
    const next = await h.manager.check({ manual: true });
    expect(next.state.phase).toBe('available');
    expect(h.updater?.checkCalls).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it('downgrades when checkForUpdates rejects', async () => {
    const { fetchFn } = downloadFetch();
    const h = updaterHarness({ fetchFn, autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = () => Promise.reject(new Error('boom'));
    }
    const snap = await h.manager.check({ manual: true });
    expect(snap.state.phase).toBe('available');
    expect(snap.state.fallbackReason ?? '').toContain('boom');
  });

  it('downgrades after the check timeout', async () => {
    const { fetchFn, calls } = downloadFetch();
    const h = updaterHarness({ fetchFn, autoCheck: false, checkTimeoutMs: 5_000 });
    if (h.updater) {
      h.updater.onCheck = () => new Promise(() => undefined);
    }
    const pending = h.manager.check({ manual: true });
    const checkTimer = h.timers.activeByKind('timeout').find((t) => t.ms === 5_000);
    expect(checkTimer).toBeDefined();
    checkTimer?.cb();
    const snap = await pending;
    expect(calls).toHaveLength(1);
    expect(snap.state.phase).toBe('available');
    expect(snap.state.fallbackReason ?? '').toContain('超时');
    expect(snap.mode).toBe('download');
  });

  it('respects ignored version in automatic updater checks', async () => {
    const h = updaterHarness({ autoCheck: false });
    h.manager.setPrefs({ ignoredVersion: '0.2.0' });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', { version: '0.2.0', releaseNotes: 'notes' });
        return Promise.resolve();
      };
    }
    const auto = await h.manager.check({ manual: false });
    expect(auto.state.phase).toBe('not-available');
    expect(auto.state.info?.version).toBe('0.2.0');
    const manual = await h.manager.check({ manual: true });
    expect(manual.state.phase).toBe('available');
  });

  it('downloads with progress and installs via quitAndInstall', async () => {
    const h = updaterHarness({ autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', { version: '0.2.0', releaseNotes: '' });
        return Promise.resolve();
      };
      h.updater.onDownload = (u) => {
        u.emit('download-progress', { percent: 42.6, transferred: 400, total: 1000 });
        return Promise.resolve();
      };
    }
    await h.manager.check({ manual: true });
    const downloading = await h.manager.download();
    expect(h.updater?.downloadCalls).toBe(1);
    expect(downloading.state.phase).toBe('downloading');
    expect(downloading.state.progress).toEqual({ percent: 43, transferred: 400, total: 1000 });

    h.updater?.emit('download-progress', { percent: 100, transferred: 1000, total: 1000 });
    expect(h.manager.getSnapshot().state.progress?.percent).toBe(100);
    h.updater?.emit('update-downloaded', { version: '0.2.0' });
    expect(h.manager.getSnapshot().state.phase).toBe('downloaded');
    expect(await h.manager.install()).toBe(true);
    expect(h.updater?.quitCalls).toBe(1);
  });

  it('sets error state when updater download fails and refuses install', async () => {
    const h = updaterHarness({ autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', { version: '0.2.0', releaseNotes: '' });
        return Promise.resolve();
      };
      h.updater.onDownload = () => Promise.reject(new Error('disk full'));
    }
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('disk full');
    expect(await h.manager.install()).toBe(false);
    expect(h.updater?.quitCalls).toBe(0);
  });

  it('retries an updater download after an error state', async () => {
    const h = updaterHarness({ autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', { version: '0.2.0', releaseNotes: '' });
        return Promise.resolve();
      };
      h.updater.onDownload = () => Promise.reject(new Error('disk full'));
    }
    await h.manager.check({ manual: true });
    expect((await h.manager.download()).state.phase).toBe('error');
    if (h.updater) {
      h.updater.onDownload = (u) => {
        u.emit('update-downloaded', {});
        return Promise.resolve();
      };
    }
    const retried = await h.manager.download();
    expect(h.updater?.downloadCalls).toBe(2);
    expect(retried.state.phase).toBe('downloaded');
  });

  it('marks error when updater emits error during download', async () => {
    const h = updaterHarness({ autoCheck: false });
    if (h.updater) {
      h.updater.onCheck = (u) => {
        u.emit('update-available', { version: '0.2.0', releaseNotes: '' });
        return Promise.resolve();
      };
      h.updater.onDownload = () => new Promise(() => undefined);
    }
    await h.manager.check({ manual: true });
    void h.manager.download();
    h.updater?.emit('error', new Error('network lost'));
    expect(h.manager.getSnapshot().state.phase).toBe('error');
    expect(h.manager.getSnapshot().state.error ?? '').toContain('network lost');
  });
});

describe('download mode (unsigned macOS fallback)', () => {
  it('downloads the arch-matched dmg with progress, renames .part and opens via install()', async () => {
    const h = downloadHarness({ fetchFn: downloadFetch(['AAAA', 'BBBB', 'CCCC']).fetchFn, autoCheck: false });
    const checkpointed = await h.manager.check({ manual: true });
    expect(checkpointed.state.phase).toBe('available');
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    const finalPath = path.join(h.downloadsDir, 'SqlDiff-0.2.0-arm64.dmg');
    expect(snap.state.downloadedPath).toBe(finalPath);
    expect(fs.readFileSync(finalPath, 'utf8')).toBe('AAAABBBBCCCC');
    expect(fs.existsSync(`${finalPath}.part`)).toBe(false);
    expect(snap.state.progress?.percent).toBe(100);

    const progressSnaps = h.snapshots.filter((s) => s.state.phase === 'downloading');
    expect(progressSnaps.length).toBeGreaterThanOrEqual(2);

    expect(await h.manager.install()).toBe(true);
    expect(h.shell.openedPaths).toEqual([finalPath]);
  });

  it('selects the x64 dmg for an x64 host', async () => {
    const h = downloadHarness({
      arch: 'x64',
      fetchFn: downloadFetch(['ZZZZ']).fetchFn,
      autoCheck: false,
    });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(snap.state.downloadedPath).toBe(path.join(h.downloadsDir, 'SqlDiff-0.2.0-x64.dmg'));
  });

  it('streams progress using content-length and falls back to total when missing', async () => {
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      return streamResponse(['1234', '5678'], { contentLength: null });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    // content-length 缺失时回退 Release 资产 size（12）
    expect(snap.state.progress).toEqual({ percent: 100, transferred: 8, total: 12 });
  });

  it('cleans up the .part file and reports error on HTTP failure', async () => {
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      return streamResponse([], { status: 500 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('HTTP 500');
    const files = fs.readdirSync(h.downloadsDir);
    expect(files).toHaveLength(0);
  });

  it('cleans up the .part file when the download stream breaks mid-way', async () => {
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      return streamResponse(['AAAA', 'BBBB'], { contentLength: 12, failAfterChunks: 1 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('下载');
    expect(fs.readdirSync(h.downloadsDir)).toHaveLength(0);
  });

  it('reports a readable error when the download request cannot connect', async () => {
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      throw new Error('socket hang up');
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('无法连接下载服务器');
    expect(fs.readdirSync(h.downloadsDir)).toHaveLength(0);
  });

  it('rejects a non-whitelisted download URL before fetching it', async () => {
    const badRelease = releaseJson({
      assets: [
        {
          name: 'SqlDiff-0.2.0-arm64.dmg',
          browser_download_url: 'https://evil.example/SqlDiff-0.2.0-arm64.dmg',
          size: 12,
        },
      ],
    });
    const { fetchFn, calls } = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(badRelease);
      return streamResponse(['AAAA']);
    });
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('白名单');
    // 仅 API 请求，未请求恶意下载地址
    expect(calls).toHaveLength(1);
    expect(fs.readdirSync(h.downloadsDir)).toHaveLength(0);
  });

  it('reports a readable error when no asset matches the platform', async () => {
    const noAssets = releaseJson({
      assets: [{ name: 'SqlDiff-0.2.0.zip', browser_download_url: 'https://github.com/x/a.zip' }],
    });
    const h = downloadHarness({
      fetchFn: makeFetch(() => jsonResponse(noAssets)).fetchFn,
      autoCheck: false,
    });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('未找到适配当前平台/架构的安装包');
  });

  it('refuses download in dev mode and refuses install before downloaded', async () => {
    const h = makeHarness({
      platform: 'darwin',
      isPackaged: false,
      isMacSigned: false,
      autoUpdater: null,
      fetchFn: downloadFetch().fetchFn,
      autoCheck: false,
    });
    expect(h.manager.getSnapshot().mode).toBe('dev');
    await h.manager.check({ manual: true });
    expect(h.manager.getSnapshot().state.phase).toBe('available');
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('开发环境');
    expect(await h.manager.install()).toBe(false);
  });

  it('reports install failure when shell.openPath returns an error', async () => {
    const shell = makeFakeShell();
    shell.openPathResult = 'cannot open dmg';
    const h = downloadHarness({
      fetchFn: downloadFetch(['AAAA']).fetchFn,
      shell,
      autoCheck: false,
    });
    await h.manager.check({ manual: true });
    await h.manager.download();
    expect(await h.manager.install()).toBe(false);
    expect(h.manager.getSnapshot().state.phase).toBe('error');
    expect(h.manager.getSnapshot().state.error ?? '').toContain('cannot open dmg');
  });

  it('retries a failed download after an error state (download mode)', async () => {
    let assetAttempts = 0;
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      assetAttempts += 1;
      if (assetAttempts === 1) return streamResponse([], { status: 500 });
      return streamResponse(['AAAA'], { contentLength: 4 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const failed = await h.manager.download();
    expect(failed.state.phase).toBe('error');
    const retried = await h.manager.download();
    expect(retried.state.phase).toBe('downloaded');
    expect(retried.state.downloadedPath).toBe(path.join(h.downloadsDir, 'SqlDiff-0.2.0-arm64.dmg'));
    expect(fs.readFileSync(retried.state.downloadedPath as string, 'utf8')).toBe('AAAA');
  });

  it('ignores a new check while a download is in progress', async () => {
    let releaseAsset: (res: UpdateHttpResponse) => void = () => undefined;
    const { fetchFn, calls } = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      return new Promise<UpdateHttpResponse>((resolve) => {
        releaseAsset = resolve;
      });
    });
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const downloading = h.manager.download();
    for (let i = 0; i < 50 && calls.length < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(calls).toHaveLength(2);
    const during = await h.manager.check({ manual: true });
    expect(during.state.phase).toBe('downloading');
    expect(calls).toHaveLength(2);
    releaseAsset(streamResponse(['AAAA'], { contentLength: 4 }));
    const done = await downloading;
    expect(done.state.phase).toBe('downloaded');
  });

  it('opens the release page via shell.openExternal', async () => {
    const h = downloadHarness({ autoCheck: false });
    expect(await h.manager.openRelease()).toBe(true);
    expect(h.shell.openedUrls).toEqual([RELEASE_PAGE_URL]);
    h.shell.openExternalError = new Error('denied');
    expect(await h.manager.openRelease()).toBe(false);
  });
});


describe('GitHub API check timeout', () => {
  it('aborts the check request after checkTimeoutMs and reports a readable timeout error', async () => {
    const fetchFn: UpdateFetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const h = downloadHarness({ fetchFn, autoCheck: false, checkTimeoutMs: 5000 });
    const pending = h.manager.check({ manual: true });
    const timer = h.timers.activeByKind('timeout').find((t) => t.ms === 5000);
    expect(timer).toBeTruthy();
    timer?.cb();
    const snap = await pending;
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('超时');
  });
});

describe('download acceleration with sha256 verification', () => {
  const CONTENT = 'AAAABBBBCCCC';
  const DIGEST = `sha256:${createHash('sha256').update(CONTENT).digest('hex')}`;
  const DIRECT_URL =
    'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg';
  const AUTO_MIRROR_URLS = UPDATE_MIRROR_PREFIXES.map((prefix) => `${prefix}${DIRECT_URL}`);
  const MIRROR_URL = AUTO_MIRROR_URLS[0];

  function releaseWithDigest(digest = DIGEST): Record<string, unknown> {
    return releaseJson({
      assets: [
        {
          name: 'SqlDiff-0.2.0-arm64.dmg',
          browser_download_url: DIRECT_URL,
          size: CONTENT.length,
          digest,
        },
      ],
    });
  }

  it('prefers the mirror first when a digest exists and verifies the downloaded bytes', async () => {
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      assetCalls.push(url);
      if (url === MIRROR_URL) return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
      return streamResponse([], { status: 500 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([MIRROR_URL]);
    expect(fs.readFileSync(snap.state.downloadedPath as string, 'utf8')).toBe(CONTENT);
  });

  it('falls back to the direct GitHub URL when the mirror returns an HTTP error', async () => {
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      assetCalls.push(url);
      if (url === MIRROR_URL) return streamResponse([], { status: 500 });
      if (url === DIRECT_URL) return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
      return streamResponse([], { status: 500 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([...AUTO_MIRROR_URLS, DIRECT_URL]);
    expect(fs.readFileSync(snap.state.downloadedPath as string, 'utf8')).toBe(CONTENT);
  });

  it('rejects mirror content whose sha256 mismatches and falls back to the verified direct download', async () => {
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      assetCalls.push(url);
      if (url === MIRROR_URL) return streamResponse(['XXXX', 'YYYY', 'ZZZZ'], { contentLength: 12 });
      if (url === DIRECT_URL) return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
      return streamResponse([], { status: 500 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([...AUTO_MIRROR_URLS, DIRECT_URL]);
    expect(fs.readFileSync(snap.state.downloadedPath as string, 'utf8')).toBe(CONTENT);
    expect(fs.existsSync(`${snap.state.downloadedPath}.part`)).toBe(false);
  });

  it('fails with a checksum error when every candidate fails verification and leaves no partial file', async () => {
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      return streamResponse(['XXXX', 'YYYY', 'ZZZZ'], { contentLength: 12 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('error');
    expect(snap.state.error ?? '').toContain('校验失败');
    expect(fs.readdirSync(h.downloadsDir)).toHaveLength(0);
  });

  it('honors downloadMirror=direct and skips mirrors even with a digest', async () => {
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      assetCalls.push(url);
      return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    h.manager.setPrefs({ downloadMirror: 'direct' });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([DIRECT_URL]);
  });

  it('uses a configured preset/custom mirror first, then falls back to direct', async () => {
    const customPrefix = 'https://mirror.example/gh/';
    const customUrl = `${customPrefix}${DIRECT_URL}`;
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseWithDigest());
      assetCalls.push(url);
      if (url === customUrl) return streamResponse([], { status: 500 });
      if (url === DIRECT_URL) return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
      return streamResponse([], { status: 500 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    h.manager.setPrefs({ downloadMirror: customPrefix });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([customUrl, DIRECT_URL]);
  });

  it('uses only the direct URL when the Release asset has no digest', async () => {
    const assetCalls: string[] = [];
    const fetchFn = makeFetch((url) => {
      if (url.includes('api.github.com')) return jsonResponse(releaseJson());
      assetCalls.push(url);
      return streamResponse(['AAAA', 'BBBB', 'CCCC'], { contentLength: 12 });
    }).fetchFn;
    const h = downloadHarness({ fetchFn, autoCheck: false });
    await h.manager.check({ manual: true });
    const snap = await h.manager.download();
    expect(snap.state.phase).toBe('downloaded');
    expect(assetCalls).toEqual([DIRECT_URL]);
  });
});
