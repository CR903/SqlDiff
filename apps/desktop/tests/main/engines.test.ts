// P1-1 引擎适配器分发、MariaDB 复用路径、跨引擎拒绝与 PostgreSQL Preflight 拒绝。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NodeMeta, SecretBundle } from '../../src-core/types';
import { crossEngineMessage } from '../../src-core/engine';
import { getEngineAdapter } from '../../src-main/engines';
import { MARIADB_ADAPTER, MYSQL_ADAPTER } from '../../src-main/engines/mysql-adapter';
import { PG_ADAPTER, buildPgPoolConfig } from '../../src-main/engines/pg-adapter';
import { runCompareRequest } from '../../src-main/compare-run';
import { runDataCompare } from '../../src-main/data-run';
import { runPreflight } from '../../src-main/preflight-run';
import { resolveMysqlEndpoint } from '../../src-main/connection';
import { isNodeMeta, loadNodes, saveNodes } from '../../src-main/store-json';
import { SQL_TABLES, SQL_VIEWS, SQL_ROUTINES, type DbQueryable } from '../../src-main/metadata';
import type { Vault } from '../../src-main/vault';

function node(id: string, overrides: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id,
    alias: `节点-${id}`,
    host: 'db.internal',
    port: 3306,
    user: 'root',
    database: 'shop',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date(0).toISOString(),
    ...overrides,
  };
}

const fakeVault = {
  getNodeSecret: (): SecretBundle | null => null,
} as unknown as Vault;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-engines-'));
}

describe('getEngineAdapter 分发', () => {
  it('mysql / mariadb 复用 MySQL 适配器，postgres 走 PG 适配器', () => {
    expect(getEngineAdapter('mysql')).toBe(MYSQL_ADAPTER);
    expect(getEngineAdapter('mariadb')).toBe(MARIADB_ADAPTER);
    expect(getEngineAdapter('postgres')).toBe(PG_ADAPTER);
    expect(getEngineAdapter(undefined)).toBe(MYSQL_ADAPTER);
    expect(getEngineAdapter('bogus')).toBe(MYSQL_ADAPTER);
  });

  it('适配器元数据：引擎/方言/默认端口/Preflight 能力', () => {
    expect(MYSQL_ADAPTER).toMatchObject({ engine: 'mysql', dialect: 'mysql', defaultPort: 3306, supportsPreflight: true });
    expect(MARIADB_ADAPTER).toMatchObject({ engine: 'mariadb', dialect: 'mysql', defaultPort: 3306, supportsPreflight: true });
    expect(PG_ADAPTER).toMatchObject({ engine: 'postgres', dialect: 'postgres', defaultPort: 5432, supportsPreflight: false });
  });

  it('MariaDB 复用 MySQL 元数据查询路径（information_schema / SHOW CREATE）', async () => {
    const seen: string[] = [];
    const db: DbQueryable = {
      query: async (sql: string) => {
        seen.push(sql);
        if (sql === SQL_TABLES || sql === SQL_VIEWS || sql === SQL_ROUTINES) return [[], []];
        return [[], []];
      },
    };
    const snap = await MARIADB_ADAPTER.fetchMetadata(
      db as unknown as Parameters<typeof MARIADB_ADAPTER.fetchMetadata>[0],
      node('m', { engine: 'mariadb' }),
    );
    expect(snap).toEqual({
      meta: { tables: {}, views: {}, procedures: {}, functions: {} },
      skipped: [],
    });
    expect(seen).toContain(SQL_TABLES);
    expect(seen).toContain(SQL_VIEWS);
    expect(seen).toContain(SQL_ROUTINES);
  });
});

