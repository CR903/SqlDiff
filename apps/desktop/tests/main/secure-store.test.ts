// secure-store（通用加密 JSON 存取）单测：safeStorage 与 AES-GCM 回退两条路径、
// 文件权限/命名、损坏/篡改/钥匙串不可用错误、删除幂等。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteSecureJson,
  loadSecureJson,
  saveSecureJson,
  secureFilePath,
} from '../../src-main/secure-store';
import type { SafeStorageLike } from '../../src-main/vault';

const tmpDirs: string[] = [];

function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-secure-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** 伪 safeStorage：简单 XOR + 前缀，密文文件不含明文。 */
const fakeSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => {
    const buf = Buffer.from(plain, 'utf8');
    const out = Buffer.alloc(buf.length + 6);
    out.write('safe:', 0, 'utf8');
    for (let i = 0; i < buf.length; i += 1) out[6 + i] = buf[i] ^ 0x5a;
    return out;
  },
  decryptString: (enc: Buffer) => {
    const s = enc.toString('latin1');
    if (!s.startsWith('safe:')) throw new Error('wrong keychain');
    const body = enc.subarray(6);
    const out = Buffer.alloc(body.length);
    for (let i = 0; i < body.length; i += 1) out[i] = body[i] ^ 0x5a;
    return out.toString('utf8');
  },
};

const unavailableSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error('unavailable');
  },
  decryptString: () => {
    throw new Error('unavailable');
  },
};

const wrongKeychain: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(plain, 'utf8'),
  decryptString: () => {
    throw new Error('keychain mismatch');
  },
};

describe('secure-store 文件命名', () => {
  it('name 归一化为 <base>.secure.json；非法名称抛错', () => {
    expect(secureFilePath('/tmp/x', 'sync-config')).toBe('/tmp/x/sync-config.secure.json');
    expect(secureFilePath('/tmp/x', 'sync-config.json')).toBe('/tmp/x/sync-config.secure.json');
    expect(secureFilePath('/tmp/x', 'a_b-c.1')).toBe('/tmp/x/a_b-c.1.secure.json');
    expect(() => secureFilePath('/tmp/x', '../escape')).toThrow('非法文件名');
    expect(() => secureFilePath('/tmp/x', 'a/b')).toThrow('非法文件名');
    expect(() => secureFilePath('/tmp/x', '')).toThrow('非法文件名');
  });
});

describe('AES-GCM 回退路径（无 safeStorage）', () => {
  it('保存/读取往返，落盘无明文，权限 0600', () => {
    const dir = makeTmp();
    const value = { version: 1, token: 'fake-token-value', nested: { a: [1, 2] } };
    saveSecureJson(dir, 'sync-config.json', value, null);

    const file = path.join(dir, 'sync-config.secure.json');
    expect(fs.existsSync(file)).toBe(true);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('fake-token-value');
    expect(raw).not.toContain('nested');
    const stored = JSON.parse(raw) as { provider: string; data: string; iv: string };
    expect(stored.provider).toBe('aes-gcm');
    expect(typeof stored.iv).toBe('string');
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    expect(loadSecureJson<typeof value>(dir, 'sync-config', null)).toEqual(value);
    // 带 .json 与不带后缀可互读
    expect(loadSecureJson<typeof value>(dir, 'sync-config.json', null)).toEqual(value);
  });

  it('safeStorage 不可用（isEncryptionAvailable=false）走 AES 回退', () => {
    const dir = makeTmp();
    saveSecureJson(dir, 'cfg', { a: 1 }, unavailableSafeStorage);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'cfg.secure.json'), 'utf8')) as {
      provider: string;
    };
    expect(stored.provider).toBe('aes-gcm');
    expect(loadSecureJson<{ a: number }>(dir, 'cfg', unavailableSafeStorage)).toEqual({ a: 1 });
  });

  it('文件不存在返回 null', () => {
    const dir = makeTmp();
    expect(loadSecureJson(dir, 'missing', null)).toBeNull();
  });

  it('损坏 JSON / 结构非法 / 未知 provider / 密文篡改抛可读错误', () => {
    const dir = makeTmp();
    const file = path.join(dir, 'cfg.secure.json');
    fs.writeFileSync(file, '{not json');
    expect(() => loadSecureJson(dir, 'cfg', null)).toThrow('文件已损坏');

    fs.writeFileSync(file, JSON.stringify({ provider: 'aes-gcm', data: 123 }));
    expect(() => loadSecureJson(dir, 'cfg', null)).toThrow('文件结构非法');

    fs.writeFileSync(file, JSON.stringify({ provider: 'rot13', data: 'abc' }));
    expect(() => loadSecureJson(dir, 'cfg', null)).toThrow('未知加密方式');

    saveSecureJson(dir, 'cfg', { a: 1 }, null);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { data: string; iv: string };
    const bytes = Buffer.from(stored.data, 'base64');
    bytes[0] ^= 0xff;
    stored.data = bytes.toString('base64');
    fs.writeFileSync(file, JSON.stringify(stored));
    expect(() => loadSecureJson(dir, 'cfg', null)).toThrow('解密失败');
  });
});

describe('safeStorage 路径', () => {
  it('优先使用 safestorage，落盘无明文，重启后可解回', () => {
    const dir = makeTmp();
    saveSecureJson(dir, 'sync-config', { token: 'fake-token-abc', n: 2 }, fakeSafeStorage);
    const file = path.join(dir, 'sync-config.secure.json');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('fake-token-abc');
    const stored = JSON.parse(raw) as { provider: string };
    expect(stored.provider).toBe('safestorage');
    expect(
      loadSecureJson<{ token: string; n: number }>(dir, 'sync-config', fakeSafeStorage),
    ).toEqual({ token: 'fake-token-abc', n: 2 });
  });

  it('钥匙串不可用或解密失败时抛可读错误', () => {
    const dir = makeTmp();
    saveSecureJson(dir, 'cfg', { a: 1 }, fakeSafeStorage);
    expect(() => loadSecureJson(dir, 'cfg', null)).toThrow('钥匙串不可用');
    expect(() => loadSecureJson(dir, 'cfg', unavailableSafeStorage)).toThrow('钥匙串不可用');
    expect(() => loadSecureJson(dir, 'cfg', wrongKeychain)).toThrow('钥匙串解密失败');
  });

  it('值无法序列化（循环引用）抛错', () => {
    const dir = makeTmp();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => saveSecureJson(dir, 'cfg', cyclic, null)).toThrow('无法序列化');
  });
});

describe('deleteSecureJson', () => {
  it('删除文件且对不存在文件幂等', () => {
    const dir = makeTmp();
    saveSecureJson(dir, 'cfg', { a: 1 }, null);
    const file = path.join(dir, 'cfg.secure.json');
    expect(fs.existsSync(file)).toBe(true);
    deleteSecureJson(dir, 'cfg');
    expect(fs.existsSync(file)).toBe(false);
    expect(() => deleteSecureJson(dir, 'cfg')).not.toThrow();
    expect(loadSecureJson(dir, 'cfg', null)).toBeNull();
  });
});
