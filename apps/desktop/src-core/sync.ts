// 配置同步 · 纯逻辑层（浏览器 / Node 双端安全，无 React / Electron / Node API 依赖）。
//
// 负责同步文档 schema、严格校验/序列化、条目级合并（updatedAt 新者胜，相同取远端）、
// tombstone 清理、变更计数与渲染层本地快照归一化。
// 主进程的指纹 / 加密 / GitHub 客户端 / 编排在 src-main/sync-*.ts。

import {
  defaultAppearance,
  normalizeAccentColor,
  normalizeThemeMode,
  type Appearance,
} from './appearance';
import { normalizeNodeGroups } from './node-groups';
import type { NodeGroup, NodeMeta, SecretBundle } from './types';
import { normalizeScenarios, type Scenario } from './scenario';
import { isPreflightHistoryEntry, type PreflightHistoryEntry } from './preflight-history';

export const SYNC_SCHEMA = 'sqldiff-sync';
export const SYNC_VERSION = 1;
export const SYNC_FILE = 'sqldiff-sync.json';

export const SYNC_COLLECTIONS = [
  'nodes',
  'nodeGroups',
  'scenarios',
  'selectedScenarios',
  'appearance',
  'preflightHistory',
  'secrets',
] as const;

export type SyncCollection = (typeof SYNC_COLLECTIONS)[number];

/** 单条目：value 与 deleted(tombstone) 二选一。 */
export interface SyncEntry<T = unknown> {
  updatedAt: string;
  value?: T;
  deleted?: true;
}

export type SyncCollections = Partial<Record<SyncCollection, Record<string, SyncEntry>>>;

export interface SyncDocument {
  schema: typeof SYNC_SCHEMA;
  version: number;
  deviceId: string;
  generatedAt: string;
  collections: SyncCollections;
}

/** 同步项开关；`selectedScenarios` 随 `scenarios` 一并开关。 */
export interface SyncItemFlags {
  nodes: boolean;
  nodeGroups: boolean;
  scenarios: boolean;
  appearance: boolean;
  preflightHistory: boolean;
  secrets: boolean;
}

export const DEFAULT_SYNC_ITEMS: SyncItemFlags = {
  nodes: true,
  nodeGroups: true,
  scenarios: true,
  appearance: true,
  preflightHistory: false,
  secrets: false,
};

export function normalizeSyncItemFlags(
  raw: unknown,
  base: SyncItemFlags = DEFAULT_SYNC_ITEMS,
): SyncItemFlags {
  const rec = isRecord(raw) ? raw : {};
  return {
    nodes: typeof rec.nodes === 'boolean' ? rec.nodes : base.nodes,
    nodeGroups: typeof rec.nodeGroups === 'boolean' ? rec.nodeGroups : base.nodeGroups,
    scenarios: typeof rec.scenarios === 'boolean' ? rec.scenarios : base.scenarios,
    appearance: typeof rec.appearance === 'boolean' ? rec.appearance : base.appearance,
    preflightHistory:
      typeof rec.preflightHistory === 'boolean' ? rec.preflightHistory : base.preflightHistory,
    secrets: typeof rec.secrets === 'boolean' ? rec.secrets : base.secrets,
  };
}

/** 集合是否受当前同步项开关启用（selectedScenarios 跟随 scenarios）。 */
export function isSyncCollectionEnabled(collection: SyncCollection, flags: SyncItemFlags): boolean {
  switch (collection) {
    case 'nodes':
      return flags.nodes;
    case 'nodeGroups':
      return flags.nodeGroups;
    case 'scenarios':
    case 'selectedScenarios':
      return flags.scenarios;
    case 'appearance':
      return flags.appearance;
    case 'preflightHistory':
      return flags.preflightHistory;
    case 'secrets':
      return flags.secrets;
  }
}

