// P1-2 快照 ↔ 实时库混合对比单测（mock 引擎适配器，不连接数据库）：
// - 仅实时侧建池/采集，快照侧完全本地读取；
// - 跨引擎 / 数据 scope 在建连前拒绝；
// - 快照缺 visibility 保守收窄；历史标签与 id 兼容；
// - 旧 aId/bId 调用路径保持可用（零回归）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineAdapter } from '../../src-main/engines';
import {
  SNAPSHOT_KIND,
  SNAPSHOT_NO_DATA_MESSAGE,
  SNAPSHOT_VERSION,
  serializeSnapshot,
  type SchemaSnapshot,
} from '../../src-core/snapshot';
import type { CompareRequest, NodeMeta, VisibilityAssessment } from '../../src-core/types';
import { runCompareRequest } from '../../src-main/compare-run';
import { getEngineAdapter } from '../../src-main/engines';
import { snapshotFilePath } from '../../src-main/snapshots';
import { historyFilePath, saveNodes } from '../../src-main/store-json';
import type { Vault } from '../../src-main/vault';

vi.mock('../../src-main/engines', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src-main/engines')>();
  return { ...actual, getEngineAdapter: vi.fn() };
});

const T_USERS_A = [
  'CREATE TABLE `users` (',
  '  `id` int NOT NULL,',
  '  `name` varchar(20) NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');
const T_USERS_B = [
  'CREATE TABLE `users` (',
  '  `id` int NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');
const T_NEW = [
  'CREATE TABLE `new_table` (',
  '  `id` int NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');
const T_OLD = [
  'CREATE TABLE `old_log` (',
  '  `id` int NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');

function node(over: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id: 'n-live',
    alias: 'B节点',
    host: '127.0.0.1',
    port: 3306,
    engine: 'mysql',
    user: 'target_user',
    database: 'dbLive',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: '2026-12-31T00:00:00.000Z',
    ...over,
  };
}

function snap(over: Partial<SchemaSnapshot> = {}): SchemaSnapshot {
  return {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id: 'snap-a',
    name: 'A 快照',
    createdAt: '2026-12-31T00:00:00.000Z',
    engine: 'mysql',
    source: { nodeAlias: 'prod', database: 'dbSnap', host: '10.0.0.1', port: 3306 },
    metadata: {
      tables: { users: T_USERS_A, new_table: T_NEW },
      views: {},
      procedures: {},
      functions: {},
    },
    visibility: { byDatabase: { dbSnap: 'full' }, reliable: true },
    skipped: [],
    ...over,
  };
}

interface FakeLive {
  adapter: EngineAdapter;
  createPool: ReturnType<typeof vi.fn>;
  fetchMetadata: ReturnType<typeof vi.fn>;
  assessVisibility: ReturnType<typeof vi.fn>;
  poolEnd: ReturnType<typeof vi.fn>;
}

function fakeAdapter(
  opts: {
    meta?: Record<string, string | null>;
    visibility?: VisibilityAssessment;
    skipped?: SchemaSnapshot['skipped'];
  } = {},
): FakeLive {
  const poolEnd = vi.fn(async () => undefined);
  const createPool = vi.fn(async () => ({ query: vi.fn(), end: poolEnd }));
  const fetchMetadata = vi.fn(async (_db: unknown, n: NodeMeta) => ({
    meta: {
      tables:
        opts.meta ??
        (n.database === 'dbLive'
          ? { users: T_USERS_B, old_log: T_OLD }
          : { users: T_USERS_A, new_table: T_NEW }),
      views: {},
      procedures: {},
      functions: {},
    },
    skipped: opts.skipped ?? [],
  }));
  const assessVisibility = vi.fn(
    async (_db: unknown, n: NodeMeta) =>
      opts.visibility ?? ({
        byDatabase: { [n.database]: 'full' },
        reliable: true,
      } as VisibilityAssessment),
  );
  const adapter = {
    engine: 'mysql',
    dialect: 'mysql',
    defaultPort: 3306,
    supportsPreflight: true,
    validateNode: () => undefined,
    createPool,
    testConnection: vi.fn(),
    fetchMetadata,
    assessVisibility,
    listTables: vi.fn(async () => []),
  } as unknown as EngineAdapter;
  return { adapter, createPool, fetchMetadata, assessVisibility, poolEnd };
}

let tmpDir: string;
const vault = { getNodeSecret: () => ({ password: 'secret-pw' }) } as unknown as Vault;

