// P1-2 主进程快照存储/采集单测（临时 userData 目录 + fake adapter，无真实数据库）：
// capture/list/get/rename/remove/import、原子写、损坏/高版本文件安全跳过、无秘密落盘、错误可读。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineAdapter } from '../../src-main/engines';
import { saveNodes } from '../../src-main/store-json';
import {
  captureSnapshot,
  getSnapshot,
  importSnapshot,
  listSnapshots,
  removeSnapshot,
  renameSnapshot,
  snapshotFilePath,
  snapshotsDir,
  type SnapshotContext,
} from '../../src-main/snapshots';
import {
  SNAPSHOT_KIND,
  SNAPSHOT_VERSION,
  parseSnapshot,
  serializeSnapshot,
  type SchemaSnapshot,
} from '../../src-core/snapshot';
import type { NodeMeta } from '../../src-core/types';

const TABLE_USERS = [
  'CREATE TABLE `users` (',
  '  `id` int NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');

function node(over: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id: 'n1',
    alias: 'prod',
    host: '10.0.0.1',
    port: 3306,
    engine: 'mysql',
    user: 'dbuser',
    database: 'shop',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: '2026-12-31T00:00:00.000Z',
    ...over,
  };
}

function snapshot(over: Partial<SchemaSnapshot> = {}): SchemaSnapshot {
  return {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id: 'snap-1',
    name: 'prod-2026-12-31',
    createdAt: '2026-12-31T00:00:00.000Z',
    engine: 'mysql',
    source: { nodeAlias: 'prod', database: 'shop', host: '10.0.0.1', port: 3306 },
    metadata: { tables: { users: TABLE_USERS }, views: {}, procedures: {}, functions: {} },
    visibility: { byDatabase: { shop: 'full' }, reliable: true },
    skipped: [],
    ...over,
  };
}

