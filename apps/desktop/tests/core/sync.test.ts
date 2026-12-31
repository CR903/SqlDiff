// 配置同步纯逻辑（src-core/sync.ts）单测：schema 校验、序列化往返、条目级合并、
// tombstone、同步项开关、变更计数、prune 与本地快照归一化。

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SYNC_ITEMS,
  SYNC_COLLECTIONS,
  SYNC_SCHEMA,
  SYNC_VERSION,
  countChanges,
  createEmptySyncDocument,
  diffDocuments,
  isSyncCollectionEnabled,
  mergeSyncDocuments,
  normalizeSyncItemFlags,
  parseLocalSyncSnapshot,
  parseSyncDocument,
  pruneTombstones,
  serializeSyncDocument,
  stableStringify,
  type SyncDocument,
  type SyncItemFlags,
} from '../../src-core/sync';

const ALL_ON: SyncItemFlags = {
  nodes: true,
  nodeGroups: true,
  scenarios: true,
  appearance: true,
  preflightHistory: true,
  secrets: true,
};

function doc(
  collections: SyncDocument['collections'],
  deviceId = 'dev-local',
  generatedAt = '2026-12-31T00:00:00.000Z',
): SyncDocument {
  return {
    schema: SYNC_SCHEMA,
    version: SYNC_VERSION,
    deviceId,
    generatedAt,
    collections,
  };
}

describe('stableStringify', () => {
  it('对象键排序、undefined 字段丢弃、数组保持顺序', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}',
    );
    expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    expect(stableStringify(undefined)).toBe('null');
  });
});

describe('parseSyncDocument / serializeSyncDocument', () => {
  it('序列化往返保持文档与条目', () => {
    const d = doc({
      nodes: { n1: { updatedAt: '2026-12-31T01:00:00.000Z', value: { id: 'n1', alias: 'a' } } },
      appearance: { current: { updatedAt: '2026-12-31T01:00:00.000Z', value: { themeMode: 'dark', accent: '#3b82f6' } } },
    });
    const raw = serializeSyncDocument(d);
    const parsed = parseSyncDocument(JSON.parse(raw));
    expect(parsed.schema).toBe(SYNC_SCHEMA);
    expect(parsed.version).toBe(1);
    expect(parsed.collections.nodes?.n1.value).toEqual({ id: 'n1', alias: 'a' });
    expect(serializeSyncDocument(parsed)).toBe(raw);
  });

  it('接受 JSON 字符串输入', () => {
    const text = JSON.stringify({ schema: SYNC_SCHEMA, version: 1, collections: {} });
    expect(parseSyncDocument(text).collections).toEqual({});
  });

  it('collections 缺失容错为空；未知集合与未知字段丢弃', () => {
    const parsed = parseSyncDocument({
      schema: SYNC_SCHEMA,
      version: 1,
      deviceId: 'd',
      generatedAt: 't',
      unknownTop: 'x',
      collections: {
        nodes: { a: { updatedAt: 't1', value: { x: 1 }, extraField: 'drop' } },
        unknownCollection: { a: { updatedAt: 't', value: 1 } },
      },
    });
    expect(Object.keys(parsed.collections)).toEqual(['nodes']);
    expect(parsed.collections.nodes?.a).toEqual({ updatedAt: 't1', value: { x: 1 } });
    expect(Object.keys(parseSyncDocument({ schema: SYNC_SCHEMA, version: 1 }).collections)).toEqual([]);
  });

  it('拒绝非法 JSON / 非对象 / 未知 schema', () => {
    expect(() => parseSyncDocument('{bad')).toThrow('同步数据不是合法 JSON');
    expect(() => parseSyncDocument(null)).toThrow('同步数据格式非法');
    expect(() => parseSyncDocument([])).toThrow('同步数据格式非法');
    expect(() => parseSyncDocument({ schema: 'other', version: 1 })).toThrow('schema 不受支持');
  });

  it('version > 1 提示升级；version 非法或 < 1 报错', () => {
    expect(() => parseSyncDocument({ schema: SYNC_SCHEMA, version: 2 })).toThrow('请先升级');
    expect(() => parseSyncDocument({ schema: SYNC_SCHEMA, version: 0 })).toThrow('版本号非法');
    expect(() => parseSyncDocument({ schema: SYNC_SCHEMA, version: 1.5 })).toThrow('版本号非法');
    expect(() => parseSyncDocument({ schema: SYNC_SCHEMA, version: '1' })).toThrow('版本号非法');
  });

  it('校验条目结构：缺 updatedAt / 缺 value 与 deleted / deleted 非 true 报错，tombstone 合法', () => {
    const wrap = (entry: unknown) => ({
      schema: SYNC_SCHEMA,
      version: 1,
      collections: { nodes: { n1: entry } },
    });
    expect(() => parseSyncDocument(wrap({ value: 1 }))).toThrow('缺少 updatedAt');
    expect(() => parseSyncDocument(wrap({ updatedAt: '', value: 1 }))).toThrow('缺少 updatedAt');
    expect(() => parseSyncDocument(wrap({ updatedAt: 't' }))).toThrow('缺少 value 或 deleted');
    expect(() => parseSyncDocument(wrap({ updatedAt: 't', deleted: false }))).toThrow('deleted 字段非法');
    expect(() => parseSyncDocument(wrap({ updatedAt: 't', deleted: 'yes' }))).toThrow('deleted 字段非法');
    expect(() => parseSyncDocument(wrap('bad'))).toThrow('条目非法');
    const ok = parseSyncDocument(wrap({ updatedAt: 't', deleted: true, value: 1 }));
    expect(ok.collections.nodes?.n1).toEqual({ updatedAt: 't', deleted: true });
    expect(() => parseSyncDocument({ schema: SYNC_SCHEMA, version: 1, collections: [] })).toThrow('collections 字段非法');
    expect(() =>
      parseSyncDocument({ schema: SYNC_SCHEMA, version: 1, collections: { nodes: [] } }),
    ).toThrow('集合非法');
  });
});

