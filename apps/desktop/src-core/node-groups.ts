// 节点分组纯逻辑（浏览器 / Node 双端安全，无 React / Electron / Node API 依赖）。
// 分组定义只存 id/name/color；节点归属继续使用 NodeMeta.group 存分组名称，兼容旧数据与旧导出。
// 未设置分组、未知分组、已删除分组统一回落到内置「默认分组」。

import type { ExportJSON, NodeGroup, NodeMeta } from './types';

export const DEFAULT_NODE_GROUP: NodeGroup = {
  id: 'default',
  name: '默认分组',
  color: '#64748b',
};

/** 8 个高辨识度预设色（均小写 #rrggbb）。 */
export const NODE_GROUP_PALETTE: ReadonlyArray<string> = [
  '#ef4444',
  '#f59e0b',
  '#eab308',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#a855f7',
  '#ec4899',
];

export const NODE_GROUPS_STORAGE_VERSION = 1;
export const NODE_GROUPS_EXPORT_KIND = 'sqldiff-node-groups';
export const NODE_GROUPS_EXPORT_VERSION = 1;

export function normalizeGroupColor(raw: unknown, fallback: string = DEFAULT_NODE_GROUP.color): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

export function isValidGroupColor(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) || /^#[0-9a-f]{3}$/.test(s);
}

