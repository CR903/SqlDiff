// P1-2 渲染层 store 快照行为（无 jsdom，stub window.sqldiff）：
// 快照列表刷新/创建/重命名/删除/导入导出、A/B 槽来源状态、跨引擎/数据互斥拒绝、
// 快照对比请求组装与标签、Preflight 门控、快照不进 localStorage。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqlDiffApi } from '../../src-main/preload';
import { SNAPSHOT_NO_DATA_MESSAGE } from '../../src-core/snapshot';
import type { CompareResult, NodeMeta } from '../../src-core/types';
import type { SnapshotMeta } from '../../src-core/snapshot';
import { useDesktopStore } from '../../src-renderer/store';

const EMPTY_STATS = {
  ALL: 0,
  CREATE: 0,
  DROP: 0,
  CHANGE: 0,
  INDEX: 0,
  DML: { INSERT: 0, DELETE: 0, UPDATE: 0 },
};

function result(over: Partial<CompareResult> = {}): CompareResult {
  return { items: [], stats: EMPTY_STATS, source: 'real', ...over };
}

function meta(over: Partial<SnapshotMeta> = {}): SnapshotMeta {
  return {
    id: 's1',
    name: 'prod-snap',
    createdAt: '2026-12-31T00:00:00.000Z',
    engine: 'mysql',
    source: { nodeAlias: 'prod', database: 'shop', host: '10.0.0.1', port: 3306 },
    tableCount: 2,
    viewCount: 0,
    procedureCount: 0,
    functionCount: 0,
    ...over,
  };
}

function node(over: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id: 'n-b',
    alias: 'B库',
    host: '127.0.0.1',
    port: 3306,
    engine: 'mysql',
    user: 'u',
    database: 'dbB',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: '2026-12-31T00:00:00.000Z',
    ...over,
  };
}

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

let storage: ReturnType<typeof memoryStorage>;

function fakeApi(over: {
  run?: (req: unknown) => Promise<CompareResult>;
  list?: () => Promise<{ items: SnapshotMeta[]; corruptCount: number }>;
} = {}): SqlDiffApi {
  const api = {
    compare: {
      run: vi.fn(over.run ?? (async () => result())),
      onProgress: vi.fn(() => () => undefined),
      cancel: vi.fn(async () => true),
    },
    history: { list: vi.fn(async () => []) },
    nodes: { update: vi.fn(async () => undefined) },
    data: { tables: vi.fn(async () => ({ a: [], b: [] })) },
    preflight: {
      run: vi.fn(async () => ({
        jsonContent: JSON.stringify({
          schemaVersion: 1,
          appVersion: '0.0.0',
          checkedAt: '2026-12-31T00:00:00.000Z',
          targetAlias: 'B库',
          targetDatabase: 'dbB',
          source: 'real',
          facts: [],
          inferences: [],
          unknowns: [],
          issues: [],
          verdict: { level: 'pass', blocking: 0, warnings: 0, unknowns: 0 },
          summary: { decision: 'GO', message: 'ok', blocking: 0, warnings: 0, unknowns: 0 },
        }),
      })),
    },
    snapshots: {
      list: vi.fn(over.list ?? (async () => ({ items: [meta()], corruptCount: 0 }))),
      get: vi.fn(async () => ({
        kind: 'sqldiff-schema-snapshot',
        version: 1,
        id: 's1',
        name: 'prod-snap',
        createdAt: '2026-12-31T00:00:00.000Z',
        engine: 'mysql',
        source: { database: 'shop' },
        metadata: { tables: {}, views: {}, procedures: {}, functions: {} },
      })),
      capture: vi.fn(async () => ({
        kind: 'sqldiff-schema-snapshot',
        version: 1,
        id: 's2',
        name: 'new-snap',
        createdAt: '2026-12-31T00:00:00.000Z',
        engine: 'mysql',
        source: { database: 'shop' },
        metadata: { tables: {}, views: {}, procedures: {}, functions: {} },
      })),
      rename: vi.fn(async (id: string, name: string) => ({
        kind: 'sqldiff-schema-snapshot',
        version: 1,
        id,
        name,
        createdAt: '2026-12-31T00:00:00.000Z',
        engine: 'mysql',
        source: { database: 'shop' },
        metadata: { tables: {}, views: {}, procedures: {}, functions: {} },
      })),
      remove: vi.fn(async () => true),
      import: vi.fn(async () => ({
        kind: 'sqldiff-schema-snapshot',
        version: 1,
        id: 's3',
        name: 'imported',
        createdAt: '2026-12-31T00:00:00.000Z',
        engine: 'mysql',
        source: { database: 'shop' },
        metadata: { tables: {}, views: {}, procedures: {}, functions: {} },
      })),
    },
  };
  return api as unknown as SqlDiffApi;
}