/** 远端 secrets 集合的密文块（PBKDF2-SHA256 + AES-256-GCM）。 */
export interface SyncSecretsBlock {
  enc: 'aes-256-gcm';
  kdf: 'pbkdf2-sha256';
  iterations: number;
  /** base64，>=16 字节随机盐 */
  salt: string;
  /** base64，12 字节随机 IV */
  iv: string;
  /** base64，密文 + GCM tag */
  data: string;
}

/** 渲染层传给主进程的本地快照（不含任何秘密、token、口令）。 */
export interface LocalSyncSnapshot {
  nodeGroups: NodeGroup[];
  scenarios: Scenario[];
  selectedScenarioIds: string[];
  appearance: Appearance;
  preflightHistory: PreflightHistoryEntry[];
}

/**
 * 渲染层传给主进程的本地快照输入：`preflightHistory` 可省略
 * （渲染层读取历史失败时不传，主进程回退读取自己的历史文件；
 * 不能以空数组代替，否则会把远端历史误判为本地全部删除）。
 */
export type LocalSyncInput = Omit<LocalSyncSnapshot, 'preflightHistory'> & {
  preflightHistory?: PreflightHistoryEntry[];
};

export type SyncLogAction = 'connect' | 'disconnect' | 'merge' | 'push' | 'pull' | 'error';

export interface SyncLogEntry {
  at: string;
  action: SyncLogAction;
  summary: string;
  error?: string;
}

export interface SyncStatus {
  configured: boolean;
  hasToken: boolean;
  login?: string;
  gistId?: string;
  autoSync: boolean;
  items: SyncItemFlags;
  hasPassphrase: boolean;
  syncing: boolean;
  lastSyncAt?: string;
  lastError?: string;
}

export interface SyncConfigureInput {
  /** undefined = 保留原值；'' = 清除；非空 = 替换。 */
  token?: string;
  /** undefined = 保留原值；'' = 自动创建（清除绑定）；非空 = 绑定该 Gist。 */
  gistId?: string;
  autoSync?: boolean;
  items?: Partial<SyncItemFlags>;
  /** undefined/'' = 保留原值；null = 清除；非空（>=8 位）= 设置/更换。 */
  passphrase?: string | null;
}

export interface SyncTestInput {
  token?: string;
  gistId?: string;
}

export interface SyncTestResult {
  ok: boolean;
  login?: string;
  gistId?: string;
  message: string;
}

export type SyncRunMode = 'bidirectional' | 'push' | 'pull';

export interface SyncRunInput {
  mode: SyncRunMode;
  local: LocalSyncInput;
}

export interface SyncChangeCounts {
  pushed: number;
  pulled: number;
  conflicts: number;
}

export interface SyncRunResult {
  status: SyncStatus;
  snapshot: LocalSyncSnapshot;
  nodesChanged: boolean;
  summary: SyncChangeCounts;
  message: string;
}

