// P1-2 离线 Schema 快照存储与采集（主进程独占）。
//
// 存储：`<userData>/snapshots/<id>.json`（目录自动创建、原子写 tmp+rename）。
// - 快照只含结构元数据（DDL）、授权可见性、覆盖跳过明细与非秘密来源信息；
//   **绝不写入密码/私钥/passphrase/Token**（source 仅 alias/database/host/port）。
// - 列表返回轻量 meta + corruptCount：损坏/高版本文件跳过并计数，不覆盖、不抛错；
// - 采集复用 P1-1 引擎适配器（MySQL / MariaDB / PostgreSQL），只读采集，不做数据采集；
// - id 校验字符集（防路径穿越），rename 只改文件内 name 不重命名文件。

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Engine } from '../src-core/engine';
import { resolveEngine } from '../src-core/engine';
import {
  SNAPSHOT_KIND,
  SNAPSHOT_VERSION,
  assertSnapshotHasNoSecrets,
  normalizeSnapshotName,
  parseSnapshot,
  serializeSnapshot,
  snapshotMetaOf,
  type SchemaSnapshot,
  type SnapshotCaptureInput,
  type SnapshotListResult,
  type SnapshotMeta,
} from '../src-core/snapshot';
import type { SecretBundle } from '../src-core/types';
import { getEngineAdapter, type EngineAdapter, type DbPoolLike } from './engines';
import { MAX_CONCURRENCY } from './metadata';
import { loadNodes, resolveUserDataDir } from './store-json';

/** 主进程上下文：userDataDir + 可选 vault（capture 取该节点密钥，仅内存使用）。 */
export interface SnapshotContext {
  userDataDir: string;
  vault?: { getNodeSecret(id: string): SecretBundle | null | undefined };
}

export interface SnapshotCaptureDeps {
  /** 测试可注入假适配器；缺省按节点引擎取 getEngineAdapter。 */
  adapter?: EngineAdapter;
  now?: () => Date;
  newId?: () => string;
}

export interface SnapshotImportDeps {
  newId?: () => string;
}

/** 安全 id 字符集：随机 UUID 与单测 id 均满足；非法 id 拒绝（防 ../ 路径穿越）。 */
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function snapshotsDir(userDataDir?: string): string {
  return path.join(resolveUserDataDir(userDataDir), 'snapshots');
}

export function snapshotFilePath(userDataDir: string | undefined, id: string): string {
  assertSafeId(id);
  return path.join(snapshotsDir(userDataDir), `${id}.json`);
}

function assertSafeId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !SAFE_ID_RE.test(id)) {
    throw new Error('快照: 非法的快照 id');
  }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeSnapshotAtomic(file: string, snapshot: SchemaSnapshot): void {
  assertSnapshotHasNoSecrets(snapshot);
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, serializeSnapshot(snapshot), 'utf8');
  fs.renameSync(tmp, file);
}

function readSnapshotFile(file: string): SchemaSnapshot {
  const raw = fs.readFileSync(file, 'utf8');
  return parseSnapshot(raw);
}

/** 扫描快照目录：返回按创建时间倒序的轻量 meta；损坏/非法文件跳过并计数。 */
export function listSnapshots(ctx: SnapshotContext): SnapshotListResult {
  const dir = snapshotsDir(ctx.userDataDir);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return { items: [], corruptCount: 0 };
  }
  const items: SnapshotMeta[] = [];
  let corruptCount = 0;
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const file = path.join(dir, entry);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) continue;
      const snap = readSnapshotFile(file);
      items.push(snapshotMetaOf(snap, stat.size));
    } catch {
      corruptCount += 1;
    }
  }
  items.sort((a, b) => {
    const t = b.createdAt.localeCompare(a.createdAt);
    return t !== 0 ? t : a.name.localeCompare(b.name);
  });
  return { items, corruptCount };
}

/** 读取完整快照（不存在/非法/损坏均抛出可读中文错误）。 */
export function getSnapshot(ctx: SnapshotContext, id: string): SchemaSnapshot {
  const file = snapshotFilePath(ctx.userDataDir, id);
  if (!fs.existsSync(file)) throw new Error(`快照: 未找到快照（${id}）`);
  return readSnapshotFile(file);
}