function resetStore(): void {
  useDesktopStore.setState({
    nodes: [node()],
    snapshots: [],
    snapshotsCorruptCount: 0,
    snapshotsLoading: false,
    slotA: null,
    slotB: null,
    slotKindA: 'node',
    slotKindB: 'node',
    slotSnapA: null,
    slotSnapB: null,
    scenarios: [
      { id: 's-table', name: '表', enabled: true, rules: [{ id: 'r1', object: 'table', action: 'modify' }] },
    ],
    selectedScenarioIds: ['s-table'],
    comparedScenarioIds: [],
    comparedScenarios: [],
    tableFilter: '',
    dataPairs: [],
    comparing: false,
    items: [],
    dataStatus: [],
    stats: null,
    lastCompareRequest: null,
    preflightResults: {},
    preflightRunningKey: null,
    resultSource: null,
    coverage: null,
    visibility: null,
    resultError: null,
    lastComboText: '',
    toast: null,
  });
}

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetStore();
});

describe('快照列表与管理 actions', () => {
  it('refreshSnapshots 写入列表与 corruptCount；失败保留缓存', async () => {
    vi.stubGlobal('window', {
      sqldiff: fakeApi({ list: async () => ({ items: [meta()], corruptCount: 2 }) }),
    });
    await useDesktopStore.getState().refreshSnapshots();
    let st = useDesktopStore.getState();
    expect(st.snapshots).toEqual([meta()]);
    expect(st.snapshotsCorruptCount).toBe(2);
    expect(st.snapshotsLoading).toBe(false);

    vi.stubGlobal('window', {
      sqldiff: {
        snapshots: {
          list: async () => {
            throw new Error('ipc failed');
          },
        },
      },
    });
    await useDesktopStore.getState().refreshSnapshots();
    st = useDesktopStore.getState();
    expect(st.snapshots).toEqual([meta()]);
    expect(st.snapshotsLoading).toBe(false);
  });

  it('create/rename/remove/import：调用 IPC 并同步列表；快照数据不写 localStorage', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    const store = useDesktopStore.getState();

    const created = await store.createSnapshot({ nodeId: 'n-b', name: 'new-snap' });
    expect(created.id).toBe('s2');
    expect(api.snapshots.capture).toHaveBeenCalledWith({ nodeId: 'n-b', name: 'new-snap' });
    expect(useDesktopStore.getState().snapshots.map((m) => m.id)).toEqual(['s1']);

    const renamed = await store.renameSnapshot('s1', 'renamed');
    expect(renamed.name).toBe('renamed');
    expect(useDesktopStore.getState().snapshots[0].name).toBe('renamed');

    const imported = await store.importSnapshotDoc('{"json":"text"}');
    expect(imported.id).toBe('s3');
    expect(api.snapshots.import).toHaveBeenCalledWith('{"json":"text"}');

    const json = await store.exportSnapshotJson('s1');
    expect(json).toContain('sqldiff-schema-snapshot');
    expect(api.snapshots.get).toHaveBeenCalledWith('s1');

    // 删除被选为 A 的快照会清空槽引用
    useDesktopStore.setState({ slotSnapA: 's1', slotKindA: 'snapshot' });
    const removed = await store.removeSnapshot('s1');
    expect(removed).toBe(true);
    expect(useDesktopStore.getState().snapshots.some((m) => m.id === 's1')).toBe(false);
    expect(useDesktopStore.getState().slotSnapA).toBeNull();

    // localStorage 只允许既有业务键（这里没有触发任何写操作）
    expect([...storage.map.values()].join('\n')).not.toContain('sqldiff-schema-snapshot');
  });

  it('预览模式（无 IPC）下管理操作抛出可读提示', async () => {
    vi.stubGlobal('window', {});
    await expect(
      useDesktopStore.getState().createSnapshot({ nodeId: 'n', name: 'x' }),
    ).rejects.toThrow(/预览模式/);
    await expect(useDesktopStore.getState().removeSnapshot('s1')).rejects.toThrow(/预览模式/);
  });
});