export interface SyncEntryChange {
  collection: SyncCollection;
  id: string;
  kind: 'added' | 'removed' | 'updated';
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 确定性 JSON（对象键排序；undefined 字段丢弃），用于指纹与等值比较。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const out = JSON.stringify(value);
    return out === undefined ? 'null' : out;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function parseTime(updatedAt: string): number {
  const t = Date.parse(updatedAt);
  return Number.isFinite(t) ? t : 0;
}

function cloneEntry(entry: SyncEntry): SyncEntry {
  const out: SyncEntry = { updatedAt: entry.updatedAt };
  if (entry.deleted === true) {
    out.deleted = true;
    return out;
  }
  if (entry.value !== undefined) {
    out.value = JSON.parse(JSON.stringify(entry.value)) as unknown;
  }
  return out;
}

function cloneCollectionEntries(map: Record<string, SyncEntry>): Record<string, SyncEntry> {
  const out: Record<string, SyncEntry> = {};
  for (const [id, entry] of Object.entries(map)) out[id] = cloneEntry(entry);
  return out;
}

export function createEmptySyncDocument(deviceId = ''): SyncDocument {
  return {
    schema: SYNC_SCHEMA,
    version: SYNC_VERSION,
    deviceId,
    generatedAt: '',
    collections: {},
  };
}

// ---------------------------------------------------------------------------
// 校验 / 序列化
// ---------------------------------------------------------------------------

function parseEntry(collection: string, id: string, raw: unknown): SyncEntry {
  if (!isRecord(raw)) {
    throw new Error(`同步数据条目非法：${collection}.${id}`);
  }
  if (typeof raw.updatedAt !== 'string' || raw.updatedAt.trim() === '') {
    throw new Error(`同步数据条目缺少 updatedAt：${collection}.${id}`);
  }
  if (raw.deleted !== undefined && raw.deleted !== true) {
    throw new Error(`同步数据条目 deleted 字段非法：${collection}.${id}`);
  }
  const deleted = raw.deleted === true;
  if (!deleted && raw.value === undefined) {
    throw new Error(`同步数据条目缺少 value 或 deleted：${collection}.${id}`);
  }
  const entry: SyncEntry = { updatedAt: raw.updatedAt };
  if (deleted) {
    entry.deleted = true;
  } else {
    entry.value = raw.value;
  }
  return entry;
}

/**
 * 严格解析同步文档：
 * - schema 必须为 `sqldiff-sync`；
 * - version 必须为 1；高于 1 提示升级，低于/非法直接报错；
 * - collections 缺失容错为空；未知集合 / 未知字段丢弃（不写入本地）；
 * - 每个条目必须含 updatedAt 且含 value 或 deleted:true。
 */
export function parseSyncDocument(raw: unknown): SyncDocument {
  let source: unknown = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source) as unknown;
    } catch {
      throw new Error('同步数据不是合法 JSON');
    }
  }
  if (!isRecord(source)) {
    throw new Error('同步数据格式非法：根节点必须是对象');
  }
  if (source.schema !== SYNC_SCHEMA) {
    throw new Error(`同步数据 schema 不受支持：${String(source.schema)}`);
  }
  const version = source.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error('同步数据版本号非法');
  }
  if (version > SYNC_VERSION) {
    throw new Error(`同步数据来自更新版本的 SqlDiff（version ${version}），请先升级 SqlDiff 后再同步`);
  }
  if (version !== SYNC_VERSION) {
    throw new Error(`不支持的同步数据版本：${version}`);
  }
  if (source.collections !== undefined && !isRecord(source.collections)) {
    throw new Error('同步数据 collections 字段非法');
  }
  const collections: SyncCollections = {};
  if (isRecord(source.collections)) {
    for (const collection of SYNC_COLLECTIONS) {
      if (!(collection in source.collections)) continue;
      const rawMap = source.collections[collection];
      if (!isRecord(rawMap)) {
        throw new Error(`同步数据集合非法：${collection}`);
      }
      const map: Record<string, SyncEntry> = {};
      for (const [id, rawEntry] of Object.entries(rawMap)) {
        if (!id) throw new Error(`同步数据集合 ${collection} 含空条目 id`);
        map[id] = parseEntry(collection, id, rawEntry);
      }
      collections[collection] = map;
    }
  }
  return {
    schema: SYNC_SCHEMA,
    version: SYNC_VERSION,
    deviceId: typeof source.deviceId === 'string' ? source.deviceId : '',
    generatedAt: typeof source.generatedAt === 'string' ? source.generatedAt : '',
    collections,
  };
}

export function serializeSyncDocument(doc: SyncDocument): string {
  return JSON.stringify({
    schema: SYNC_SCHEMA,
    version: SYNC_VERSION,
    deviceId: doc.deviceId,
    generatedAt: doc.generatedAt,
    collections: doc.collections,
  });
}

// ---------------------------------------------------------------------------
// 合并
// ---------------------------------------------------------------------------

/**
 * 合并两份同步文档：
 * - 仅合并 flags 启用的集合；未启用集合保留远端原样（PATCH 不丢数据）；
 * - 每个启用集合逐 id 合并：仅一侧存在取该侧；双侧都有取 updatedAt 更晚者，
 *   时间相同（或都非法）取远端，保证多端收敛；deleted tombstone 与 value 一同参与比较；
 * - 输出条目顺序：本地条目顺序在前，远端独有条目追加在后（保持数组型配置顺序）。
 */