describe('normalizeSyncItemFlags / isSyncCollectionEnabled', () => {
  it('默认值：节点/分组/场景/外观开，Preflight 历史与秘密关', () => {
    expect(DEFAULT_SYNC_ITEMS).toEqual({
      nodes: true,
      nodeGroups: true,
      scenarios: true,
      appearance: true,
      preflightHistory: false,
      secrets: false,
    });
    expect(normalizeSyncItemFlags(undefined)).toEqual(DEFAULT_SYNC_ITEMS);
    expect(normalizeSyncItemFlags({ preflightHistory: true, nodes: 'x' })).toEqual({
      ...DEFAULT_SYNC_ITEMS,
      preflightHistory: true,
    });
    expect(normalizeSyncItemFlags({ nodes: false }, DEFAULT_SYNC_ITEMS).nodes).toBe(false);
  });

  it('selectedScenarios 跟随 scenarios 开关', () => {
    const flags = { ...DEFAULT_SYNC_ITEMS, scenarios: false };
    expect(isSyncCollectionEnabled('scenarios', flags)).toBe(false);
    expect(isSyncCollectionEnabled('selectedScenarios', flags)).toBe(false);
    expect(isSyncCollectionEnabled('selectedScenarios', DEFAULT_SYNC_ITEMS)).toBe(true);
    expect(isSyncCollectionEnabled('secrets', DEFAULT_SYNC_ITEMS)).toBe(false);
    expect(isSyncCollectionEnabled('preflightHistory', DEFAULT_SYNC_ITEMS)).toBe(false);
    for (const c of SYNC_COLLECTIONS) {
      expect(isSyncCollectionEnabled(c, ALL_ON)).toBe(true);
    }
  });
});

