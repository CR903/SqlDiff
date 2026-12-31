// P1-1 PostgreSQL 适配器：使用 `pg` 驱动（仅主进程使用，渲染层不得 import）。
//
// 能力范围（PRD / design §3）：
// - 直连 + 现有 SSH 单跳隧道（ensureTunnel 按引擎默认端口 5432 转发 → 127.0.0.1:localPort）；
// - 只读查询：pg_catalog / information_schema 风格 SELECT；不执行任何生成 SQL/DDL；
// - 元数据：schema 固定 `public`（P1 约定），表/视图/函数/过程生成规范化 PostgreSQL DDL；
// - 单对象/类别查询失败按 skipped 记录（不崩整体，null 跳过不变量不变）；
// - 可见性：P1 保守探针（SELECT 表/视图权限 + 函数 EXECUTE 权限），无法证明 → partial/unreliable；
// - Preflight：supportsPreflight=false（调用方明确拒绝）。
//
// 连接错误映射为可读中文（ConnectionError），不泄露密码。

import { engineDefaultPort, resolveEngine } from '../../src-core/engine';
import type { ConnTestResult, NodeMeta, SecretBundle, VisibilityAssessment } from '../../src-core/types';
import { buildPgCreateTable } from '../../src-core/dialects/postgres-table';
import type { PgColumnModel, PgConstraintModel, PgIndexModel } from '../../src-core/dialects/postgres-table';

import { constraintKindOf } from '../../src-core/dialects/postgres-table';
import { normalizeSqlWs } from '../../src-core/dialects/sql';
import {
  classifyCoverageReason,
  mapWithLimit,
  MAX_CONCURRENCY,
  rowsOf,
  type DbQueryable,
  type FetchMetadataOptions,
  type MetadataSnapshot,
} from '../metadata';
import { ensureTunnel, ConnectionError } from '../connection';
import type { CoverageSkip } from '../../src-core/types';
import type { DbPoolLike, EngineAdapter } from './types';

// ---------------------------------------------------------------------------
// 配置与错误映射
// ---------------------------------------------------------------------------

export interface PgPoolConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionTimeoutMillis: number;
  max?: number;
}

export interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  end(): Promise<void>;
}

export interface PgAdapterDeps {
  createPool?: (cfg: PgPoolConfig) => Promise<PgClientLike>;
  createClient?: (cfg: PgPoolConfig) => Promise<PgClientLike>;
}

/** 连接超时（ms）—— 与 MySQL 建连超时一致。 */
export const PG_CONNECT_TIMEOUT_MS = 8_000;

function normPort(port: unknown, fallback: number): number {
  return typeof port === 'number' && Number.isFinite(port) && port > 0 && port < 65536
    ? Math.floor(port)
    : fallback;
}

/** pg 连接配置（SSH 隧道时 host 改写 127.0.0.1 + localPort，与 MySQL 同语义）。 */
export function buildPgPoolConfig(
  node: NodeMeta,
  secret: SecretBundle = {},
  localPort?: number,
): PgPoolConfig {
  const viaTunnel = typeof localPort === 'number';
  return {
    host: viaTunnel ? '127.0.0.1' : node.host,
    port: viaTunnel ? (localPort as number) : normPort(node.port, engineDefaultPort(resolveEngine(node))),
    user: node.user,
    password: secret.password ?? '',
    database: node.database,
    connectionTimeoutMillis: PG_CONNECT_TIMEOUT_MS,
  };
}

const PG_AUTH_CODES = new Set(['28P01', '28000']);
const PG_DB_MISSING_CODES = new Set(['3D000']);
const PG_CONNECT_ERRNOS = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ECONNRESET',
]);

function errorCode(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err ?? '');
}

