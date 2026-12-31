// 渲染层同步 store 行为：应用合并结果（写 localStorage/state，不触发循环）、
// 自动同步防抖（2s）与单飞/最小间隔、IPC 不可用容错、敏感信息不入 localStorage。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqlDiffApi } from '../../src-main/preload';
import type {
  LocalSyncSnapshot,
  SyncLogEntry,
  SyncRunResult,
  SyncStatus,
} from '../../src-core/sync';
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

const STATUS: SyncStatus = {
  configured: true,
  hasToken: true,
  login: 'octocat',
  gistId: 'gist-1',
  autoSync: true,
  items: {
    nodes: true,
    nodeGroups: true,
    scenarios: true,
    appearance: true,
    preflightHistory: false,
    secrets: false,
  },
  hasPassphrase: false,
  syncing: false,
  lastSyncAt: '2026-01-01T00:00:00.000Z',
};

const LOGS: SyncLogEntry[] = [
  { at: '2026-01-01T00:00:00.000Z', action: 'merge', summary: '同步完成：上传 1 项，拉取 0 项，冲突 0 项' },
];

const SNAPSHOT: LocalSyncSnapshot = {
  nodeGroups: [
    { id: 'default', name: '默认分组', color: '#64748b' },
    { id: 'g-sync', name: '同步分组', color: '#22c55e' },
  ],
  scenarios: [
    {
      id: 's-sync',
      name: '同步场景',
      enabled: true,
      rules: [{ id: 'r1', object: 'table', action: 'modify' }],
    },
  ],
  selectedScenarioIds: ['s-sync'],
  appearance: { themeMode: 'light', accent: '#10b981' },
  preflightHistory: [],
};

let storage: ReturnType<typeof memoryStorage>;
const runCalls: Array<{ mode: string; local: LocalSyncSnapshot }> = [];
let statusCalls = 0;

function fakeApi(overrides: { run?: () => Promise<SyncRunResult> } = {}): SqlDiffApi {
  const api = {
    sync: {
      status: async () => {
        statusCalls += 1;
        return STATUS;
      },
      testConnection: async () => ({ ok: true, login: 'octocat', message: '连接成功' }),
      configure: async () => STATUS,
      disconnect: async () => undefined,
      run: async (input: { mode: string; local: LocalSyncSnapshot }) => {
        runCalls.push(input);
        if (overrides.run) return overrides.run();
        return {
          status: STATUS,
          snapshot: SNAPSHOT,
          nodesChanged: false,
          summary: { pushed: 1, pulled: 0, conflicts: 0 },
          message: '同步完成：上传 1 项，拉取 0 项，冲突 0 项',
        } satisfies SyncRunResult;
      },
      logs: async () => LOGS,
      clearLogs: async () => undefined,
      onStatus: () => () => undefined,
    },
    preflight: {
      history: {
        list: async () => [],
      },
    },
  };
  return api as unknown as SqlDiffApi;
}

function resetStore(): void {
  useDesktopStore.setState({
    nodeGroups: [{ id: 'default', name: '默认分组', color: '#64748b' }],
    scenarios: [],
    selectedScenarioIds: [],
    appearance: { themeMode: 'dark', accent: '#3b82f6' },
    nodes: [],
    syncStatus: null,
    syncLogs: [],
    syncBusy: false,
    toast: null,
    preflightResults: {},
    preflightRunningKey: null,
  });
}