describe('mergeSyncDocuments', () => {
  it('仅一侧存在取该侧；时间新者胜；时间相同取远端', () => {
    const local = doc({
      nodes: {
        localOnly: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'localOnly' } },
        newerLocal: { updatedAt: '2026-12-31T10:00:00.000Z', value: { v: 'local' } },
        newerRemote: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'local' } },
        tie: { updatedAt: '2026-06-01T00:00:00.000Z', value: { v: 'local' } },
        badTimes: { updatedAt: 'not-a-date', value: { v: 'local' } },
      },
    });
    const remote = doc(
      {
        nodes: {
          remoteOnly: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'remoteOnly' } },
          newerLocal: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'remote' } },
          newerRemote: { updatedAt: '2026-12-31T10:00:00.000Z', value: { v: 'remote' } },
          tie: { updatedAt: '2026-06-01T00:00:00.000Z', value: { v: 'remote' } },
          badTimes: { updatedAt: 'also-bad', value: { v: 'remote' } },
        },
      },
      'dev-remote',
    );
    const merged = mergeSyncDocuments(local, remote, ALL_ON, '2026-12-31T12:00:00.000Z');
    const nodes = merged.collections.nodes ?? {};
    expect(nodes.localOnly?.value).toEqual({ v: 'localOnly' });
    expect(nodes.remoteOnly?.value).toEqual({ v: 'remoteOnly' });
    expect(nodes.newerLocal?.value).toEqual({ v: 'local' });
    expect(nodes.newerRemote?.value).toEqual({ v: 'remote' });
    expect(nodes.tie?.value).toEqual({ v: 'remote' });
    expect(nodes.badTimes?.value).toEqual({ v: 'remote' });
    expect(Object.keys(nodes)).toEqual([
      'localOnly',
      'newerLocal',
      'newerRemote',
      'tie',
      'badTimes',
      'remoteOnly',
    ]);
    expect(merged.deviceId).toBe('dev-local');
    expect(merged.generatedAt).toBe('2026-12-31T12:00:00.000Z');
  });

  it('tombstone 覆盖旧值，旧值不能复活 tombstone', () => {
    const local = doc({
      nodes: {
        deletedByRemote: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 1 } },
        deletedLocally: { updatedAt: '2026-12-01T00:00:00.000Z', deleted: true },
      },
    });
    const remote = doc({
      nodes: {
        deletedByRemote: { updatedAt: '2026-12-01T00:00:00.000Z', deleted: true },
        deletedLocally: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 2 } },
      },
    });
    const merged = mergeSyncDocuments(local, remote, ALL_ON);
    expect(merged.collections.nodes?.deletedByRemote).toEqual({
      updatedAt: '2026-12-01T00:00:00.000Z',
      deleted: true,
    });
    expect(merged.collections.nodes?.deletedLocally).toEqual({
      updatedAt: '2026-12-01T00:00:00.000Z',
      deleted: true,
    });
  });

  it('未启用集合保留远端原样，不参与合并', () => {
    const local = doc({
      nodes: { n1: { updatedAt: '2026-12-31T00:00:00.000Z', value: { v: 'local' } } },
      preflightHistory: { p1: { updatedAt: '2026-12-31T00:00:00.000Z', value: { id: 'p1' } } },
    });
    const remote = doc({
      nodes: { n1: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'remote' } } },
      preflightHistory: { old: { updatedAt: '2025-01-01T00:00:00.000Z', value: { id: 'old' } } },
    });
    const flags: SyncItemFlags = { ...ALL_ON, preflightHistory: false };
    const merged = mergeSyncDocuments(local, remote, flags);
    expect(merged.collections.nodes?.n1.value).toEqual({ v: 'local' });
    expect(merged.collections.preflightHistory).toEqual({
      old: { updatedAt: '2025-01-01T00:00:00.000Z', value: { id: 'old' } },
    });
  });

  it('未启用集合远端不存在时不出现在合并结果；本地集合被丢弃', () => {
    const local = doc({
      secrets: { current: { updatedAt: '2026-01-01T00:00:00.000Z', value: { x: 1 } } },
    });
    const remote = doc({});
    const merged = mergeSyncDocuments(local, remote, { ...ALL_ON, secrets: false });
    expect(merged.collections.secrets).toBeUndefined();
  });

  it('不修改输入文档（深拷贝）', () => {
    const local = doc({
      nodes: { n1: { updatedAt: '2026-12-31T00:00:00.000Z', value: { nested: { a: 1 } } } },
    });
    const merged = mergeSyncDocuments(local, doc({}), ALL_ON);
    (merged.collections.nodes?.n1.value as { nested: { a: number } }).nested.a = 9;
    expect((local.collections.nodes?.n1.value as { nested: { a: number } }).nested.a).toBe(1);
  });
});