/** 去掉可能的密码泄露并截断（错误文本只用于展示/诊断，不带凭据）。 */
function sanitizePgMessage(message: string, secret?: SecretBundle): string {
  let out = message;
  for (const candidate of [secret?.password, secret?.sshPassword, secret?.privateKey, secret?.passphrase]) {
    if (typeof candidate === 'string' && candidate.length > 0) out = out.split(candidate).join('***');
  }
  out = out.replace(/password\s*=\s*\S+/gi, 'password=***');
  return out.length > 200 ? `${out.slice(0, 200)}…` : out;
}

function endpointLabel(node: NodeMeta, localPort?: number): string {
  if (typeof localPort === 'number') return `127.0.0.1:${localPort}（经隧道）`;
  return `${node.host}:${normPort(node.port, engineDefaultPort(resolveEngine(node)))}`;
}

/**
 * 把 pg 错误映射为可读中文 ConnectionError；非连接类 SQL 错误原样返回
 * （让 metadata 的 classifyCoverageReason 能按 SQLSTATE 归类，如 42501 / 42P01）。
 */
export function mapPgError(
  err: unknown,
  node: NodeMeta,
  phase: 'connect' | 'query' = 'connect',
  secret?: SecretBundle,
  localPort?: number,
): unknown {
  if (err instanceof ConnectionError) return err;
  const code = errorCode(err);
  const endpoint = endpointLabel(node, localPort);
  const msg = sanitizePgMessage(rawMessage(err), secret);
  if (code && PG_AUTH_CODES.has(code)) {
    return new ConnectionError(
      'PG_AUTH',
      `PostgreSQL 认证失败（${node.user || '?'}@${node.host}）：用户名或密码错误（${code}）`,
    );
  }
  if (code && PG_DB_MISSING_CODES.has(code)) {
    return new ConnectionError(
      'PG_DATABASE_NOT_FOUND',
      `PostgreSQL 数据库不存在（${node.database}）：请检查 database 配置（${code}）`,
    );
  }
  if (code && PG_CONNECT_ERRNOS.has(code)) {
    return new ConnectionError('PG_CONNECT', `PostgreSQL 连接失败（${endpoint}）：无法连接（${code}）`);
  }
  if (code === 'ETIMEDOUT' || /timeout|timed out/i.test(msg)) {
    return new ConnectionError(
      'PG_TIMEOUT',
      `PostgreSQL 连接超时（${endpoint}，${PG_CONNECT_TIMEOUT_MS / 1000} 秒）`,
    );
  }
  if (phase === 'connect') {
    return new ConnectionError('PG_CONNECT', `PostgreSQL 连接失败（${endpoint}）：${msg}`);
  }
  // 查询阶段：非连接类错误保留原始形态（含 SQLSTATE code）交由上层分类。
  return err;
}

function validatePgNode(node: NodeMeta): void {
  if (!node || typeof node !== 'object') throw new ConnectionError('BAD_NODE', '节点为空');
  if (!node.host) throw new ConnectionError('BAD_NODE', `节点 ${node.alias || node.id} 缺少 host`);
  if (!node.user) throw new ConnectionError('BAD_NODE', `节点 ${node.alias || node.id} 缺少 user`);
  if (!node.database) throw new ConnectionError('BAD_NODE', `节点 ${node.alias || node.id} 缺少 database`);
}

// ---------------------------------------------------------------------------
// pg 驱动加载（延迟 import，避免非 PG 路径启动期加载）
// ---------------------------------------------------------------------------

async function defaultCreatePool(cfg: PgPoolConfig): Promise<PgClientLike> {
  const mod = await import('pg');
  const PoolCtor = mod.Pool;
  const pool = new PoolCtor({ ...cfg, max: cfg.max ?? 5 });
  return pool as unknown as PgClientLike;
}

async function defaultCreateClient(cfg: PgPoolConfig): Promise<PgClientLike> {
  const mod = await import('pg');
  const ClientCtor = mod.Client;
  const client = new ClientCtor({ ...cfg, connectionTimeoutMillis: cfg.connectionTimeoutMillis });
  // Client 懒连接：首次 query 时建立连接（错误在 query 阶段抛出并被捕获映射）。
  return client as unknown as PgClientLike;
}

