// 按任务卡 Preflight：只传该卡的表级 DDL、结果按 cardKey 隔离、失败清 runningKey。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffItem } from '../../src-core/types';
import type { SqlDiffApi } from '../../src-main/preload';
import { useDesktopStore } from '../../src-renderer/store';

function diffItem(over: Partial<DiffItem> & Pick<DiffItem, 'objectType' | 'sql'>): DiffItem {
  return {
    id: over.id ?? `${over.objectType}:t`,
    objectName: over.objectName ?? 't',
    changeType: over.changeType ?? 'CHANGE',
    aspects: over.aspects ?? ['table'],
    risk: over.risk ?? 'low',
    ...over,
  };
}

function stubApi(preflightRun: (req: unknown) => Promise<{ jsonContent: string }>): SqlDiffApi {
  return {
    preflight: { run: vi.fn(preflightRun) },
  } as unknown as SqlDiffApi;
}

const report = {
  schemaVersion: 1,
  appVersion: '0.0.0',
  checkedAt: '2026-12-31T00:00:00.000Z',
  targetAlias: 'staging-验证库',
  targetDatabase: 'shop',
  source: 'real',
  facts: [],
  inferences: [],
  unknowns: [],
  issues: [],
  verdict: { level: 'pass', blocking: 0, warnings: 0, unknowns: 0 },
  summary: { decision: 'GO', message: 'ok', blocking: 0, warnings: 0, unknowns: 0 },
};

function resetStore(): void {
  useDesktopStore.setState({
    lastCompareRequest: {
      aId: 'n-prod',
      bId: 'n-staging',
      scopes: ['table'],
      includeData: false,
    },
    resultSource: 'real',
    comparing: false,
    preflightResults: {},
    preflightRunningKey: null,
    toast: null,
  });
}

beforeEach(resetStore);
afterEach(() => {
  vi.unstubAllGlobals();
  resetStore();
});

describe('runPreflight(cardKey, cardItems)', () => {
  it('只把卡内 table 项传给主进程，结果写入 preflightResults[cardKey]', async () => {
    const api = stubApi(async () => ({ jsonContent: JSON.stringify(report) }));
    vi.stubGlobal('window', { sqldiff: api });
    const tableItem = diffItem({ objectType: 'table', sql: 'ALTER TABLE `t` ADD COLUMN c INT' });
    const viewItem = diffItem({ objectType: 'view', sql: 'CREATE VIEW v AS SELECT 1' });

    await useDesktopStore.getState().runPreflight('s1:r1', [tableItem, viewItem]);

    const call = vi.mocked(api.preflight.run).mock.calls[0][0] as { items: DiffItem[]; bId: string };
    expect(call.bId).toBe('n-staging');
    expect(call.items).toEqual([tableItem]);
    const s = useDesktopStore.getState();
    expect(s.preflightResults['s1:r1']).toEqual(report);
    expect(s.preflightResults['s2:r1']).toBeUndefined();
    expect(s.preflightRunningKey).toBeNull();
  });

  it('卡内无表级 DDL → 拒绝运行，不打 IPC', async () => {
    const api = stubApi(async () => ({ jsonContent: JSON.stringify(report) }));
    vi.stubGlobal('window', { sqldiff: api });

    await useDesktopStore.getState().runPreflight('s1:r1', [
      diffItem({ objectType: 'view', sql: 'CREATE VIEW v AS SELECT 1' }),
      diffItem({ objectType: 'data', dml: 'INSERT', sql: 'INSERT INTO `t` VALUES (1)' }),
    ]);

    expect(api.preflight.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('无可检查的表级 DDL');
    expect(useDesktopStore.getState().preflightResults).toEqual({});
  });

  it('结果来源非 real → 拒绝运行，不打 IPC', async () => {
    const api = stubApi(async () => ({ jsonContent: JSON.stringify(report) }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ resultSource: 'demo' });

    await useDesktopStore.getState().runPreflight('s1:r1', [
      diffItem({ objectType: 'table', sql: 'CREATE TABLE `t` (id INT)' }),
    ]);

    expect(api.preflight.run).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().toast).toContain('仅真实比较可运行 Preflight');
  });

  it('IPC 失败 → toast 消毒原因，runningKey 复位，不写结果', async () => {
    const api = stubApi(async () => {
      throw new Error("Error invoking remote method 'preflight.run': Error: preflight: boom");
    });
    vi.stubGlobal('window', { sqldiff: api });

    await useDesktopStore.getState().runPreflight('s1:r1', [
      diffItem({ objectType: 'table', sql: 'CREATE TABLE `t` (id INT)' }),
    ]);

    const s = useDesktopStore.getState();
    expect(s.preflightRunningKey).toBeNull();
    expect(s.preflightResults).toEqual({});
    expect(s.toast).toBe('Preflight 失败：preflight: boom');
  });

  it('已有 runningKey 时重复调用直接忽略', async () => {
    const api = stubApi(async () => ({ jsonContent: JSON.stringify(report) }));
    vi.stubGlobal('window', { sqldiff: api });
    useDesktopStore.setState({ preflightRunningKey: 'other:key' });

    await useDesktopStore.getState().runPreflight('s1:r1', [
      diffItem({ objectType: 'table', sql: 'CREATE TABLE `t` (id INT)' }),
    ]);

    expect(api.preflight.run).not.toHaveBeenCalled();
  });
});