let tmpDir: string;
let ctx: SnapshotContext;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-snapshots-'));
  ctx = { userDataDir: tmpDir, vault: { getNodeSecret: () => ({ password: 'p@ssw0rd-SECRET', privateKey: 'KEY-SECRET' }) } };
  saveNodes(tmpDir, [node()]);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeRaw(id: string, content: string): string {
  const file = snapshotFilePath(tmpDir, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

describe('创建快照 capture', () => {
  it('从节点采集：只读元数据 + 可见性，落盘路径/字段正确，无秘密且池被关闭', async () => {
    const poolEnd = vi.fn(async () => undefined);
    const adapter = {
      engine: 'mysql',
      dialect: 'mysql',
      defaultPort: 3306,
      supportsPreflight: true,
      validateNode: () => undefined,
      createPool: vi.fn(async () => ({ query: vi.fn(), end: poolEnd })),
      testConnection: vi.fn(),
      fetchMetadata: vi.fn(async () => ({
        meta: { tables: { users: TABLE_USERS, broken: null }, views: {}, procedures: {}, functions: {} },
        skipped: [{ name: 'broken', objectType: 'table' as const, reason: 'permission-denied' as const }],
      })),
      assessVisibility: vi.fn(async () => ({
        byDatabase: { shop: 'full' as const },
        reliable: true,
      })),
      listTables: vi.fn(),
    } as unknown as EngineAdapter;

    const snap = await captureSnapshot(
      ctx,
      { nodeId: 'n1', name: '  prod-snap  ', tableFilter: 'us' },
      { adapter, now: () => new Date('2026-12-31T01:02:03.000Z'), newId: () => 'fixed-id' },
    );

    expect(adapter.createPool).toHaveBeenCalledTimes(1);
    expect(adapter.fetchMetadata).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'n1' }),
      { tableFilter: 'us', concurrency: 10 },
    );
    expect(adapter.assessVisibility).toHaveBeenCalledTimes(1);
    expect(poolEnd).toHaveBeenCalledTimes(1);
    expect(snap.id).toBe('fixed-id');
    expect(snap.name).toBe('prod-snap');
    expect(snap.createdAt).toBe('2026-12-31T01:02:03.000Z');
    expect(snap.engine).toBe('mysql');
    expect(snap.source).toEqual({
      nodeAlias: 'prod',
      database: 'shop',
      host: '10.0.0.1',
      port: 3306,
    });
    expect(snap.skipped).toEqual([{ name: 'broken', objectType: 'table', reason: 'permission-denied' }]);
    expect(snap.visibility).toEqual({ byDatabase: { shop: 'full' }, reliable: true });

    const file = snapshotFilePath(tmpDir, 'fixed-id');
    expect(fs.existsSync(file)).toBe(true);
    const text = fs.readFileSync(file, 'utf8');
    for (const secret of ['p@ssw0rd-SECRET', 'KEY-SECRET', 'password', 'privateKey', 'dbuser']) {
      expect(text).not.toContain(secret);
    }
    expect(parseSnapshot(text)).toEqual(snap);
    // 原子写不残留 tmp
    const leftovers = fs.readdirSync(snapshotsDir(tmpDir)).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('采集失败（fetchMetadata 抛错）不写文件且仍关闭池', async () => {
    const poolEnd = vi.fn(async () => undefined);
    const adapter = {
      engine: 'mysql',
      dialect: 'mysql',
      defaultPort: 3306,
      supportsPreflight: true,
      validateNode: () => undefined,
      createPool: vi.fn(async () => ({ query: vi.fn(), end: poolEnd })),
      testConnection: vi.fn(),
      fetchMetadata: vi.fn(async () => {
        throw new Error('连接失败');
      }),
      assessVisibility: vi.fn(async () => ({ byDatabase: {}, reliable: false })),
      listTables: vi.fn(),
    } as unknown as EngineAdapter;

    await expect(
      captureSnapshot(ctx, { nodeId: 'n1', name: 'x' }, { adapter, newId: () => 'nope' }),
    ).rejects.toThrow('连接失败');
    expect(poolEnd).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(snapshotFilePath(tmpDir, 'nope'))).toBe(false);
  });

  it('名称非法、节点不存在、缺少节点 id 均给出可读错误', async () => {
    const adapter = {} as EngineAdapter;
    await expect(
      captureSnapshot(ctx, { nodeId: 'n1', name: '   ' }, { adapter }),
    ).rejects.toThrow(/快照名称不能为空/);
    await expect(
      captureSnapshot(ctx, { nodeId: 'n1', name: 'x'.repeat(81) }, { adapter }),
    ).rejects.toThrow(/快照名称过长/);
    await expect(
      captureSnapshot(ctx, { nodeId: 'missing', name: 'ok' }, { adapter }),
    ).rejects.toThrow(/未找到节点/);
    await expect(
      captureSnapshot(ctx, { nodeId: '', name: 'ok' }, { adapter }),
    ).rejects.toThrow(/缺少节点 id/);
  });

  it('PostgreSQL 节点使用 postgres 引擎标识（engine 来自节点）', async () => {
    saveNodes(tmpDir, [node({ id: 'pg1', alias: 'pg-prod', engine: 'postgres', port: 5432, database: 'public' })]);
    const adapter = {
      engine: 'postgres',
      dialect: 'postgres',
      defaultPort: 5432,
      supportsPreflight: false,
      validateNode: () => undefined,
      createPool: vi.fn(async () => ({ query: vi.fn(), end: async () => undefined })),
      testConnection: vi.fn(),
      fetchMetadata: vi.fn(async () => ({
        meta: { tables: { t: 'CREATE TABLE t (id int)' }, views: {}, procedures: {}, functions: {} },
        skipped: [],
      })),
      assessVisibility: vi.fn(async () => ({ byDatabase: { public: 'full' }, reliable: true })),
      listTables: vi.fn(),
    } as unknown as EngineAdapter;
    const snap = await captureSnapshot(
      ctx,
      { nodeId: 'pg1', name: 'pg-snap' },
      { adapter, newId: () => 'pg-snap-id' },
    );
    expect(snap.engine).toBe('postgres');
    expect(snap.source.database).toBe('public');
  });
});

describe('列表 listSnapshots', () => {
  it('目录不存在返回空列表；损坏/高版本/非法文件跳过并计数，不覆盖', () => {
    expect(listSnapshots({ userDataDir: path.join(tmpDir, 'none') })).toEqual({
      items: [],
      corruptCount: 0,
    });

    writeRaw('s-good', serializeSnapshot(snapshot({ id: 's-good', name: 'good', createdAt: '2026-12-30T00:00:00.000Z' })));
    writeRaw('s-new', serializeSnapshot(snapshot({ id: 's-new', name: 'new', createdAt: '2026-12-31T00:00:00.000Z' })));
    writeRaw('s-corrupt', '{not json');
    writeRaw('s-high', JSON.stringify({ ...snapshot({ id: 's-high' }), version: 9 }));
    writeRaw('s-kind', JSON.stringify({ ...snapshot({ id: 's-kind' }), kind: 'nope' }));

    const res = listSnapshots({ userDataDir: tmpDir });
    expect(res.corruptCount).toBe(3);
    expect(res.items.map((m) => m.id)).toEqual(['s-new', 's-good']);
    expect(res.items[0]).toEqual({
      id: 's-new',
      name: 'new',
      createdAt: '2026-12-31T00:00:00.000Z',
      engine: 'mysql',
      source: { nodeAlias: 'prod', database: 'shop', host: '10.0.0.1', port: 3306 },
      tableCount: 1,
      viewCount: 0,
      procedureCount: 0,
      functionCount: 0,
      sizeBytes: expect.any(Number),
    });
    // 损坏文件未被覆盖或删除
    expect(fs.existsSync(snapshotFilePath(tmpDir, 's-corrupt'))).toBe(true);
    expect(fs.existsSync(snapshotFilePath(tmpDir, 's-high'))).toBe(true);
  });
});

