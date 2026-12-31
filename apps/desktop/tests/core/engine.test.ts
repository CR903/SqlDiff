// P1-1 引擎核心纯逻辑：归一 / 默认端口 / 标签 / 同引擎 / 跨引擎文案 / 端口联动 / 方言。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENGINE,
  ENGINES,
  crossEngineMessage,
  defaultPortForEngineChange,
  dialectDefaultPort,
  engineDefaultPort,
  engineDialect,
  engineLabel,
  isEngine,
  isSameEngine,
  normalizeEngine,
  resolveEngine,
} from '../../src-core/engine';

describe('Engine 枚举与归一', () => {
  it('ENGINES 三种引擎及默认端口 / Preflight 能力', () => {
    expect(DEFAULT_ENGINE).toBe('mysql');
    expect(ENGINES.map((e) => e.id)).toEqual(['mysql', 'mariadb', 'postgres']);
    expect(ENGINES.find((e) => e.id === 'mysql')?.defaultPort).toBe(3306);
    expect(ENGINES.find((e) => e.id === 'mariadb')?.defaultPort).toBe(3306);
    expect(ENGINES.find((e) => e.id === 'postgres')?.defaultPort).toBe(5432);
    expect(ENGINES.find((e) => e.id === 'postgres')?.supportsPreflight).toBe(false);
    expect(ENGINES.find((e) => e.id === 'mysql')?.supportsPreflight).toBe(true);
  });

  it('isEngine 严格匹配合法标识', () => {
    expect(isEngine('mysql')).toBe(true);
    expect(isEngine('mariadb')).toBe(true);
    expect(isEngine('postgres')).toBe(true);
    expect(isEngine('PostgreSQL')).toBe(false);
    expect(isEngine('postgresql')).toBe(false);
    expect(isEngine('')).toBe(false);
    expect(isEngine(null)).toBe(false);
    expect(isEngine(42)).toBe(false);
  });

  it('normalizeEngine：非法/缺失/非字符串一律回落 mysql（旧数据兼容）', () => {
    expect(normalizeEngine('postgres')).toBe('postgres');
    expect(normalizeEngine('mariadb')).toBe('mariadb');
    expect(normalizeEngine(undefined)).toBe('mysql');
    expect(normalizeEngine(null)).toBe('mysql');
    expect(normalizeEngine('')).toBe('mysql');
    expect(normalizeEngine('oracle')).toBe('mysql');
    expect(normalizeEngine(123)).toBe('mysql');
    expect(normalizeEngine({ engine: 'postgres' })).toBe('mysql');
  });

  it('resolveEngine：读取节点 engine，缺失/非法回落 mysql', () => {
    expect(resolveEngine({ engine: 'postgres' })).toBe('postgres');
    expect(resolveEngine({})).toBe('mysql');
    expect(resolveEngine({ engine: 'bogus' })).toBe('mysql');
    expect(resolveEngine(null)).toBe('mysql');
    expect(resolveEngine(undefined)).toBe('mysql');
  });
});

describe('默认端口 / 标签 / 方言', () => {
  it('engineDefaultPort', () => {
    expect(engineDefaultPort('mysql')).toBe(3306);
    expect(engineDefaultPort('mariadb')).toBe(3306);
    expect(engineDefaultPort('postgres')).toBe(5432);
    // 非法入参归一后按 mysql 3306
    expect(engineDefaultPort('bogus' as never)).toBe(3306);
  });

  it('engineLabel 中文可读展示', () => {
    expect(engineLabel('mysql')).toBe('MySQL');
    expect(engineLabel('mariadb')).toBe('MariaDB');
    expect(engineLabel('postgres')).toBe('PostgreSQL');
    expect(engineLabel('bogus' as never)).toBe('MySQL');
  });

  it('engineDialect：mariadb 复用 mysql 方言', () => {
    expect(engineDialect('mysql')).toBe('mysql');
    expect(engineDialect('mariadb')).toBe('mysql');
    expect(engineDialect('postgres')).toBe('postgres');
    expect(dialectDefaultPort('mysql')).toBe(3306);
    expect(dialectDefaultPort('postgres')).toBe(5432);
  });
});

describe('isSameEngine / crossEngineMessage', () => {
  it('缺省/非法按 mysql 比较', () => {
    expect(isSameEngine('mysql', 'mysql')).toBe(true);
    expect(isSameEngine(undefined, 'mysql')).toBe(true);
    expect(isSameEngine('bogus', 'mysql')).toBe(true);
    expect(isSameEngine('mariadb', 'mariadb')).toBe(true);
    expect(isSameEngine('mysql', 'mariadb')).toBe(false);
    expect(isSameEngine('mysql', 'postgres')).toBe(false);
    expect(isSameEngine('postgres', 'postgres')).toBe(true);
  });

  it('跨引擎文案包含两个引擎标签', () => {
    expect(crossEngineMessage('mysql', 'postgres')).toBe('不支持跨引擎对比：MySQL ↔ PostgreSQL');
    expect(crossEngineMessage('mariadb', 'mysql')).toBe('不支持跨引擎对比：MariaDB ↔ MySQL');
  });
});

describe('defaultPortForEngineChange', () => {
  it('端口仍是旧引擎默认值时联动为新引擎默认端口', () => {
    expect(defaultPortForEngineChange('mysql', 'postgres', 3306)).toBe(5432);
    expect(defaultPortForEngineChange('postgres', 'mysql', 5432)).toBe(3306);
    expect(defaultPortForEngineChange('mysql', 'mariadb', 3306)).toBe(3306);
    expect(defaultPortForEngineChange('postgres', 'mariadb', 5432)).toBe(3306);
  });

  it('端口为自定义值时保持不变', () => {
    expect(defaultPortForEngineChange('mysql', 'postgres', 3307)).toBe(3307);
    expect(defaultPortForEngineChange('postgres', 'mysql', 15432)).toBe(15432);
    expect(defaultPortForEngineChange('mysql', 'mariadb', 13306)).toBe(13306);
  });
});