beforeEach(() => {
  storage = memoryStorage();
  runCalls.length = 0;
  statusCalls = 0;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { sqldiff: fakeApi() });
  resetStore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('runSync 应用合并结果', () => {
  it('写入 store 与对应 localStorage，不保存 token/口令，且不写入同步配置到 localStorage', async () => {
    const result = await useDesktopStore.getState().runSync('bidirectional');
    expect(result?.message).toContain('同步完成');
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0].mode).toBe('bidirectional');
    // 传给主进程的 local 快照不含任何 token/口令字段
    const localKeys = Object.keys(runCalls[0].local).sort();
    expect(localKeys).toEqual([
      'appearance',
      'nodeGroups',
      'preflightHistory',
      'scenarios',
      'selectedScenarioIds',
    ]);
    const keys = [...storage.map.keys()].sort();
    expect(keys).toEqual([
      'sqldiff.appearance.v1',
      'sqldiff.nodeGroups.v1',
      'sqldiff.scenarios.v1',
      'sqldiff.selectedScenarios.v1',
    ]);
    const allText = [...storage.map.values()].join('\n');
    expect(allText).not.toContain('gist-1');
    expect(allText).not.toContain('octocat');

    const st = useDesktopStore.getState();
    expect(st.appearance).toEqual({ themeMode: 'light', accent: '#10b981' });
    expect(st.nodeGroups.some((g) => g.id === 'g-sync')).toBe(true);
    expect(st.scenarios.map((s) => s.id)).toEqual(['s-sync']);
    expect(st.selectedScenarioIds).toEqual(['s-sync']);
    expect(st.syncStatus?.lastSyncAt).toBe(STATUS.lastSyncAt);
    expect(st.syncLogs).toEqual(LOGS);
    expect(st.toast).toContain('同步完成');
  });

  it('nodes 被远端更新时，不用本地旧节点 reconcile：远端已删除的分组不会被复活', async () => {
    useDesktopStore.setState({
      nodes: [
        {
          id: 'n1',
          alias: 'n1',
          host: '127.0.0.1',
          port: 3306,
          user: 'u',
          database: 'db',
          ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
          createdAt: '2026-01-01T00:00:00.000Z',
          group: '已删除分组',
        } as never,
      ],
      nodeGroups: [
        { id: 'default', name: '默认分组', color: '#64748b' },
        { id: 'g-old', name: '已删除分组', color: '#ef4444' },
      ],
    });
    vi.stubGlobal('window', {
      sqldiff: fakeApi({
        run: async () => ({
          status: STATUS,
          snapshot: {
            ...SNAPSHOT,
            nodeGroups: [{ id: 'default', name: '默认分组', color: '#64748b' }],
          },
          nodesChanged: true,
          summary: { pushed: 0, pulled: 1, conflicts: 0 },
          message: '同步完成：上传 0 项，拉取 1 项，冲突 0 项',
        }),
      }),
    });
    await useDesktopStore.getState().runSync('bidirectional');
    const st = useDesktopStore.getState();
    expect(st.nodeGroups.map((g) => g.name)).toEqual(['默认分组']);
    expect([...storage.map.values()].join('\n')).not.toContain('已删除分组');
  });

  it('读取 Preflight 历史失败时不传 preflightHistory（避免误删远端），成功时才传', async () => {
    vi.stubGlobal('window', {
      sqldiff: {
        ...(fakeApi() as unknown as Record<string, unknown>),
        preflight: {
          history: {
            list: async () => {
              throw new Error('ipc failed');
            },
          },
        },
      },
    });
    await useDesktopStore.getState().runSync('bidirectional');
    expect(runCalls).toHaveLength(1);
    expect(Object.keys(runCalls[0].local).sort()).toEqual([
      'appearance',
      'nodeGroups',
      'scenarios',
      'selectedScenarioIds',
    ]);
  });

  it('应用结果不触发自动同步循环（即使过防抖时间）', async () => {
    vi.useFakeTimers();
    await useDesktopStore.getState().runSync('bidirectional');
    expect(runCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(runCalls).toHaveLength(1);
  });

  it('IPC 不可用（预览模式）：runSync 返回 null 并给提示，不崩溃', async () => {
    vi.stubGlobal('window', {});
    const result = await useDesktopStore.getState().runSync('push');
    expect(result).toBeNull();
    expect(useDesktopStore.getState().toast).toContain('预览模式');
    const testRes = await useDesktopStore.getState().testSyncConnection();
    expect(testRes.ok).toBe(false);
    expect(testRes.message).toContain('预览模式');
    await expect(useDesktopStore.getState().configureSync({ token: 'x' })).rejects.toThrow('预览模式');
  });

  it('runSync 失败：返回 null、设置 toast 并刷新状态', async () => {
    vi.stubGlobal('window', {
      sqldiff: fakeApi({
        run: async () => {
          throw new Error('Error invoking remote method: sync: 网络错误，无法连接 GitHub');
        },
      }),
    });
    const result = await useDesktopStore.getState().runSync('push');
    expect(result).toBeNull();
    expect(useDesktopStore.getState().toast).toContain('同步失败');
    expect(useDesktopStore.getState().toast).toContain('网络错误');
    expect(statusCalls).toBeGreaterThanOrEqual(1);
    expect(useDesktopStore.getState().syncBusy).toBe(false);
  });
});

