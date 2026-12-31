// P1-1 PostgreSQL 适配器契约单测（fake pool/query，不连真实 PG）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeMeta } from '../../src-core/types';
import type { DbQueryable } from '../../src-main/metadata';
import {
  PG_ADAPTER,
  SQL_PG_COLUMNS,
  SQL_PG_CONSTRAINTS,
  SQL_PG_INDEXES,
  SQL_PG_ROUTINE_DEF,
  SQL_PG_ROUTINES,
  SQL_PG_TABLES,
  SQL_PG_VIEW_DEF,
  SQL_PG_VIEWS,
  SQL_PG_VISIBILITY,
  assessPgVisibility,
  buildPgPoolConfig,
  createPgPool,
  fetchPgMetadata,
  listPgTables,
  mapPgError,
  normalizePgRoutineDdl,
  pgColumnFromRow,
  pgConstraintFromRow,
  pgIndexFromRow,
  testPgConnection,
} from '../../src-main/engines/pg-adapter';
import { buildPgCreateTable } from '../../src-core/dialects/postgres-table';
import {
  ConnectionError,
  __testClearTunnels,
  __testRegisterTunnel,
  type TunnelEntry,
} from '../../src-main/connection';

function baseNode(overrides: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id: 'n-pg',
    alias: 'PG 库',
    host: 'pg.internal',
    port: 5432,
    engine: 'postgres',
    user: 'app',
    database: 'shop',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date(0).toISOString(),
    ...overrides,
  };
}

interface FakeRoute {
  /** 精确匹配 SQL 常量；或按谓词匹配（params 可参与）。 */
  sql: string;
  rows?: Record<string, unknown>[];
  reject?: unknown;
  matchParams?: (params?: unknown[]) => boolean;
}

function fakeDb(routes: FakeRoute[]): DbQueryable & { seen: Array<{ sql: string; params?: unknown[] }> } {
  const seen: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    seen,
    query: async (sql: string, params?: unknown[]) => {
      seen.push({ sql, params });
      const route = routes.find((r) => r.sql === sql && (!r.matchParams || r.matchParams(params)));
      if (!route) throw new Error(`unexpected sql: ${sql.slice(0, 60)}`);
      if (route.reject !== undefined) throw route.reject;
      return { rows: route.rows ?? [] };
    },
  };
}

const pgTunnel = (port: number): TunnelEntry => ({
  client: { end: () => undefined },
  server: {
    close: (cb?: (err?: Error) => void) => {
      if (cb) cb();
      return undefined;
    },
  },
  localPort: port,
});

afterEach(() => {
  __testClearTunnels();
});

