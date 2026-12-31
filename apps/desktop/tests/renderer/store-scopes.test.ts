// store.runCompare 的「执行范围」语义（10-05 修复 R2/R3）：
//   - 门禁：结构与数据都没勾时拒绝运行；只勾数据是合法态，必须放行（R2）；
//   - lastComboText 如实反映实际执行范围——结构为空时不得输出误导性的 `· /data`（R3）。
// 这段文案会写进历史并展示在左下角，用户据此判断「这次到底比了什么」。
// 无 jsdom 套件，用 vi.stubGlobal 造最小 window.sqldiff。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompareResult, DataTableStatus } from '../../src-core/types';
import { defaultScenarios, resolveSelectedScenarioIds } from '../../src-core/scenario';
import type { SqlDiffApi } from '../../src-main/preload';
import { useDesktopStore } from '../../src-renderer/store';

const EMPTY_STATS = { ALL: 0, CREATE: 0, DROP: 0, CHANGE: 0, INDEX: 0, DML: { INSERT: 0, DELETE: 0, UPDATE: 0 } };

function result(over: Partial<CompareResult> = {}): CompareResult {
  return { items: [], stats: EMPTY_STATS, source: 'real', ...over };
}

function doneTable(a: string): DataTableStatus {
  return { a, b: a, status: 'done', insertCount: 1, deleteCount: 0, updateCount: 0 };
}

/** 最小可用后端桩：只需要 runCompare 走到的 compare.* / history.* / nodes.* 表面。 */
function stubApi(run: () => Promise<CompareResult>): SqlDiffApi {
  return {
    compare: {
      run: vi.fn(run),
      onProgress: vi.fn(() => () => undefined),
      cancel: vi.fn(async () => undefined),
    },
    history: { list: vi.fn(async () => []) },
    nodes: { update: vi.fn(async () => undefined) },
  } as unknown as SqlDiffApi;
}

