// 场景 CRUD + localStorage 持久化（仅名称/规则，无秘密）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SCENARIOS,
  defaultScenarios,
  parseStoredScenarios,
  parseStoredSelectedScenarioIds,
} from '../../src-core/scenario';
import { useDesktopStore } from '../../src-renderer/store';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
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

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  useDesktopStore.setState({
    scenarios: defaultScenarios(),
    selectedScenarioIds: defaultScenarios().map((s) => s.id),
    preflightResults: {},
    preflightRunningKey: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('场景 store CRUD 与持久化', () => {
  it('saveScenario 新增：写入 localStorage，并自动选中新场景', () => {
    const s = {
      id: 'custom-1',
      name: '只新增索引',
      enabled: true,
      rules: [{ id: 'r1', object: 'index' as const, action: 'add' as const }],
    };
    useDesktopStore.getState().saveScenario(s);
    const state = useDesktopStore.getState();
    expect(state.scenarios.some((x) => x.id === 'custom-1')).toBe(true);
    expect(state.selectedScenarioIds).toContain('custom-1');
    expect(parseStoredScenarios(storage.getItem('sqldiff.scenarios.v1'))).toContainEqual(s);
    expect(parseStoredSelectedScenarioIds(storage.getItem('sqldiff.selectedScenarios.v1'))).toContain('custom-1');
  });

  it('saveScenario 编辑：替换原场景，不重复追加，并清空按卡 Preflight 结果', () => {
    const updated = {
      ...defaultScenarios()[0],
      name: '表变更（改）',
    };
    useDesktopStore.setState({
      preflightResults: { 'x:y': { schemaVersion: 1 } as never },
      preflightRunningKey: 'x:y',
    });
    useDesktopStore.getState().saveScenario(updated);
    const state = useDesktopStore.getState();
    expect(state.scenarios.filter((x) => x.id === updated.id)).toHaveLength(1);
    expect(state.scenarios.find((x) => x.id === updated.id)?.name).toBe('表变更（改）');
    expect(state.preflightResults).toEqual({});
    expect(state.preflightRunningKey).toBeNull();
  });

  it('toggleScenarioSelected 写回选中 id', () => {
    useDesktopStore.getState().toggleScenarioSelected('builtin-table');
    expect(useDesktopStore.getState().selectedScenarioIds).not.toContain('builtin-table');
    expect(parseStoredSelectedScenarioIds(storage.getItem('sqldiff.selectedScenarios.v1'))).not.toContain(
      'builtin-table',
    );
  });

  it('duplicateScenarioById 生成副本并选中', () => {
    useDesktopStore.getState().duplicateScenarioById('builtin-index');
    const state = useDesktopStore.getState();
    expect(state.scenarios).toHaveLength(DEFAULT_SCENARIOS.length + 1);
    const copy = state.scenarios[state.scenarios.length - 1];
    expect(copy.id).not.toBe('builtin-index');
    expect(copy.name).toContain('副本');
    expect(state.selectedScenarioIds).toContain(copy.id);
  });

  it('removeScenario 删除并同步移除选中 id', () => {
    useDesktopStore.getState().removeScenario('builtin-table');
    const state = useDesktopStore.getState();
    expect(state.scenarios.some((x) => x.id === 'builtin-table')).toBe(false);
    expect(state.selectedScenarioIds).not.toContain('builtin-table');
  });

  it('setScenarioEnabled 停用：持久化并从选中集合移除；启用不自动选中', () => {
    useDesktopStore.getState().setScenarioEnabled('builtin-table', false);
    let state = useDesktopStore.getState();
    expect(state.scenarios.find((s) => s.id === 'builtin-table')?.enabled).toBe(false);
    expect(state.selectedScenarioIds).not.toContain('builtin-table');
    expect(parseStoredScenarios(storage.getItem('sqldiff.scenarios.v1'))?.find((s) => s.id === 'builtin-table')?.enabled).toBe(false);
    expect(parseStoredSelectedScenarioIds(storage.getItem('sqldiff.selectedScenarios.v1'))).not.toContain('builtin-table');

    useDesktopStore.getState().setScenarioEnabled('builtin-table', true);
    state = useDesktopStore.getState();
    expect(state.scenarios.find((s) => s.id === 'builtin-table')?.enabled).toBe(true);
    expect(state.selectedScenarioIds).not.toContain('builtin-table');
  });

  it('saveScenario 保存停用场景：移出选中集合', () => {
    const src = defaultScenarios().find((s) => s.id === 'builtin-table')!;
    useDesktopStore.getState().saveScenario({ ...src, enabled: false });
    const state = useDesktopStore.getState();
    expect(state.scenarios.find((s) => s.id === 'builtin-table')?.enabled).toBe(false);
    expect(state.selectedScenarioIds).not.toContain('builtin-table');
  });

  it('resetScenarios 恢复默认并全选', () => {
    useDesktopStore.setState({ scenarios: [], selectedScenarioIds: [] });
    useDesktopStore.getState().resetScenarios();
    const state = useDesktopStore.getState();
    expect(state.scenarios.map((s) => s.id)).toEqual(DEFAULT_SCENARIOS.map((s) => s.id));
    expect(state.selectedScenarioIds).toEqual(DEFAULT_SCENARIOS.map((s) => s.id));
  });
});