describe('A/B 槽来源状态（节点 / 快照）', () => {
  it('setSlotKind / setSlotSnapshot 切换来源且不影响另一侧', () => {
    const store = useDesktopStore.getState();
    store.setSlot('B', 'n-b');
    store.setSlotKind('A', 'snapshot');
    store.setSlotSnapshot('A', 's1');
    const st = useDesktopStore.getState();
    expect(st.slotKindA).toBe('snapshot');
    expect(st.slotSnapA).toBe('s1');
    expect(st.slotKindB).toBe('node');
    expect(st.slotB).toBe('n-b');
  });

  it('快照占据 A 时 assignNode 填入 B；swapSlots 同时交换来源与 id；clearSlots 重置', () => {
    const store = useDesktopStore.getState();
    store.setSlotSnapshot('A', 's1');
    store.assignNode('n-b');
    let st = useDesktopStore.getState();
    expect(st.slotKindA).toBe('snapshot');
    expect(st.slotSnapA).toBe('s1');
    expect(st.slotKindB).toBe('node');
    expect(st.slotB).toBe('n-b');

    store.swapSlots();
    st = useDesktopStore.getState();
    expect(st.slotKindA).toBe('node');
    expect(st.slotA).toBe('n-b');
    expect(st.slotKindB).toBe('snapshot');
    expect(st.slotSnapB).toBe('s1');

    store.clearSlots();
    st = useDesktopStore.getState();
    expect(st.slotA).toBeNull();
    expect(st.slotB).toBeNull();
    expect(st.slotKindA).toBe('node');
    expect(st.slotKindB).toBe('node');
    expect(st.slotSnapA).toBeNull();
    expect(st.slotSnapB).toBeNull();
  });

  it('拖拽/下拉选节点会把来源切回 node（不丢节点路径语义）', () => {
    const store = useDesktopStore.getState();
    store.setSlotSnapshot('A', 's1');
    store.setSlot('A', 'n-b');
    const st = useDesktopStore.getState();
    expect(st.slotKindA).toBe('node');
    expect(st.slotA).toBe('n-b');
  });

  it('上次组合只记录节点来源（快照槽不把隐藏的旧节点 id 写入 lastCombo）', () => {
    vi.stubGlobal('window', { sqldiff: fakeApi() });
    const store = useDesktopStore.getState();
    store.setSlot('A', 'n-a');
    store.setSlot('B', 'n-b');
    store.setSlotSnapshot('A', 's1');
    store.assignNode('n-b');
    const stored = JSON.parse(storage.map.get('sqldiff.lastCombo') ?? '{}') as {
      aId: string | null;
      bId: string | null;
    };
    expect(stored).toEqual({ aId: null, bId: 'n-b' });
  });
});

