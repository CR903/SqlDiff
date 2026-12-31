// 节点分组 store 行为：localStorage 持久化、重命名同步节点、删除回落默认、导入合并/失败不改状态、导出附带 groups。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NODE_GROUP,
  parseStoredNodeGroups,
} from '../../src-core/node-groups';
import type { ExportJSON, NodeGroup, NodeMeta } from '../../src-core/types';
import type { SqlDiffApi } from '../../src-main/preload';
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

function meta(id: string, group?: string): NodeMeta {
  return {
    id,
    alias: id,
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    database: 'shop',
    ...(group ? { group } : {}),
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date().toISOString(),
  };
}

let storage: ReturnType<typeof memoryStorage>;

function resetStore(groups?: NodeGroup[], nodes?: NodeMeta[]): void {
  const nodeGroups: NodeGroup[] = groups ?? [
    DEFAULT_NODE_GROUP,
    { id: 'g-prod', name: '生产', color: '#ef4444' },
    { id: 'g-stage', name: '预发', color: '#f59e0b' },
  ];
  useDesktopStore.setState({
    nodes: nodes ?? [meta('n1', '生产'), meta('n2'), meta('n3', '预发')],
    nodeGroups,
    nodeOrder: {},
    slotA: null,
    slotB: null,
    toast: null,
  });
}

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {});
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetStore();
});

describe('节点分组 store：本地 CRUD 与持久化', () => {
  it('新增 / 改色写入 localStorage', async () => {
    const added = await useDesktopStore.getState().saveNodeGroup({ name: '本地', color: '#22c55e' });
    expect(added.ok).toBe(true);
    let state = useDesktopStore.getState();
    expect(state.nodeGroups.map((g) => g.name)).toEqual(['默认分组', '生产', '预发', '本地']);
    expect(parseStoredNodeGroups(storage.getItem('sqldiff.nodeGroups.v1')).map((g) => g.name)).toEqual([
      '默认分组',
      '生产',
      '预发',
      '本地',
    ]);

    const updated = await useDesktopStore.getState().saveNodeGroup({
      id: 'default',
      name: '乱改',
      color: '#111111',
    });
    expect(updated.ok).toBe(true);
    state = useDesktopStore.getState();
    expect(state.nodeGroups[0]).toMatchObject({ id: 'default', name: '默认分组', color: '#111111' });
  });

  it('重命名分组同步更新归属节点并持久化', async () => {
    const res = await useDesktopStore.getState().saveNodeGroup({
      id: 'g-prod',
      name: '生产环境',
      color: '#ef4444',
    });
    expect(res.ok).toBe(true);
    const state = useDesktopStore.getState();
    expect(state.nodes.find((n) => n.id === 'n1')?.group).toBe('生产环境');
    expect(state.nodes.find((n) => n.id === 'n2')?.group).toBeUndefined();
    expect(parseStoredNodeGroups(storage.getItem('sqldiff.nodeGroups.v1')).some((g) => g.name === '生产环境')).toBe(true);
  });

  it('重命名重名/非法颜色返回错误且不改动现有状态', async () => {
    const before = useDesktopStore.getState().nodeGroups;
    const dup = await useDesktopStore.getState().saveNodeGroup({ id: 'g-prod', name: '预发', color: '#ef4444' });
    expect(dup.ok).toBe(false);
    const bad = await useDesktopStore.getState().saveNodeGroup({ name: 'x', color: 'not-a-color' });
    expect(bad.ok).toBe(false);
    expect(useDesktopStore.getState().nodeGroups).toEqual(before);
  });

  it('删除分组：默认分组拒绝；普通分组清空节点 group 回落默认', async () => {
    expect(await useDesktopStore.getState().removeNodeGroup('default')).toBe(false);
    expect(await useDesktopStore.getState().removeNodeGroup('g-prod')).toBe(true);
    const state = useDesktopStore.getState();
    expect(state.nodeGroups.some((g) => g.id === 'g-prod')).toBe(false);
    expect(state.nodes.find((n) => n.id === 'n1')?.group).toBeUndefined();
    expect(storage.getItem('sqldiff.nodeGroups.v1')).toContain('预发');
    expect(storage.getItem('sqldiff.nodeGroups.v1')).not.toContain('生产');
  });

  it('moveNodeToGroup 组内排序：写入 nodeOrder localStorage，不触发 IPC', async () => {
    resetStore(undefined, [meta('n1', '生产'), meta('n2', '生产'), meta('n3')]);
    const ok = await useDesktopStore.getState().moveNodeToGroup('n1', 'g-prod', 'n2', 'after');
    expect(ok).toBe(true);
    const state = useDesktopStore.getState();
    expect(state.nodeOrder['g-prod']).toEqual(['n2', 'n1']);
    expect(storage.getItem('sqldiff.nodeOrder.v1')).toContain('"n2","n1"');
    expect(state.nodes.find((n) => n.id === 'n1')?.group).toBe('生产');
  });

  it('importNodeGroups 同名更新颜色、新名称追加，并补建节点引用的缺失分组', () => {
    const merged = useDesktopStore.getState().importNodeGroups([
      { id: 'g1', name: '生产', color: '#22c55e' },
      { id: 'g2', name: '测试', color: '#3b82f6' },
    ]);
    expect(merged.find((g) => g.name === '生产')?.color).toBe('#22c55e');
    expect(merged.some((g) => g.name === '测试')).toBe(true);
    expect(parseStoredNodeGroups(storage.getItem('sqldiff.nodeGroups.v1'))).toEqual(merged);
  });
});

