// 通用加密 JSON 存取（同步配置等敏感文件的唯一落盘通道）。
//
// - 优先 Electron safeStorage（OS 钥匙串背书）加密整段 JSON；
// - safeStorage 不可用时回退 AES-256-GCM（主密钥复用 vault.ts 的 loadOrCreateMasterKey）；
// - 文件统一命名 `<base>.secure.json`（0600），内容仅为密文包装，不含明文。
// - 不直接 import 'electron'（可测试性）：调用方注入 SafeStorageLike。

import fs from 'node:fs';
import path from 'node:path';
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  loadOrCreateMasterKey,
  type SafeStorageLike,
} from './vault';

type SecureProvider = 'safestorage' | 'aes-gcm';

interface StoredSecureFile {
  provider: SecureProvider;
  /** safestorage：safeStorage 密文 base64；aes-gcm：同 SecretsEnc.data */
  data: string;
  /** aes-gcm iv base64；safestorage 无此字段 */
  iv?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function safeStorageUsable(ss: SafeStorageLike | null | undefined): ss is SafeStorageLike {
  if (!ss) return false;
  try {
    return ss.isEncryptionAvailable() === true;
  } catch {
    return false;
  }
}

function assertSafeName(name: string): void {
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(name)) {
    throw new Error(`secure-store: 非法文件名 "${String(name)}"`);
  }
}

/** `<name>.json` 与 `<name>` 都归一为 `<base>.secure.json`。 */
export function secureFilePath(userDataDir: string, name: string): string {
  assertSafeName(name);
  const base = name.endsWith('.json') ? name.slice(0, -'.json'.length) : name;
  return path.join(userDataDir, `${base}.secure.json`);
}

function writePrivate(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows 无 POSIX 权限位，忽略。
  }
}

/**
 * 加密保存 JSON 值：safeStorage 可用走 safestorage，否则 AES-256-GCM 主密钥回退。
 * 覆盖写（0600）。
 */
export function saveSecureJson(
  userDataDir: string,
  name: string,
  value: unknown,
  safeStorage?: SafeStorageLike | null,
): void {
  const file = secureFilePath(userDataDir, name);
  let plain: string;
  try {
    plain = JSON.stringify(value) as string;
  } catch {
    throw new Error('secure-store: 值无法序列化为 JSON');
  }
  if (typeof plain !== 'string') {
    throw new Error('secure-store: 值无法序列化为 JSON');
  }
  let stored: StoredSecureFile;
  if (safeStorageUsable(safeStorage)) {
    let encrypted: Buffer;
    try {
      encrypted = safeStorage.encryptString(plain);
    } catch {
      throw new Error('secure-store: 钥匙串加密失败');
    }
    stored = { provider: 'safestorage', data: encrypted.toString('base64') };
  } else {
    const key = loadOrCreateMasterKey(userDataDir, safeStorage ?? null);
    const enc = aesGcmEncrypt(key, plain);
    stored = { provider: 'aes-gcm', iv: enc.iv, data: enc.data };
  }
  writePrivate(file, JSON.stringify(stored));
}

/**
 * 读取并解密 JSON 值；文件不存在返回 null。
 * 文件损坏、加密方式未知或解密失败均抛可读错误（不返回半截数据）。
 */
export function loadSecureJson<T>(
  userDataDir: string,
  name: string,
  safeStorage?: SafeStorageLike | null,
): T | null {
  const file = secureFilePath(userDataDir, name);
  if (!fs.existsSync(file)) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`secure-store: 读取 ${name} 失败`);
  }
  let stored: unknown;
  try {
    stored = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`secure-store: ${name} 文件已损坏（不是合法 JSON）`);
  }
  if (!isRecord(stored) || typeof stored.provider !== 'string' || typeof stored.data !== 'string') {
    throw new Error(`secure-store: ${name} 文件结构非法`);
  }
  let plain: string;
  if (stored.provider === 'safestorage') {
    if (!safeStorageUsable(safeStorage)) {
      throw new Error('secure-store: 文件由系统钥匙串加密，当前环境钥匙串不可用');
    }
    try {
      plain = safeStorage.decryptString(Buffer.from(stored.data, 'base64'));
    } catch {
      throw new Error('secure-store: 钥匙串解密失败（钥匙串不匹配或数据损坏）');
    }
  } else if (stored.provider === 'aes-gcm') {
    const key = loadOrCreateMasterKey(userDataDir, safeStorage ?? null);
    try {
      plain = aesGcmDecrypt(key, {
        enc: 'aes-gcm',
        iv: typeof stored.iv === 'string' ? stored.iv : '',
        data: stored.data,
      });
    } catch {
      throw new Error('secure-store: 解密失败（主密钥不匹配或数据损坏）');
    }
  } else {
    throw new Error(`secure-store: 未知加密方式 "${stored.provider}"`);
  }
  try {
    return JSON.parse(plain) as T;
  } catch {
    throw new Error(`secure-store: ${name} 解密内容不是合法 JSON`);
  }
}

/** 删除加密文件（不存在幂等）。 */
export function deleteSecureJson(userDataDir: string, name: string): void {
  try {
    fs.rmSync(secureFilePath(userDataDir, name), { force: true });
  } catch {
    // 删除幂等：失败即视为不存在。
  }
}