describe('runCompare：快照对比、门禁与标签', () => {
  it('快照 A ↔ 节点 B：请求携带 aSource/bSource，aId 为空，标签用快照名', async () => {
    const api = fakeApi({
      run: async () =>
        result({
          items: [
            {
              id: 'table:users:s0',
              objectType: 'table',
              objectName: 'users',
              changeType: 'CHANGE',
              aspects: ['column'],
              risk: 'medium',
              sql: 'ALTER TABLE `users` ADD COLUMN `name` varchar(20);',
            },
          ],
          stats: { ...EMPTY_STATS, ALL: 1, CHANGE: 1 },
        }),
    });
    vi.stubGlobal('window', { sqldiff: api });
    const store = useDesktopStore.getState();
    store.setSlotSnapshot('A', 's1');
    store.setSlot('B', 'n-b');
    // 快照列表需已加载（用于引擎校验与标签）
    await store.refreshSnapshots();

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(api.compare.run).mock.calls[0][0];
    expect(sent.aId).toBe('');
    expect(sent.bId).toBe('n-b');
    expect(sent.aSource).toEqual({ kind: 'snapshot', snapshotId: 's1' });
    expect(sent.bSource).toEqual({ kind: 'node', nodeId: 'n-b' });
    expect(sent.scopes).toEqual(['table']);
    const st = useDesktopStore.getState();
    expect(st.resultError).toBeNull();
    expect(st.lastComboText).toContain('快照：prod-snap → B库');
    expect(st.items).toHaveLength(1);
  });

  it('快照 ↔ 快照：两侧均为 snapshot source 且标签均为快照名', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      snapshots: [meta(), meta({ id: 's2', name: 'other-snap' })],
      slotKindA: 'snapshot',
      slotSnapA: 's1',
      slotKindB: 'snapshot',
      slotSnapB: 's2',
    });
    await useDesktopStore.getState().runCompare();
    const sent = vi.mocked(api.compare.run).mock.calls[0][0];
    expect(sent.aId).toBe('');
    expect(sent.bId).toBe('');
    expect(sent.aSource).toEqual({ kind: 'snapshot', snapshotId: 's1' });
    expect(sent.bSource).toEqual({ kind: 'snapshot', snapshotId: 's2' });
    expect(useDesktopStore.getState().lastComboText).toContain(
      '快照：prod-snap → 快照：other-snap',
    );
  });

  it('跨引擎（PostgreSQL 快照 ↔ MySQL 节点）前置拒绝：不调用 IPC', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      snapshots: [meta({ engine: 'postgres' })],
      slotKindA: 'snapshot',
      slotSnapA: 's1',
      slotKindB: 'node',
      slotB: 'n-b',
    });
    await useDesktopStore.getState().runCompare();
    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toBe('不支持跨引擎对比：PostgreSQL ↔ MySQL');
  });

  it('数据场景 + 快照：明确拒绝且不调用 IPC', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      snapshots: [meta()],
      scenarios: [
        {
          id: 's-data',
          name: '数据',
          enabled: true,
          rules: [{ id: 'r-data', object: 'data', action: 'add' }],
        },
      ],
      selectedScenarioIds: ['s-data'],
      slotKindA: 'snapshot',
      slotSnapA: 's1',
      slotKindB: 'node',
      slotB: 'n-b',
    });
    await useDesktopStore.getState().runCompare();
    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toBe(SNAPSHOT_NO_DATA_MESSAGE);
  });

  it('槽未选全 / 快照未选择时拒绝并提示', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    await useDesktopStore.getState().runCompare();
    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('请先在 A / B 槽各放入一个节点或快照');

    useDesktopStore.setState({ slotKindA: 'snapshot', slotSnapA: null, slotB: 'n-b' });
    await useDesktopStore.getState().runCompare();
    expect(api.compare.run).not.toHaveBeenCalled();
  });

  it('refreshDataTables 对快照来源提示不支持数据对比且不调用 IPC', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      slotKindA: 'snapshot',
      slotSnapA: 's1',
      slotB: 'n-b',
    });
    await useDesktopStore.getState().refreshDataTables();
    expect(api.data.tables).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toBe(SNAPSHOT_NO_DATA_MESSAGE);
  });
});

describe('Preflight 门控：快照对比不可运行', () => {
  it('lastCompareRequest 含快照来源时拒绝且不调用 preflight.run', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      resultSource: 'real',
      lastCompareRequest: {
        aId: '',
        bId: 'n-b',
        aSource: { kind: 'snapshot', snapshotId: 's1' },
        bSource: { kind: 'node', nodeId: 'n-b' },
        scopes: ['table'],
      },
    });
    await useDesktopStore.getState().runPreflight('s-table:r1', [
      {
        id: 'table:users:s0',
        objectType: 'table',
        objectName: 'users',
        changeType: 'CHANGE',
        aspects: ['column'],
        risk: 'medium',
        sql: 'ALTER TABLE `users` ADD COLUMN `name` varchar(20);',
      },
    ]);
    expect(api.preflight.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('快照对比不支持 Preflight');
    expect(useDesktopStore.getState().preflightResults).toEqual({});
  });

  it('实时节点对比请求仍可进入 preflight.run（不回归）', async () => {
    const api = fakeApi();
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      resultSource: 'real',
      lastCompareRequest: {
        aId: 'n-a',
        bId: 'n-b',
        aSource: { kind: 'node', nodeId: 'n-a' },
        bSource: { kind: 'node', nodeId: 'n-b' },
        scopes: ['table'],
      },
    });
    await useDesktopStore.getState().runPreflight('s-table:r1', [
      {
        id: 'table:users:s0',
        objectType: 'table',
        objectName: 'users',
        changeType: 'CHANGE',
        aspects: ['column'],
        risk: 'medium',
        sql: 'ALTER TABLE `users` ADD COLUMN `name` varchar(20);',
      },
    ]);
    expect(api.preflight.run).toHaveBeenCalledTimes(1);
  });
});
