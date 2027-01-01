// P1-2 离线 Schema 快照：纯逻辑模块（浏览器 + 主进程共享，无 Node 依赖）。
//
// 事实来源：
// - 快照 JSON schema（kind/version/严格校验/错误文案）；
// - 快照名称归一、展示标签、轻量 meta；
// - CompareSource helper（node ↔ snapshot 来源解析 / 快照检测）；
// - 敏感字段断言（快照绝不包含密码/私钥/口令/Tokens）。
//
// 快照只含结构元数据（name → DDL）、授权可见性与覆盖跳过明细；不含任何行数据或凭据。

import type { Engine } from './engine';
import { isEngine } from './engine';
import type { DatabaseMetadata } from './metadata-types';
import type {
  CompareSource,
  CoverageReason,
  CoverageSkip,
  ObjectType,
  VisibilityAssessment,
} from './types';

export type { CompareSource } from './types';

export const SNAPSHOT_KIND = 'sqldiff-schema-snapshot';
export const SNAPSHOT_VERSION = 1 as const;
export const SNAPSHOT_NAME_MAX_LENGTH = 80;

/** 快照对比 + 数据 scope 的明确拒绝文案（renderer store 与主进程共用）。 */
export const SNAPSHOT_NO_DATA_MESSAGE =
  '快照对比暂不支持数据对比，请选择仅结构场景或改用实时节点';

/** 快照来源信息：仅非秘密字段（不含 user / password / privateKey 等）。 */
export interface SnapshotSourceInfo {
  nodeAlias?: string;
  database: string;
  host?: string;
  port?: number;
}

/** 版本化 Schema 快照（`userData/snapshots/<id>.json` / 导出 JSON）。 */
export interface SchemaSnapshot {
  kind: typeof SNAPSHOT_KIND;
  version: typeof SNAPSHOT_VERSION;
  id: string;
  name: string;
  createdAt: string;
  engine: Engine;
  source: SnapshotSourceInfo;
  metadata: DatabaseMetadata;
  visibility?: VisibilityAssessment;
  skipped?: CoverageSkip[];
  serverVersion?: string;
}

/** 列表展示用的轻量元数据（不含完整 metadata，避免列表一次载入大库 DDL）。 */
export interface SnapshotMeta {
  id: string;
  name: string;
  createdAt: string;
  engine: Engine;
  source: SnapshotSourceInfo;
  tableCount: number;
  viewCount: number;
  procedureCount: number;
  functionCount: number;
  /** 快照 JSON 大小（字节，列表展示用；由 list 或快照内容计算）。 */
  sizeBytes?: number;
  serverVersion?: string;
}

export interface SnapshotListResult {
  items: SnapshotMeta[];
  corruptCount: number;
}

export interface SnapshotCaptureInput {
  nodeId: string;
  name: string;
  tableFilter?: string;
}

/** 快照中绝不允许出现的字段名（大小写不敏感比较）。 */
const FORBIDDEN_SECRET_KEYS: ReadonlySet<string> = new Set([
  'password',
  'pass',
  'userpassword',
  'sshpassword',
  'privatekey',
  'passphrase',
  'secret',
  'secrets',
  'secretsenc',
  'token',
  'vaultciphertext',
  'apikey',
]);

const OBJECT_TYPES: ReadonlySet<string> = new Set(['table', 'view', 'procedure', 'function']);
const COVERAGE_REASONS: ReadonlySet<string> = new Set([
  'permission-denied',
  'object-missing',
  'aborted',
  'unknown',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function assertNoSecretKeys(record: Record<string, unknown>, scope: string): void {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      throw new Error(`快照包含敏感字段：${scope ? `${scope}.` : ''}${key}`);
    }
  }
}

/**
 * 归一快照名称：去控制字符、trim、非空、长度 ≤ 80。
 * 非法时抛出可读中文错误（主进程 IPC 与 UI 表单共用）。
 */
/** 去掉 C0/C1 控制字符（含换行/制表符与 NUL）；不用正则避免 no-control-regex。 */
function stripControlChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += ch;
  }
  return out;
}

