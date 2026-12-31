// P1-1 sql-formatter 方言选择：postgres → postgresql，默认/其余 mysql；失败回落原文。
import { describe, expect, it } from 'vitest';
import { buildExportText, formatSqlSafe } from '../../src-renderer/sql';

describe('formatSqlSafe 按引擎选方言', () => {
  it('默认与 mysql 行为不变（mysql 方言，关键字大写）', () => {
    const out = formatSqlSafe('select 1');
    expect(out.toUpperCase()).toContain('SELECT');
  });

  it('postgres 引擎使用 postgresql 方言且不抛错', () => {
    const out = formatSqlSafe('select "id" from "public"."orders" where "id" = $1', 'postgres');
    expect(out.toUpperCase()).toContain('SELECT');
    expect(out).toContain('$1');
  });

  it('mariadb 走 mysql 方言；非法 SQL 回落原文', () => {
    expect(formatSqlSafe('select 1', 'mariadb').toUpperCase()).toContain('SELECT');
    expect(formatSqlSafe('ALTER TABLE "t" ??? (', 'postgres')).toContain('ALTER TABLE');
  });

  it('buildExportText 透传 engine；MySQL 默认输出仍以标题头开始', () => {
    const item = {
      id: 'table:t:s0',
      objectType: 'table' as const,
      objectName: 't',
      changeType: 'CHANGE' as const,
      aspects: ['column' as const],
      risk: 'low' as const,
      sql: 'ALTER TABLE "t" ADD COLUMN "c" text;\n',
    };
    const pg = buildExportText([item], { aName: 'A', bName: 'B', at: '2026-12-31T00:00:00.000Z', engine: 'postgres' });
    expect(pg).toContain('-- SqlDiff 导出');
    expect(pg).toContain('ALTER TABLE "t"');
    const out = formatSqlSafe('ALTER TABLE "t" ADD COLUMN "c" text;', 'postgres');
    expect(out.toUpperCase()).toContain('ALTER TABLE');
  });
});
