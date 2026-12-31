// P1-1 数据读取方言参数化集成：data-fetch PG 分支 + data-run PG 行身份决策。
import { describe, expect, it } from 'vitest';
import { buildPgCreateTable } from '../../src-core/dialects/postgres-table';
import { fetchPageByPK, getRowCount } from '../../src-main/data-fetch';
import { decideIdentity } from '../../src-main/data-run';
import type { DbQueryable } from '../../src-main/metadata';

function fakeDb(rowsList: Array<Record<string, unknown>[]>): {
  db: DbQueryable;
  seen: Array<{ sql: string; params: unknown[] }>;
} {
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  let i = 0;
  const db: DbQueryable = {
    query: (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      const rows = rowsList[Math.min(i, rowsList.length - 1)] ?? [];
      i += 1;
      // pg 形状 { rows }（rowsOf 解包）
      return Promise.resolve({ rows });
    },
  };
  return { db, seen };
}

describe('data-fetch PostgreSQL 方言', () => {
  it('getRowCount：COUNT(*)::bigint + 双引号表名，字符串计数可解析', async () => {
    const { db, seen } = fakeDb([[{ cnt: '42' }]]);
    await expect(getRowCount(db, 'users', 'postgres')).resolves.toBe(42);
    expect(seen[0].sql).toBe('SELECT COUNT(*)::bigint AS cnt FROM "users"');
  });

  it('getRowCount：MySQL 默认输出保持历史形式', async () => {
    const { db, seen } = fakeDb([[{ cnt: 3 }]]);
    await expect(getRowCount(db, 'users')).resolves.toBe(3);
    expect(seen[0].sql).toBe('SELECT COUNT(*) AS cnt FROM `users`');
  });

  it('fetchPageByPK：PostgreSQL 首页 / 翻页 / 复合主键 $n 占位', async () => {
    const first = fakeDb([[{ id: 1, name: 'a' }, { id: 2, name: 'b' }]]);
    const p1 = await fetchPageByPK(first.db, 'users', ['id'], null, 2, 'postgres');
    expect(first.seen[0]).toEqual({
      sql: 'SELECT * FROM "users" ORDER BY "id" ASC LIMIT 2',
      params: [],
    });
    expect(p1.nextKey).toEqual([2]);

    const second = fakeDb([[{ id: 3 }]]);
    const p2 = await fetchPageByPK(second.db, 'users', ['id'], [2], 2, 'postgres');
    expect(second.seen[0]).toEqual({
      sql: 'SELECT * FROM "users" WHERE "id" > $1 ORDER BY "id" ASC LIMIT 2',
      params: [2],
    });
    expect(p2.nextKey).toEqual([3]);

    const comp = fakeDb([[{ a: 2, b: 'y' }]]);
    await fetchPageByPK(comp.db, 'items', ['a', 'b'], [1, 'x'], 10, 'postgres');
    expect(comp.seen[0]).toEqual({
      sql: 'SELECT * FROM "items" WHERE ("a","b") > ($1,$2) ORDER BY "a" ASC, "b" ASC LIMIT 10',
      params: [1, 'x'],
    });
  });

  it('fetchPageByPK：MySQL 默认路径不受影响', async () => {
    const { db, seen } = fakeDb([[{ id: 1 }]]);
    await fetchPageByPK(db, 'users', ['id'], [0], 5);
    expect(seen[0].sql).toBe('SELECT * FROM `users` WHERE `id` > ? ORDER BY `id` ASC LIMIT 5');
  });
});

describe('decideIdentity PostgreSQL 方言', () => {
  const ddl = buildPgCreateTable(
    'users',
    [
      { name: 'id', type: 'integer', notNull: true, defaultValue: null, identity: 'ALWAYS', generated: null },
      { name: 'email', type: 'text', notNull: true, defaultValue: null, identity: null, generated: null },
    ],
    [
      { name: 'users_pkey', kind: 'p', definition: 'PRIMARY KEY (id)' },
      { name: 'users_email_key', kind: 'u', definition: 'UNIQUE (email)' },
    ],
    [],
  );

  it('PG 规范化 DDL 可识别主键为行身份', () => {
    const d = decideIdentity(ddl, ddl, 'users', 'users', 'postgres');
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.cols).toEqual(['id']);
      expect(d.viaUnique).toBe(false);
    }
  });

  it('无主键表 → skipped no-pk（复用既有策略）', () => {
    const noPk = buildPgCreateTable(
      'logs',
      [
        { name: 'id', type: 'integer', notNull: false, defaultValue: null, identity: null, generated: null },
        { name: 'msg', type: 'text', notNull: false, defaultValue: null, identity: null, generated: null },
      ],
      [],
      [],
    );
    const d = decideIdentity(noPk, noPk, 'logs', 'logs', 'postgres');
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.skipped).toBe(true);
      expect(d.message).toContain('无可用行身份');
    }
  });
});
