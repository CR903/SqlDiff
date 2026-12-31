import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NODE_GROUP,
  applyNodeGroupOrder,
  attachGroupsToExportDoc,
  extractGroupsFromExportDoc,
  groupFilteredNodes,
  mergeImportedNodeGroups,
  moveNodeInGroupOrder,
  normalizeGroupColor,
  orderedNodeIdsForGroup,
  parseCollapsedGroupIds,
  parseGroupExportJSON,
  parseImportedGroups,
  parseStoredNodeGroups,
  parseStoredNodeOrder,
  reconcileNodeGroups,
  removeNodeGroup,
  resolveNodeGroup,
  serializeCollapsedGroupIds,
  serializeGroupExportJSON,
  serializeStoredNodeGroups,
  serializeStoredNodeOrder,
  upsertNodeGroup,
} from '../../src-core/node-groups';
import type { ExportJSON, NodeGroup, NodeMeta } from '../../src-core/types';

function meta(id: string, group?: string): NodeMeta {
  return {
    id,
    alias: id,
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    database: 'shop',
    ...(group !== undefined ? { group } : {}),
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date().toISOString(),
  };
}

describe('节点分组颜色与归一化', () => {
  it('颜色归一化为小写 #rrggbb，非法值回落默认色', () => {
    expect(normalizeGroupColor(' #AABBCC ')).toBe('#aabbcc');
    expect(normalizeGroupColor('#abc')).toBe('#aabbcc');
    expect(normalizeGroupColor('red')).toBe(DEFAULT_NODE_GROUP.color);
    expect(normalizeGroupColor(null, '#123456')).toBe('#123456');
  });

  it('存储解析损坏/版本不符回退默认分组并保留节点已有分组名', () => {
    const nodes = [meta('n1', '生产'), meta('n2')];
    expect(parseStoredNodeGroups('{bad json', nodes).map((g) => g.name)).toEqual([
      DEFAULT_NODE_GROUP.name,
      '生产',
    ]);
    expect(parseStoredNodeGroups(JSON.stringify({ version: 2, groups: [] }), nodes)).toHaveLength(2);
  });

  it('存储解析保证默认分组在首位、名称固定，去重并修正非法颜色', () => {
    const raw = JSON.stringify({
      version: 1,
      groups: [
        { id: 'g1', name: '生产', color: 'not-a-color' },
        { id: 'g2', name: '生产', color: '#112233' },
        { id: 'default', name: '默认分组', color: '#000000' },
      ],
    });
    const groups = parseStoredNodeGroups(raw, []);
    expect(groups[0]).toEqual({ ...DEFAULT_NODE_GROUP, color: '#000000' });
    expect(groups.filter((g) => g.name === '生产')).toHaveLength(1);
    expect(groups[1].color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('序列化后可往返', () => {
    const groups: NodeGroup[] = [
      { ...DEFAULT_NODE_GROUP, color: '#111111' },
      { id: 'g-prod', name: '生产', color: '#ef4444' },
    ];
    expect(parseStoredNodeGroups(serializeStoredNodeGroups(groups), [])).toEqual(groups);
  });

  it('折叠分组 id 持久化往返：去重、忽略非法值，损坏回退空', () => {
    expect(parseCollapsedGroupIds(serializeCollapsedGroupIds(['g1', 'g1', 'default']))).toEqual([
      'g1',
      'default',
    ]);
    expect(parseCollapsedGroupIds('{bad')).toEqual([]);
    expect(parseCollapsedGroupIds(JSON.stringify({ version: 2, ids: ['g1'] }))).toEqual([]);
    expect(parseCollapsedGroupIds(JSON.stringify({ version: 1, ids: ['g1', 3, ''] }))).toEqual(['g1']);
  });
});

describe('默认分组兜底与 reconcile', () => {
  it('空分组 / 未知分组回落到默认分组', () => {
    const groups: NodeGroup[] = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    expect(resolveNodeGroup(undefined, groups).id).toBe('default');
    expect(resolveNodeGroup('不存在', groups).id).toBe('default');
    expect(resolveNodeGroup('生产', groups).id).toBe('g1');
  });

  it('节点上已有但未配置的分组自动补建，已存在名称不重复', () => {
    const groups: NodeGroup[] = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    const next = reconcileNodeGroups(groups, [meta('n1', '生产'), meta('n2', '预发'), meta('n3')]);
    expect(next.map((g) => g.name)).toEqual(['默认分组', '生产', '预发']);
    expect(next[2].color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('分组过滤按定义顺序分区，未知/空分组落入默认且空分组不返回', () => {
    const groups: NodeGroup[] = [
      DEFAULT_NODE_GROUP,
      { id: 'g1', name: '生产', color: '#ef4444' },
      { id: 'g2', name: '空分组', color: '#22c55e' },
    ];
    const nodes = [meta('n1', '生产'), meta('n2'), meta('n3', '旧分组')];
    const sections = groupFilteredNodes(nodes, groups);
    expect(sections.map((s) => s.group.id)).toEqual(['default', 'g1']);
    expect(sections[0].nodes.map((n) => n.id)).toEqual(['n2', 'n3']);
    expect(sections[1].nodes.map((n) => n.id)).toEqual(['n1']);
  });
});

describe('分组增改删', () => {
  it('新增校验空名/重名/非法颜色，合法新增追加到末尾', () => {
    const base = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    expect(upsertNodeGroup(base, { name: '  ', color: '#22c55e' }).ok).toBe(false);
    expect(upsertNodeGroup(base, { name: '生产', color: '#22c55e' }).ok).toBe(false);
    expect(upsertNodeGroup(base, { name: '默认分组', color: '#22c55e' }).ok).toBe(false);
    expect(upsertNodeGroup(base, { name: '预发', color: 'red' }).ok).toBe(false);
    const added = upsertNodeGroup(base, { name: ' 预发 ', color: '#22C55E' });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.group).toMatchObject({ name: '预发', color: '#22c55e' });
    expect(added.groups.map((g) => g.name)).toEqual(['默认分组', '生产', '预发']);
  });

  it('重命名保留 id 并返回旧名；默认分组名称锁定只能改色', () => {
    const base = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    const rename = upsertNodeGroup(base, { id: 'g1', name: '生产环境', color: '#3b82f6' });
    expect(rename.ok).toBe(true);
    if (rename.ok) {
      expect(rename.renamedFrom).toBe('生产');
      expect(rename.group).toMatchObject({ id: 'g1', name: '生产环境', color: '#3b82f6' });
    }
    const def = upsertNodeGroup(base, { id: 'default', name: '乱改', color: '#123456' });
    expect(def.ok).toBe(true);
    if (def.ok) expect(def.group).toMatchObject({ id: 'default', name: '默认分组', color: '#123456' });
  });

  it('删除默认分组被拒绝，普通分组可删除并返回 removed', () => {
    const base = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    expect(removeNodeGroup(base, 'default').ok).toBe(false);
    const removed = removeNodeGroup(base, 'g1');
    expect(removed.ok).toBe(true);
    if (removed.ok) {
      expect(removed.removed.name).toBe('生产');
      expect(removed.groups.map((g) => g.id)).toEqual(['default']);
    }
  });
});

describe('分组导入导出与节点导出兼容', () => {
  it('独立导出往返保留名称与颜色', () => {
    const groups = [
      DEFAULT_NODE_GROUP,
      { id: 'g1', name: '生产', color: '#ef4444' },
      { id: 'g2', name: '预发', color: '#f59e0b' },
    ];
    const text = serializeGroupExportJSON(groups);
    expect(parseGroupExportJSON(text)).toEqual(groups);
  });

  it('独立导入拒绝非分组文件/非法形状', () => {
    expect(() => parseGroupExportJSON('not json')).toThrow(/合法 JSON/);
    expect(() => parseGroupExportJSON(JSON.stringify({ kind: 'other', version: 1, groups: [] }))).toThrow(/类型不匹配/);
    expect(() => parseGroupExportJSON(JSON.stringify({ kind: 'sqldiff-node-groups', version: 1, groups: [{ name: '', color: '#fff' }] }))).toThrow(/缺少名称/);
    expect(() => parseGroupExportJSON(JSON.stringify({ kind: 'sqldiff-node-groups', version: 1, groups: [{ name: 'x', color: 'bad' }] }))).toThrow(/颜色非法/);
  });

  it('合并导入：同名更新颜色、新名称追加、默认分组只更新颜色且 id 冲突重生成', () => {
    const current: NodeGroup[] = [
      DEFAULT_NODE_GROUP,
      { id: 'g1', name: '生产', color: '#ef4444' },
    ];
    const imported: NodeGroup[] = [
      { ...DEFAULT_NODE_GROUP, color: '#000000' },
      { id: 'g1', name: '预发', color: '#f59e0b' },
      { id: 'g2', name: '生产', color: '#22c55e' },
    ];
    const merged = mergeImportedNodeGroups(current, imported);
    expect(merged[0].color).toBe('#000000');
    expect(merged.find((g) => g.name === '生产')?.color).toBe('#22c55e');
    const staging = merged.find((g) => g.name === '预发');
    expect(staging?.id).not.toBe('g1');
    expect(merged).toHaveLength(3);
  });

  it('节点导出文档附带 groups 并可读取；旧文件无 groups 返回 null', () => {
    const doc: ExportJSON = { version: 1, exportedAt: 'now', nodes: [] };
    const groups = [DEFAULT_NODE_GROUP, { id: 'g1', name: '生产', color: '#ef4444' }];
    const attached = attachGroupsToExportDoc(doc, groups);
    expect(attached.version).toBe(1);
    expect(extractGroupsFromExportDoc(attached)).toEqual(groups);
    expect(extractGroupsFromExportDoc(doc)).toBeNull();
    expect(() => extractGroupsFromExportDoc({ ...doc, groups: 'bad' })).toThrow(/groups 必须为数组/);
  });

  it('parseImportedGroups 要求合法数组', () => {
    expect(parseImportedGroups([{ name: '生产', color: '#ef4444' }])[1].id).toBeTruthy();
    expect(() => parseImportedGroups('x')).toThrow(/groups 必须为数组/);
  });
});


describe('节点组内排序与拖拽移动顺序', () => {
  const groups: NodeGroup[] = [
    DEFAULT_NODE_GROUP,
    { id: 'g-prod', name: '生产', color: '#ef4444' },
    { id: 'g-stage', name: '预发', color: '#f59e0b' },
  ];

  it('顺序持久化解析/序列化：去重、非法值忽略、损坏回退空', () => {
    const raw = serializeStoredNodeOrder({
      'g-prod': ['n2', 'n1', 'n2', ''],
      'g-stage': ['n3'],
    });
    expect(parseStoredNodeOrder(raw)).toEqual({ 'g-prod': ['n2', 'n1'], 'g-stage': ['n3'] });
    expect(parseStoredNodeOrder('{bad')).toEqual({});
    expect(parseStoredNodeOrder(JSON.stringify({ version: 2, order: { g: ['x'] } }))).toEqual({});
  });

  it('applyNodeGroupOrder 按分组顺序排序，未命中节点保持原顺序落到组尾', () => {
    const nodes = [meta('n1', '生产'), meta('n2', '生产'), meta('n3', '预发'), meta('n4', '生产')];
    const ordered = applyNodeGroupOrder(nodes, groups, { 'g-prod': ['n2', 'n1'] });
    expect(ordered.map((n) => n.id)).toEqual(['n2', 'n1', 'n3', 'n4']);
    expect(orderedNodeIdsForGroup(nodes, groups, { 'g-prod': ['n2', 'n1'] }, 'g-prod')).toEqual([
      'n2',
      'n1',
      'n4',
    ]);
  });

  it('组内移动：before/after 精确插入，无目标时追加末尾', () => {
    const base = { 'g-prod': ['n1', 'n2', 'n3'] };
    expect(
      moveNodeInGroupOrder(base, 'g-prod', 'g-prod', 'n1', 'n3', 'before')['g-prod'],
    ).toEqual(['n2', 'n1', 'n3']);
    expect(
      moveNodeInGroupOrder(base, 'g-prod', 'g-prod', 'n1', 'n3', 'after')['g-prod'],
    ).toEqual(['n2', 'n3', 'n1']);
    expect(moveNodeInGroupOrder(base, 'g-prod', 'g-prod', 'n1')['g-prod']).toEqual([
      'n2',
      'n3',
      'n1',
    ]);
  });

  it('跨组移动：从源组移除并插入目标组，源组清空时删除 key', () => {
    const base = { 'g-prod': ['n1'], 'g-stage': ['n3', 'n5'] };
    const moved = moveNodeInGroupOrder(base, 'g-prod', 'g-stage', 'n1', 'n3', 'before');
    expect(moved).toEqual({ 'g-stage': ['n1', 'n3', 'n5'] });
    const appended = moveNodeInGroupOrder(base, 'g-prod', 'g-stage', 'n1');
    expect(appended['g-stage']).toEqual(['n3', 'n5', 'n1']);
    expect(appended['g-prod']).toBeUndefined();
    // 原对象不可变
    expect(base).toEqual({ 'g-prod': ['n1'], 'g-stage': ['n3', 'n5'] });
  });
});