describe('连接配置与错误映射', () => {
  it('buildPgPoolConfig：直连保持节点 host/port（缺省 5432）；隧道改 127.0.0.1 + localPort', () => {
    const cfg = buildPgPoolConfig(baseNode(), { password: 'pw' });
    expect(cfg).toMatchObject({
      host: 'pg.internal',
      port: 5432,
      user: 'app',
      password: 'pw',
      database: 'shop',
      connectionTimeoutMillis: 8000,
    });
    expect(buildPgPoolConfig(baseNode({ port: 6543 }), {}).port).toBe(6543);
    // 非法端口回落引擎默认 5432
    expect(buildPgPoolConfig(baseNode({ port: 0 }), {}).port).toBe(5432);
    const viaTunnel = buildPgPoolConfig(baseNode(), { password: 'pw' }, 40001);
    expect(viaTunnel.host).toBe('127.0.0.1');
    expect(viaTunnel.port).toBe(40001);
  });

  it('mapPgError 映射认证失败/数据库不存在/超时/连接拒绝且不泄露密码', () => {
    const node = baseNode();
    const secret = { password: 'pw-sentinel' };
    const auth = mapPgError({ code: '28P01', message: 'password authentication failed' }, node, 'connect', secret);
    expect(auth).toBeInstanceOf(ConnectionError);
    expect((auth as ConnectionError).code).toBe('PG_AUTH');
    expect((auth as ConnectionError).message).toContain('PostgreSQL 认证失败');

    const missing = mapPgError({ code: '3D000' }, node, 'connect');
    expect((missing as ConnectionError).code).toBe('PG_DATABASE_NOT_FOUND');
    expect((missing as ConnectionError).message).toContain('数据库不存在');

    const timeout = mapPgError({ code: 'ETIMEDOUT' }, node, 'connect');
    expect((timeout as ConnectionError).code).toBe('PG_TIMEOUT');

    const refused = mapPgError({ code: 'ECONNREFUSED' }, node, 'connect');
    expect((refused as ConnectionError).code).toBe('PG_CONNECT');

    const generic = mapPgError(
      new Error('connect failed password=pw-sentinel with pw-sentinel'),
      node,
      'connect',
      secret,
    );
    expect(generic).toBeInstanceOf(ConnectionError);
    expect((generic as ConnectionError).code).toBe('PG_CONNECT');
    expect((generic as ConnectionError).message).not.toContain('pw-sentinel');
    expect((generic as ConnectionError).message).toContain('***');
  });

  it('查询阶段非连接类错误保留原始 SQLSTATE（供 skipped 分类）', () => {
    const err = { code: '42501', message: 'permission denied for relation orders' };
    expect(mapPgError(err, baseNode(), 'query')).toBe(err);
    const original = new Error('syntax error');
    expect(mapPgError(original, baseNode(), 'query')).toBe(original);
  });
});

describe('testPgConnection', () => {
  it('成功：SELECT 1 + 关闭临时连接 + 返回延迟', async () => {
    const query = vi.fn(async () => ({ rows: [{ '?column?': 1 }] }));
    const end = vi.fn(async () => undefined);
    const createClient = vi.fn(async () => ({ query, end }));
    const r = await testPgConnection(baseNode(), { password: 'pw' }, { createClient });
    expect(r.ok).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(0);
    expect(r.code).toBeUndefined();
    expect(query).toHaveBeenCalledWith('SELECT 1');
    expect(end).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'pg.internal', port: 5432, user: 'app', password: 'pw', database: 'shop' }),
    );
  });

  it('认证失败 → ok:false / PG_AUTH，消息中文且不含密码', async () => {
    const createClient = async () => ({
      query: async () => {
        throw { code: '28P01', message: 'password authentication failed for user "app"' };
      },
      end: async () => undefined,
    });
    const r = await testPgConnection(baseNode(), { password: 'pw-sentinel' }, { createClient });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('PG_AUTH');
    expect(r.message).toContain('认证失败');
    expect(r.message).not.toContain('pw-sentinel');
  });

  it('数据库不存在 / 连接拒绝 / 超时 → 结构化中文错误', async () => {
    const make = (err: unknown) => async () => ({
      query: async () => {
        throw err;
      },
      end: async () => undefined,
    });
    expect((await testPgConnection(baseNode(), {}, { createClient: make({ code: '3D000' }) })).code).toBe(
      'PG_DATABASE_NOT_FOUND',
    );
    expect(
      (await testPgConnection(baseNode(), {}, { createClient: make({ code: 'ECONNREFUSED' }) })).code,
    ).toBe('PG_CONNECT');
    const timeout = await testPgConnection(baseNode(), {}, { createClient: make({ code: 'ETIMEDOUT' }) });
    expect(timeout.code).toBe('PG_TIMEOUT');
    expect(timeout.message).toContain('超时');
  });

  it('节点缺 host → BAD_NODE 且不建连', async () => {
    const createClient = vi.fn();
    const r = await testPgConnection(baseNode({ host: '' }), {}, { createClient });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('BAD_NODE');
    expect(createClient).not.toHaveBeenCalled();
  });

  it('SSH 节点走缓存隧道 127.0.0.1:localPort', async () => {
    __testRegisterTunnel(
      'n-pg',
      pgTunnel(40001),
    );
    const query = vi.fn(async () => ({ rows: [] }));
    const createClient = vi.fn(async () => ({ query, end: async () => undefined }));
    const node = baseNode({
      ssh: { enabled: true, host: 'bastion', port: 22, user: 'u', authType: 'password' },
    });
    const r = await testPgConnection(node, { sshPassword: 'x' }, { createClient });
    expect(r.ok).toBe(true);
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({ host: '127.0.0.1', port: 40001 }),
    );
  });

  it('清理失败（end 抛错）不掩盖成功结果', async () => {
    const createClient = async () => ({
      query: async () => ({ rows: [] }),
      end: async () => {
        throw new Error('close boom');
      },
    });
    const r = await testPgConnection(baseNode(), {}, { createClient });
    expect(r.ok).toBe(true);
  });
});