function resetStore(): void {
  const scenarios = defaultScenarios();
  useDesktopStore.setState({
    slotA: 'n-prod',
    slotB: 'n-staging',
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

describe('runCompare 门禁：至少选择一个含规则的场景', () => {
  it('未选任何场景 → 拒绝运行，不打后端，toast 给出可操作提示', async () => {
    const api = stubApi(async () => result());
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ selectedScenarioIds: [] });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('请至少选择一个场景');
    expect(useDesktopStore.getState().comparing).toBe(false);
  });

  it('所选场景为空规则 → 拒绝运行', async () => {
    const api = stubApi(async () => result());
    vi.stubGlobal('window', { sqldiff: api });
    const scenarios = defaultScenarios();
    useDesktopStore.setState({
      scenarios: [...scenarios, { id: 'empty', name: '空场景', enabled: true, rules: [] }],
      selectedScenarioIds: ['empty'],
    });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('请至少选择一个场景');
  });

  it('仅选中数据场景 → 合法态，请求 scopes 只含 data 且 includeData=true', async () => {
    const api = stubApi(async () => result());
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-data'] });

    await useDesktopStore.getState().runCompare();

    expect(api.compare.run).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(api.compare.run).mock.calls[0][0];
    expect(sent.scopes).toEqual(['data']);
    expect(sent.includeData).toBe(true);
  });

  it('多场景并集：字段 + 视图 + 数据 → scopes=[table,view,data]（列/索引映射 table）', async () => {
    const api = stubApi(async () => result());
    vi.stubGlobal('window', { sqldiff: api });
    // builtin-column/table/index 都映射 table；只选 column + view + data 仍含 table。
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-column', 'builtin-view', 'builtin-data'] });

    await useDesktopStore.getState().runCompare();

    const sent = vi.mocked(api.compare.run).mock.calls[0][0];
    expect(sent.scopes).toEqual(['table', 'view', 'data']);
    expect(sent.includeData).toBe(true);
  });
});

describe('lastComboText 如实反映执行范围（R3）', () => {
  it('只选数据场景 → 显示为 `data`，不出现前导斜杠 `· /data`', async () => {
    vi.stubGlobal('window', {
      sqldiff: stubApi(async () => result({ dataTables: [doneTable('users')] })),
    });
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-data'] });

    await useDesktopStore.getState().runCompare();

    const text = useDesktopStore.getState().lastComboText;
    expect(text).toContain(' · data · ');
    expect(text).not.toContain('· /data');
    expect(text).not.toContain('/data');
  });

  it('表/视图 + 数据场景 → `table/view/data`，分隔符与既有格式一致', async () => {
    vi.stubGlobal('window', { sqldiff: stubApi(async () => result()) });
    useDesktopStore.setState({
      selectedScenarioIds: ['builtin-table', 'builtin-view', 'builtin-data'],
    });

    await useDesktopStore.getState().runCompare();

    expect(useDesktopStore.getState().lastComboText).toContain(' · table/view/data · ');
  });

  it('仅表/视图场景、无数据 → `table/view`，末尾无悬空斜杠', async () => {
    vi.stubGlobal('window', { sqldiff: stubApi(async () => result()) });
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-table', 'builtin-view'] });

    await useDesktopStore.getState().runCompare();

    const text = useDesktopStore.getState().lastComboText;
    expect(text).toContain(' · table/view · ');
    expect(text).not.toContain('view/');
  });
});

describe('runCompare 清空按卡 Preflight 状态', () => {
  it('成功对比清空旧 preflightResults / preflightRunningKey', async () => {
    const fakeReport = { schemaVersion: 1 } as never;
    vi.stubGlobal('window', { sqldiff: stubApi(async () => result()) });
    useDesktopStore.setState({
      preflightResults: { 's:r': fakeReport },
      preflightRunningKey: 's:r',
    });

    await useDesktopStore.getState().runCompare();

    expect(useDesktopStore.getState().preflightResults).toEqual({});
    expect(useDesktopStore.getState().preflightRunningKey).toBeNull();
  });
});

describe('对比场景快照：对比后再切场景/改规则不即时套用旧结果', () => {
  it('真实成功冻结本次选中的场景 id 与规则快照，之后编辑场景不影响快照', async () => {
    vi.stubGlobal('window', { sqldiff: stubApi(async () => result()) });
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-table', 'builtin-view'] });

    await useDesktopStore.getState().runCompare();

    const s = useDesktopStore.getState();
    expect(s.comparedScenarioIds).toEqual(['builtin-table', 'builtin-view']);
    // 规则快照覆盖全部场景（用于对比「当前配置 vs 对比时配置」）；任务板只展示 comparedScenarioIds 里的场景。
    expect(s.comparedScenarios.map((x) => x.id)).toEqual(s.scenarios.map((x) => x.id));

    // 对比后修改场景规则：snapshot 仍是旧规则，且与当前 scenarios 不同引用。
    const target = s.scenarios.find((x) => x.id === 'builtin-table')!;
    useDesktopStore.getState().saveScenario({ ...target, name: '表变更（改）' });
    const after = useDesktopStore.getState();
    expect(after.comparedScenarios.find((x) => x.id === 'builtin-table')?.name).toBe('表变更');
    expect(after.scenarios.find((x) => x.id === 'builtin-table')?.name).toBe('表变更（改）');
    expect(after.comparedScenarios).not.toBe(after.scenarios);
  });

  it('demo 对比也冻结场景快照；真实失败清空快照', async () => {
    vi.stubGlobal('window', {});
    useDesktopStore.setState({ selectedScenarioIds: ['builtin-column'] });
    await useDesktopStore.getState().runCompare();
    expect(useDesktopStore.getState().comparedScenarioIds).toEqual(['builtin-column']);
    expect(useDesktopStore.getState().comparedScenarios.map((x) => x.id)).toEqual(
      useDesktopStore.getState().scenarios.map((x) => x.id),
    );

    vi.stubGlobal('window', {
      sqldiff: stubApi(async () => {
        throw new Error('compare: 连接失败');
      }),
    });
    await useDesktopStore.getState().runCompare();
    const failed = useDesktopStore.getState();
    expect(failed.comparedScenarioIds).toEqual([]);
    expect(failed.comparedScenarios).toEqual([]);
  });
});