export function normalizeSnapshotName(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('快照名称不能为空');
  const cleaned = stripControlChars(raw).trim();
  if (!cleaned) throw new Error('快照名称不能为空');
  if (Array.from(cleaned).length > SNAPSHOT_NAME_MAX_LENGTH) {
    throw new Error(`快照名称过长（最多 ${SNAPSHOT_NAME_MAX_LENGTH} 个字符）`);
  }
  return cleaned;
}

/** 默认快照名：`<alias>-<YYYYMMDD-HHmm>`（本地时间）。 */
export function defaultSnapshotName(alias: string, date: Date = new Date()): string {
  const base = stripControlChars(typeof alias === 'string' ? alias : '').trim() || 'snapshot';
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`;
  const full = `${base}-${stamp}`;
  const chars = Array.from(full);
  return chars.length > SNAPSHOT_NAME_MAX_LENGTH
    ? chars.slice(0, SNAPSHOT_NAME_MAX_LENGTH).join('')
    : full;
}

/** 界面展示标签：「快照：name」。 */
export function snapshotLabel(s: Pick<SchemaSnapshot, 'name'> | Pick<SnapshotMeta, 'name'>): string {
  return `快照：${s.name}`;
}

/** 快照 → CompareSource。 */
export function snapshotSourceOf(s: Pick<SchemaSnapshot, 'id'>): CompareSource {
  return { kind: 'snapshot', snapshotId: s.id };
}

/** 节点 id → CompareSource（空 id 返回 null）。 */
export function compareSourceOfNode(nodeId: string | null | undefined): CompareSource | null {
  return typeof nodeId === 'string' && nodeId ? { kind: 'node', nodeId } : null;
}

export function isSnapshotSource(src: CompareSource | null | undefined): boolean {
  return !!src && src.kind === 'snapshot';
}

export type CompareSlotKind = 'node' | 'snapshot';

/** A/B 槽状态（来源类型 + 节点 id / 快照 id）→ CompareSource；未选择返回 null。 */
export function compareSourceOfSlot(
  kind: CompareSlotKind,
  nodeId: string | null | undefined,
  snapshotId: string | null | undefined,
): CompareSource | null {
  if (kind === 'snapshot') {
    return typeof snapshotId === 'string' && snapshotId
      ? { kind: 'snapshot', snapshotId }
      : null;
  }
  return compareSourceOfNode(nodeId);
}

function serializedByteLength(s: SchemaSnapshot): number {
  const text = serializeSnapshot(s);
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return text.length;
}

/** 快照 → 列表轻量 meta（对象计数含 skipped/null 项，与采集枚举口径一致）。 */
export function snapshotMetaOf(s: SchemaSnapshot, sizeBytes?: number): SnapshotMeta {
  return {
    id: s.id,
    name: s.name,
    createdAt: s.createdAt,
    engine: s.engine,
    source: { ...s.source },
    tableCount: Object.keys(s.metadata.tables).length,
    viewCount: Object.keys(s.metadata.views).length,
    procedureCount: Object.keys(s.metadata.procedures).length,
    functionCount: Object.keys(s.metadata.functions).length,
    sizeBytes: typeof sizeBytes === 'number' ? sizeBytes : serializedByteLength(s),
    ...(s.serverVersion ? { serverVersion: s.serverVersion } : {}),
  };
}

/** 扫描快照顶层与 source 是否含敏感字段名（metadata 为用户库 DDL，不做文本匹配避免误报）。 */
export function assertSnapshotHasNoSecrets(raw: unknown): void {
  if (!isRecord(raw)) return;
  assertNoSecretKeys(raw, '');
  if (isRecord(raw.source)) assertNoSecretKeys(raw.source, 'source');
}

function parseMetadata(raw: unknown): DatabaseMetadata {
  if (raw === undefined || raw === null || !isRecord(raw)) {
    throw new Error('快照缺少元数据');
  }
  const keys = ['tables', 'views', 'procedures', 'functions'] as const;
  const out: DatabaseMetadata = { tables: {}, views: {}, procedures: {}, functions: {} };
  for (const key of keys) {
    const category = raw[key];
    if (!isRecord(category)) {
      throw new Error(`快照元数据格式无效：缺少 metadata.${key}`);
    }
    const map: Record<string, string | null> = {};
    for (const [name, ddl] of Object.entries(category)) {
      if (ddl !== null && typeof ddl !== 'string') {
        throw new Error(`快照元数据格式无效：metadata.${key}.${name} 须为字符串或 null`);
      }
      map[name] = ddl;
    }
    out[key] = map;
  }
  return out;
}

function parseSource(raw: unknown): SnapshotSourceInfo {
  if (!isRecord(raw)) throw new Error('快照文件格式无效：缺少 source');
  assertNoSecretKeys(raw, 'source');
  if (typeof raw.database !== 'string') {
    throw new Error('快照文件格式无效：source.database 缺失');
  }
  const out: SnapshotSourceInfo = { database: raw.database };
  if (raw.nodeAlias !== undefined) {
    if (typeof raw.nodeAlias !== 'string') {
      throw new Error('快照文件格式无效：source.nodeAlias 非法');
    }
    out.nodeAlias = raw.nodeAlias;
  }
  if (raw.host !== undefined) {
    if (typeof raw.host !== 'string') {
      throw new Error('快照文件格式无效：source.host 非法');
    }
    out.host = raw.host;
  }
  if (raw.port !== undefined) {
    if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) {
      throw new Error('快照文件格式无效：source.port 非法');
    }
    out.port = raw.port;
  }
  return out;
}

function parseVisibility(raw: unknown): VisibilityAssessment {
  if (!isRecord(raw)) throw new Error('快照文件格式无效：visibility 字段非法');
  if (typeof raw.reliable !== 'boolean') {
    throw new Error('快照文件格式无效：visibility.reliable 非法');
  }
  if (!isRecord(raw.byDatabase)) {
    throw new Error('快照文件格式无效：visibility.byDatabase 非法');
  }
  const byDatabase: Record<string, 'full' | 'partial'> = {};
  for (const [db, verdict] of Object.entries(raw.byDatabase)) {
    if (verdict !== 'full' && verdict !== 'partial') {
      throw new Error(`快照文件格式无效：visibility.byDatabase.${db} 非法`);
    }
    byDatabase[db] = verdict;
  }
  return { byDatabase, reliable: raw.reliable };
}

function parseSkipped(raw: unknown): CoverageSkip[] {
  if (!Array.isArray(raw)) throw new Error('快照文件格式无效：skipped 字段非法');
  return raw.map((item, i) => {
    if (!isRecord(item)) throw new Error(`快照文件格式无效：skipped[${i}] 非法`);
    if (!isNonEmptyString(item.name)) {
      throw new Error(`快照文件格式无效：skipped[${i}].name 非法`);
    }
    if (typeof item.objectType !== 'string' || !OBJECT_TYPES.has(item.objectType)) {
      throw new Error(`快照文件格式无效：skipped[${i}].objectType 非法`);
    }
    if (typeof item.reason !== 'string' || !COVERAGE_REASONS.has(item.reason)) {
      throw new Error(`快照文件格式无效：skipped[${i}].reason 非法`);
    }
    return {
      name: item.name,
      objectType: item.objectType as ObjectType,
      reason: item.reason as CoverageReason,
    };
  });
}

/**
 * 严格解析/校验快照（接受对象或 JSON 文本）。
 * 错误均为可读中文：未知 kind / 高版本区分提示 / 缺元数据 / 字段非法 / 敏感字段。
 * 只产出白名单字段，未知顶层字段被丢弃；含敏感字段名则拒绝。
 */
export function parseSnapshot(raw: unknown): SchemaSnapshot {
  let input: unknown = raw;
  if (typeof raw === 'string') {
    try {
      input = JSON.parse(raw);
    } catch {
      throw new Error('快照文件格式无效：JSON 解析失败');
    }
  }
  if (!isRecord(input)) throw new Error('快照文件格式无效：顶层须为对象');

  if (typeof input.kind !== 'string' || input.kind !== SNAPSHOT_KIND) {
    if (isNonEmptyString(input.kind)) {
      throw new Error(`快照文件格式无效：未知的 kind（${input.kind}）`);
    }
    throw new Error('快照文件格式无效：缺少 kind');
  }
  if (typeof input.version === 'number' && Number.isInteger(input.version) && input.version > SNAPSHOT_VERSION) {
    throw new Error(`快照版本过高（v${input.version}），请升级 SqlDiff`);
  }
  if (input.version !== SNAPSHOT_VERSION) {
    throw new Error(`快照文件格式无效：不支持的版本（${String(input.version)}）`);
  }
  assertSnapshotHasNoSecrets(input);

  if (!isNonEmptyString(input.id)) throw new Error('快照文件格式无效：缺少 id');
  if (typeof input.name !== 'string') throw new Error('快照文件格式无效：缺少 name');
  const name = normalizeSnapshotName(input.name);
  if (!isNonEmptyString(input.createdAt)) throw new Error('快照文件格式无效：缺少 createdAt');
  if (!isEngine(input.engine)) {
    throw new Error(`快照文件格式无效：引擎非法（${String(input.engine)}）`);
  }
  const source = parseSource(input.source);
  const metadata = parseMetadata(input.metadata);
  const visibility = input.visibility === undefined ? undefined : parseVisibility(input.visibility);
  const skipped = input.skipped === undefined ? undefined : parseSkipped(input.skipped);
  if (input.serverVersion !== undefined && typeof input.serverVersion !== 'string') {
    throw new Error('快照文件格式无效：serverVersion 非法');
  }

  return {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id: input.id,
    name,
    createdAt: input.createdAt,
    engine: input.engine,
    source,
    metadata,
    ...(visibility ? { visibility } : {}),
    ...(skipped ? { skipped } : {}),
    ...(typeof input.serverVersion === 'string' ? { serverVersion: input.serverVersion } : {}),
  };
}

/** 序列化快照为带缩进的 JSON 文本（落盘/导出共用）。 */
export function serializeSnapshot(s: SchemaSnapshot): string {
  assertSnapshotHasNoSecrets(s);
  return `${JSON.stringify(s, null, 2)}\n`;
}

/**
 * 解析请求某一侧的来源（不可信输入）：显式 aSource/bSource 优先；
 * 若显式字段存在但非法则返回 null（不静默回退 aId/bId）；缺省回退旧 aId/bId。
 */
export function requestSourceOf(
  request: { aId?: unknown; bId?: unknown; aSource?: unknown; bSource?: unknown } | null | undefined,
  side: 'A' | 'B',
): CompareSource | null {
  if (!request) return null;
  const explicit = side === 'A' ? request.aSource : request.bSource;
  if (explicit !== undefined && explicit !== null) {
    if (!isRecord(explicit)) return null;
    if (explicit.kind === 'node' && isNonEmptyString(explicit.nodeId)) {
      return { kind: 'node', nodeId: explicit.nodeId };
    }
    if (explicit.kind === 'snapshot' && isNonEmptyString(explicit.snapshotId)) {
      return { kind: 'snapshot', snapshotId: explicit.snapshotId };
    }
    return null;
  }
  const legacyId = side === 'A' ? request.aId : request.bId;
  return isNonEmptyString(legacyId) ? { kind: 'node', nodeId: legacyId } : null;
}

/** 请求任一来源为快照（Preflight / 数据对比门控用）。 */
export function requestHasSnapshot(
  request: { aId?: unknown; bId?: unknown; aSource?: unknown; bSource?: unknown } | null | undefined,
): boolean {
  if (!request) return false;
  return (
    requestSourceOf(request, 'A')?.kind === 'snapshot' ||
    requestSourceOf(request, 'B')?.kind === 'snapshot'
  );
}