describe('get / rename / remove', () => {
  it('get 返回完整快照；不存在或非法 id 给出可读错误', () => {
    writeRaw('s1', serializeSnapshot(snapshot({ id: 's1' })));
    expect(getSnapshot(ctx, 's1').name).toBe('prod-2026-12-31');
    expect(() => getSnapshot(ctx, 'missing')).toThrow(/未找到快照/);
    expect(() => getSnapshot(ctx, '../escape')).toThrow(/非法的快照 id/);
  });

  it('高版本快照 get 提示升级；损坏文件提示格式无效', () => {
    writeRaw('s-high', JSON.stringify({ ...snapshot({ id: 's-high' }), version: 5 }));
    writeRaw('s-bad', '{oops');
    expect(() => getSnapshot(ctx, 's-high')).toThrow(/请升级 SqlDiff/);
    expect(() => getSnapshot(ctx, 's-bad')).toThrow(/JSON 解析失败/);
  });

  it('rename 只改名称、保留 id/文件，名称非法不改动', () => {
    writeRaw('s1', serializeSnapshot(snapshot({ id: 's1', name: 'old' })));
    const renamed = renameSnapshot(ctx, 's1', '  new-name  ');
    expect(renamed.id).toBe('s1');
    expect(renamed.name).toBe('new-name');
    expect(getSnapshot(ctx, 's1').name).toBe('new-name');
    expect(() => renameSnapshot(ctx, 's1', '')).toThrow(/快照名称不能为空/);
    expect(getSnapshot(ctx, 's1').name).toBe('new-name');
    expect(() => renameSnapshot(ctx, 'missing', 'x')).toThrow(/未找到快照/);
  });

  it('remove 删除文件并返回 true；再次删除返回 false；不影响其它快照', () => {
    writeRaw('s1', serializeSnapshot(snapshot({ id: 's1' })));
    writeRaw('s2', serializeSnapshot(snapshot({ id: 's2' })));
    expect(removeSnapshot(ctx, 's1')).toBe(true);
    expect(fs.existsSync(snapshotFilePath(tmpDir, 's1'))).toBe(false);
    expect(removeSnapshot(ctx, 's1')).toBe(false);
    expect(fs.existsSync(snapshotFilePath(tmpDir, 's2'))).toBe(true);
  });
});

describe('导入 importSnapshot', () => {
  it('合法文档写入并可解析；id 冲突时生成新 id 不覆盖已有文件', () => {
    writeRaw('snap-1', serializeSnapshot(snapshot({ id: 'snap-1', name: 'existing' })));
    const imported = importSnapshot(ctx, snapshot({ id: 'snap-1', name: 'imported' }), {
      newId: () => 'snap-new',
    });
    expect(imported.id).toBe('snap-new');
    expect(getSnapshot(ctx, 'snap-1').name).toBe('existing');
    expect(getSnapshot(ctx, 'snap-new').name).toBe('imported');
    expect(listSnapshots(ctx).items.map((m) => m.id).sort()).toEqual(['snap-1', 'snap-new']);
  });

  it('非法 id 字符生成新 id；非法文档/高版本/带敏感字段拒绝', () => {
    const imported = importSnapshot(ctx, snapshot({ id: '../evil', name: 'safe' }), {
      newId: () => 'regenerated',
    });
    expect(imported.id).toBe('regenerated');
    expect(fs.existsSync(path.join(tmpDir, 'evil.json'))).toBe(false);

    expect(() => importSnapshot(ctx, '{bad')).toThrow(/JSON 解析失败/);
    expect(() => importSnapshot(ctx, { ...snapshot(), version: 2 })).toThrow(/请升级 SqlDiff/);
    expect(() =>
      importSnapshot(ctx, { ...snapshot(), source: { database: 'shop', password: 'x' } }),
    ).toThrow(/敏感字段/);
    expect(listSnapshots(ctx).items.map((m) => m.id)).toEqual(['regenerated']);
  });
});