describe('countChanges / diffDocuments', () => {
  const remote = doc(
    {
      nodes: {
        same: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 1 } },
        remoteOnly: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'r' } },
        conflictLocalWins: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'old' } },
        conflictRemoteWins: { updatedAt: '2026-12-31T00:00:00.000Z', value: { v: 'new-r' } },
      },
    },
    'dev-remote',
  );

  const local = doc({
    nodes: {
      same: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 1 } },
      localNew: { updatedAt: '2026-12-31T00:00:00.000Z', value: { v: 'l' } },
      conflictLocalWins: { updatedAt: '2026-12-31T00:00:00.000Z', value: { v: 'new-l' } },
      conflictRemoteWins: { updatedAt: '2026-01-01T00:00:00.000Z', value: { v: 'old-l' } },
    },
  });
  const merged = mergeSyncDocuments(local, remote, ALL_ON);

  it('统计 pushed / pulled / conflicts', () => {
    const counts = countChanges(local, merged, remote);
    expect(counts.pushed).toBe(2); // localNew + conflictLocalWins
    expect(counts.pulled).toBe(2); // remoteOnly + conflictRemoteWins
    expect(counts.conflicts).toBe(2); // 两个冲突条目
  });

  it('无差异时计数全 0', () => {
    const counts = countChanges(local, local, local);
    expect(counts).toEqual({ pushed: 0, pulled: 0, conflicts: 0 });
  });

  it('diffDocuments 报告 added / removed / updated', () => {
    const before = doc({
      nodes: {
        same: { updatedAt: 't', value: 1 },
        changed: { updatedAt: 't', value: 1 },
        removed: { updatedAt: 't', value: 1 },
      },
    });
    const after = doc({
      nodes: {
        same: { updatedAt: 't', value: 1 },
        changed: { updatedAt: 't', value: 2 },
        added: { updatedAt: 't', value: 1 },
      },
    });
    const changes = diffDocuments(before, after);
    expect(changes).toEqual([
      { collection: 'nodes', id: 'changed', kind: 'updated' },
      { collection: 'nodes', id: 'removed', kind: 'removed' },
      { collection: 'nodes', id: 'added', kind: 'added' },
    ]);
  });
});

