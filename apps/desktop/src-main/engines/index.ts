// P1-1 引擎适配器注册表：按 Engine 返回对应适配器。
// mysql / mariadb 复用 mysql2 采集路径；postgres 走 pg-adapter（延迟加载 pg 驱动）。

import type { Engine } from '../../src-core/engine';
import { normalizeEngine } from '../../src-core/engine';
import type { EngineAdapter } from './types';
import { MARIADB_ADAPTER, MYSQL_ADAPTER } from './mysql-adapter';
import { PG_ADAPTER } from './pg-adapter';

export type { DbPoolLike, EngineAdapter } from './types';

export function getEngineAdapter(engine: Engine | string | null | undefined): EngineAdapter {
  const e = normalizeEngine(engine);
  if (e === 'postgres') return PG_ADAPTER;
  if (e === 'mariadb') return MARIADB_ADAPTER;
  return MYSQL_ADAPTER;
}
