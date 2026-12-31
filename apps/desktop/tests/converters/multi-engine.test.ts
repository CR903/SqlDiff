// P1-1 DBeaver / DataGrip 多引擎导出适配（仍 topology-only、无秘密、宿主顺序稳定）。
import { describe, expect, it } from 'vitest';
import type { NodeMeta } from '../../src-core/types';
import {
  buildDBeaverDocument,
  createDBeaverExportResult,
} from '../../src-main/converters/dbeaver';
import {
  buildDatagripDocuments,
  createDatagripExportResult,
} from '../../src-main/converters/datagrip';

function node(id: string, overrides: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id,
    alias: `节点-${id}`,
    host: 'db.internal',
    port: 3306,
    user: 'app_user',
    database: 'shop',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: '2026-09-24T00:00:00.000Z',
    ...overrides,
  };
}

describe('DBeaver 多引擎导出', () => {
  it('MySQL 默认（无 engine）仍输出 mysql / mysql8（零回归）', () => {
    const { document } = buildDBeaverDocument([node('n1')]);
    expect(document.connections['sqldiff-n1']).toMatchObject({
      provider: 'mysql',
      driver: 'mysql8',
    });
  });

  it('MariaDB 复用 MySQL provider 配置（engine 标记不改变 MySQL 形态）', () => {
    const { document } = buildDBeaverDocument([node('m1', { engine: 'mariadb' })]);
    expect(document.connections['sqldiff-m1']).toMatchObject({
      provider: 'mysql',
      driver: 'mysql8',
      configuration: { host: 'db.internal', port: '3306', database: 'shop' },
    });
  });

  it('PostgreSQL 输出 postgresql provider / postgres-jdbc driver 与端口', () => {
    const { document } = buildDBeaverDocument([
      node('p1', { engine: 'postgres', port: 5432 }),
    ]);
    expect(document.connections['sqldiff-p1']).toEqual({
      provider: 'postgresql',
      driver: 'postgres-jdbc',
      name: '节点-p1',
      'save-password': false,
      configuration: {
        host: 'db.internal',
        port: '5432',
        database: 'shop',
        configurationType: 'MANUAL',
        'auth-model': 'native',
        'auth-properties': { userName: 'app_user' },
      },
    });
  });

  it('多引擎混排：按 id 稳定排序、无秘密', () => {
    const p = node('b-pg', {
      engine: 'postgres',
      port: 5432,
      alias: 'PG 库',
      ssh: { enabled: true, host: 'jump', port: 22, user: 'u', authType: 'password' },
    });
    const m = node('a-maria', { engine: 'mariadb', alias: 'Maria 库' });
    const forward = createDBeaverExportResult([p, m]);
    const reverse = createDBeaverExportResult([m, p]);
    expect(reverse.content).toBe(forward.content);
    const parsed = JSON.parse(forward.content) as ReturnType<typeof buildDBeaverDocument>['document'];
    expect(Object.keys(parsed.connections)).toEqual(['sqldiff-a-maria', 'sqldiff-b-pg']);
    expect(parsed.connections['sqldiff-a-maria'].provider).toBe('mysql');
    expect(parsed.connections['sqldiff-b-pg'].provider).toBe('postgresql');
    expect(parsed.connections['sqldiff-b-pg'].configuration.handlers?.ssh_tunnel).toBeTruthy();
    expect(forward.content).not.toMatch(/"(?:password|sshPassword|privateKey|passphrase|vaultCiphertext)"\s*:/);
  });

  it('非法 engine 拒绝导出', () => {
    expect(() =>
      buildDBeaverDocument([node('bad', { engine: 'oracle' as never })]),
    ).toThrow(/engine 非法/);
  });
});

describe('DataGrip 多引擎导出', () => {
  it('MySQL 默认输出保持既有 driver-ref / jdbc 形式', () => {
    const { dataSourcesXml } = buildDatagripDocuments([node('n1')]);
    expect(dataSourcesXml).toContain('<driver-ref>mysql.8</driver-ref>');
    expect(dataSourcesXml).toContain('<jdbc-driver>com.mysql.cj.jdbc.Driver</jdbc-driver>');
    expect(dataSourcesXml).toContain('<jdbc-url>jdbc:mysql://db.internal:3306/shop</jdbc-url>');
  });

  it('MariaDB 输出 mariadb URL / driver', () => {
    const { dataSourcesXml } = buildDatagripDocuments([
      node('m1', { engine: 'mariadb', alias: 'Maria 库' }),
    ]);
    expect(dataSourcesXml).toContain('<driver-ref>mariadb</driver-ref>');
    expect(dataSourcesXml).toContain('<jdbc-driver>org.mariadb.jdbc.Driver</jdbc-driver>');
    expect(dataSourcesXml).toContain('<jdbc-url>jdbc:mariadb://db.internal:3306/shop</jdbc-url>');
  });

  it('PostgreSQL 输出 postgresql URL / driver 且三件套 UUID 稳定', () => {
    const pg = node('p1', {
      engine: 'postgres',
      port: 5432,
      alias: 'PG 库',
      ssh: { enabled: true, host: 'jump', port: 22, user: 'u', authType: 'privateKey' },
    });
    const result = createDatagripExportResult([pg]);
    expect(result.files.map((f) => f.fileName)).toEqual([
      'dataSources.xml',
      'dataSources.local.xml',
      'sshConfigs.xml',
    ]);
    const ds = result.files[0].content;
    expect(ds).toContain('<driver-ref>postgresql</driver-ref>');
    expect(ds).toContain('<jdbc-driver>org.postgresql.Driver</jdbc-driver>');
    expect(ds).toContain('<jdbc-url>jdbc:postgresql://db.internal:5432/shop</jdbc-url>');
    // 同一节点重复导出字节稳定
    expect(createDatagripExportResult([pg]).files[0].content).toBe(ds);
    expect(result.files.some((f) => /password|privateKey|keyValue/.test(f.content))).toBe(false);
  });

  it('多引擎同集合顺序无关（字节稳定）', () => {
    const a = node('a', { engine: 'mariadb', alias: 'A' });
    const b = node('b', { engine: 'postgres', port: 5432, alias: 'B' });
    const forward = createDatagripExportResult([a, b]);
    const reverse = createDatagripExportResult([b, a]);
    expect(reverse.files).toEqual(forward.files);
  });

  it('非法 engine 拒绝导出', () => {
    expect(() =>
      buildDatagripDocuments([node('bad', { engine: 'oracle' as never })]),
    ).toThrow(/engine 非法/);
  });
});