describe('节点分组 store：IPC 重命名 / 删除与导入导出', () => {
  function stubApi() {
    const update = vi.fn(async () => undefined);
    const exportDoc = vi.fn(async (): Promise<ExportJSON> => ({
      version: 1,
      exportedAt: 'now',
      nodes: [{ meta: meta('n1', '生产'), secretsEnc: { enc: 'aes-gcm', iv: 'i', data: 'd' } }],
    }));
    const importDoc = vi.fn(async () => ({ imported: 1 }));
    const list = vi.fn(async () => [meta('n1', '生产'), meta('n2')]);
    const api = {
      nodes: { update, export: exportDoc, import: importDoc, list },
    } as unknown as SqlDiffApi;
    vi.stubGlobal('window', { sqldiff: api });
    return { api, update, exportDoc, importDoc, list };
  }

  it('有 IPC 时重命名先 patch 节点 group，再更新本地分组', async () => {
    const { update } = stubApi();
    const res = await useDesktopStore.getState().saveNodeGroup({
      id: 'g-prod',
      name: '生产环境',
      color: '#ef4444',
    });
    expect(res.ok).toBe(true);
    expect(update).toHaveBeenCalledWith({ id: 'n1', patch: { group: '生产环境' } });
    expect(useDesktopStore.getState().nodes.find((n) => n.id === 'n1')?.group).toBe('生产环境');
  });

  it('IPC 重命名失败时返回错误且不改分组/节点', async () => {
    const { update } = stubApi();
    update.mockRejectedValueOnce(new Error('nodes: denied'));
    const beforeGroups = useDesktopStore.getState().nodeGroups;
    const beforeNodes = useDesktopStore.getState().nodes;
    const res = await useDesktopStore.getState().saveNodeGroup({
      id: 'g-prod',
      name: '生产环境',
      color: '#ef4444',
    });
    expect(res.ok).toBe(false);
    expect(useDesktopStore.getState().nodeGroups).toEqual(beforeGroups);
    expect(useDesktopStore.getState().nodes).toEqual(beforeNodes);
  });

  it('删除分组走 IPC patch group 为空串；失败不改状态', async () => {
    const { update } = stubApi();
    update.mockResolvedValueOnce(undefined);
    expect(await useDesktopStore.getState().removeNodeGroup('g-prod')).toBe(true);
    expect(update).toHaveBeenCalledWith({ id: 'n1', patch: { group: '' } });
    expect(useDesktopStore.getState().nodes.find((n) => n.id === 'n1')?.group).toBeUndefined();

    resetStore();
    const { update: update2 } = stubApi();
    update2.mockRejectedValueOnce(new Error('fail'));
    expect(await useDesktopStore.getState().removeNodeGroup('g-prod')).toBe(false);
    expect(useDesktopStore.getState().nodeGroups.some((g) => g.id === 'g-prod')).toBe(true);
  });

  it('exportDoc 附带当前分组配置且保持 version=1', async () => {
    const { exportDoc } = stubApi();
    const doc = await useDesktopStore.getState().exportDoc();
    expect(exportDoc).toHaveBeenCalled();
    expect(doc.version).toBe(1);
    expect(doc.groups?.map((g) => g.name)).toEqual(['默认分组', '生产', '预发']);
    expect(JSON.stringify(doc.groups)).not.toMatch(/password|secret/i);
  });

  it('importDoc 合并分组并刷新节点；非法 groups 在导入前失败且不改状态', async () => {
    const { importDoc, list } = stubApi();
    const before = useDesktopStore.getState().nodeGroups;
    await expect(
      useDesktopStore.getState().importDoc({
        version: 1,
        exportedAt: 'now',
        nodes: [],
        groups: 'bad' as never,
      }),
    ).rejects.toThrow(/groups 必须为数组/);
    expect(importDoc).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().nodeGroups).toEqual(before);

    const doc: ExportJSON = {
      version: 1,
      exportedAt: 'now',
      nodes: [],
      groups: [
        DEFAULT_NODE_GROUP,
        { id: 'g-prod', name: '生产', color: '#22c55e' },
        { id: 'g-new', name: '新环境', color: '#a855f7' },
      ],
    };
    const count = await useDesktopStore.getState().importDoc(doc);
    expect(count).toBe(1);
    expect(list).toHaveBeenCalled();
    const state = useDesktopStore.getState();
    expect(state.nodeGroups.find((g) => g.name === '生产')?.color).toBe('#22c55e');
    expect(state.nodeGroups.some((g) => g.name === '新环境')).toBe(true);
  });

  it('moveNodeToGroup 跨组拖拽：更新节点 group、同步 IPC、迁移顺序并支持插入到目标节点前', async () => {
    const { update } = stubApi();
    const ok = await useDesktopStore.getState().moveNodeToGroup('n1', 'g-stage', 'n3', 'before');
    expect(ok).toBe(true);
    expect(update).toHaveBeenCalledWith({ id: 'n1', patch: { group: '预发' } });
    const state = useDesktopStore.getState();
    expect(state.nodes.find((n) => n.id === 'n1')?.group).toBe('预发');
    expect(state.nodeOrder['g-stage']).toEqual(['n1', 'n3']);
    expect(state.nodeOrder['g-prod']).toBeUndefined();
    expect(storage.getItem('sqldiff.nodeOrder.v1')).toContain('"g-stage"');
  });

  it('moveNodeToGroup 拖到默认分组：清空节点 group，IPC patch 空串', async () => {
    const { update } = stubApi();
    const ok = await useDesktopStore.getState().moveNodeToGroup('n1', 'default');
    expect(ok).toBe(true);
    expect(update).toHaveBeenCalledWith({ id: 'n1', patch: { group: '' } });
    const state = useDesktopStore.getState();
    expect(state.nodes.find((n) => n.id === 'n1')?.group).toBeUndefined();
    expect(state.nodeOrder['default']).toEqual(['n2', 'n1']);
  });

  it('moveNodeToGroup IPC 失败：回滚节点与顺序并 toast 错误', async () => {
    const { update } = stubApi();
    update.mockRejectedValueOnce(new Error('nodes: denied'));
    const beforeNodes = useDesktopStore.getState().nodes;
    const beforeOrder = useDesktopStore.getState().nodeOrder;
    const ok = await useDesktopStore.getState().moveNodeToGroup('n1', 'g-stage');
    expect(ok).toBe(false);
    const state = useDesktopStore.getState();
    expect(state.nodes).toEqual(beforeNodes);
    expect(state.nodeOrder).toEqual(beforeOrder);
    expect(state.toast).toContain('移动节点分组失败');
  });

  it('旧版无 groups 的节点 JSON 导入成功并由刷新节点补建分组', async () => {
    const { list } = stubApi();
    list.mockResolvedValueOnce([meta('n9', '旧环境')]);
    const count = await useDesktopStore.getState().importDoc({
      version: 1,
      exportedAt: 'now',
      nodes: [],
    });
    expect(count).toBe(1);
    expect(useDesktopStore.getState().nodeGroups.some((g) => g.name === '旧环境')).toBe(true);
  });
});
