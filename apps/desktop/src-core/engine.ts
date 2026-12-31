// P1-1 多引擎核心（纯逻辑、浏览器安全）：MySQL / MariaDB / PostgreSQL。
//
// 单一事实来源：
// - 引擎标识、展示标签、默认端口、Preflight 支持能力；
// - 缺少 engine 的旧 NodeMeta / 旧导出 JSON / 旧 Gist 同步数据统一归一为 mysql；
// - 跨引擎对比拒绝文案（renderer 与主进程共用，避免两处文案漂移）；
// - 切换引擎时的默认端口联动规则（只改"仍是旧默认值"的端口，编辑保留自定义端口）。
//
// 不引入任何 Node / mysql2 / pg 依赖，renderer 与主进程都可直接 import。

export type Engine = 'mysql' | 'mariadb' | 'postgres';

export const DEFAULT_ENGINE: Engine = 'mysql';

export interface EngineInfo {
  id: Engine;
  label: string;
  defaultPort: number;
  /** Preflight / 加速建议当前仅 MySQL 与 MariaDB 支持（PostgreSQL 明确拒绝）。 */
  supportsPreflight: boolean;
}

export const ENGINES: ReadonlyArray<EngineInfo> = [
  { id: 'mysql', label: 'MySQL', defaultPort: 3306, supportsPreflight: true },
  { id: 'mariadb', label: 'MariaDB', defaultPort: 3306, supportsPreflight: true },
  { id: 'postgres', label: 'PostgreSQL', defaultPort: 5432, supportsPreflight: false },
];

const ENGINE_IDS: ReadonlySet<string> = new Set(ENGINES.map((e) => e.id));

/** 是否合法引擎标识（严格匹配，不做大小写/别名转换）。 */
export function isEngine(raw: unknown): raw is Engine {
  return typeof raw === 'string' && ENGINE_IDS.has(raw);
}

/** 归一引擎值：非法 / 缺失 / 非字符串一律回落 mysql（旧数据兼容）。 */
export function normalizeEngine(raw: unknown): Engine {
  return isEngine(raw) ? raw : DEFAULT_ENGINE;
}

/** 从节点形状取引擎（NodeMeta.engine 可选；缺失/非法 → mysql）。 */
export function resolveEngine(node: { engine?: unknown } | null | undefined): Engine {
  return normalizeEngine(node?.engine);
}

/** 引擎默认端口：mysql/mariadb 3306，postgres 5432。 */
export function engineDefaultPort(engine: Engine): number {
  const info = ENGINES.find((e) => e.id === normalizeEngine(engine));
  return info?.defaultPort ?? 3306;
}

/** 引擎展示标签：MySQL / MariaDB / PostgreSQL。 */
export function engineLabel(engine: Engine): string {
  const info = ENGINES.find((e) => e.id === normalizeEngine(engine));
  return info?.label ?? 'MySQL';
}

/** 引擎是否支持 Preflight（PostgreSQL 当前不支持）。 */
export function engineSupportsPreflight(engine: Engine): boolean {
  const info = ENGINES.find((e) => e.id === normalizeEngine(engine));
  return info?.supportsPreflight ?? true;
}

/** 两个值（节点/引擎标识）归一后是否同一引擎；缺失/非法按 mysql 处理。 */
export function isSameEngine(a: unknown, b: unknown): boolean {
  return normalizeEngine(a) === normalizeEngine(b);
}

/** 跨引擎拒绝文案（renderer 与主进程共用）。 */
export function crossEngineMessage(a: Engine, b: Engine): string {
  return `不支持跨引擎对比：${engineLabel(a)} ↔ ${engineLabel(b)}`;
}

/**
 * 切换引擎时的端口联动：
 * 当前端口仍等于旧引擎默认端口 → 自动改为新引擎默认端口；
 * 否则视为用户自定义端口，保持不变。
 */
export function defaultPortForEngineChange(
  previousEngine: Engine,
  nextEngine: Engine,
  currentPort: number,
): number {
  if (currentPort === engineDefaultPort(previousEngine)) return engineDefaultPort(nextEngine);
  return currentPort;
}

/** 引擎 → 方言族（MariaDB 复用 MySQL 方言）。 */
export type SqlDialect = 'mysql' | 'postgres';

export function engineDialect(engine: Engine): SqlDialect {
  return normalizeEngine(engine) === 'postgres' ? 'postgres' : 'mysql';
}

/** 方言族（或引擎）默认端口；未知方言回落 mysql 3306。 */
export function dialectDefaultPort(dialect: SqlDialect): number {
  return dialect === 'postgres' ? 5432 : 3306;
}