describe('createPgPool', () => {
  it('包装 pg 查询结果；end 透传；连接类错误映射为 ConnectionError', async () => {
    const query = vi.fn(async () => ({ rows: [{ a: 1 }] }));
    const end = vi.fn(async () => undefined);
    const createPool = vi.fn(async () => ({ query, end }));
    const pool = await createPgPool(baseNode(), { password: 'pw' }, { createPool });
    const result = await pool.query('SELECT 1', []);
    expect(result).toEqual({ rows: [{ a: 1 }] });
    await pool.end();
    expect(end).toHaveBeenCalledTimes(1);

    const failing = await createPgPool(baseNode(), {}, {
      createPool: async () => ({
        query: async () => {
          throw { code: '28P01' };
        },
        end: async () => undefined,
      }),
    });
    await expect(failing.query('SELECT 1')).rejects.toMatchObject({ code: 'PG_AUTH' });

    const permErr = { code: '42501', message: 'permission denied' };
    const permPool = await createPgPool(baseNode(), {}, {
      createPool: async () => ({
        query: async () => {
          throw permErr;
        },
        end: async () => undefined,
      }),
    });
    await expect(permPool.query('SELECT 1')).rejects.toBe(permErr);
  });
});

describe('fetchPgMetadata（fake 查询映射）', () => {
  const colRows = [
    {
      table_name: 'orders',
      column_name: 'status',
      data_type: 'text',
      not_null: true,
      column_default: "'new'::text",
      identity_kind: '',
      generated_kind: '',
      attnum: '3',
    },
    {
      table_name: 'orders',
      column_name: 'id',
      data_type: 'integer',
      not_null: true,
      column_default: "nextval('orders_id_seq'::regclass)",
      identity_kind: '',
      generated_kind: '',
      attnum: '1',
    },
    {
      table_name: 'orders',
      column_name: 'email',
      data_type: 'character varying(64)',
      not_null: false,
      column_default: null,
      identity_kind: '',
      generated_kind: '',
      attnum: '2',
    },
  ];
  const constraintRows = [
    {
      table_name: 'orders',
      constraint_name: 'orders_pkey',
      constraint_type: 'p',
      definition: 'PRIMARY KEY (id)',
    },
    {
      table_name: 'orders',
      constraint_name: 'orders_email_key',
      constraint_type: 'u',
      definition: 'UNIQUE (email)',
    },
    {
      table_name: 'orders',
      constraint_name: 'orders_amount_check',
      constraint_type: 'c',
      definition: 'CHECK ((amount > 0))',
    },
  ];
  const indexRows = [
    {
      table_name: 'orders',
      index_name: 'ix_orders_email',
      index_def: 'CREATE INDEX ix_orders_email ON public.orders USING btree (email)',
      is_unique: false,
    },
  ];
  const viewRows = [{ oid: '100', view_name: 'v_active' }];
  const routineRows = [
    { oid: '200', routine_name: 'f_total', routine_kind: 'f' },
    { oid: '201', routine_name: 'p_clean', routine_kind: 'p' },
  ];
  const fnDef =
    'CREATE OR REPLACE FUNCTION public.f_total()\n RETURNS integer\n LANGUAGE sql\nAS $function$SELECT 1$function$\n';
  const procDef =
    'CREATE OR REPLACE PROCEDURE public.p_clean()\n LANGUAGE sql\nAS $procedure$SELECT 1$procedure$\n';

  function standardRoutes(): FakeRoute[] {
    return [
      { sql: SQL_PG_TABLES, rows: [{ table_name: 'orders' }] },
      { sql: SQL_PG_COLUMNS, rows: colRows },
      { sql: SQL_PG_CONSTRAINTS, rows: constraintRows },
      { sql: SQL_PG_INDEXES, rows: indexRows },
      { sql: SQL_PG_VIEWS, rows: viewRows },
      {
        sql: SQL_PG_VIEW_DEF,
        rows: [{ view_def: ' SELECT status\n   FROM orders;\n' }],
        matchParams: (p) => p?.[0] === '100',
      },
      { sql: SQL_PG_ROUTINES, rows: routineRows },
      { sql: SQL_PG_ROUTINE_DEF, rows: [{ function_def: fnDef }], matchParams: (p) => p?.[0] === '200' },
      { sql: SQL_PG_ROUTINE_DEF, rows: [{ function_def: procDef }], matchParams: (p) => p?.[0] === '201' },
    ];
  }

  it('规范化输出表（列按 attnum / 约束按类型 / 索引）、视图、函数、过程，skipped 为空', async () => {
    const db = fakeDb(standardRoutes());
    const snap = await fetchPgMetadata(db);
    expect(snap.skipped).toEqual([]);
    const expectedTable = buildPgCreateTable(
      'orders',
      [
        {
          name: 'id',
          type: 'integer',
          notNull: true,
          defaultValue: "nextval('orders_id_seq'::regclass)",
          identity: null,
          generated: null,
        },
        { name: 'email', type: 'character varying(64)', notNull: false, defaultValue: null, identity: null, generated: null },
        { name: 'status', type: 'text', notNull: true, defaultValue: "'new'::text", identity: null, generated: null },
      ],
      [
        { name: 'orders_pkey', kind: 'p', definition: 'PRIMARY KEY (id)' },
        { name: 'orders_email_key', kind: 'u', definition: 'UNIQUE (email)' },
        { name: 'orders_amount_check', kind: 'c', definition: 'CHECK ((amount > 0))' },
      ],
      [{ name: 'ix_orders_email', statement: 'CREATE INDEX ix_orders_email ON public.orders USING btree (email)' }],
    );
    expect(snap.meta.tables).toEqual({ orders: expectedTable });
    expect(snap.meta.tables.orders).toContain('CREATE TABLE "public"."orders"');
    expect(snap.meta.tables.orders).toContain('CREATE INDEX ix_orders_email');
    expect(snap.meta.views).toEqual({
      v_active: 'CREATE OR REPLACE VIEW "public"."v_active" AS\nSELECT status\n   FROM orders',
    });
    expect(snap.meta.functions).toEqual({
      f_total: normalizePgRoutineDdl(fnDef),
    });
    expect(snap.meta.procedures).toEqual({
      p_clean: normalizePgRoutineDdl(procDef),
    });
    // schema 参数固定 public
    expect(db.seen.find((q) => q.sql === SQL_PG_TABLES)?.params).toEqual(['public']);
  });

  it('列查询权限失败 → 所有表记 null + skipped permission-denied；视图/例程仍输出', async () => {
    const routes = standardRoutes().map((r) =>
      r.sql === SQL_PG_COLUMNS ? { ...r, rows: undefined, reject: { code: '42501' } } : r,
    );
    const snap = await fetchPgMetadata(fakeDb(routes));
    expect(snap.meta.tables).toEqual({ orders: null });
    expect(snap.skipped).toEqual([
      { name: 'orders', objectType: 'table', reason: 'permission-denied' },
    ]);
    expect(snap.meta.views.v_active).toBeTruthy();
    expect(snap.meta.functions.f_total).toBeTruthy();
  });

  it('约束或索引批量查询失败 → 表整体降级 null（不产出缺约束/缺索引的半份表）', async () => {
    for (const failing of [SQL_PG_CONSTRAINTS, SQL_PG_INDEXES]) {
      const routes = standardRoutes().map((r) =>
        r.sql === failing ? { ...r, rows: undefined, reject: { code: '42501' } } : r,
      );
      const snap = await fetchPgMetadata(fakeDb(routes));
      expect(snap.meta.tables).toEqual({ orders: null });
      expect(snap.skipped).toEqual([
        { name: 'orders', objectType: 'table', reason: 'permission-denied' },
      ]);
    }
  });

  it('表无列（对象在列举后消失）→ null + object-missing', async () => {
    const routes = standardRoutes().map((r) =>
      r.sql === SQL_PG_COLUMNS ? { ...r, rows: [] } : r,
    );
    const snap = await fetchPgMetadata(fakeDb(routes));
    expect(snap.meta.tables).toEqual({ orders: null });
    expect(snap.skipped).toEqual([{ name: 'orders', objectType: 'table', reason: 'object-missing' }]);
  });

  it('视图/例程定义查询失败 → 对应对象 null + skipped，其余不崩', async () => {
    const routes = standardRoutes().map((r) => {
      if (r.sql === SQL_PG_VIEW_DEF) return { ...r, rows: undefined, reject: { code: '42501' } };
      if (r.sql === SQL_PG_ROUTINE_DEF && r.matchParams?.(['200'])) {
        return { ...r, rows: undefined, reject: { code: '42501' } };
      }
      return r;
    });
    const snap = await fetchPgMetadata(fakeDb(routes));
    expect(snap.meta.views).toEqual({ v_active: null });
    expect(snap.meta.functions).toEqual({ f_total: null });
    expect(snap.meta.procedures.p_clean).toBeTruthy();
    expect(snap.skipped).toEqual([
      { name: 'v_active', objectType: 'view', reason: 'permission-denied' },
      { name: 'f_total', objectType: 'function', reason: 'permission-denied' },
    ]);
  });

  it('tableFilter 只作用于表（视图/例程不受影响）', async () => {
    const routes = standardRoutes().map((r) =>
      r.sql === SQL_PG_TABLES ? { ...r, rows: [{ table_name: 'orders' }, { table_name: 'users' }] } : r,
    );
    const snap = await fetchPgMetadata(fakeDb(routes), { tableFilter: 'ord' });
    expect(Object.keys(snap.meta.tables)).toEqual(['orders']);
    expect(Object.keys(snap.meta.views)).toEqual(['v_active']);
    expect(Object.keys(snap.meta.functions)).toEqual(['f_total']);
  });

  it('SQL 常量全部为只读 SELECT（pg_catalog）', () => {
    const all = [
      SQL_PG_TABLES,
      SQL_PG_COLUMNS,
      SQL_PG_CONSTRAINTS,
      SQL_PG_INDEXES,
      SQL_PG_VIEWS,
      SQL_PG_VIEW_DEF,
      SQL_PG_ROUTINES,
      SQL_PG_ROUTINE_DEF,
      SQL_PG_VISIBILITY,
    ];
    for (const sql of all) {
      expect(sql.trimStart().startsWith('SELECT')).toBe(true);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT|REVOKE)\b/i);
    }
  });
});

