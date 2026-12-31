// sync-crypto（口令派生 + 秘密端到端加密）单测：派生确定性、加解密往返、
// 错口令/篡改/字段非法统一报错、随机 salt/IV、默认 310,000 次迭代。

import { describe, expect, it } from 'vitest';
import {
  PBKDF2_ITERATIONS,
  SYNC_IV_BYTES,
  SYNC_SALT_BYTES,
  decryptSecrets,
  deriveSyncKey,
  encryptSecrets,
} from '../../src-main/sync-crypto';
import type { SyncSecretsBlock } from '../../src-core/sync';

const PASSPHRASE = 'fake-sync-passphrase-123';
const SECRETS = {
  'node-a': { password: 'fake-db-pass', sshPassword: 'fake-ssh-pass' },
  'node-b': { privateKey: 'fake-key-material', passphrase: 'fake-key-pass' },
};
const ERROR_TEXT = '同步口令错误或加密数据损坏';

describe('deriveSyncKey', () => {
  it('同口令/盐/迭代次数派生同一 32 字节密钥；口令或盐不同则不同', () => {
    const salt = Buffer.alloc(16, 7);
    const k1 = deriveSyncKey(PASSPHRASE, salt, 1000);
    const k2 = deriveSyncKey(PASSPHRASE, salt, 1000);
    expect(k1.length).toBe(32);
    expect(k1.equals(k2)).toBe(true);
    expect(k1.equals(deriveSyncKey(`${PASSPHRASE}x`, salt, 1000))).toBe(false);
    expect(k1.equals(deriveSyncKey(PASSPHRASE, Buffer.alloc(16, 8), 1000))).toBe(false);
    expect(k1.equals(deriveSyncKey(PASSPHRASE, salt, 1001))).toBe(false);
  });

  it('拒绝空口令 / 非法盐 / 非法迭代次数', () => {
    expect(() => deriveSyncKey('', Buffer.alloc(16), 1000)).toThrow('同步口令不能为空');
    expect(() => deriveSyncKey(PASSPHRASE, Buffer.alloc(0), 1000)).toThrow('盐非法');
    expect(() => deriveSyncKey(PASSPHRASE, Buffer.alloc(16), 0)).toThrow('迭代次数非法');
    expect(() => deriveSyncKey(PASSPHRASE, Buffer.alloc(16), 10_000_001)).toThrow('迭代次数非法');
  });
});

describe('encryptSecrets / decryptSecrets', { timeout: 30_000 }, () => {
  it('默认 PBKDF2 310,000 次 + AES-256-GCM：加解密往返，密文块不含明文', () => {
    expect(PBKDF2_ITERATIONS).toBe(310_000);
    const block = encryptSecrets(SECRETS, PASSPHRASE);
    expect(block.enc).toBe('aes-256-gcm');
    expect(block.kdf).toBe('pbkdf2-sha256');
    expect(block.iterations).toBe(310_000);
    expect(Buffer.from(block.salt, 'base64').length).toBe(SYNC_SALT_BYTES);
    expect(Buffer.from(block.iv, 'base64').length).toBe(SYNC_IV_BYTES);
    const serialized = JSON.stringify(block);
    expect(serialized).not.toContain('fake-db-pass');
    expect(serialized).not.toContain('fake-key-material');
    expect(serialized).not.toContain(PASSPHRASE);

    expect(decryptSecrets(block, PASSPHRASE)).toEqual(SECRETS);
  });

  it('每次加密生成不同随机 salt / IV，密文不同', () => {
    const a = encryptSecrets(SECRETS, PASSPHRASE, 1000);
    const b = encryptSecrets(SECRETS, PASSPHRASE, 1000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
    expect(decryptSecrets(a, PASSPHRASE)).toEqual(SECRETS);
    expect(decryptSecrets(b, PASSPHRASE)).toEqual(SECRETS);
  });

  it('空秘密映射可往返', () => {
    const block = encryptSecrets({}, PASSPHRASE, 1000);
    expect(decryptSecrets(block, PASSPHRASE)).toEqual({});
  });

  it('错口令统一报「同步口令错误或加密数据损坏」', () => {
    const block = encryptSecrets(SECRETS, PASSPHRASE, 1000);
    expect(() => decryptSecrets(block, 'wrong-passphrase')).toThrow(ERROR_TEXT);
    expect(() => decryptSecrets(block, '')).toThrow(ERROR_TEXT);
  });

  it('密文 / tag / IV 篡改均拒绝', () => {
    const block = encryptSecrets(SECRETS, PASSPHRASE, 1000);
    const tamper = (patch: Partial<SyncSecretsBlock>): SyncSecretsBlock => ({ ...block, ...patch });

    const dataBytes = Buffer.from(block.data, 'base64');
    dataBytes[0] ^= 0x01;
    expect(() => decryptSecrets(tamper({ data: dataBytes.toString('base64') }), PASSPHRASE)).toThrow(
      ERROR_TEXT,
    );
    const tagBytes = Buffer.from(block.data, 'base64');
    tagBytes[tagBytes.length - 1] ^= 0x01;
    expect(() =>
      decryptSecrets(tamper({ data: tagBytes.toString('base64') }), PASSPHRASE),
    ).toThrow(ERROR_TEXT);
    const ivBytes = Buffer.from(block.iv, 'base64');
    ivBytes[0] ^= 0x01;
    expect(() => decryptSecrets(tamper({ iv: ivBytes.toString('base64') }), PASSPHRASE)).toThrow(
      ERROR_TEXT,
    );
  });

  it('字段缺失 / 类型非法 / 盐过短 / tag 截断统一报错', () => {
    const block = encryptSecrets(SECRETS, PASSPHRASE, 1000);
    const cases: unknown[] = [
      null,
      'string',
      {},
      { ...block, enc: 'aes-128-gcm' },
      { ...block, kdf: 'scrypt' },
      { ...block, iterations: 0 },
      { ...block, iterations: 9_999_999 },
      { ...block, salt: Buffer.alloc(8).toString('base64') },
      { ...block, iv: Buffer.alloc(8).toString('base64') },
      { ...block, data: Buffer.alloc(8).toString('base64') },
      { ...block, salt: '' },
    ];
    for (const c of cases) {
      expect(() => decryptSecrets(c, PASSPHRASE)).toThrow(ERROR_TEXT);
    }
  });
});