// ---------------------------------------------------------------------------
// 连接
// ---------------------------------------------------------------------------

export async function createPgPool(
  node: NodeMeta,
  secret: SecretBundle = {},
  deps: PgAdapterDeps = {},
): Promise<DbPoolLike> {
  validatePgNode(node);
  let localPort: number | undefined;
  if (node.ssh && node.ssh.enabled) {
    const tunnel = await ensureTunnel(node, secret);
    localPort = tunnel.localPort;
  }
  const cfg = buildPgPoolConfig(node, secret, localPort);
  const factory = deps.createPool ?? defaultCreatePool;
  const pool = await factory(cfg);
  return {
    async query(sql: string, params?: unknown[]): Promise<unknown> {
      try {
        return await pool.query(sql, params);
      } catch (err) {
        throw mapPgError(err, node, 'query', secret, localPort);
      }
    },
    async end(): Promise<void> {
      await pool.end();
    },
  };
}

/**
 * PostgreSQL 连通测试：只做 `SELECT 1`，失败返回结构化中文结果（不抛异常）。
 * 退出/失败都会 end 临时连接；SSH 隧道保留复用（与 MySQL 同语义）。
 */
export async function testPgConnection(
  node: NodeMeta,
  secret: SecretBundle = {},
  deps: PgAdapterDeps = {},
): Promise<ConnTestResult> {
  const started = Date.now();
  const fail = (code: string, message: string): ConnTestResult => ({
    ok: false,
    ms: Date.now() - started,
    code,
    message,
  });
  let client: PgClientLike | null = null;
  try {
    validatePgNode(node);
    let localPort: number | undefined;
    if (node.ssh && node.ssh.enabled) {
      try {
        const tunnel = await ensureTunnel(node, secret);
        localPort = tunnel.localPort;
      } catch (err) {
        if (err instanceof ConnectionError) return fail(err.code, err.message);
        return fail('SSH_CONNECT', `SSH 隧道失败：${sanitizePgMessage(rawMessage(err), secret)}`);
      }
    }
    const cfg = buildPgPoolConfig(node, secret, localPort);
    const factory = deps.createClient ?? defaultCreateClient;
    try {
      client = await factory(cfg);
    } catch (err) {
      const mapped = mapPgError(err, node, 'connect', secret, localPort);
      if (mapped instanceof ConnectionError) return fail(mapped.code, mapped.message);
      return fail('PG_CONNECT', `PostgreSQL 连接失败：${sanitizePgMessage(rawMessage(err), secret)}`);
    }
    try {
      await client.query('SELECT 1');
    } catch (err) {
      const code = errorCode(err);
      const mapped = mapPgError(err, node, 'connect', secret, localPort);
      if (mapped instanceof ConnectionError) return fail(mapped.code, mapped.message);
      // 非连接类错误（如简单查询被拒）：保留 SQLSTATE，给出可读中文。
      if (code && code === '42501') {
        return fail('PG_PERMISSION', `PostgreSQL 权限不足（${endpointLabel(node, localPort)}）：${code}`);
      }
      return fail('PG_QUERY', `PostgreSQL 查询失败（${endpointLabel(node, localPort)}）：${sanitizePgMessage(rawMessage(err), secret)}`);
    }
    return { ok: true, ms: Date.now() - started };
  } catch (err) {
    if (err instanceof ConnectionError) return fail(err.code, err.message);
    const mapped = mapPgError(err, node, 'connect', secret);
    if (mapped instanceof ConnectionError) return fail(mapped.code, mapped.message);
    return fail('PG_CONNECT', sanitizePgMessage(rawMessage(err), secret));
  } finally {
    if (client) {
      try {
        await client.end();
      } catch {
        // 清理失败不掩盖测试结果。
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 只读元数据 SQL（全部 SELECT pg_catalog；schema 固定 public）
// ---------------------------------------------------------------------------

export const PG_SCHEMA = 'public';

export const SQL_PG_TABLES =
  'SELECT c.relname AS table_name FROM pg_catalog.pg_class c ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname";

export const SQL_PG_COLUMNS =
  'SELECT c.relname AS table_name, a.attname AS column_name, ' +
  'pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type, ' +
  'a.attnotnull AS not_null, pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS column_default, ' +
  'a.attidentity AS identity_kind, a.attgenerated AS generated_kind, a.attnum AS attnum ' +
  'FROM pg_catalog.pg_attribute a ' +
  'JOIN pg_catalog.pg_class c ON c.oid = a.attrelid ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  'LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum ' +
  "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped " +
  'ORDER BY c.relname, a.attnum';

export const SQL_PG_CONSTRAINTS =
  'SELECT c.relname AS table_name, con.conname AS constraint_name, ' +
  'con.contype AS constraint_type, pg_catalog.pg_get_constraintdef(con.oid, true) AS definition ' +
  'FROM pg_catalog.pg_constraint con ' +
  'JOIN pg_catalog.pg_class c ON c.oid = con.conrelid ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  "WHERE n.nspname = $1 AND con.contype IN ('p', 'u', 'f', 'c') AND c.relkind IN ('r', 'p') " +
  'ORDER BY c.relname, con.contype, con.conname';

export const SQL_PG_INDEXES =
  'SELECT c.relname AS table_name, i.relname AS index_name, ' +
  'pg_catalog.pg_get_indexdef(ix.indexrelid) AS index_def, ix.indisunique AS is_unique ' +
  'FROM pg_catalog.pg_index ix ' +
  'JOIN pg_catalog.pg_class c ON c.oid = ix.indrelid ' +
  'JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') " +
  'AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint con ' +
  "WHERE con.conindid = ix.indexrelid AND con.contype IN ('p', 'u')) " +
  'ORDER BY c.relname, i.relname';

export const SQL_PG_VIEWS =
  'SELECT c.oid::text AS oid, c.relname AS view_name FROM pg_catalog.pg_class c ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  "WHERE n.nspname = $1 AND c.relkind = 'v' ORDER BY c.relname";

export const SQL_PG_VIEW_DEF =
  'SELECT pg_catalog.pg_get_viewdef($1::oid, true) AS view_def';

export const SQL_PG_ROUTINES =
  'SELECT p.oid::text AS oid, p.proname AS routine_name, p.prokind::text AS routine_kind ' +
  'FROM pg_catalog.pg_proc p ' +
  'JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace ' +
  "WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') ORDER BY p.proname, p.oid";

export const SQL_PG_ROUTINE_DEF =
  'SELECT pg_catalog.pg_get_functiondef($1::oid) AS function_def';

// 可见性探针：表/视图 SELECT + 函数/过程 EXECUTE（任一被拒 → partial；失败 → unreliable）。
export const SQL_PG_VISIBILITY =
  "SELECT 'relation' AS kind, pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT') AS allowed " +
  'FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
  "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm') " +
  'UNION ALL ' +
  "SELECT 'routine' AS kind, pg_catalog.has_function_privilege(current_user, p.oid, 'EXECUTE') AS allowed " +
  'FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace ' +
  "WHERE n.nspname = $1 AND p.prokind IN ('f', 'p')";

// ---------------------------------------------------------------------------
// 元数据规范化
// ---------------------------------------------------------------------------

function strCell(row: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

function boolCell(v: unknown): boolean {
  return v === true || v === 't' || v === 'true' || v === 'TRUE' || v === 1 || v === '1';
}

function numCell(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

/** 单行列元数据 → PgColumnModel（纯函数，便于 fake 行映射测试）。 */
export function pgColumnFromRow(row: Record<string, unknown>): PgColumnModel | null {
  const name = strCell(row, 'column_name', 'columnName');
  const type = strCell(row, 'data_type', 'dataType');
  if (!name || !type) return null;
  const identityRaw = typeof row.identity_kind === 'string' ? row.identity_kind : '';
  const identity: PgColumnModel['identity'] =
    identityRaw === 'a' ? 'ALWAYS' : identityRaw === 'd' ? 'BY DEFAULT' : null;
  const generatedRaw = typeof row.generated_kind === 'string' ? row.generated_kind : '';
  const defaultRaw = typeof row.column_default === 'string' && row.column_default.length > 0
    ? normalizeSqlWs(row.column_default)
    : null;
  const generated = generatedRaw === 's' ? (defaultRaw ?? '') : null;
  return {
    name,
    type: normalizeSqlWs(type),
    notNull: boolCell(row.not_null),
    defaultValue: identity || generatedRaw === 's' ? null : defaultRaw,
    identity,
    generated,
  };
}

export function pgConstraintFromRow(row: Record<string, unknown>): PgConstraintModel | null {
  const name = strCell(row, 'constraint_name', 'constraintName');
  const definitionRaw = strCell(row, 'definition');
  if (!name || !definitionRaw) return null;
  const definition = normalizeSqlWs(definitionRaw);
  const kindRaw = strCell(row, 'constraint_type', 'constraintType');
  const kind =
    kindRaw === 'p' || kindRaw === 'u' || kindRaw === 'f' || kindRaw === 'c'
      ? kindRaw
      : constraintKindOf(definition);
  return { name, kind, definition };
}

export function pgIndexFromRow(row: Record<string, unknown>): PgIndexModel | null {
  const name = strCell(row, 'index_name', 'indexName');
  const def = strCell(row, 'index_def', 'indexDef');
  if (!name || !def) return null;
  return { name, statement: normalizeSqlWs(def) };
}

export function buildPgViewDdl(viewName: string, viewDef: string): string {
  const body = viewDef
    .trim()
    .replace(/;+\s*$/, '')
    .trim();
  return `CREATE OR REPLACE VIEW "${PG_SCHEMA}"."${viewName.replace(/"/g, '""')}" AS\n${body}`;
}

export function normalizePgRoutineDdl(def: string): string {
  return def.trim().replace(/;+\s*$/, '').trim();
}

interface ColumnWithTable {
  table: string;
  attnum: number;
  column: PgColumnModel;
}

/**
 * PostgreSQL 元数据抓取（schema=`public`）。返回与 MySQL 相同的 MetadataSnapshot 形状：
 * 表/视图/过程/函数 → 规范化 DDL 字符串（失败为 null 并记 skipped）。
 */
export async function fetchPgMetadata(
  db: DbQueryable,
  opts: FetchMetadataOptions = {},
): Promise<MetadataSnapshot> {
  const concurrency =
    typeof opts.concurrency === 'number' && Number.isInteger(opts.concurrency) && opts.concurrency > 0
      ? opts.concurrency
      : MAX_CONCURRENCY;
  const schema = PG_SCHEMA;

  const [tablesRes, viewsRes, routinesRes] = await Promise.all([
    db.query(SQL_PG_TABLES, [schema]),
    db.query(SQL_PG_VIEWS, [schema]),
    db.query(SQL_PG_ROUTINES, [schema]),
  ]);

  const filter = (opts.tableFilter ?? '').trim().toLowerCase();
  const allTableNames = rowsOf(tablesRes)
    .map((r) => strCell(r, 'table_name', 'tableName'))
    .filter((n): n is string => n !== null);
  const tableNames = (filter
    ? allTableNames.filter((t) => t.toLowerCase().includes(filter))
    : allTableNames
  ).sort((a, b) => a.localeCompare(b));

  const skipped: CoverageSkip[] = [];

  // -- 表：列 / 约束 / 索引批量查询（任一失败 → 所有表记 null + skipped，避免半份表产生假 DROP） --
  const [colsRes, consRes, idxRes] = await Promise.allSettled([
    db.query(SQL_PG_COLUMNS, [schema]),
    db.query(SQL_PG_CONSTRAINTS, [schema]),
    db.query(SQL_PG_INDEXES, [schema]),
  ]);
  const tables: Record<string, string | null> = {};
  const bulkFailure = [colsRes, consRes, idxRes].find(
    (r): r is PromiseRejectedResult => r.status === 'rejected',
  );
  if (bulkFailure) {
    const reason = classifyCoverageReason(bulkFailure.reason);
    for (const name of tableNames) {
      tables[name] = null;
      skipped.push({ name, objectType: 'table', reason });
    }
  } else {
    const colsByTable = new Map<string, ColumnWithTable[]>();
    for (const row of rowsOf((colsRes as PromiseFulfilledResult<unknown>).value)) {
      const table = strCell(row, 'table_name', 'tableName');
      if (!table) continue;
      const col = pgColumnFromRow(row);
      if (!col) continue;
      const list = colsByTable.get(table) ?? [];
      list.push({ table, attnum: numCell(row.attnum, list.length + 1), column: col });
      colsByTable.set(table, list);
    }
    const consByTable = new Map<string, PgConstraintModel[]>();
    for (const row of rowsOf((consRes as PromiseFulfilledResult<unknown>).value)) {
      const table = strCell(row, 'table_name', 'tableName');
      if (!table) continue;
      const con = pgConstraintFromRow(row);
      if (!con) continue;
      const list = consByTable.get(table) ?? [];
      list.push(con);
      consByTable.set(table, list);
    }
    const idxByTable = new Map<string, PgIndexModel[]>();
    for (const row of rowsOf((idxRes as PromiseFulfilledResult<unknown>).value)) {
      const table = strCell(row, 'table_name', 'tableName');
      if (!table) continue;
      const idx = pgIndexFromRow(row);
      if (!idx) continue;
      const list = idxByTable.get(table) ?? [];
      list.push(idx);
      idxByTable.set(table, list);
    }
    for (const name of tableNames) {
      const cols = (colsByTable.get(name) ?? [])
        .sort((a, b) => a.attnum - b.attnum)
        .map((c) => c.column);
      if (cols.length === 0) {
        tables[name] = null;
        skipped.push({ name, objectType: 'table', reason: 'object-missing' });
        continue;
      }
      tables[name] = buildPgCreateTable(
        name,
        cols,
        consByTable.get(name) ?? [],
        idxByTable.get(name) ?? [],
        schema,
      );
    }
  }

  // -- 视图 --
  const views: Record<string, string | null> = {};
  const viewRows = rowsOf(viewsRes)
    .map((r) => ({ oid: strCell(r, 'oid'), name: strCell(r, 'view_name', 'viewName') }))
    .filter((r): r is { oid: string; name: string } => r.oid !== null && r.name !== null);
  const viewResults = await mapWithLimit(viewRows, concurrency, async (v) => {
    try {
      const rows = rowsOf(await db.query(SQL_PG_VIEW_DEF, [v.oid]));
      const def = strCell(rows[0] ?? {}, 'view_def', 'viewDef');
      if (!def) {
        skipped.push({ name: v.name, objectType: 'view', reason: 'object-missing' });
        return [v.name, null] as const;
      }
      return [v.name, buildPgViewDdl(v.name, def)] as const;
    } catch (err) {
      skipped.push({ name: v.name, objectType: 'view', reason: classifyCoverageReason(err) });
      return [v.name, null] as const;
    }
  });
  for (const [name, ddl] of viewResults) views[name] = ddl;

  // -- 例程（函数 / 过程）--
  const procedures: Record<string, string | null> = {};
  const functions: Record<string, string | null> = {};
  const routineRows = rowsOf(routinesRes)
    .map((r) => ({
      oid: strCell(r, 'oid'),
      name: strCell(r, 'routine_name', 'routineName'),
      kind: strCell(r, 'routine_kind', 'routineKind'),
    }))
    .filter(
      (r): r is { oid: string; name: string; kind: string } =>
        r.oid !== null && r.name !== null && r.kind !== null,
    );
  const routineResults = await mapWithLimit(routineRows, concurrency, async (r) => {
    const objectType = r.kind === 'p' ? 'procedure' : 'function';
    try {
      const rows = rowsOf(await db.query(SQL_PG_ROUTINE_DEF, [r.oid]));
      const def = strCell(rows[0] ?? {}, 'function_def', 'functionDef');
      if (!def) {
        skipped.push({ name: r.name, objectType, reason: 'object-missing' });
        return { name: r.name, kind: r.kind, ddl: null } as const;
      }
      return { name: r.name, kind: r.kind, ddl: normalizePgRoutineDdl(def) } as const;
    } catch (err) {
      skipped.push({ name: r.name, objectType, reason: classifyCoverageReason(err) });
      return { name: r.name, kind: r.kind, ddl: null } as const;
    }
  });
  for (const r of routineResults) {
    if (r.kind === 'p') procedures[r.name] = r.ddl;
    else functions[r.name] = r.ddl;
  }

  return {
    meta: { tables, views, procedures, functions },
    skipped: [
      ...skipped.filter((s) => s.objectType === 'table'),
      ...skipped.filter((s) => s.objectType === 'view'),
      ...skipped.filter((s) => s.objectType === 'procedure'),
      ...skipped.filter((s) => s.objectType === 'function'),
    ],
  };
}

/** 表名清单（数据对比表映射下拉用）。 */
export async function listPgTables(db: DbQueryable): Promise<string[]> {
  const rows = rowsOf(await db.query(SQL_PG_TABLES, [PG_SCHEMA]));
  return rows
    .map((r) => strCell(r, 'table_name', 'tableName'))
    .filter((n): n is string => n !== null);
}

/**
 * PostgreSQL 授权可见性探针（P1 保守实现）：
 * - 全部对象（表/视图 SELECT + 例程 EXECUTE）可读 → full / reliable:true；
 * - 任一对象权限被拒 → partial / reliable:true（下游按交集收窄，避免假 DROP）；
 * - 查询失败 / 结果无法判定 → reliable:false（下游无条件按 partial 收窄，不抛错）。
 */
export async function assessPgVisibility(
  db: DbQueryable,
  node: NodeMeta,
): Promise<VisibilityAssessment> {
  const UNRELIABLE: VisibilityAssessment = { byDatabase: {}, reliable: false };
  try {
    const rows = rowsOf(await db.query(SQL_PG_VISIBILITY, [PG_SCHEMA]));
    if (rows.length === 0) {
      return { byDatabase: { [node.database]: 'full' }, reliable: true };
    }
    const denied = rows.some((r) => !boolCell(r.allowed));
    return {
      byDatabase: { [node.database]: denied ? 'partial' : 'full' },
      reliable: true,
    };
  } catch {
    return UNRELIABLE;
  }
}

// ---------------------------------------------------------------------------
// 适配器对象
// ---------------------------------------------------------------------------

export const PG_ADAPTER: EngineAdapter = {
  engine: 'postgres',
  dialect: 'postgres',
  defaultPort: 5432,
  supportsPreflight: false,
  validateNode: validatePgNode,
  createPool: (node, secret) => createPgPool(node, secret),
  testConnection: (node, secret) => testPgConnection(node, secret),
  fetchMetadata: (db: DbPoolLike, _node, opts) =>
    fetchPgMetadata(db as unknown as DbQueryable, opts),
  assessVisibility: (db: DbPoolLike, node) =>
    assessPgVisibility(db as unknown as DbQueryable, node),
  listTables: (db: DbPoolLike) => listPgTables(db as unknown as DbQueryable),
};
