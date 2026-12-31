// 渲染层更新管理 store 行为：手动/自动检查反馈、更新弹窗开关、忽略版本偏好、
// 下载完成自动打开安装包、错误 toast、预览模式容错、偏好不落 localStorage。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SqlDiffApi,
  UpdatePrefs,
  UpdatePrefsPatch,
  UpdateSnapshot,
} from '../../src-main/preload';
import { useDesktopStore } from '../../src-renderer/store';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

const INFO = {
  version: '0.2.0',
  tagName: 'v0.2.0',
  notes: '## 更新',
  htmlUrl: 'https://github.com/CR903/SqlDiff/releases/tag/v0.2.0',
  assets: [],
};

function snapshot(over: Partial<UpdateSnapshot> = {}): UpdateSnapshot {
  return {
    state: {
      phase: 'idle',
      mode: 'download',
      currentVersion: '0.1.1',
    },
    prefs: { autoCheck: true, ignoredVersion: null, downloadMirror: 'auto' },
    platform: 'darwin',
    mode: 'download',
    ...over,
  };
}

interface UpdateStubState {
  snapshot: UpdateSnapshot;
  checkCalls: Array<{ manual?: boolean }>;
  prefsPatches: UpdatePrefsPatch[];
  downloadCalls: number;
  installCalls: number;
  openReleaseCalls: number;
  checkResult?: UpdateSnapshot;
  downloadResult?: UpdateSnapshot;
  installResult?: boolean;
  openReleaseResult?: boolean;
  throwOnCheck?: boolean;
  deferredCheck?: Promise<UpdateSnapshot>;
}

let storage: ReturnType<typeof memoryStorage>;

function makeUpdateApi(stub: UpdateStubState): SqlDiffApi {
  const update = {
    getState: async () => stub.snapshot,
    check: async (input?: { manual?: boolean }) => {
      stub.checkCalls.push(input ?? {});
      if (stub.throwOnCheck) throw new Error('ipc exploded');
      if (stub.deferredCheck) {
        const snap = await stub.deferredCheck;
        stub.snapshot = snap;
        return snap;
      }
      const snap = stub.checkResult ?? snapshot();
      stub.snapshot = snap;
      return snap;
    },
    download: async () => {
      stub.downloadCalls += 1;
      const snap = stub.downloadResult ?? snapshot();
      stub.snapshot = snap;
      return snap;
    },
    install: async () => {
      stub.installCalls += 1;
      return stub.installResult ?? true;
    },
    setPrefs: async (patch: UpdatePrefsPatch): Promise<UpdatePrefs> => {
      stub.prefsPatches.push(patch);
      const next: UpdatePrefs = {
        autoCheck: patch.autoCheck ?? stub.snapshot.prefs.autoCheck,
        ignoredVersion:
          patch.ignoredVersion !== undefined
            ? patch.ignoredVersion
            : stub.snapshot.prefs.ignoredVersion,
        downloadMirror:
          patch.downloadMirror !== undefined
            ? patch.downloadMirror
            : stub.snapshot.prefs.downloadMirror,
      };
      const state =
        patch.ignoredVersion && stub.snapshot.state.info?.version === patch.ignoredVersion
          ? { ...stub.snapshot.state, phase: 'not-available' as const }
          : stub.snapshot.state;
      stub.snapshot = { ...stub.snapshot, prefs: next, state };
      return next;
    },
    openRelease: async () => {
      stub.openReleaseCalls += 1;
      return stub.openReleaseResult ?? true;
    },
    onState: () => () => undefined,
  };
  return { update } as unknown as SqlDiffApi;
}

function makeStub(over: Partial<UpdateStubState> = {}): UpdateStubState {
  return {
    snapshot: snapshot(),
    checkCalls: [],
    prefsPatches: [],
    downloadCalls: 0,
    installCalls: 0,
    openReleaseCalls: 0,
    ...over,
  };
}

