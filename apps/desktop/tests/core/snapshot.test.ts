// P1-2 core snapshot 纯逻辑回归：严格校验（kind/version/engine/metadata/source/visibility/skipped）、
// 名称归一、标签/来源 helper、CompareSource 解析、敏感字段断言（无秘密）。

import { describe, expect, it } from 'vitest';
import {
  SNAPSHOT_KIND,
  SNAPSHOT_NAME_MAX_LENGTH,
  SNAPSHOT_NO_DATA_MESSAGE,
  SNAPSHOT_VERSION,
  assertSnapshotHasNoSecrets,
  compareSourceOfNode,
  compareSourceOfSlot,
  defaultSnapshotName,
  isSnapshotSource,
  normalizeSnapshotName,
  parseSnapshot,
  requestHasSnapshot,
  requestSourceOf,
  serializeSnapshot,
  snapshotLabel,
  snapshotMetaOf,
  snapshotSourceOf,
  type SchemaSnapshot,
} from '../../src-core/snapshot';

const TABLE_USERS = [
  'CREATE TABLE `users` (',
  '  `id` int NOT NULL,',
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');

export function validSnapshot(over: Partial<SchemaSnapshot> = {}): SchemaSnapshot {
  return {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id: 'snap-1',
    name: 'prod-2026-12-31',
    createdAt: '2026-12-31T00:00:00.000Z',
    engine: 'mysql',
    source: { nodeAlias: 'prod', database: 'shop', host: '10.0.0.1', port: 3306 },
    metadata: {
      tables: { users: TABLE_USERS },
      views: {},
      procedures: {},
      functions: {},
    },
    visibility: { byDatabase: { shop: 'full' }, reliable: true },
    skipped: [],
    ...over,
  };
}

describe('parseSnapshot 合法快照与往返', () => {
  it('serialize → parse 往返字段一致（白名单字段无损）', () => {
    const snap = validSnapshot({ serverVersion: '8.0.36' });
    const parsed = parseSnapshot(serializeSnapshot(snap));
    expect(parsed).toEqual(snap);
  });

  it('parse 接受 JSON 文本与对象；丢弃未知顶层/source 字段', () => {
    const snap = validSnapshot();
    const withExtra = {
      ...snap,
      extraTop: 'x',
      source: { ...snap.source, extraSource: 'y' },
    };
    const parsed = parseSnapshot(JSON.stringify(withExtra));
    expect(parsed).toEqual(snap);
    expect((parsed as unknown as Record<string, unknown>).extraTop).toBeUndefined();
    expect((parsed.source as unknown as Record<string, unknown>).extraSource).toBeUndefined();
  });

  it('支持三种引擎（mysql / mariadb / postgres）与缺省可选字段', () => {
    for (const engine of ['mysql', 'mariadb', 'postgres'] as const) {
      const parsed = parseSnapshot(validSnapshot({ engine, visibility: undefined, skipped: undefined }));
      expect(parsed.engine).toBe(engine);
      expect(parsed.visibility).toBeUndefined();
      expect(parsed.skipped).toBeUndefined();
    }
  });

  it('metadata 允许 null（未取到 DDL 的对象仍保留键）与 skipped 明细', () => {
    const snap = validSnapshot({
      metadata: {
        tables: { users: TABLE_USERS, broken: null },
        views: {},
        procedures: {},
        functions: {},
      },
      skipped: [{ name: 'broken', objectType: 'table', reason: 'permission-denied' }],
    });
    const parsed = parseSnapshot(snap);
    expect(parsed.metadata.tables.broken).toBeNull();
    expect(parsed.skipped).toEqual([
      { name: 'broken', objectType: 'table', reason: 'permission-denied' },
    ]);
  });
});

describe('parseSnapshot 严格校验与可读错误', () => {
  it('未知 kind → 格式无效并指出 kind', () => {
    expect(() => parseSnapshot({ ...validSnapshot(), kind: 'other-kind' })).toThrow(
      /快照文件格式无效：未知的 kind/,
    );
    expect(() => parseSnapshot({ ...validSnapshot(), kind: undefined })).toThrow(/缺少 kind/);
  });

  it('高版本与普通非法版本区分：高版本提示升级 SqlDiff', () => {
    expect(() => parseSnapshot({ ...validSnapshot(), version: 2 })).toThrow(
      /快照版本过高（v2），请升级 SqlDiff/,
    );
    expect(() => parseSnapshot({ ...validSnapshot(), version: 99 })).toThrow(/请升级 SqlDiff/);
    expect(() => parseSnapshot({ ...validSnapshot(), version: 0 })).toThrow(/不支持的版本/);
    expect(() => parseSnapshot({ ...validSnapshot(), version: '1' })).toThrow(/不支持的版本/);
  });

  it('损坏 JSON 文本 → JSON 解析失败；非对象顶层拒绝', () => {
    expect(() => parseSnapshot('{broken json')).toThrow(/快照文件格式无效：JSON 解析失败/);
    expect(() => parseSnapshot('[]')).toThrow(/顶层须为对象/);
    expect(() => parseSnapshot(null)).toThrow(/顶层须为对象/);
  });

  it('缺少 id / name / createdAt / source / metadata 均有明确错误', () => {
    expect(() => parseSnapshot({ ...validSnapshot(), id: '' })).toThrow(/缺少 id/);
    expect(() => parseSnapshot({ ...validSnapshot(), name: undefined })).toThrow(/缺少 name/);
    expect(() => parseSnapshot({ ...validSnapshot(), createdAt: '' })).toThrow(/缺少 createdAt/);
    expect(() => parseSnapshot({ ...validSnapshot(), source: undefined })).toThrow(/缺少 source/);
    expect(() => parseSnapshot({ ...validSnapshot(), metadata: undefined })).toThrow(/缺少元数据/);
  });

  it('metadata 类别缺失/值非法被拒绝', () => {
    const base = validSnapshot();
    expect(() =>
      parseSnapshot({
        ...base,
        metadata: { tables: {}, views: {}, procedures: {} },
      }),
    ).toThrow(/metadata\.functions/);
    expect(() =>
      parseSnapshot({
        ...base,
        metadata: { tables: { users: 42 }, views: {}, procedures: {}, functions: {} },
      }),
    ).toThrow(/metadata\.tables\.users/);
  });

  it('非法 engine 被拒绝（不做静默回落）', () => {
    expect(() => parseSnapshot({ ...validSnapshot(), engine: 'oracle' })).toThrow(/引擎非法/);
    expect(() => parseSnapshot({ ...validSnapshot(), engine: undefined })).toThrow(/引擎非法/);
  });

  it('source 字段类型校验', () => {
    expect(() =>
      parseSnapshot({ ...validSnapshot(), source: { database: 1 } }),
    ).toThrow(/source\.database/);
    expect(() =>
      parseSnapshot({ ...validSnapshot(), source: { database: 'shop', port: 70000 } }),
    ).toThrow(/source\.port/);
    expect(() =>
      parseSnapshot({ ...validSnapshot(), source: { database: 'shop', nodeAlias: 1 } }),
    ).toThrow(/source\.nodeAlias/);
  });

  it('visibility / skipped 字段非法被拒绝', () => {
    expect(() =>
      parseSnapshot({
        ...validSnapshot(),
        visibility: { byDatabase: { shop: 'weird' }, reliable: true },
      }),
    ).toThrow(/visibility/);
    expect(() =>
      parseSnapshot({
        ...validSnapshot(),
        visibility: { byDatabase: {}, reliable: 'yes' },
      }),
    ).toThrow(/visibility\.reliable/);
    expect(() =>
      parseSnapshot({
        ...validSnapshot(),
        skipped: [{ name: 'x', objectType: 'trigger', reason: 'unknown' }],
      }),
    ).toThrow(/skipped\[0\]\.objectType/);
    expect(() =>
      parseSnapshot({
        ...validSnapshot(),
        skipped: [{ name: 'x', objectType: 'table', reason: 'nope' }],
      }),
    ).toThrow(/skipped\[0\]\.reason/);
  });
});

describe('无秘密断言（快照绝不含凭据字段）', () => {
  it('source 或顶层含密码/私钥/口令/Token 字段 → 拒绝并指出字段名', () => {
    expect(() =>
      parseSnapshot({ ...validSnapshot(), source: { database: 'shop', password: 'p@ss' } }),
    ).toThrow(/快照包含敏感字段：source\.password/);
    expect(() =>
      parseSnapshot({ ...validSnapshot(), sshPassword: 'x' }),
    ).toThrow(/快照包含敏感字段：sshPassword/);
    expect(() =>
      parseSnapshot({ ...validSnapshot(), privateKey: '-----BEGIN' }),
    ).toThrow(/快照包含敏感字段：privateKey/);
    expect(() =>
      parseSnapshot({ ...validSnapshot(), passphrase: 'x' }),
    ).toThrow(/快照包含敏感字段：passphrase/);
  });

  it('assertSnapshotHasNoSecrets 对合法快照静默；序列化文本不含秘密字样', () => {
    const snap = validSnapshot();
    expect(() => assertSnapshotHasNoSecrets(snap)).not.toThrow();
    const text = serializeSnapshot(snap);
    expect(text).not.toMatch(/password|sshPassword|privateKey|passphrase|secret/i);
    expect(text).toContain(SNAPSHOT_KIND);
  });
});

describe('名称归一 / 标签 / meta / helper', () => {
  it('normalizeSnapshotName trim、去控制字符、非空、长度上限', () => {
    expect(normalizeSnapshotName('  prod-2026  ')).toBe('prod-2026');
    expect(normalizeSnapshotName('a\nb\tc\u0000d')).toBe('abcd');
    expect(() => normalizeSnapshotName('   ')).toThrow(/不能为空/);
    expect(() => normalizeSnapshotName(undefined)).toThrow(/不能为空/);
    expect(() => normalizeSnapshotName(42)).toThrow(/不能为空/);
    const max = 'x'.repeat(SNAPSHOT_NAME_MAX_LENGTH);
    expect(normalizeSnapshotName(max)).toBe(max);
    expect(() => normalizeSnapshotName('x'.repeat(SNAPSHOT_NAME_MAX_LENGTH + 1))).toThrow(
      /快照名称过长/,
    );
  });

  it('parseSnapshot 对名称同样归一（首尾空白/控制字符）', () => {
    const parsed = parseSnapshot({ ...validSnapshot(), name: '  snap\t' });
    expect(parsed.name).toBe('snap');
  });

  it('defaultSnapshotName：<alias>-<YYYYMMDD-HHmm>，超长截断且空 alias 兜底', () => {
    const d = new Date(2026, 11, 31, 9, 5, 0);
    expect(defaultSnapshotName('prod', d)).toBe('prod-20261231-0905');
    expect(defaultSnapshotName('   ', d)).toBe('snapshot-20261231-0905');
    expect(defaultSnapshotName('a'.repeat(100), d).length).toBe(SNAPSHOT_NAME_MAX_LENGTH);
  });

  it('snapshotLabel / snapshotSourceOf / snapshotMetaOf', () => {
    const snap = validSnapshot({
      metadata: {
        tables: { users: TABLE_USERS, broken: null },
        views: { v1: 'CREATE VIEW v1 AS SELECT 1' },
        procedures: { p1: 'CREATE PROCEDURE p1() BEGIN END' },
        functions: { f1: 'CREATE FUNCTION f1() RETURNS int RETURN 1' },
      },
      serverVersion: '8.0.36',
    });
    expect(snapshotLabel(snap)).toBe('快照：prod-2026-12-31');
    expect(snapshotSourceOf(snap)).toEqual({ kind: 'snapshot', snapshotId: 'snap-1' });
    expect(snapshotMetaOf(snap)).toEqual({
      id: 'snap-1',
      name: 'prod-2026-12-31',
      createdAt: '2026-12-31T00:00:00.000Z',
      engine: 'mysql',
      source: { nodeAlias: 'prod', database: 'shop', host: '10.0.0.1', port: 3306 },
      tableCount: 2,
      viewCount: 1,
      procedureCount: 1,
      functionCount: 1,
      sizeBytes: expect.any(Number),
      serverVersion: '8.0.36',
    });
    expect(snapshotMetaOf(snap).sizeBytes).toBeGreaterThan(0);
    expect(snapshotMetaOf(snap, 123).sizeBytes).toBe(123);
  });

  it('CompareSource helper：node/slot/snapshot/request 解析与快照检测', () => {
    expect(compareSourceOfNode('n1')).toEqual({ kind: 'node', nodeId: 'n1' });
    expect(compareSourceOfNode('')).toBeNull();
    expect(compareSourceOfSlot('node', 'n1', 's1')).toEqual({ kind: 'node', nodeId: 'n1' });
    expect(compareSourceOfSlot('snapshot', 'n1', 's1')).toEqual({
      kind: 'snapshot',
      snapshotId: 's1',
    });
    expect(compareSourceOfSlot('snapshot', 'n1', null)).toBeNull();
    expect(isSnapshotSource({ kind: 'snapshot', snapshotId: 's1' })).toBe(true);
    expect(isSnapshotSource({ kind: 'node', nodeId: 'n1' })).toBe(false);
    expect(isSnapshotSource(null)).toBe(false);

    expect(requestSourceOf({ aId: 'n1', bId: 'n2' }, 'A')).toEqual({
      kind: 'node',
      nodeId: 'n1',
    });
    expect(
      requestSourceOf(
        { aId: '', bId: 'n2', aSource: { kind: 'snapshot', snapshotId: 's1' } },
        'A',
      ),
    ).toEqual({ kind: 'snapshot', snapshotId: 's1' });
    // 显式来源非法不回退旧 aId（避免静默换来源）
    expect(requestSourceOf({ aId: 'n1', aSource: { kind: 'bogus' } }, 'A')).toBeNull();
    expect(requestSourceOf(null, 'A')).toBeNull();

    expect(requestHasSnapshot({ aSource: { kind: 'snapshot', snapshotId: 's1' }, bId: 'n2' })).toBe(
      true,
    );
    expect(requestHasSnapshot({ aId: 'n1', bId: 'n2' })).toBe(false);
    expect(requestHasSnapshot(null)).toBe(false);
    expect(SNAPSHOT_NO_DATA_MESSAGE).toContain('暂不支持数据对比');
  });
});