export function mergeSyncDocuments(
  local: SyncDocument,
  remote: SyncDocument,
  flags: SyncItemFlags,
  generatedAt: string = local.generatedAt || remote.generatedAt || '',
): SyncDocument {
  const collections: SyncCollections = {};
  for (const collection of SYNC_COLLECTIONS) {
    if (!isSyncCollectionEnabled(collection, flags)) {
      const remoteMap = remote.collections[collection];
      if (remoteMap) collections[collection] = cloneCollectionEntries(remoteMap);
      continue;
    }
    const localMap = local.collections[collection] ?? {};
    const remoteMap = remote.collections[collection] ?? {};
    const merged: Record<string, SyncEntry> = {};
    for (const [id, localEntry] of Object.entries(localMap)) {
      const remoteEntry = remoteMap[id];
      if (!remoteEntry) {
        merged[id] = cloneEntry(localEntry);
        continue;
      }
      // 时间相同取远端。
      if (parseTime(localEntry.updatedAt) > parseTime(remoteEntry.updatedAt)) {
        merged[id] = cloneEntry(localEntry);
      } else {
        merged[id] = cloneEntry(remoteEntry);
      }
    }
    for (const [id, remoteEntry] of Object.entries(remoteMap)) {
      if (!(id in localMap)) merged[id] = cloneEntry(remoteEntry);
    }
    collections[collection] = merged;
  }
  return {
    schema: SYNC_SCHEMA,
    version: SYNC_VERSION,
    deviceId: local.deviceId,
    generatedAt,
    collections,
  };
}

function entryKey(entry: SyncEntry): string {
  return stableStringify({
    updatedAt: entry.updatedAt,
    deleted: entry.deleted === true,
    value: entry.deleted === true ? null : entry.value,
  });
}

/**
 * 统计 local → merged 的变化：
 * - pushed：合并结果等于本地条目且与远端不同（本地改动将上传）；
 * - pulled：合并结果来自远端（远端新增或远端时间更新胜出）；
 * - conflicts：双侧均存在且条目内容不同（无论最终哪侧胜出）。
 */
export function countChanges(
  local: SyncDocument,
  merged: SyncDocument,
  remote?: SyncDocument | null,
): SyncChangeCounts {
  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;
  for (const collection of SYNC_COLLECTIONS) {
    const localMap = local.collections[collection] ?? {};
    const mergedMap = merged.collections[collection] ?? {};
    const remoteMap = remote?.collections[collection] ?? {};
    const ids = new Set([
      ...Object.keys(localMap),
      ...Object.keys(mergedMap),
      ...Object.keys(remoteMap),
    ]);
    for (const id of ids) {
      const localEntry = localMap[id];
      const mergedEntry = mergedMap[id];
      const remoteEntry = remoteMap[id];
      if (!mergedEntry) continue;
      const mergedKey = entryKey(mergedEntry);
      const localKey = localEntry ? entryKey(localEntry) : null;
      const remoteKey = remoteEntry ? entryKey(remoteEntry) : null;
      if (localEntry && remoteEntry && localKey !== remoteKey) conflicts += 1;
      if (!localEntry) {
        pulled += 1;
        continue;
      }
      if (mergedKey !== localKey) {
        pulled += 1;
        continue;
      }
      if (!remoteEntry || remoteKey !== localKey) pushed += 1;
    }
  }
  return { pushed, pulled, conflicts };
}

/** 条目级差异列表（本地前后文档比较，按集合/id 排序）。 */
export function diffDocuments(before: SyncDocument, after: SyncDocument): SyncEntryChange[] {
  const out: SyncEntryChange[] = [];
  for (const collection of SYNC_COLLECTIONS) {
    const a = before.collections[collection] ?? {};
    const b = after.collections[collection] ?? {};
    const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const id of ids) {
      const ae = a[id];
      const be = b[id];
      if (!ae && be) out.push({ collection, id, kind: 'added' });
      else if (ae && !be) out.push({ collection, id, kind: 'removed' });
      else if (ae && be && entryKey(ae) !== entryKey(be)) out.push({ collection, id, kind: 'updated' });
    }
  }
  return out;
}