function resetStore(): void {
  useDesktopStore.setState({
    updateSnapshot: null,
    updateDialogOpen: false,
    toast: null,
  });
}

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { sqldiff: undefined });
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('refreshUpdateState', () => {
  it('loads the snapshot from IPC and tolerates missing IPC (preview mode)', async () => {
    await useDesktopStore.getState().refreshUpdateState();
    expect(useDesktopStore.getState().updateSnapshot).toBeNull();

    const stub = makeStub({ snapshot: snapshot({ state: { phase: 'idle', mode: 'dev', currentVersion: '0.1.1' }, mode: 'dev' }) });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().refreshUpdateState();
    expect(useDesktopStore.getState().updateSnapshot?.mode).toBe('dev');
  });

  it('tolerates IPC failures without throwing', async () => {
    vi.stubGlobal('window', {
      sqldiff: {
        update: {
          getState: async () => {
            throw new Error('boom');
          },
        },
      },
    });
    await expect(useDesktopStore.getState().refreshUpdateState()).resolves.toBeUndefined();
    expect(useDesktopStore.getState().updateSnapshot).toBeNull();
  });
});

describe('checkUpdate', () => {
  it('manual check with available opens the update dialog', async () => {
    const available = snapshot({
      state: { phase: 'available', mode: 'download', currentVersion: '0.1.1', info: INFO },
    });
    const stub = makeStub({ checkResult: available });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    const result = await useDesktopStore.getState().checkUpdate({ manual: true });
    expect(result?.state.phase).toBe('available');
    expect(stub.checkCalls).toEqual([{ manual: true }]);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('available');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
  });

  it('manual check opens the dialog immediately with a checking state before IPC resolves', async () => {
    let resolveCheck!: (s: UpdateSnapshot) => void;
    const deferred = new Promise<UpdateSnapshot>((resolve) => {
      resolveCheck = resolve;
    });
    const initial = snapshot({
      state: { phase: 'idle', mode: 'download', currentVersion: '0.1.1' },
    });
    const stub = makeStub({ snapshot: initial, deferredCheck: deferred });
    useDesktopStore.setState({ updateSnapshot: initial });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });

    const pending = useDesktopStore.getState().checkUpdate({ manual: true });
    // 同步阶段就应打开弹窗并切到 checking（不等网络）
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('checking');
    expect(stub.checkCalls).toEqual([{ manual: true }]);

    const available = snapshot({
      state: { phase: 'available', mode: 'download', currentVersion: '0.1.1', info: INFO },
    });
    resolveCheck(available);
    const result = await pending;
    expect(result?.state.phase).toBe('available');
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('available');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
  });

  it('manual check not-available keeps the dialog open and shows the latest toast', async () => {
    const stub = makeStub({
      checkResult: snapshot({ state: { phase: 'not-available', mode: 'dev', currentVersion: '0.1.1' } }),
    });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().checkUpdate({ manual: true });
    expect(useDesktopStore.getState().toast).toBe('已是最新版本');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('not-available');
  });

  it('manual check error keeps the dialog open and shows a readable toast', async () => {
    const stub = makeStub({
      checkResult: snapshot({
        state: {
          phase: 'error',
          mode: 'download',
          currentVersion: '0.1.1',
          error: '无法连接 GitHub，请检查网络后重试',
        },
      }),
    });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().checkUpdate({ manual: true });
    expect(useDesktopStore.getState().toast).toBe(
      '检查更新失败：无法连接 GitHub，请检查网络后重试',
    );
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('error');
  });

  it('manual check IPC rejection surfaces sanitized error toast and error state in dialog', async () => {
    const stub = makeStub({ throwOnCheck: true });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    const result = await useDesktopStore.getState().checkUpdate({ manual: true });
    expect(result).toBeNull();
    expect(useDesktopStore.getState().toast).toContain('检查更新失败');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('error');
    expect(useDesktopStore.getState().updateSnapshot?.state.error).toContain('ipc exploded');
  });

  it('automatic check updates the snapshot silently (no dialog, no toast)', async () => {
    const available = snapshot({
      state: { phase: 'available', mode: 'download', currentVersion: '0.1.1', info: INFO },
    });
    const stub = makeStub({ checkResult: available });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().checkUpdate({ manual: false });
    expect(stub.checkCalls).toEqual([{ manual: false }]);
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('available');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(false);
    expect(useDesktopStore.getState().toast).toBeNull();
  });

  it('preview mode (no api.update) reports unavailable on manual check', async () => {
    const result = await useDesktopStore.getState().checkUpdate({ manual: true });
    expect(result).toBeNull();
    expect(useDesktopStore.getState().toast).toContain('预览模式');
  });
});

