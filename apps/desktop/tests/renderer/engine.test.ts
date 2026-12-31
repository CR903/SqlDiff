// P1-1 渲染层引擎行为：跨引擎对比拒绝（store 层，不发 IPC）、同引擎正常、
// PostgreSQL Preflight 在 renderer 侧明确提示且不调用 IPC。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompareResult, DiffItem, NodeMeta } from '../../src-core/types';
import { crossEngineMessage } from '../../src-core/engine';
import { defaultScenarios, resolveSelectedScenarioIds } from '../../src-core/scenario';
import type { SqlDiffApi } from '../../src-main/preload';
import { useDesktopStore } from '../../src-renderer/store';

function node(id: string, engine: NodeMeta['engine'], port = 3306): NodeMeta {
  return {
    id,
    alias: id,
    host: 'db.internal',
    port,
    engine,
    user: 'root',
    database: 'shop',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date(0).toISOString(),
  };
}

const EMPTY_STATS = { ALL: 0, CREATE: 0, DROP: 0, CHANGE: 0, INDEX: 0, DML: { INSERT: 0, DELETE: 0, UPDATE: 0 } };

function stubCompareApi(run: () => Promise<CompareResult>): SqlDiffApi {
  return {
    compare: {
      run: vi.fn(run),
      onProgress: vi.fn(() => () => undefined),
      cancel: vi.fn(async () => true),
    },
    history: { list: vi.fn(async () => []) },
    nodes: { update: vi.fn(async () => undefined) },
  } as unknown as SqlDiffApi;
}

function resetStore(): void {
  const scenarios = defaultScenarios();
  useDesktopStore.setState({
    nodes: [node('n-mysql', 'mysql'), node('n-pg', 'postgres', 5432), node('n-maria', 'mariadb')],
    slotA: 'n-mysql',
    slotB: 'n-mysql',
    scenarios,
    selectedScenarioIds: resolveSelectedScenarioIds(null, scenarios),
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

beforeEach(resetStore);
afterEach(() => {
  vi.unstubAllGlobals();
  resetStore();
});

describe('store.runCompare 跨引擎拒绝', () => {
  it('MySQL ↔ PostgreSQL：toast 明确中文提示，不调用 compare.run', async () => {
    const api = stubCompareApi(async () => ({ items: [], stats: EMPTY_STATS }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ slotA: 'n-mysql', slotB: 'n-pg' });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).not.toHaveBeenCalled();
    const s = useDesktopStore.getState();
    expect(s.toast).toBe(crossEngineMessage('mysql', 'postgres'));
    expect(s.comparing).toBe(false);
    expect(s.resultSource).toBeNull();
  });

  it('MySQL ↔ MariaDB：同样视为跨引擎拒绝', async () => {
    const api = stubCompareApi(async () => ({ items: [], stats: EMPTY_STATS }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ slotA: 'n-mysql', slotB: 'n-maria' });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toBe(crossEngineMessage('mysql', 'mariadb'));
  });

  it('同引擎（MySQL ↔ MySQL）正常发起 compare.run', async () => {
    const api = stubCompareApi(async () => ({ items: [], stats: EMPTY_STATS, source: 'real' }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ slotA: 'n-mysql', slotB: 'n-mysql', comparedScenarioIds: [] });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).toHaveBeenCalledTimes(1);
    expect(useDesktopStore.getState().resultSource).toBe('real');
  });

  it('同引擎（PostgreSQL ↔ PostgreSQL）正常发起 compare.run', async () => {
    const pg = node('n-pg2', 'postgres', 5432);
    const api = stubCompareApi(async () => ({ items: [], stats: EMPTY_STATS, source: 'real' }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      nodes: [...useDesktopStore.getState().nodes, pg],
      slotA: 'n-pg',
      slotB: 'n-pg2',
    });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).toHaveBeenCalledTimes(1);
  });
});

describe('store.runPreflight PostgreSQL 拒绝', () => {
  function tableItem(): DiffItem {
    return {
      id: 'table:orders:s0',
      objectType: 'table',
      objectName: 'orders',
      changeType: 'CHANGE',
      aspects: ['column'],
      risk: 'low',
      sql: 'ALTER TABLE "orders" ADD COLUMN "note" text;',
    };
  }

  it('B 节点为 PostgreSQL：toast 明确提示，不调用 preflight.run，不写假报告', async () => {
    const preflightRun = vi.fn(async () => ({ jsonContent: '{}' }));
    const api = { preflight: { run: preflightRun } } as unknown as SqlDiffApi;
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({
      lastCompareRequest: { aId: 'n-mysql', bId: 'n-pg', scopes: ['table'], includeData: false },
      resultSource: 'real',
      preflightResults: {},
      preflightRunningKey: null,
      toast: null,
    });

    await useDesktopStore.getState().runPreflight('s1:r1', [tableItem()]);

    expect(preflightRun).not.toHaveBeenCalled();
    const s = useDesktopStore.getState();
    expect(s.toast).toBe('Preflight/加速建议当前仅支持 MySQL 与 MariaDB');
    expect(s.preflightRunningKey).toBeNull();
    expect(s.preflightResults).toEqual({});
  });
});