function normalizeName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function createNodeGroupId(existingIds: Iterable<string> = []): string {
  const used = new Set(existingIds);
  const gen = (): string => {
    try {
      const uuid = globalThis.crypto?.randomUUID?.();
      if (uuid) return `group-${uuid}`;
    } catch {
      // 回退到时间戳 + 随机。
    }
    return `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  };
  for (let i = 0; i < 10; i += 1) {
    const id = gen();
    if (id !== DEFAULT_NODE_GROUP.id && !used.has(id)) return id;
  }
  return `group-${Date.now().toString(36)}-${used.size + 1}`;
}

function pickGroupColor(groups: NodeGroup[], name: string): string {
  const used = new Set(groups.map((g) => g.color.toLowerCase()));
  for (const color of NODE_GROUP_PALETTE) {
    if (!used.has(color)) return color;
  }
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return NODE_GROUP_PALETTE[hash % NODE_GROUP_PALETTE.length];
}

/**
 * 将任意来源的分组列表归一化：
 * - 默认分组恒在首位、名称固定；
 * - 名称去首尾空格、去重（忽略大小写，先到先得）；
 * - 颜色非法回退预设色/默认色；
 * - id 非法或冲突时重新生成。
 */
export function normalizeNodeGroups(rawGroups: unknown): NodeGroup[] {
  const list = Array.isArray(rawGroups) ? rawGroups : [];
  let defaultColor = DEFAULT_NODE_GROUP.color;
  const seenNames = new Set<string>([DEFAULT_NODE_GROUP.name.toLowerCase()]);
  const seenIds = new Set<string>([DEFAULT_NODE_GROUP.id]);
  const out: NodeGroup[] = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Partial<NodeGroup>;
    const name = normalizeName(entry.name);
    if (!name) continue;
    const isDefault =
      entry.id === DEFAULT_NODE_GROUP.id || name.toLowerCase() === DEFAULT_NODE_GROUP.name.toLowerCase();
    if (isDefault) {
      defaultColor = normalizeGroupColor(entry.color, DEFAULT_NODE_GROUP.color);
      continue;
    }
    const key = name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    let id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id || seenIds.has(id)) id = createNodeGroupId(seenIds);
    seenIds.add(id);
    const color = normalizeGroupColor(entry.color, pickGroupColor([...out], name));
    out.push({ id, name, color });
  }

  return [{ ...DEFAULT_NODE_GROUP, color: defaultColor }, ...out];
}

/**
 * 节点上出现但分组配置缺失的名称（旧 nodes.json / 旧导出 / 导入节点）自动补建分组。
 * 已存在同名（忽略大小写）不重复创建。
 */
export function reconcileNodeGroups(groups: NodeGroup[], nodes: NodeMeta[]): NodeGroup[] {
  const normalized = normalizeNodeGroups(groups);
  const seen = new Set(normalized.map((g) => g.name.toLowerCase()));
  const next = [...normalized];
  for (const node of nodes) {
    const name = normalizeName(node.group);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({
      id: createNodeGroupId(next.map((g) => g.id)),
      name,
      color: pickGroupColor(next, name),
    });
  }
  return next;
}

export function parseStoredNodeGroups(raw: string | null | undefined, nodes: NodeMeta[] = []): NodeGroup[] {
  if (!raw) return reconcileNodeGroups([DEFAULT_NODE_GROUP], nodes);
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; groups?: unknown };
    if (!parsed || typeof parsed !== 'object' || parsed.version !== NODE_GROUPS_STORAGE_VERSION) {
      return reconcileNodeGroups([DEFAULT_NODE_GROUP], nodes);
    }
    return reconcileNodeGroups(normalizeNodeGroups(parsed.groups), nodes);
  } catch {
    return reconcileNodeGroups([DEFAULT_NODE_GROUP], nodes);
  }
}

export function serializeStoredNodeGroups(groups: NodeGroup[]): string {
  return JSON.stringify({ version: NODE_GROUPS_STORAGE_VERSION, groups: normalizeNodeGroups(groups) });
}

export function parseCollapsedGroupIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; ids?: unknown };
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !Array.isArray(parsed.ids)) {
      return [];
    }
    return [...new Set(parsed.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  } catch {
    return [];
  }
}

export function serializeCollapsedGroupIds(ids: Iterable<string>): string {
  return JSON.stringify({
    version: 1,
    ids: [...new Set([...ids].filter((id) => typeof id === 'string' && id.length > 0))],
  });
}

export const NODE_ORDER_STORAGE_VERSION = 1;
export type NodeGroupOrder = Record<string, string[]>;
export type NodeDropPosition = 'before' | 'after';

/** 解析 localStorage 中的组内节点顺序（按分组 id 存节点 id 数组）；损坏/非法值回退空。 */
export function parseStoredNodeOrder(raw: string | null | undefined): NodeGroupOrder {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; order?: unknown };
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== NODE_ORDER_STORAGE_VERSION ||
      !parsed.order ||
      typeof parsed.order !== 'object' ||
      Array.isArray(parsed.order)
    ) {
      return {};
    }
    const out: NodeGroupOrder = {};
    for (const [groupId, ids] of Object.entries(parsed.order as Record<string, unknown>)) {
      if (!groupId || !Array.isArray(ids)) continue;
      const clean = [
        ...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
      ];
      if (clean.length > 0) out[groupId] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeStoredNodeOrder(order: NodeGroupOrder): string {
  const clean: NodeGroupOrder = {};
  for (const [groupId, ids] of Object.entries(order ?? {})) {
    if (!groupId || !Array.isArray(ids)) continue;
    const cleanIds = [
      ...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0)),
    ];
    if (cleanIds.length > 0) clean[groupId] = cleanIds;
  }
  return JSON.stringify({ version: NODE_ORDER_STORAGE_VERSION, order: clean });
}

/**
 * 按组内排序映射排列节点：命中的节点按 order 中的位置升序，
 * 未命中的节点（新节点 / 旧数据）保持原相对顺序并落到组尾。
 */
export function applyNodeGroupOrder(
  nodes: NodeMeta[],
  groups: NodeGroup[],
  order: NodeGroupOrder,
): NodeMeta[] {
  const positions = new Map<string, number>();
  for (const [groupId, ids] of Object.entries(order)) {
    ids.forEach((id, index) => positions.set(`${groupId}:${id}`, index));
  }
  return nodes
    .map((node, originalIndex) => ({
      node,
      originalIndex,
      groupId: resolveNodeGroup(node.group, groups).id,
    }))
    .sort((a, b) => {
      const pa = positions.get(`${a.groupId}:${a.node.id}`) ?? Number.MAX_SAFE_INTEGER;
      const pb = positions.get(`${b.groupId}:${b.node.id}`) ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return a.originalIndex - b.originalIndex;
    })
    .map((entry) => entry.node);
}

/** 某分组当前完整的有序节点 id（含 order 缺省时的原始顺序兜底）。 */
export function orderedNodeIdsForGroup(
  nodes: NodeMeta[],
  groups: NodeGroup[],
  order: NodeGroupOrder,
  groupId: string,
): string[] {
  return applyNodeGroupOrder(nodes, groups, order)
    .filter((node) => resolveNodeGroup(node.group, groups).id === groupId)
    .map((node) => node.id);
}

/**
 * 将节点从 fromGroup 移到 toGroup，并在 toGroup 中按 targetNodeId/position 插入：
 * - 无 targetNodeId：追加到目标分组末尾（同组时即移到末尾）；
 * - 有 targetNodeId：插到目标节点前/后（目标不存在时回落末尾）。
 */
export function moveNodeInGroupOrder(
  order: NodeGroupOrder,
  fromGroupId: string,
  toGroupId: string,
  nodeId: string,
  targetNodeId?: string | null,
  position: NodeDropPosition = 'after',
): NodeGroupOrder {
  const next: NodeGroupOrder = {};
  for (const [groupId, ids] of Object.entries(order)) next[groupId] = [...ids];

  if (fromGroupId && next[fromGroupId]) {
    next[fromGroupId] = next[fromGroupId].filter((id) => id !== nodeId);
  }
  const targetList = (next[toGroupId] ?? []).filter((id) => id !== nodeId);
  if (!targetNodeId || targetNodeId === nodeId) {
    next[toGroupId] = [...targetList, nodeId];
  } else {
    const idx = targetList.indexOf(targetNodeId);
    if (idx === -1) {
      next[toGroupId] = [...targetList, nodeId];
    } else {
      const insertAt = position === 'before' ? idx : idx + 1;
      next[toGroupId] = [
        ...targetList.slice(0, insertAt),
        nodeId,
        ...targetList.slice(insertAt),
      ];
    }
  }
  if (fromGroupId && fromGroupId !== toGroupId) {
    const source = next[fromGroupId];
    if (source && source.length === 0) delete next[fromGroupId];
  }
  return next;
}

export function resolveNodeGroup(
  groupName: string | null | undefined,
  groups: NodeGroup[],
): NodeGroup {
  const name = normalizeName(groupName);
  if (name) {
    const found = groups.find((g) => sameName(g.name, name));
    if (found) return found;
  }
  return groups.find((g) => g.id === DEFAULT_NODE_GROUP.id) ?? DEFAULT_NODE_GROUP;
}

/** 将已过滤的节点按分组定义顺序分区；空分组不返回，组内保持原顺序。 */
export function groupFilteredNodes(
  nodes: NodeMeta[],
  groups: NodeGroup[],
): Array<{ group: NodeGroup; nodes: NodeMeta[] }> {
  const byKey = new Map<string, NodeMeta[]>();
  for (const node of nodes) {
    const group = resolveNodeGroup(node.group, groups);
    const key = group.id;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(node);
    else byKey.set(key, [node]);
  }
  const out: Array<{ group: NodeGroup; nodes: NodeMeta[] }> = [];
  for (const group of groups) {
    const bucket = byKey.get(group.id);
    if (bucket && bucket.length > 0) out.push({ group, nodes: bucket });
  }
  // 兜底：极少数情况下 groups 未含默认定义，确保节点不丢失。
  const emitted = new Set(out.flatMap((x) => x.nodes.map((n) => n.id)));
  const leftovers = nodes.filter((n) => !emitted.has(n.id));
  if (leftovers.length > 0) out.push({ group: DEFAULT_NODE_GROUP, nodes: leftovers });
  return out;
}

export type SaveNodeGroupResult =
  | { ok: true; groups: NodeGroup[]; group: NodeGroup; renamedFrom?: string }
  | { ok: false; error: string };

export interface SaveNodeGroupInput {
  id?: string;
  name: string;
  color: string;
}

/** 新增 / 编辑分组；默认分组名称锁定，仅允许改颜色。 */
export function upsertNodeGroup(groups: NodeGroup[], input: SaveNodeGroupInput): SaveNodeGroupResult {
  const current = normalizeNodeGroups(groups);
  const name = normalizeName(input.name);
  if (!isValidGroupColor(input.color)) return { ok: false, error: '颜色格式非法，请使用 #rrggbb' };
  const color = normalizeGroupColor(input.color);

  if (input.id) {
    const idx = current.findIndex((g) => g.id === input.id);
    if (idx === -1) return { ok: false, error: '分组不存在' };
    const existing = current[idx];
    if (existing.id === DEFAULT_NODE_GROUP.id) {
      const next = current.map((g) => (g.id === existing.id ? { ...g, color } : g));
      return { ok: true, groups: next, group: next[idx] };
    }
    if (!name) return { ok: false, error: '分组名称不能为空' };
    if (current.some((g) => g.id !== input.id && sameName(g.name, name))) {
      return { ok: false, error: `分组名称已存在：${name}` };
    }
    const group: NodeGroup = { id: existing.id, name, color };
    const next = current.map((g) => (g.id === existing.id ? group : g));
    return {
      ok: true,
      groups: next,
      group,
      ...(existing.name !== name ? { renamedFrom: existing.name } : {}),
    };
  }

  if (!name) return { ok: false, error: '分组名称不能为空' };
  if (sameName(name, DEFAULT_NODE_GROUP.name) || current.some((g) => sameName(g.name, name))) {
    return { ok: false, error: `分组名称已存在：${name}` };
  }
  const group: NodeGroup = {
    id: createNodeGroupId(current.map((g) => g.id)),
    name,
    color,
  };
  return { ok: true, groups: [...current, group], group };
}

export type RemoveNodeGroupResult =
  | { ok: true; groups: NodeGroup[]; removed: NodeGroup }
  | { ok: false; error: string };

export function removeNodeGroup(groups: NodeGroup[], id: string): RemoveNodeGroupResult {
  const current = normalizeNodeGroups(groups);
  const target = current.find((g) => g.id === id);
  if (!target) return { ok: false, error: '分组不存在' };
  if (target.id === DEFAULT_NODE_GROUP.id) return { ok: false, error: '默认分组不可删除' };
  return {
    ok: true,
    groups: current.filter((g) => g.id !== id),
    removed: target,
  };
}

export function isNodeInGroup(node: NodeMeta, group: Pick<NodeGroup, 'name'>): boolean {
  return typeof node.group === 'string' && sameName(node.group, group.name);
}

/**
 * 合并导入的分组：同名（忽略大小写）更新颜色、新名称追加；默认分组只更新颜色，名称固定。
 * 冲突 id 自动重新生成，不覆盖现有分组。
 */
export function mergeImportedNodeGroups(current: NodeGroup[], imported: NodeGroup[]): NodeGroup[] {
  const base = normalizeNodeGroups(current);
  const seen = new Set(base.map((g) => g.name.toLowerCase()));
  const usedIds = new Set(base.map((g) => g.id));
  let result = [...base];

  for (const item of normalizeNodeGroups(imported)) {
    if (item.id === DEFAULT_NODE_GROUP.id) {
      result = result.map((g) =>
        g.id === DEFAULT_NODE_GROUP.id ? { ...g, color: item.color } : g,
      );
      continue;
    }
    const idx = result.findIndex((g) => sameName(g.name, item.name));
    if (idx >= 0) {
      result = result.map((g, i) => (i === idx ? { ...g, color: item.color } : g));
      continue;
    }
    const key = item.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let id = item.id;
    if (!id || id === DEFAULT_NODE_GROUP.id || usedIds.has(id)) {
      id = createNodeGroupId(usedIds);
    }
    usedIds.add(id);
    result.push({ id, name: item.name, color: item.color });
  }
  return normalizeNodeGroups(result);
}

/** 严格解析导入的分组数组（独立分组文件或节点导出文件内的 groups）。非法条目抛中文错误。 */
export function parseImportedGroups(raw: unknown): NodeGroup[] {
  if (!Array.isArray(raw)) throw new Error('分组配置格式非法：groups 必须为数组');
  const out: NodeGroup[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      throw new Error(`分组配置第 ${i + 1} 项格式非法`);
    }
    const src = entry as Partial<NodeGroup>;
    const name = normalizeName(src.name);
    if (!name) throw new Error(`分组配置第 ${i + 1} 项缺少名称`);
    if (!isValidGroupColor(src.color)) {
      throw new Error(`分组配置第 ${i + 1} 项颜色非法：${String(src.color)}`);
    }
    const color = normalizeGroupColor(src.color);
    if (sameName(name, DEFAULT_NODE_GROUP.name)) {
      // 默认分组名称固定；允许更新颜色，但只保留一个定义。
      const existing = out.find((g) => g.id === DEFAULT_NODE_GROUP.id);
      if (existing) existing.color = color;
      else out.unshift({ ...DEFAULT_NODE_GROUP, color });
      continue;
    }
    const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : '';
    if (id && (id === DEFAULT_NODE_GROUP.id || seenIds.has(id))) {
      throw new Error(`分组配置第 ${i + 1} 项 id 冲突：${id}`);
    }
    if (id) seenIds.add(id);
    out.push({ id, name, color });
  }
  if (out.some((g) => !g.id)) {
    const used = new Set(out.map((g) => g.id).filter(Boolean));
    for (const g of out) {
      if (!g.id) {
        g.id = createNodeGroupId(used);
        used.add(g.id);
      }
    }
  }
  return normalizeNodeGroups(out);
}

export function serializeGroupExportJSON(groups: NodeGroup[]): string {
  return JSON.stringify(
    {
      kind: NODE_GROUPS_EXPORT_KIND,
      version: NODE_GROUPS_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      groups: normalizeNodeGroups(groups),
    },
    null,
    2,
  );
}

export function parseGroupExportJSON(text: string): NodeGroup[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('分组文件不是合法 JSON');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('分组文件格式非法');
  const doc = parsed as { kind?: unknown; version?: unknown; groups?: unknown };
  if (doc.kind !== NODE_GROUPS_EXPORT_KIND) {
    throw new Error('分组文件类型不匹配（需要 SqlDiff 分组配置）');
  }
  if (doc.version !== NODE_GROUPS_EXPORT_VERSION) {
    throw new Error(`不支持的分组文件版本：${String(doc.version)}`);
  }
  return parseImportedGroups(doc.groups);
}

export function attachGroupsToExportDoc(doc: ExportJSON, groups: NodeGroup[]): ExportJSON {
  return { ...doc, groups: normalizeNodeGroups(groups) };
}

/** 读取节点导出文件里的分组配置；旧文件无 groups 时返回 null。 */
export function extractGroupsFromExportDoc(doc: unknown): NodeGroup[] | null {
  if (!doc || typeof doc !== 'object') return null;
  const groups = (doc as { groups?: unknown }).groups;
  if (groups === undefined) return null;
  return parseImportedGroups(groups);
}