describe('跨引擎拒绝（主进程防绕过）', () => {
  let dir = '';
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('compare.run：mysql ↔ postgres 在建连前拒绝，文案一致', async () => {
    saveNodes(dir, [
      node('a', { engine: 'mysql' }),
      node('b', { engine: 'postgres', port: 5432 }),
    ]);
    await expect(
      runCompareRequest({ aId: 'a', bId: 'b', scopes: ['table'] }, { userDataDir: dir, vault: fakeVault }),
    ).rejects.toThrow(crossEngineMessage('mysql', 'postgres'));
  });

  it('compare.run：mysql ↔ mariadb 同样拒绝', async () => {
    saveNodes(dir, [
      node('a', { engine: 'mysql' }),
      node('b', { engine: 'mariadb' }),
    ]);
    await expect(
      runCompareRequest({ aId: 'a', bId: 'b', scopes: ['table'] }, { userDataDir: dir, vault: fakeVault }),
    ).rejects.toThrow(crossEngineMessage('mysql', 'mariadb'));
  });

  it('data-run：跨引擎在数据采集前拒绝', async () => {
    saveNodes(dir, [
      node('a', { engine: 'mysql' }),
      node('b', { engine: 'postgres', port: 5432 }),
    ]);
    await expect(
      runDataCompare('a', 'b', [{ a: 't', b: 't' }], { ctx: { userDataDir: dir, vault: fakeVault } }),
    ).rejects.toThrow(crossEngineMessage('mysql', 'postgres'));
  });

  it('数据表清单 data.tables 的跨引擎拒绝共用同一文案', () => {
    expect(crossEngineMessage('mariadb', 'postgres')).toBe('不支持跨引擎对比：MariaDB ↔ PostgreSQL');
  });
});

describe('PostgreSQL Preflight 明确拒绝', () => {
  let dir = '';
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('目标节点为 PostgreSQL → 抛可读错误且不建池/不产出报告', async () => {
    saveNodes(dir, [node('pg', { engine: 'postgres', port: 5432 })]);
    const createPool = async (): Promise<never> => {
      throw new Error('should not be called');
    };
    await expect(
      runPreflight(
        { bId: 'pg', items: [], bAlias: 'PG', bDatabase: 'shop' },
        { userDataDir: dir },
        {},
        { createPool: createPool as never, checkedAt: '2026-12-31T00:00:00.000Z' },
      ),
    ).rejects.toThrow('Preflight/加速建议当前仅支持 MySQL 与 MariaDB');
  });

  it('MariaDB 节点不被拒绝（走既有 MySQL Preflight 路径；这里用 fake pool 仅验证不因引擎拒绝）', async () => {
    saveNodes(dir, [node('maria', { engine: 'mariadb' })]);
    const queries: string[] = [];
    const fakePool = {
      query: async (sql: string) => {
        queries.push(sql);
        return [[], []];
      },
      end: async () => undefined,
    };
    const result = await runPreflight(
      { bId: 'maria', items: [], bAlias: 'Maria', bDatabase: 'shop' },
      { userDataDir: dir },
      {},
      { createPool: async () => fakePool, checkedAt: '2026-12-31T00:00:00.000Z' },
    );
    expect(result.jsonFileName).toContain('sqldiff-preflight');
    expect(queries.length).toBeGreaterThan(0);
  });
});

describe('store-json 旧数据兼容', () => {
  let dir = '';
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('旧 nodes.json 无 engine 仍可加载；engine 字段保留', () => {
    const legacy = node('old');
    delete legacy.engine;
    saveNodes(dir, [legacy, node('pg', { engine: 'postgres', port: 5432 })]);
    const loaded = loadNodes(dir);
    expect(loaded.map((n) => n.id)).toEqual(['old', 'pg']);
    expect(loaded[0].engine).toBeUndefined();
    expect(loaded[1].engine).toBe('postgres');
    // engine 是可选字段：旧数据（缺省）与新数据都通过 isNodeMeta（Gist 同步同用该守卫）。
    expect(isNodeMeta(legacy)).toBe(true);
    expect(isNodeMeta(node('pg', { engine: 'postgres', port: 5432 }))).toBe(true);
  });

  it('连接默认端口回落按引擎区分（PG 节点端口缺失 → 5432，MySQL → 3306）', () => {
    const pg = node('pg0', { engine: 'postgres', port: 0 });
    const mysql = node('my0', { engine: 'mysql', port: 0 });
    expect(resolveMysqlEndpoint(pg)).toEqual({ host: 'db.internal', port: 5432 });
    expect(resolveMysqlEndpoint(mysql)).toEqual({ host: 'db.internal', port: 3306 });
    expect(buildPgPoolConfig(pg).port).toBe(5432);
  });
});
