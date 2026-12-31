// MySQL / MariaDB 适配器：完整复用既有 connection / metadata / grants 路径。
// MariaDB 复用 mysql2 驱动与 SHOW CREATE / information_schema / SHOW GRANTS 语义，
// 仅在引擎标识（标签、导出 provider、默认端口）上区分。

import { engineDefaultPort, type Engine } from '../../src-core/engine';
import type { ConnTestResult, NodeMeta, SecretBundle, VisibilityAssessment } from '../../src-core/types';
import {
  createMysqlPool,
  testConnection as testMysqlConnection,
  validateNode as validateMysqlNode,
} from '../connection';
import { assessVisibility as assessMysqlVisibility } from '../grants';
import {
  fetchMetadata as fetchMysqlMetadata,
  listTables as listMysqlTables,
  type DbQueryable,
  type FetchMetadataOptions,
  type MetadataSnapshot,
} from '../metadata';
import type { DbPoolLike, EngineAdapter } from './types';

function makeMysqlAdapter(engine: Extract<Engine, 'mysql' | 'mariadb'>): EngineAdapter {
  return {
    engine,
    dialect: 'mysql',
    defaultPort: engineDefaultPort(engine),
    supportsPreflight: true,
    validateNode(node: NodeMeta): void {
      validateMysqlNode(node);
    },
    createPool(node: NodeMeta, secret: SecretBundle): Promise<DbPoolLike> {
      return createMysqlPool(node, secret) as unknown as Promise<DbPoolLike>;
    },
    testConnection(node: NodeMeta, secret: SecretBundle): Promise<ConnTestResult> {
      return testMysqlConnection(node, secret);
    },
    fetchMetadata(
      db: DbPoolLike,
      node: NodeMeta,
      opts?: FetchMetadataOptions,
    ): Promise<MetadataSnapshot> {
      return fetchMysqlMetadata(db as unknown as DbQueryable, node.database, opts);
    },
    assessVisibility(db: DbPoolLike): Promise<VisibilityAssessment> {
      return assessMysqlVisibility(db as unknown as DbQueryable);
    },
    listTables(db: DbPoolLike, node: NodeMeta): Promise<string[]> {
      return listMysqlTables(db as unknown as DbQueryable, node.database);
    },
  };
}

export const MYSQL_ADAPTER: EngineAdapter = makeMysqlAdapter('mysql');
export const MARIADB_ADAPTER: EngineAdapter = makeMysqlAdapter('mariadb');
