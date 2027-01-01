// P1-2 compare-run 快照来源单测（snapshot ↔ snapshot，无网络/无数据库）：
// - 与直接 compareRun 结果一致（同一引擎/方言）；
// - 跨引擎拒绝、数据 scope 拒绝（不假装无差异）、缺 visibility 保守收窄（无假 DROP）；
// - skipped 合并进 coverage、表过滤对快照侧生效；历史标签用快照名且不写节点 id。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareRun } from '../../src-core/compare';
import {
  SNAPSHOT_KIND,
  SNAPSHOT_NO_DATA_MESSAGE,
  SNAPSHOT_VERSION,
  serializeSnapshot,
  type SchemaSnapshot,
} from '../../src-core/snapshot';
import type { CompareRequest, NodeMeta } from '../../src-core/types';
import { runCompareRequest } from '../../src-main/compare-run';
import { snapshotFilePath } from '../../src-main/snapshots';
import { historyFilePath, saveNodes } from '../../src-main/store-json';
import type { Vault } from '../../src-main/vault';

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
const T_ORDERS = [
  'CREATE TABLE `orders` (',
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

function snap(over: Partial<SchemaSnapshot> = {}): SchemaSnapshot {
  return {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id: 'snap-a',
    name: 'A 快照',
    createdAt: '2026-12-31T00:00:00.000Z',
    engine: 'mysql',
    source: { nodeAlias: 'prod', database: 'dbA', host: '10.0.0.1', port: 3306 },
    metadata: {
      tables: { users: T_USERS_A, orders: T_ORDERS, new_table: T_NEW },
      views: {},
      procedures: {},
      functions: {},
    },
    visibility: { byDatabase: { dbA: 'full' }, reliable: true },
    skipped: [],
    ...over,
  };
}

const SNAP_A = snap();
const SNAP_B = snap({
  id: 'snap-b',
  name: 'B 快照',
  createdAt: '2026-12-31T00:05:00.000Z',
  source: { nodeAlias: 'staging', database: 'dbB', host: '10.0.0.2', port: 3306 },
  metadata: {
    tables: { users: T_USERS_B, orders: T_ORDERS, old_log: T_OLD },
    views: {},
    procedures: {},
    functions: {},
  },
  visibility: { byDatabase: { dbB: 'full' }, reliable: true },
});

const SCOPES = ['table', 'view', 'procedure', 'function'] as const;

let tmpDir: string;
const vault = { getNodeSecret: () => null } as unknown as Vault;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-compare-snap-'));
  saveNodes(tmpDir, [] as NodeMeta[]);
  writeSnap(SNAP_A);
  writeSnap(SNAP_B);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeSnap(s: SchemaSnapshot): void {
  const file = snapshotFilePath(tmpDir, s.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeSnapshot(s), 'utf8');
}

function req(over: Partial<CompareRequest> = {}): CompareRequest {
  return {
    aId: '',
    bId: '',
    aSource: { kind: 'snapshot', snapshotId: SNAP_A.id },
    bSource: { kind: 'snapshot', snapshotId: SNAP_B.id },
    scopes: [...SCOPES],
    ...over,
  };
}

describe('快照 ↔ 快照结构对比', () => {
  it('结果与直接 compareRun 一致；coverage/visibility/source 标注正确；历史写快照标签且无节点 id', async () => {
    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });

    const direct = compareRun(SNAP_A.metadata, SNAP_B.metadata, { dialect: 'mysql' });
    expect(result.items).toEqual(direct.items);
    expect(result.stats).toEqual(direct.stats);
    expect(result.source).toBe('real');
    expect(result.items.some((i) => i.objectName === 'new_table' && i.changeType === 'CREATE')).toBe(
      true,
    );
    expect(result.items.some((i) => i.objectName === 'old_log' && i.changeType === 'DROP')).toBe(
      true,
    );
    expect(
      result.items.some((i) => i.objectName === 'users' && i.changeType === 'CHANGE'),
    ).toBe(true);

    expect(result.coverage?.ok).toEqual({ table: 6, view: 0, procedure: 0, function: 0 });
    expect(result.coverage?.skipped).toEqual([]);
    expect(result.visibility).toEqual({ excluded: [], compared: 4, reliable: true });

    const history = JSON.parse(fs.readFileSync(historyFilePath(tmpDir), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      aAlias: '快照：A 快照',
      bAlias: '快照：B 快照',
      diffCount: direct.stats.ALL,
    });
    expect(history[0].aId).toBeUndefined();
    expect(history[0].bId).toBeUndefined();
  });

  it('同一快照 ↔ 自身：零差异（不拒绝，同节点才拒绝）', async () => {
    const result = await runCompareRequest(
      req({ bSource: { kind: 'snapshot', snapshotId: SNAP_A.id } }),
      { userDataDir: tmpDir, vault },
    );
    expect(result.items).toEqual([]);
    expect(result.stats.ALL).toBe(0);
    expect(result.visibility?.compared).toBe(3);
  });

  it('表过滤对快照侧同样生效（表名子串，只作用于表）', async () => {
    const result = await runCompareRequest(req({ tableFilter: 'users' }), {
      userDataDir: tmpDir,
      vault,
    });
    expect(result.items.every((i) => i.objectName === 'users')).toBe(true);
    expect(result.coverage?.ok.table).toBe(2);
  });

  it('skipped 合并进 coverage（快照携带的未检查对象不被静默吞掉）', async () => {
    writeSnap(
      snap({
        id: 'snap-a',
        skipped: [{ name: 'secret_view', objectType: 'view', reason: 'permission-denied' }],
      }),
    );
    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });
    expect(result.coverage?.skipped).toEqual([
      { name: 'secret_view', objectType: 'view', reason: 'permission-denied' },
    ]);
  });
});