/** 重命名：只改文件内 name（id/文件名不变），名称归一后为空/过长拒绝。 */
export function renameSnapshot(ctx: SnapshotContext, id: string, name: unknown): SchemaSnapshot {
  const normalized = normalizeSnapshotName(name);
  const file = snapshotFilePath(ctx.userDataDir, id);
  if (!fs.existsSync(file)) throw new Error(`快照: 未找到快照（${id}）`);
  const current = readSnapshotFile(file);
  const updated: SchemaSnapshot = { ...current, name: normalized };
  writeSnapshotAtomic(file, updated);
  return updated;
}

/** 删除快照；文件不存在返回 false。 */
export function removeSnapshot(ctx: SnapshotContext, id: string): boolean {
  const file = snapshotFilePath(ctx.userDataDir, id);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}

/**
 * 导入快照文档（不可信输入）：parseSnapshot 严格校验；
 * id 非法或已存在时生成新 id（绝不覆盖现有快照文件）；名称归一后写入。
 */
export function importSnapshot(
  ctx: SnapshotContext,
  doc: unknown,
  deps: SnapshotImportDeps = {},
): SchemaSnapshot {
  const parsed = parseSnapshot(doc);
  const dir = snapshotsDir(ctx.userDataDir);
  let id = parsed.id;
  const candidateFile = SAFE_ID_RE.test(id) ? path.join(dir, `${id}.json`) : null;
  if (!candidateFile || fs.existsSync(candidateFile)) {
    id = deps.newId ? deps.newId() : randomUUID();
  }
  assertSafeId(id);
  const snapshot: SchemaSnapshot = { ...parsed, id };
  writeSnapshotAtomic(snapshotFilePath(ctx.userDataDir, id), snapshot);
  return snapshot;
}

/**
 * 从节点采集结构快照：
 * - 校验节点/名称 → 引擎适配器建池（SSH 复用既有隧道）→ 只读 fetchMetadata + assessVisibility
 *   → finally 关闭池 → 组装快照（无秘密）→ 原子写。
 * - 采集失败不写文件（无部分写入）。
 */
export async function captureSnapshot(
  ctx: SnapshotContext,
  input: SnapshotCaptureInput,
  deps: SnapshotCaptureDeps = {},
): Promise<SchemaSnapshot> {
  if (!input || typeof input !== 'object' || typeof input.nodeId !== 'string' || !input.nodeId.trim()) {
    throw new Error('快照: 缺少节点 id');
  }
  const nodeId = input.nodeId.trim();
  const name = normalizeSnapshotName(input.name);
  if (input.tableFilter !== undefined && typeof input.tableFilter !== 'string') {
    throw new Error('快照: 表过滤参数非法');
  }
  const tableFilter = typeof input.tableFilter === 'string' ? input.tableFilter : '';

  const nodes = loadNodes(ctx.userDataDir);
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`快照: 未找到节点（${nodeId}），请重新选择`);

  const engine: Engine = resolveEngine(node);
  const adapter = deps.adapter ?? getEngineAdapter(engine);
  const secret: SecretBundle = ctx.vault?.getNodeSecret(nodeId) ?? {};

  let pool: DbPoolLike | null = null;
  let metadata: SchemaSnapshot['metadata'];
  let visibility: SchemaSnapshot['visibility'];
  let skipped: SchemaSnapshot['skipped'];
  try {
    pool = await adapter.createPool(node, secret);
    const [snap, vis] = await Promise.all([
      adapter.fetchMetadata(pool, node, { tableFilter, concurrency: MAX_CONCURRENCY }),
      adapter.assessVisibility(pool, node),
    ]);
    metadata = snap.meta;
    skipped = snap.skipped;
    visibility = vis;
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(`快照: 采集失败：${String(err)}`);
  } finally {
    if (pool) {
      await Promise.allSettled([pool.end()]);
    }
  }

  const id = deps.newId ? deps.newId() : randomUUID();
  assertSafeId(id);
  const snapshot: SchemaSnapshot = {
    kind: SNAPSHOT_KIND,
    version: SNAPSHOT_VERSION,
    id,
    name,
    createdAt: (deps.now ? deps.now() : new Date()).toISOString(),
    engine,
    source: {
      nodeAlias: node.alias,
      database: node.database,
      host: node.host,
      port: node.port,
    },
    metadata,
    visibility,
    skipped: skipped ?? [],
  };
  assertSnapshotHasNoSecrets(snapshot);
  writeSnapshotAtomic(snapshotFilePath(ctx.userDataDir, id), snapshot);
  return snapshot;
}