describe('自动同步调度（防抖 / 最小间隔）', () => {
  it('配置、autoSync 开启时：场景变更防抖 2s 触发一次自动同步，应用结果后不循环', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00.000Z'));
    useDesktopStore.setState({ syncStatus: { ...STATUS, lastSyncAt: undefined } });
    const store = useDesktopStore.getState();
    store.saveScenario({
      id: 's-auto',
      name: '自动场景',
      enabled: true,
      rules: [{ id: 'r1', object: 'table', action: 'modify' }],
    });
    // 连续变更只触发一次（防抖重置）
    store.toggleScenarioSelected('s-auto');
    await vi.advanceTimersByTimeAsync(1500);
    expect(runCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0].mode).toBe('bidirectional');
    // 自动同步不弹 toast；应用结果后不再安排新的同步
    await vi.advanceTimersByTimeAsync(15000);
    expect(runCalls).toHaveLength(1);
  });

  it('autoSync 关闭或未配置时不触发自动同步', async () => {
    vi.useFakeTimers();
    useDesktopStore.setState({ syncStatus: { ...STATUS, autoSync: false } });
    useDesktopStore.getState().saveScenario({
      id: 's-auto2',
      name: '自动场景',
      enabled: true,
      rules: [{ id: 'r1', object: 'table', action: 'modify' }],
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(runCalls).toHaveLength(0);

    useDesktopStore.setState({ syncStatus: { ...STATUS, configured: false, hasToken: false } });
    useDesktopStore.getState().toggleScenarioSelected('s-auto2');
    await vi.advanceTimersByTimeAsync(5000);
    expect(runCalls).toHaveLength(0);
  });

  it('runStartupSync：已配置且 autoSync 时执行一次双向同步（静默）', async () => {
    await useDesktopStore.getState().runStartupSync();
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0].mode).toBe('bidirectional');
    expect(useDesktopStore.getState().toast).toBeNull();
  });

  it('runStartupSync：关闭 autoSync 或未配置时不执行', async () => {
    const withStatus = (status: SyncStatus): SqlDiffApi =>
      ({
        sync: {
          status: async () => status,
          testConnection: async () => ({ ok: true, message: 'ok' }),
          configure: async () => status,
          disconnect: async () => undefined,
          run: async (input: { mode: string; local: LocalSyncSnapshot }) => {
            runCalls.push(input);
            throw new Error('should not run');
          },
          logs: async () => [],
          clearLogs: async () => undefined,
          onStatus: () => () => undefined,
        },
        preflight: { history: { list: async () => [] } },
      }) as unknown as SqlDiffApi;

    vi.stubGlobal('window', { sqldiff: withStatus({ ...STATUS, autoSync: false }) });
    await useDesktopStore.getState().runStartupSync();
    expect(runCalls).toHaveLength(0);

    vi.stubGlobal('window', {
      sqldiff: withStatus({ ...STATUS, configured: false, hasToken: false }),
    });
    await useDesktopStore.getState().runStartupSync();
    expect(runCalls).toHaveLength(0);
  });

  it('距上次同步不足 10s 时延后到最小间隔', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00.000Z'));
    useDesktopStore.setState({
      syncStatus: { ...STATUS, lastSyncAt: '2030-12-31T23:59:55.000Z' },
    });
    useDesktopStore.getState().setThemeMode('light');
    await vi.advanceTimersByTimeAsync(2100);
    expect(runCalls).toHaveLength(0); // 只过了 ~2.1s < 10s
    await vi.advanceTimersByTimeAsync(4000);
    expect(runCalls).toHaveLength(1);
  });
});