describe('行映射辅助函数', () => {
  it('pgColumnFromRow：identity / generated / default 解析', () => {
    expect(
      pgColumnFromRow({
        column_name: 'id',
        data_type: 'integer',
        not_null: 't',
        column_default: null,
        identity_kind: 'a',
        generated_kind: '',
      }),
    ).toEqual({
      name: 'id',
      type: 'integer',
      notNull: true,
      defaultValue: null,
      identity: 'ALWAYS',
      generated: null,
    });
    expect(
      pgColumnFromRow({
        column_name: 'total',
        data_type: 'integer',
        not_null: false,
        column_default: 'price * qty',
        identity_kind: '',
        generated_kind: 's',
      }),
    ).toEqual({
      name: 'total',
      type: 'integer',
      notNull: false,
      defaultValue: null,
      identity: null,
      generated: 'price * qty',
    });
    expect(pgColumnFromRow({ column_name: 'x' })).toBeNull();
  });

  it('pgConstraintFromRow / pgIndexFromRow', () => {
    expect(
      pgConstraintFromRow({
        constraint_name: 'c1',
        constraint_type: 'u',
        definition: 'UNIQUE   (email)',
      }),
    ).toEqual({ name: 'c1', kind: 'u', definition: 'UNIQUE (email)' });
    expect(pgConstraintFromRow({ constraint_name: 'c1', definition: 'PRIMARY KEY (id)' })).toEqual({
      name: 'c1',
      kind: 'p',
      definition: 'PRIMARY KEY (id)',
    });
    expect(pgIndexFromRow({ index_name: 'ix', index_def: 'CREATE INDEX ix ON t (c)' })).toEqual({
      name: 'ix',
      statement: 'CREATE INDEX ix ON t (c)',
    });
    expect(pgIndexFromRow({ index_name: 'ix' })).toBeNull();
  });
});