describe('downloadUpdate / installUpdate', () => {
  it('download mode: completed download auto-opens the installer and toasts', async () => {
    const downloaded = snapshot({
      state: {
        phase: 'downloaded',
        mode: 'download',
        currentVersion: '0.1.1',
        info: INFO,
        downloadedPath: '/Users/me/Downloads/SqlDiff-0.2.0-arm64.dmg',
      },
      mode: 'download',
    });
    const stub = makeStub({ downloadResult: downloaded });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().downloadUpdate();
    expect(stub.downloadCalls).toBe(1);
    expect(stub.installCalls).toBe(1);
    expect(useDesktopStore.getState().toast).toContain('已下载并打开安装包');
    expect(useDesktopStore.getState().toast).toContain('Applications');
  });

  it('updater mode: downloaded state asks user to restart, no auto install', async () => {
    const downloaded = snapshot({
      state: {
        phase: 'downloaded',
        mode: 'updater',
        currentVersion: '0.1.1',
        info: INFO,
      },
      mode: 'updater',
    });
    const stub = makeStub({ downloadResult: downloaded });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().downloadUpdate();
    expect(stub.installCalls).toBe(0);
    expect(useDesktopStore.getState().toast).toContain('重启并安装');
  });

  it('download error toasts the reason', async () => {
    const failed = snapshot({
      state: {
        phase: 'error',
        mode: 'download',
        currentVersion: '0.1.1',
        error: '下载地址不在允许的域名白名单内，已拒绝下载',
      },
    });
    const stub = makeStub({ downloadResult: failed });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().downloadUpdate();
    expect(stub.installCalls).toBe(0);
    expect(useDesktopStore.getState().toast).toContain('白名单');
  });

  it('installUpdate toasts on failure and on download-mode success', async () => {
    const stub = makeStub({
      snapshot: snapshot({ mode: 'download' }),
      installResult: false,
    });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    useDesktopStore.setState({ updateSnapshot: snapshot({ mode: 'download' }) });
    expect(await useDesktopStore.getState().installUpdate()).toBe(false);
    expect(useDesktopStore.getState().toast).toContain('无法安装更新');

    stub.installResult = true;
    expect(await useDesktopStore.getState().installUpdate()).toBe(true);
    expect(useDesktopStore.getState().toast).toContain('Applications');
  });
});

describe('update prefs', () => {
  it('forwards prefs patch, refetches snapshot and closes the dialog when ignoring a version', async () => {
    const available = snapshot({
      state: { phase: 'available', mode: 'download', currentVersion: '0.1.1', info: INFO },
      prefs: { autoCheck: true, ignoredVersion: null, downloadMirror: 'auto' },
    });
    const stub = makeStub({ snapshot: available });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    useDesktopStore.setState({ updateSnapshot: available, updateDialogOpen: true });
    await useDesktopStore.getState().setUpdatePrefs({ ignoredVersion: '0.2.0' });
    expect(stub.prefsPatches).toEqual([{ ignoredVersion: '0.2.0' }]);
    expect(useDesktopStore.getState().updateSnapshot?.prefs.ignoredVersion).toBe('0.2.0');
    expect(useDesktopStore.getState().updateSnapshot?.state.phase).toBe('not-available');
    expect(useDesktopStore.getState().updateDialogOpen).toBe(false);
  });

  it('autoCheck toggle keeps dialog state and persists nothing in renderer localStorage', async () => {
    const stub = makeStub();
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    useDesktopStore.setState({ updateSnapshot: snapshot(), updateDialogOpen: true });
    await useDesktopStore.getState().setUpdatePrefs({ autoCheck: false });
    expect(stub.prefsPatches).toEqual([{ autoCheck: false }]);
    expect(useDesktopStore.getState().updateSnapshot?.prefs.autoCheck).toBe(false);
    expect(useDesktopStore.getState().updateDialogOpen).toBe(true);
    const allStorage = [...storage.map.entries()];
    expect(allStorage.some(([k]) => k.includes('update'))).toBe(false);
    expect(allStorage.map(([, v]) => v).join('\n')).not.toContain('ignoredVersion');
    expect(allStorage.map(([, v]) => v).join('\n')).not.toContain('autoCheck');
  });

  it('openReleasePage opens the release page and reports failures', async () => {
    const stub = makeStub({ openReleaseResult: true });
    vi.stubGlobal('window', { sqldiff: makeUpdateApi(stub) });
    await useDesktopStore.getState().openReleasePage();
    expect(stub.openReleaseCalls).toBe(1);
    expect(useDesktopStore.getState().toast).toBeNull();

    stub.openReleaseResult = false;
    await useDesktopStore.getState().openReleasePage();
    expect(useDesktopStore.getState().toast).toBe('打开发布页失败');
  });
});