describe('快照对比门禁', () => {
  it('跨引擎（MySQL 快照 ↔ PostgreSQL 快照）拒绝，同文案，不写历史', async () => {
    writeSnap(
      snap({
        id: 'snap-pg',
        name: 'PG',
        engine: 'postgres',
        source: { database: 'public' },
        visibility: { byDatabase: { public: 'full' }, reliable: true },
      }),
    );
    await expect(
      runCompareRequest(
        req({ bSource: { kind: 'snapshot', snapshotId: 'snap-pg' } }),
        { userDataDir: tmpDir, vault },
      ),
    ).rejects.toThrow('不支持跨引擎对比：MySQL ↔ PostgreSQL');
    expect(fs.existsSync(historyFilePath(tmpDir))).toBe(false);
  });

  it('含 data scope / includeData 且任一侧为快照 → 明确拒绝（不假装无差异）', async () => {
    await expect(
      runCompareRequest(req({ scopes: ['table', 'data'], includeData: true }), {
        userDataDir: tmpDir,
        vault,
      }),
    ).rejects.toThrow(SNAPSHOT_NO_DATA_MESSAGE);
    await expect(
      runCompareRequest(req({ includeData: true }), { userDataDir: tmpDir, vault }),
    ).rejects.toThrow(/快照对比暂不支持数据对比/);
    expect(fs.existsSync(historyFilePath(tmpDir))).toBe(false);
  });

  it('快照不存在、显式来源非法、缺来源均有可读错误', async () => {
    await expect(
      runCompareRequest(
        req({ bSource: { kind: 'snapshot', snapshotId: 'missing' } }),
        { userDataDir: tmpDir, vault },
      ),
    ).rejects.toThrow(/未找到快照/);
    await expect(
      runCompareRequest({ ...req(), aSource: { kind: 'bogus' } as never }, {
        userDataDir: tmpDir,
        vault,
      }),
    ).rejects.toThrow(/A 侧来源非法/);
    await expect(
      runCompareRequest({ aId: '', bId: '', scopes: [...SCOPES] }, { userDataDir: tmpDir, vault }),
    ).rejects.toThrow(/请先在 A \/ B 槽各放入一个节点或快照/);
  });
});

describe('快照缺失 visibility 的保守语义（不产生假 DROP）', () => {
  it('缺失 visibility → reliable:false + 交集收窄：单侧对象只列 excluded，无 CREATE/DROP', async () => {
    writeSnap(
      snap({
        id: 'snap-b',
        name: 'B 快照',
        source: { nodeAlias: 'staging', database: 'dbB' },
        metadata: {
          tables: { users: T_USERS_B, orders: T_ORDERS, old_log: T_OLD },
          views: {},
          procedures: {},
          functions: {},
        },
        visibility: undefined,
      }),
    );
    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });
    expect(result.visibility?.reliable).toBe(false);
    expect(result.visibility?.compared).toBe(2);
    expect(result.visibility?.excluded).toEqual(
      expect.arrayContaining([
        { name: 'new_table', objectType: 'table', side: 'a-only', reason: 'grant-invisible' },
        { name: 'old_log', objectType: 'table', side: 'b-only', reason: 'grant-invisible' },
      ]),
    );
    expect(result.items.every((i) => i.objectName === 'users')).toBe(true);
    expect(result.items.some((i) => i.objectName === 'old_log' && i.changeType === 'DROP')).toBe(
      false,
    );
    expect(result.items.some((i) => i.objectName === 'new_table' && i.changeType === 'CREATE')).toBe(
      false,
    );
  });

  it('两侧都缺失 visibility → 同样保守收窄并标记不可靠', async () => {
    writeSnap(snap({ id: 'snap-a', visibility: undefined }));
    writeSnap(
      snap({
        id: 'snap-b',
        name: 'B',
        metadata: {
          tables: { users: T_USERS_B },
          views: {},
          procedures: {},
          functions: {},
        },
        visibility: undefined,
      }),
    );
    // snap-b B 仅 users，A 有 users/orders/new_table → 交集仅 users
    const result = await runCompareRequest(req(), { userDataDir: tmpDir, vault });
    expect(result.visibility?.reliable).toBe(false);
    expect(result.visibility?.compared).toBe(1);
    expect(result.items.every((i) => i.objectName === 'users')).toBe(true);
  });
});