describe('assessPgVisibility / listPgTables', () => {
  it('全部对象可读 → full / reliable:true', async () => {
    const db = fakeDb([
      {
        sql: SQL_PG_VISIBILITY,
        rows: [
          { kind: 'relation', allowed: true },
          { kind: 'relation', allowed: 't' },
          { kind: 'routine', allowed: true },
        ],
      },
    ]);
    await expect(assessPgVisibility(db, baseNode())).resolves.toEqual({
      byDatabase: { shop: 'full' },
      reliable: true,
    });
  });

  it('任一对象权限被拒 → partial / reliable:true（下游收窄，避免假 DROP）', async () => {
    const db = fakeDb([
      {
        sql: SQL_PG_VISIBILITY,
        rows: [
          { kind: 'relation', allowed: true },
          { kind: 'relation', allowed: false },
        ],
      },
    ]);
    await expect(assessPgVisibility(db, baseNode())).resolves.toEqual({
      byDatabase: { shop: 'partial' },
      reliable: true,
    });
  });

  it('可见性查询失败 → reliable:false（不抛错）', async () => {
    const db = fakeDb([{ sql: SQL_PG_VISIBILITY, reject: new Error('boom') }]);
    await expect(assessPgVisibility(db, baseNode())).resolves.toEqual({
      byDatabase: {},
      reliable: false,
    });
  });

  it('空 schema → full / reliable:true', async () => {
    const db = fakeDb([{ sql: SQL_PG_VISIBILITY, rows: [] }]);
    await expect(assessPgVisibility(db, baseNode())).resolves.toEqual({
      byDatabase: { shop: 'full' },
      reliable: true,
    });
  });

  it('listPgTables 取 table_name 列表', async () => {
    const db = fakeDb([{ sql: SQL_PG_TABLES, rows: [{ table_name: 'b' }, { table_name: 'a' }] }]);
    await expect(listPgTables(db)).resolves.toEqual(['b', 'a']);
  });

  it('PG_ADAPTER 元数据：supportsPreflight=false，defaultPort=5432', () => {
    expect(PG_ADAPTER.supportsPreflight).toBe(false);
    expect(PG_ADAPTER.defaultPort).toBe(5432);
    expect(PG_ADAPTER.engine).toBe('postgres');
    expect(PG_ADAPTER.dialect).toBe('postgres');
  });
});
