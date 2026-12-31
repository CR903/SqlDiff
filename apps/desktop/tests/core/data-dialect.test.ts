// P1-1 方言 SQL 与数据 DML 生成：MySQL 输出保持不变 + PostgreSQL golden。
import { describe, expect, it } from 'vitest';
import {
  buildCountSql,
  buildOrderBySql,
  buildPageSql,
  buildPkRangeWhereSql,
  placeholder,
  quoteIdent,
} from '../../src-core/dialects/sql';
import { diffDataRows, sqlLiteral } from '../../src-core/data-diff';
import { qualifyPgIdentity, parsePgTablePK, parsePgUniqueKeys } from '../../src-core/data-pk';
import { buildPgCreateTable } from '../../src-core/dialects/postgres-table';

describe('方言 SQL 生成（MySQL 保持既有输出）', () => {
  it('quoteIdent / placeholder', () => {
    expect(quoteIdent('mysql', 'order')).toBe('`order`');
    expect(quoteIdent('mysql', 'we`ird')).toBe('`we``ird`');
    expect(quoteIdent('postgres', 'order')).toBe('"order"');
    expect(quoteIdent('postgres', 'we"ird')).toBe('"we""ird"');
    expect(placeholder('mysql', 1)).toBe('?');
    expect(placeholder('postgres', 1)).toBe('$1');
    expect(placeholder('postgres', 3)).toBe('$3');
  });

  it('buildPkRangeWhereSql：MySQL 与历史输出一致', () => {
    expect(buildPkRangeWhereSql('mysql', ['id'])).toBe('`id` > ?');
    expect(buildPkRangeWhereSql('mysql', ['a', 'b'])).toBe('(`a`,`b`) > (?,?)');
  });

  it('buildPkRangeWhereSql：PostgreSQL 美元占位 + 双引号', () => {
    expect(buildPkRangeWhereSql('postgres', ['id'])).toBe('"id" > $1');
    expect(buildPkRangeWhereSql('postgres', ['a', 'b'])).toBe('("a","b") > ($1,$2)');
  });

  it('buildOrderBySql', () => {
    expect(buildOrderBySql('mysql', ['a', 'b'])).toBe('`a` ASC, `b` ASC');
    expect(buildOrderBySql('postgres', ['a', 'b'])).toBe('"a" ASC, "b" ASC');
  });

  it('buildCountSql：MySQL 原样 / PostgreSQL COUNT(*)::bigint', () => {
    expect(buildCountSql('mysql', 'users')).toBe('SELECT COUNT(*) AS cnt FROM `users`');
    expect(buildCountSql('postgres', 'users')).toBe(
      'SELECT COUNT(*)::bigint AS cnt FROM "users"',
    );
  });

  it('buildPageSql：MySQL 与历史 LIMIT 形式一致；PostgreSQL 双引号 + $n', () => {
    expect(buildPageSql('mysql', 'users', ['id'], null, 1000)).toEqual({
      sql: 'SELECT * FROM `users` ORDER BY `id` ASC LIMIT 1000',
      params: [],
    });
    expect(buildPageSql('mysql', 'users', ['id'], [42], 500)).toEqual({
      sql: 'SELECT * FROM `users` WHERE `id` > ? ORDER BY `id` ASC LIMIT 500',
      params: [42],
    });
    expect(buildPageSql('postgres', 'users', ['id'], null, 1000)).toEqual({
      sql: 'SELECT * FROM "users" ORDER BY "id" ASC LIMIT 1000',
      params: [],
    });
    expect(buildPageSql('postgres', 'users', ['a', 'b'], [1, 'x'], 500)).toEqual({
      sql: 'SELECT * FROM "users" WHERE ("a","b") > ($1,$2) ORDER BY "a" ASC, "b" ASC LIMIT 500',
      params: [1, 'x'],
    });
  });
});

describe('sqlLiteral 方言差异', () => {
  it('MySQL 默认输出与历史一致（反斜杠转义 / 布尔 1,0）', () => {
    expect(sqlLiteral("a'b")).toBe("'a\\'b'");
    expect(sqlLiteral('a\\b')).toBe("'a\\\\b'");
    expect(sqlLiteral(true)).toBe('1');
    expect(sqlLiteral(false)).toBe('0');
  });

  it('PostgreSQL：单引号加倍、反斜杠不转义、布尔 TRUE/FALSE、NULL', () => {
    expect(sqlLiteral("a'b", 'postgres')).toBe("'a''b'");
    expect(sqlLiteral('a\\b', 'postgres')).toBe("'a\\b'");
    expect(sqlLiteral(true, 'postgres')).toBe('TRUE');
    expect(sqlLiteral(false, 'postgres')).toBe('FALSE');
    expect(sqlLiteral(null, 'postgres')).toBe('NULL');
    expect(sqlLiteral(12, 'postgres')).toBe('12');
  });
});