describe('pruneTombstones', () => {
  const now = Date.parse('2026-12-31T00:00:00.000Z');
  const old = new Date(now - 31 * 24 * 3600 * 1000).toISOString();
  const recent = new Date(now - 29 * 24 * 3600 * 1000).toISOString();
  const veryOld = new Date(now - 365 * 24 * 3600 * 1000).toISOString();

  it('清理超过 30 天的 tombstone，保留近期 tombstone 与所有值条目', () => {
    const d = doc({
      nodes: {
        oldTomb: { updatedAt: old, deleted: true },
        recentTomb: { updatedAt: recent, deleted: true },
        oldValue: { updatedAt: veryOld, value: { keep: true } },
        badTimeTomb: { updatedAt: 'bad', deleted: true },
      },
      nodeGroups: {
        onlyOld: { updatedAt: old, deleted: true },
      },
    });
    const pruned = pruneTombstones(d, now);
    // updatedAt 非法按时间 0 处理 → 过旧 tombstone 被清理
    expect(Object.keys(pruned.collections.nodes ?? {})).toEqual(['recentTomb', 'oldValue']);
    expect(pruned.collections.nodeGroups).toBeUndefined();
    // 输入不被修改
    expect(d.collections.nodeGroups?.onlyOld).toBeDefined();
  });

  it('自定义天数', () => {
    const d = doc({ nodes: { t: { updatedAt: old, deleted: true } } });
    expect(pruneTombstones(d, now, 60).collections.nodes?.t).toBeDefined();
    expect(pruneTombstones(d, now, 1).collections.nodes?.t).toBeUndefined();
  });

  it('传入 flags 时只清理已启用集合，未启用集合的过期 tombstone 原样保留', () => {
    const d = doc({
      nodes: { t: { updatedAt: old, deleted: true } },
      preflightHistory: { p: { updatedAt: old, deleted: true } },
    });
    const flags: SyncItemFlags = { ...ALL_ON, preflightHistory: false };
    const pruned = pruneTombstones(d, now, 30, flags);
    expect(pruned.collections.nodes?.t).toBeUndefined();
    expect(pruned.collections.preflightHistory?.p).toEqual({ updatedAt: old, deleted: true });
  });
});

describe('parseLocalSyncSnapshot', () => {
  it('归一化分组/场景/选中项/外观/Preflight 历史', () => {
    const snap = parseLocalSyncSnapshot({
      nodeGroups: [{ id: 'g1', name: '生产', color: '#EF4444' }],
      scenarios: [
        {
          id: 's1',
          name: '场景一',
          enabled: true,
          rules: [{ id: 'r1', object: 'table', action: 'modify' }],
        },
      ],
      selectedScenarioIds: ['s1', 's1', 12, ''],
      appearance: { themeMode: 'LIGHT', accent: '#ABC' },
      preflightHistory: [{ bad: true }, null],
    });
    expect(snap.nodeGroups[0].name).toBe('默认分组');
    expect(snap.nodeGroups.some((g) => g.name === '生产' && g.color === '#ef4444')).toBe(true);
    expect(snap.scenarios).toHaveLength(1);
    expect(snap.selectedScenarioIds).toEqual(['s1']);
    expect(snap.appearance).toEqual({ themeMode: 'light', accent: '#aabbcc' });
    expect(snap.preflightHistory).toEqual([]);
  });

  it('缺失字段回落空/default；非法输入抛错', () => {
    const snap = parseLocalSyncSnapshot({});
    expect(snap.nodeGroups.map((g) => g.id)).toEqual(['default']);
    expect(snap.scenarios).toEqual([]);
    expect(snap.selectedScenarioIds).toEqual([]);
    expect(snap.appearance).toEqual({ themeMode: 'system', accent: '#3b82f6' });
    expect(snap.preflightHistory).toEqual([]);

    expect(() => parseLocalSyncSnapshot(null)).toThrow('local 必须是对象');
    expect(() => parseLocalSyncSnapshot({ nodeGroups: 'x' })).toThrow('nodeGroups 必须是数组');
    expect(() => parseLocalSyncSnapshot({ scenarios: 'x' })).toThrow('scenarios 必须是数组');
    expect(() => parseLocalSyncSnapshot({ selectedScenarioIds: 'x' })).toThrow(
      'selectedScenarioIds 必须是数组',
    );
    expect(() => parseLocalSyncSnapshot({ scenarios: [{ id: 'bad' }] })).toThrow('scenarios 内容无效');
  });

  it('createEmptySyncDocument 返回合法空文档', () => {
    const empty = createEmptySyncDocument('dev-1');
    expect(parseSyncDocument(JSON.parse(serializeSyncDocument(empty)))).toEqual(empty);
  });
});