function writeSnap(s: SchemaSnapshot): void {
  const file = snapshotFilePath(tmpDir, s.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeSnapshot(s), 'utf8');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-compare-live-'));
  saveNodes(tmpDir, [node(), node({ id: 'n-a', alias: 'A节点', database: 'dbA' })]);
  writeSnap(snap());
  vi.mocked(getEngineAdapter).mockReset();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function req(over: Partial<CompareRequest> = {}): CompareRequest {
  return {
    aId: '',
    bId: 'n-live',
    aSource: { kind: 'snapshot', snapshotId: 'snap-a' },
    bSource: { kind: 'node', nodeId: 'n-live' },
    scopes: ['table', 'view', 'procedure', 'function'],
    ...over,
  };
}

describe('快照 ↔ 实时节点', () => {
  it('只对实时侧建池采集；结果/coverage/历史标签正确（快照无节点 id）', async () => {
    const live = fakeAdapter();
    vi.mocked(getEngineAdapter).mockReturnValue(live.adapter);

    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });

    expect(live.createPool).toHaveBeenCalledTimes(1);
    expect(live.createPool).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'n-live' }),
      { password: 'secret-pw' },
    );
    expect(live.fetchMetadata).toHaveBeenCalledTimes(1);
    expect(live.assessVisibility).toHaveBeenCalledTimes(1);
    expect(live.poolEnd).toHaveBeenCalledTimes(1);

    expect(result.source).toBe('real');
    expect(result.items.some((i) => i.objectName === 'users' && i.changeType === 'CHANGE')).toBe(
      true,
    );
    expect(result.items.some((i) => i.objectName === 'new_table' && i.changeType === 'CREATE')).toBe(
      true,
    );
    expect(result.items.some((i) => i.objectName === 'old_log' && i.changeType === 'DROP')).toBe(
      true,
    );
    expect(result.coverage?.ok.table).toBe(4);
    expect(result.visibility).toEqual({ excluded: [], compared: 3, reliable: true });

    const history = JSON.parse(fs.readFileSync(historyFilePath(tmpDir), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(history[0]).toMatchObject({
      aAlias: '快照：A 快照',
      bAlias: 'B节点',
      bId: 'n-live',
    });
    expect(history[0].aId).toBeUndefined();
  });

  it('快照缺 visibility → reliable:false 并收窄：不产生假 CREATE/DROP', async () => {
    writeSnap(snap({ visibility: undefined }));
    const live = fakeAdapter();
    vi.mocked(getEngineAdapter).mockReturnValue(live.adapter);

    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });
    expect(result.visibility?.reliable).toBe(false);
    expect(result.visibility?.compared).toBe(1);
    expect(result.visibility?.excluded).toEqual(
      expect.arrayContaining([
        { name: 'new_table', objectType: 'table', side: 'a-only', reason: 'grant-invisible' },
        { name: 'old_log', objectType: 'table', side: 'b-only', reason: 'grant-invisible' },
      ]),
    );
    expect(result.items.every((i) => i.objectName === 'users')).toBe(true);
    expect(result.items.some((i) => i.changeType === 'DROP' || i.changeType === 'CREATE')).toBe(
      false,
    );
  });

  it('快照 skipped + 实时 skipped 合并进 coverage', async () => {
    writeSnap(
      snap({
        skipped: [{ name: 'v_snap', objectType: 'view', reason: 'permission-denied' }],
      }),
    );
    const live = fakeAdapter({
      skipped: [{ name: 'f_live', objectType: 'function', reason: 'unknown' }],
    });
    vi.mocked(getEngineAdapter).mockReturnValue(live.adapter);
    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });
    expect(result.coverage?.skipped).toEqual(
      expect.arrayContaining([
        { name: 'v_snap', objectType: 'view', reason: 'permission-denied' },
        { name: 'f_live', objectType: 'function', reason: 'unknown' },
      ]),
    );
  });

  it('跨引擎（MySQL 快照 ↔ PostgreSQL 节点）在建连/取适配器前拒绝', async () => {
    await expect(
      runCompareRequest(
        req({ bSource: { kind: 'node', nodeId: 'n-pg' } }),
        { userDataDir: tmpDir, vault },
      ),
    ).rejects.toThrow(/B 槽节点不存在/);
    saveNodes(tmpDir, [
      node({ id: 'n-pg', alias: 'PG节点', engine: 'postgres', port: 5432, database: 'public' }),
    ]);
    await expect(
      runCompareRequest(
        req({ bSource: { kind: 'node', nodeId: 'n-pg' } }),
        { userDataDir: tmpDir, vault },
      ),
    ).rejects.toThrow('不支持跨引擎对比：MySQL ↔ PostgreSQL');
    expect(getEngineAdapter).not.toHaveBeenCalled();
    expect(fs.existsSync(historyFilePath(tmpDir))).toBe(false);
  });

  it('含 data scope 时在取适配器/建连前拒绝', async () => {
    await expect(
      runCompareRequest(req({ scopes: ['table', 'data'], includeData: true }), {
        userDataDir: tmpDir,
        vault,
      }),
    ).rejects.toThrow(SNAPSHOT_NO_DATA_MESSAGE);
    expect(getEngineAdapter).not.toHaveBeenCalled();
  });

  it('显式来源非法直接拒绝（不回退 aId/bId）', async () => {
    await expect(
      runCompareRequest({ ...req(), bSource: { kind: 'node', nodeId: '' } as never }, {
        userDataDir: tmpDir,
        vault,
      }),
    ).rejects.toThrow(/B 侧来源非法/);
  });
});

describe('旧 aId/bId 节点 ↔ 节点路径零回归', () => {
  it('旧请求仍按节点来源建两个池并产出真实结果与历史 id', async () => {
    const live = fakeAdapter();
    vi.mocked(getEngineAdapter).mockReturnValue(live.adapter);
    const legacy: CompareRequest = {
      aId: 'n-a',
      bId: 'n-live',
      scopes: ['table', 'view', 'procedure', 'function'],
    };
    const result = await runCompareRequest(legacy, { userDataDir: tmpDir, vault });
    expect(live.createPool).toHaveBeenCalledTimes(2);
    expect(live.poolEnd).toHaveBeenCalledTimes(2);
    expect(result.stats.ALL).toBeGreaterThan(0);
    const history = JSON.parse(fs.readFileSync(historyFilePath(tmpDir), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(history[0]).toMatchObject({
      aAlias: 'A节点',
      bAlias: 'B节点',
      aId: 'n-a',
      bId: 'n-live',
    });
  });

  it('旧请求同一节点仍拒绝（同文案不变）', async () => {
    await expect(
      runCompareRequest(
        { aId: 'n-live', bId: 'n-live', scopes: ['table'] },
        { userDataDir: tmpDir, vault },
      ),
    ).rejects.toThrow('compare: A / B 不能是同一节点（交换方向请用 ⇄ 交换）');
  });
});