describe('diffDataRows PostgreSQL golden', () => {
  it('INSERT：列清单 + 双引号 + 多 VALUES 分批', () => {
    const r = diffDataRows(
      [
        { id: 1, name: "O'Brien", active: true },
        { id: 2, name: 'b', active: false },
      ],
      [],
      ['id'],
      'users',
      2,
      'postgres',
    );
    expect(r.inserts).toEqual([
      'INSERT INTO "users" ("id", "name", "active") VALUES (1,\'O\'\'Brien\',TRUE),(2,\'b\',FALSE);\n',
    ]);
  });

  it('DELETE：双引号 + 主键等值', () => {
    const r = diffDataRows([], [{ id: 7, name: 'g' }], ['id'], 'users', 500, 'postgres');
    expect(r.deletes).toEqual(['DELETE FROM "users" WHERE "id"=7;\n']);
  });

  it('UPDATE：只列变更列 + 复合主键 WHERE', () => {
    const r = diffDataRows(
      [
        { a: 1, b: 'x', v: 10 },
        { a: 1, b: 'y', v: 20 },
      ],
      [
        { a: 1, b: 'x', v: 11 },
        { a: 1, b: 'y', v: 20 },
      ],
      ['a', 'b'],
      'items',
      500,
      'postgres',
    );
    expect(r.inserts).toEqual([]);
    expect(r.deletes).toEqual([]);
    expect(r.updates).toEqual([
      'UPDATE "items" SET "v"=10 WHERE "a"=1 AND "b"=\'x\';\n',
    ]);
  });

  it('MySQL 调用（不传 dialect）输出与历史完全一致', () => {
    const r = diffDataRows([{ id: 1, name: 'a' }], [], ['id'], 'users', 2);
    expect(r.inserts[0]).toBe("INSERT INTO `users` VALUES (1,'a');\n");
  });
});

describe('PostgreSQL 行身份解析', () => {
  const ddl = buildPgCreateTable(
    'users',
    [
      { name: 'id', type: 'integer', notNull: true, defaultValue: null, identity: 'ALWAYS', generated: null },
      { name: 'email', type: 'text', notNull: true, defaultValue: null, identity: null, generated: null },
      { name: 'nick', type: 'text', notNull: false, defaultValue: null, identity: null, generated: null },
    ],
    [
      { name: 'users_pkey', kind: 'p', definition: 'PRIMARY KEY (id)' },
      { name: 'users_email_key', kind: 'u', definition: 'UNIQUE (email)' },
      { name: 'users_nick_key', kind: 'u', definition: 'UNIQUE (nick)' },
    ],
    [{ name: 'ix_users_email', statement: 'CREATE UNIQUE INDEX ix_users_email ON public.users USING btree (email)' }],
  );

  it('parsePgTablePK / parsePgUniqueKeys', () => {
    expect(parsePgTablePK(ddl)).toEqual(['id']);
    const uniques = parsePgUniqueKeys(ddl);
    expect(uniques).toEqual([
      { name: 'users_email_key', cols: ['email'], nullable: [false] },
      { name: 'users_nick_key', cols: ['nick'], nullable: [true] },
      { name: 'ix_users_email', cols: ['email'], nullable: [false] },
    ]);
  });

  it('qualifyPgIdentity 优先 PK；无 PK 时取首个全非空 UNIQUE；无资格给出原因', () => {
    expect(qualifyPgIdentity(ddl)).toEqual({ kind: 'pk', cols: ['id'] });
    const noPk = buildPgCreateTable(
      'u2',
      [
        { name: 'a', type: 'text', notNull: true, defaultValue: null, identity: null, generated: null },
        { name: 'b', type: 'text', notNull: false, defaultValue: null, identity: null, generated: null },
      ],
      [
        { name: 'u2_a_key', kind: 'u', definition: 'UNIQUE (a)' },
        { name: 'u2_b_key', kind: 'u', definition: 'UNIQUE (b)' },
      ],
      [],
    );
    expect(qualifyPgIdentity(noPk)).toEqual({ kind: 'unique', cols: ['a'], name: 'u2_a_key' });
    const onlyNullable = buildPgCreateTable(
      'u3',
      [{ name: 'b', type: 'text', notNull: false, defaultValue: null, identity: null, generated: null }],
      [{ name: 'u3_b_key', kind: 'u', definition: 'UNIQUE (b)' }],
      [],
    );
    const none = qualifyPgIdentity(onlyNullable);
    expect(none.kind).toBe('none');
    expect(none.kind === 'none' && none.reason).toContain('可空列');
  });
});
