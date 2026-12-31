// P1-1 方言 SQL 工具（纯函数、浏览器安全）：标识符引号、主键分页 / 计数 SQL。
// MySQL 路径的输出与历史逐字一致（反引号 + `LIMIT n` + 问号占位 + `(a,b) > (?,?)`）；
// PostgreSQL 使用双引号 + 美元编号占位（$1...）与 `COUNT(*)::bigint`。

import type { SqlDialect } from '../engine';

/** 折叠空白为单空格并去首尾空白（规范化比较用）。 */
export function normalizeSqlWs(input: string): string {
  return String(input ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** PostgreSQL 双引号标识符（内部双引号加倍）。 */
export function quotePgIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** 去掉 PostgreSQL 双引号包裹（`""` 还原为 `"`）。 */
export function unquotePgIdent(raw: string): string {
  const s = String(raw).trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/""/g, '"');
  }
  return s;
}

/** MySQL 反引号标识符（内部反引号加倍）。 */
export function quoteMysqlIdent(name: string): string {
  return `\`${String(name).replace(/`/g, '``')}\``;
}

export function quoteIdent(dialect: SqlDialect, name: string): string {
  return dialect === 'postgres' ? quotePgIdent(name) : quoteMysqlIdent(name);
}

/** 占位符：mysql 恒为 `?`；postgres 为 `$<index>`（1-based）。 */
export function placeholder(dialect: SqlDialect, index: number): string {
  return dialect === 'postgres' ? `$${index}` : '?';
}

/**
 * 主键范围条件：
 * - mysql 单主键 `` `id` > ? ``，复合 ``(`a`,`b`) > (?,?)``；
 * - postgres 单主键 `"id" > $1`，复合 `("a","b") > ($1,$2)`。
 */
export function buildPkRangeWhereSql(dialect: SqlDialect, pk: readonly string[]): string {
  const cols = pk.map((c) => quoteIdent(dialect, c));
  if (pk.length === 1) return `${cols[0]} > ${placeholder(dialect, 1)}`;
  const holders = pk.map((_, i) => placeholder(dialect, i + 1)).join(',');
  return `(${cols.join(',')}) > (${holders})`;
}

export function buildOrderBySql(dialect: SqlDialect, pk: readonly string[]): string {
  return pk.map((c) => `${quoteIdent(dialect, c)} ASC`).join(', ');
}

export function buildCountSql(dialect: SqlDialect, table: string): string {
  if (dialect === 'postgres') {
    return `SELECT COUNT(*)::bigint AS cnt FROM ${quoteIdent(dialect, table)}`;
  }
  return `SELECT COUNT(*) AS cnt FROM ${quoteIdent(dialect, table)}`;
}

export interface PageSql {
  sql: string;
  /** keyset 条件需要的参数（第一页为空数组）。 */
  params: unknown[];
}

/**
 * 主键 keyset 分页 SQL（`LIMIT` 只接受已归一的正整数，调用方传 normBatch 结果）。
 * 结果列名在 PostgreSQL 驱动下保持原始列名（pg 默认返回字段名）。
 */
export function buildPageSql(
  dialect: SqlDialect,
  table: string,
  pk: readonly string[],
  lastKey: readonly unknown[] | null,
  batch: number,
): PageSql {
  const where =
    lastKey && lastKey.length === pk.length ? ` WHERE ${buildPkRangeWhereSql(dialect, pk)}` : '';
  const sql = `SELECT * FROM ${quoteIdent(dialect, table)}${where} ORDER BY ${buildOrderBySql(dialect, pk)} LIMIT ${batch}`;
  return { sql, params: lastKey && lastKey.length === pk.length ? [...lastKey] : [] };
}
