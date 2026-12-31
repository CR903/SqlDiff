// P1-1 引擎适配层契约：把连接 / 元数据 / 可见性 / 表清单按引擎分发。
// mysql / mariadb 复用既有 mysql2 采集路径；postgres 走 pg 适配器（pg-adapter.ts）。
// 本文件只放类型与最小形状，不 import mysql2 / pg，确保可被单测与其它主进程模块安全引用。

import type { Engine, SqlDialect } from '../../src-core/engine';
import type {
  ConnTestResult,
  NodeMeta,
  SecretBundle,
  VisibilityAssessment,
} from '../../src-core/types';
import type { FetchMetadataOptions, MetadataSnapshot } from '../metadata';

/** 适配层最小池形状（mysql2 Pool 与 pg wrapper 都满足）。 */
export interface DbPoolLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  end(): Promise<void>;
}

export interface EngineAdapter {
  engine: Engine;
  dialect: SqlDialect;
  defaultPort: number;
  supportsPreflight: boolean;
  /** 校验节点必填字段；非法抛 ConnectionError。 */
  validateNode(node: NodeMeta): void;
  /** 建立连接池（SSH 节点经现有 ensureTunnel）。调用方负责 end()。 */
  createPool(node: NodeMeta, secret: SecretBundle): Promise<DbPoolLike>;
  /** 只读连通测试，永不 throw；失败返回结构化中文结果。 */
  testConnection(node: NodeMeta, secret: SecretBundle): Promise<ConnTestResult>;
  /** 拉取全库结构元数据快照（表/视图/过程/函数规范化 DDL）。 */
  fetchMetadata(
    db: DbPoolLike,
    node: NodeMeta,
    opts?: FetchMetadataOptions,
  ): Promise<MetadataSnapshot>;
  /** 授权可见性探针（PG 保守实现，MySQL 复用 SHOW GRANTS）。 */
  assessVisibility(db: DbPoolLike, node: NodeMeta): Promise<VisibilityAssessment>;
  /** 表名清单（数据对比表映射下拉用）。 */
  listTables(db: DbPoolLike, node: NodeMeta): Promise<string[]>;
}