/**
 * 清理超过 maxAgeDays（默认 30 天）的 tombstone；值条目原样保留。
 * 传入 flags 时只清理已启用集合的 tombstone（未启用集合原样保留，保证不删除远端对应内容）。
 */
export function pruneTombstones(
  doc: SyncDocument,
  nowMs: number,
  maxAgeDays = 30,
  flags?: SyncItemFlags,
): SyncDocument {
  const cutoff = nowMs - maxAgeDays * 24 * 60 * 60 * 1000;
  const collections: SyncCollections = {};
  for (const collection of SYNC_COLLECTIONS) {
    const map = doc.collections[collection];
    if (!map) continue;
    if (flags && !isSyncCollectionEnabled(collection, flags)) {
      collections[collection] = cloneCollectionEntries(map);
      continue;
    }
    const kept: Record<string, SyncEntry> = {};
    for (const [id, entry] of Object.entries(map)) {
      if (entry.deleted === true && parseTime(entry.updatedAt) < cutoff) continue;
      kept[id] = cloneEntry(entry);
    }
    if (Object.keys(kept).length > 0) collections[collection] = kept;
  }
  return { ...doc, collections };
}

// ---------------------------------------------------------------------------
// 渲染层本地快照校验
// ---------------------------------------------------------------------------

/** 解析/归一化渲染层传入的本地快照（不含秘密）。非法输入抛可读错误。 */
export function parseLocalSyncSnapshot(raw: unknown): LocalSyncSnapshot {
  if (!isRecord(raw)) throw new Error('同步输入非法：local 必须是对象');
  const groupsRaw = raw.nodeGroups;
  if (groupsRaw !== undefined && !Array.isArray(groupsRaw)) {
    throw new Error('同步输入非法：nodeGroups 必须是数组');
  }
  const scenariosRaw = raw.scenarios;
  if (scenariosRaw !== undefined && !Array.isArray(scenariosRaw)) {
    throw new Error('同步输入非法：scenarios 必须是数组');
  }
  const selectedRaw = raw.selectedScenarioIds;
  if (selectedRaw !== undefined && !Array.isArray(selectedRaw)) {
    throw new Error('同步输入非法：selectedScenarioIds 必须是数组');
  }
  const normalizedScenarios =
    scenariosRaw === undefined ? [] : normalizeScenarios(scenariosRaw);
  if (normalizedScenarios === null) {
    throw new Error('同步输入非法：scenarios 内容无效');
  }
  const appearanceRaw = isRecord(raw.appearance) ? raw.appearance : {};
  const appearance: Appearance = {
    themeMode:
      raw.appearance === undefined
        ? defaultAppearance().themeMode
        : normalizeThemeMode(appearanceRaw.themeMode),
    accent:
      raw.appearance === undefined
        ? defaultAppearance().accent
        : normalizeAccentColor(appearanceRaw.accent),
  };
  const preflightRaw = Array.isArray(raw.preflightHistory) ? raw.preflightHistory : [];
  return {
    nodeGroups: normalizeNodeGroups(groupsRaw ?? []),
    scenarios: normalizedScenarios,
    selectedScenarioIds: [
      ...new Set(
        (selectedRaw ?? []).filter((x): x is string => typeof x === 'string' && x.length > 0),
      ),
    ],
    appearance,
    preflightHistory: preflightRaw.filter(isPreflightHistoryEntry),
  };
}

/** 供测试与调用方复用：节点秘密映射类型（仅用于类型标注，不进入同步文档明文）。 */
export type SyncSecretMap = Record<string, SecretBundle | undefined>;

/** 供类型引用：确保 NodeMeta 在同步文档中的 value 形状。 */
export type SyncNodeValue = NodeMeta;
