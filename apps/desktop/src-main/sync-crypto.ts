// 同步秘密端到端加密（仅 Node 侧，使用内置 node:crypto，无第三方依赖）。
//
// - 口令派生：PBKDF2-SHA256，310,000 次迭代，32 字节密钥；
// - 每次加密生成随机 salt（16B）与随机 IV（12B）；
// - AES-256-GCM，认证 tag 附在密文尾部；换设备输入相同口令即可解密恢复，不依赖本机主密钥。
// - 口令长度（>=8 位）由上层（sync-manager.configure / UI）校验；本模块只拒绝空口令。

import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import type { SecretBundle } from '../src-core/types';
import type { SyncSecretsBlock } from '../src-core/sync';

export const PBKDF2_ITERATIONS = 310_000;
export const SYNC_SALT_BYTES = 16;
export const SYNC_IV_BYTES = 12;
const SYNC_KEY_BYTES = 32;
const GCM_TAG_BYTES = 16;
const MAX_ITERATIONS = 5_000_000;

const DECRYPT_ERROR = '同步口令错误或加密数据损坏';

export function deriveSyncKey(
  passphrase: string,
  salt: Buffer,
  iterations: number = PBKDF2_ITERATIONS,
): Buffer {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('同步口令不能为空');
  }
  if (!Buffer.isBuffer(salt) || salt.length === 0) {
    throw new Error('同步密钥盐非法');
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    throw new Error('同步密钥迭代次数非法');
  }
  return pbkdf2Sync(passphrase, salt, iterations, SYNC_KEY_BYTES, 'sha256');
}

/**
 * 用口令加密全部节点秘密映射，返回可写入远端 Gist 的密文块。
 * 每次调用生成新的随机 salt / IV（相同明文密文不同）。
 */
export function encryptSecrets(
  secrets: Record<string, SecretBundle | undefined>,
  passphrase: string,
  iterations: number = PBKDF2_ITERATIONS,
): SyncSecretsBlock {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('同步口令不能为空');
  }
  const plain = JSON.stringify(secrets ?? {});
  const salt = randomBytes(SYNC_SALT_BYTES);
  const iv = randomBytes(SYNC_IV_BYTES);
  const key = deriveSyncKey(passphrase, salt, iterations);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    enc: 'aes-256-gcm',
    kdf: 'pbkdf2-sha256',
    iterations,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    data: Buffer.concat([ct, tag]).toString('base64'),
  };
}

function decodeField(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length === 0) throw new Error(DECRYPT_ERROR);
  const buf = Buffer.from(value, 'base64');
  if (buf.length === 0) throw new Error(DECRYPT_ERROR);
  return buf;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 用口令解密同步 secrets 密文块；任何字段缺失/格式非法/口令错误/密文篡改
 * 统一抛「同步口令错误或加密数据损坏」（不区分原因，避免口令校验侧信道）。
 */
export function decryptSecrets(
  block: unknown,
  passphrase: string,
): Record<string, SecretBundle> {
  try {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw new Error(DECRYPT_ERROR);
    }
    if (!isRecord(block)) throw new Error(DECRYPT_ERROR);
    const b = block as Partial<SyncSecretsBlock>;
    if (b.enc !== 'aes-256-gcm' || b.kdf !== 'pbkdf2-sha256') {
      throw new Error(DECRYPT_ERROR);
    }
    const iterations = b.iterations;
    if (
      typeof iterations !== 'number' ||
      !Number.isInteger(iterations) ||
      iterations < 1 ||
      iterations > MAX_ITERATIONS
    ) {
      throw new Error(DECRYPT_ERROR);
    }
    const salt = decodeField(b.salt);
    if (salt.length < SYNC_SALT_BYTES) throw new Error(DECRYPT_ERROR);
    const iv = decodeField(b.iv);
    if (iv.length !== SYNC_IV_BYTES) throw new Error(DECRYPT_ERROR);
    const raw = decodeField(b.data);
    if (raw.length < GCM_TAG_BYTES) throw new Error(DECRYPT_ERROR);
    const key = deriveSyncKey(passphrase, salt, iterations);
    const ct = raw.subarray(0, raw.length - GCM_TAG_BYTES);
    const tag = raw.subarray(raw.length - GCM_TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(plain);
    if (!isRecord(parsed)) throw new Error(DECRYPT_ERROR);
    return parsed as Record<string, SecretBundle>;
  } catch {
    throw new Error(DECRYPT_ERROR);
  }
}
