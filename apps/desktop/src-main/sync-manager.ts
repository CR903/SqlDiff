// 配置同步管理器（主进程）：状态 / 加密配置 / 指纹 / GitHub Gist 双向合并 / 日志。
//
// 磁盘文件（均在 userDataDir）：
// - sync-config.secure.json：加密 JSON（secure-store；含 token、gistId、login、autoSync、items、可选 passphrase）；
// - sync-state.json：明文 JSON（deviceId、条目指纹、lastSyncAt/lastError、最近 100 条日志）；
// 日志、状态、错误文本与 IPC 返回值永不含 token / 口令 / 秘密明文；
// 节点秘密只经 Vault 读写，仅当 items.secrets 且有口令时以密文块写入 Gist。

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAccentColor, normalizeThemeMode, type Appearance } from '../src-core/appearance';
import { normalizeNodeGroups } from '../src-core/node-groups';
import { isPreflightHistoryEntry, type PreflightHistoryEntry } from '../src-core/preflight-history';
import { normalizeScenarios, type Scenario } from '../src-core/scenario';
import {
  DEFAULT_SYNC_ITEMS,
  SYNC_COLLECTIONS,
  SYNC_FILE,
  SYNC_SCHEMA,
  SYNC_VERSION,
  countChanges,
  isSyncCollectionEnabled,
  mergeSyncDocuments,
  normalizeSyncItemFlags,
  parseLocalSyncSnapshot,
  parseSyncDocument,
  pruneTombstones,
  serializeSyncDocument,
  stableStringify,
  type LocalSyncSnapshot,
  type SyncCollections,
  type SyncConfigureInput,
  type SyncDocument,
  type SyncEntry,
  type SyncItemFlags,
  type SyncLogEntry,
  type SyncRunInput,
  type SyncRunResult,
  type SyncStatus,
  type SyncTestInput,
  type SyncTestResult,
} from '../src-core/sync';
import type { NodeGroup, NodeMeta, SecretBundle } from '../src-core/types';
import { deleteSecureJson, loadSecureJson, saveSecureJson } from './secure-store';
import { decryptSecrets, encryptSecrets } from './sync-crypto';
import {
  assertGistId,
  createGithubClient,
  type GithubClient,
  type GithubFetchLike,
} from './sync-github';
import {
  isNodeMeta,
  loadNodes,
  loadPreflightHistory,
  saveNodes,
  savePreflightHistory,
} from './store-json';
import type { SafeStorageLike } from './vault';

const CONFIG_NAME = 'sync-config.json'; // secure-store 落盘为 sync-config.secure.json
const STATE_FILE = 'sync-state.json';
const MAX_LOGS = 100;
const MAX_CONTENT_CHARS = 900_000;
const STATE_VERSION = 1;

export interface SyncManagerVaultLike {
  getNodeSecret(nodeId: string): SecretBundle | null;
  saveNodeSecret(nodeId: string, secret: SecretBundle): void;
  deleteNodeSecret(nodeId: string): void;
}

export interface SyncManagerDeps {
  userDataDir: string;
  vault: SyncManagerVaultLike;
  safeStorage?: SafeStorageLike | null;
  fetchFn?: GithubFetchLike;
  clientFactory?: (token: string) => GithubClient;
  now?: () => Date;
  onStatus?: (status: SyncStatus) => void;
}

interface StoredSyncConfig {
  version: 1;
  token: string;
  gistId?: string;
  login?: string;
  autoSync: boolean;
  items: SyncItemFlags;
  passphrase?: string;
  /** 口令被设置/更换后置真：下次同步强制重新加密上传 secrets，成功后清除。 */
  reencryptSecrets?: boolean;
}

interface SyncFingerprint {
  hash: string;
  updatedAt: string;
  deleted?: true;
}

interface StoredSyncState {
  version: 1;
  deviceId: string;
  fingerprints: Record<string, Record<string, SyncFingerprint>>;
  lastSyncAt?: string;
  lastError?: string;
  logs: SyncLogEntry[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function freshState(): StoredSyncState {
  return { version: STATE_VERSION, deviceId: randomUUID(), fingerprints: {}, logs: [] };
}

function isLogEntry(v: unknown): v is SyncLogEntry {
  if (!isRecord(v)) return false;
  if (typeof v.at !== 'string' || typeof v.summary !== 'string') return false;
  const action = v.action;
  if (
    action !== 'connect' &&
    action !== 'disconnect' &&
    action !== 'merge' &&
    action !== 'push' &&
    action !== 'pull' &&
    action !== 'error'
  ) {
    return false;
  }
  if (v.error !== undefined && typeof v.error !== 'string') return false;
  return true;
}

function cloneEntry(entry: SyncEntry): SyncEntry {
  const out: SyncEntry = { updatedAt: entry.updatedAt };
  if (entry.deleted === true) {
    out.deleted = true;
    return out;
  }
  if (entry.value !== undefined) out.value = JSON.parse(JSON.stringify(entry.value)) as unknown;
  return out;
}

function cloneCollection(map: Record<string, SyncEntry>): Record<string, SyncEntry> {
  const out: Record<string, SyncEntry> = {};
  for (const [id, entry] of Object.entries(map)) out[id] = cloneEntry(entry);
  return out;
}

function nonDeletedValues(map: Record<string, SyncEntry> | undefined): unknown[] {
  const values: unknown[] = [];
  if (!map) return values;
  for (const entry of Object.values(map)) {
    if (entry.deleted === true) continue;
    if (entry.value !== undefined) values.push(entry.value);
  }
  return values;
}

/** 根据上一轮指纹为本地值生成条目：指纹变 → updatedAt=now；未变沿用旧时间；消失 → tombstone。 */
function buildEntries(
  values: Record<string, unknown>,
  prev: Record<string, SyncFingerprint>,
  nowIso: string,
): { entries: Record<string, SyncEntry>; fingerprints: Record<string, SyncFingerprint> } {
  const entries: Record<string, SyncEntry> = {};
  const fingerprints: Record<string, SyncFingerprint> = {};
  for (const [id, value] of Object.entries(values)) {
    const hash = sha256Hex(stableStringify(value));
    const prevFp = prev[id];
    const updatedAt = prevFp && !prevFp.deleted && prevFp.hash === hash ? prevFp.updatedAt : nowIso;
    entries[id] = { updatedAt, value };
    fingerprints[id] = { hash, updatedAt };
  }
  for (const [id, prevFp] of Object.entries(prev)) {
    if (id in values) continue;
    if (prevFp.deleted === true) {
      entries[id] = { updatedAt: prevFp.updatedAt, deleted: true };
      fingerprints[id] = { hash: '', updatedAt: prevFp.updatedAt, deleted: true };
    } else {
      entries[id] = { updatedAt: nowIso, deleted: true };
      fingerprints[id] = { hash: '', updatedAt: nowIso, deleted: true };
    }
  }
  return { entries, fingerprints };
}

function fingerprintsFromEntries(entries: Record<string, SyncEntry>): Record<string, SyncFingerprint> {
  const out: Record<string, SyncFingerprint> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.deleted === true) {
      out[id] = { hash: '', updatedAt: entry.updatedAt, deleted: true };
    } else {
      out[id] = { hash: sha256Hex(stableStringify(entry.value)), updatedAt: entry.updatedAt };
    }
  }
  return out;
}

function normalizeStoredConfig(raw: unknown): StoredSyncConfig {
  if (!isRecord(raw) || raw.version !== 1) throw new Error('bad config version');
  if (typeof raw.token !== 'string' || raw.token.trim() === '') throw new Error('bad token');
  const token = raw.token.trim();
  let gistId: string | undefined;
  if (raw.gistId !== undefined) {
    if (typeof raw.gistId !== 'string') throw new Error('bad gistId');
    if (raw.gistId.trim()) gistId = assertGistId(raw.gistId);
  }
  let login: string | undefined;
  if (raw.login !== undefined) {
    if (typeof raw.login !== 'string') throw new Error('bad login');
    if (raw.login.trim()) login = raw.login.trim();
  }
  let autoSync = true;
  if (raw.autoSync !== undefined) {
    if (typeof raw.autoSync !== 'boolean') throw new Error('bad autoSync');
    autoSync = raw.autoSync;
  }
  const items = normalizeSyncItemFlags(raw.items);
  let passphrase: string | undefined;
  if (raw.passphrase !== undefined) {
    if (typeof raw.passphrase !== 'string') throw new Error('bad passphrase');
    if (raw.passphrase.length > 0) passphrase = raw.passphrase;
  }
  return {
    version: 1,
    token,
    ...(gistId ? { gistId } : {}),
    ...(login ? { login } : {}),
    autoSync,
    items,
    ...(passphrase ? { passphrase } : {}),
    ...(raw.reencryptSecrets === true ? { reencryptSecrets: true } : {}),
  };
}

export class SyncManager {
  private readonly deps: SyncManagerDeps;
  private config: StoredSyncConfig | null | undefined = undefined;
  private configLoadError: string | null = null;
  private state: StoredSyncState;
  private syncing = false;
  private runningPromise: Promise<SyncRunResult> | null = null;

  constructor(deps: SyncManagerDeps) {
    if (!deps || typeof deps.userDataDir !== 'string' || deps.userDataDir.length === 0) {
      throw new Error('sync: userDataDir 必填');
    }
    if (!deps.vault) throw new Error('sync: vault 必填');
    this.deps = deps;
    this.state = this.loadState();
  }

  // -- 状态 / 配置 ---------------------------------------------------------

  status(): SyncStatus {
    const config = this.loadConfig();
    const items: SyncItemFlags = config ? { ...config.items } : { ...DEFAULT_SYNC_ITEMS };
    const lastError = this.state.lastError ?? this.configLoadError ?? undefined;
    return {
      configured: Boolean(config?.token),
      hasToken: Boolean(config?.token),
      ...(config?.login ? { login: config.login } : {}),
      ...(config?.gistId ? { gistId: config.gistId } : {}),
      autoSync: config ? config.autoSync : true,
      items,
      hasPassphrase: Boolean(config?.passphrase),
      syncing: this.syncing,
      ...(this.state.lastSyncAt ? { lastSyncAt: this.state.lastSyncAt } : {}),
      ...(lastError ? { lastError } : {}),
    };
  }

  async testConnection(input?: SyncTestInput): Promise<SyncTestResult> {
    const config = this.loadConfig();
    try {
      const token = (input?.token ?? '').trim() || config?.token || '';
      if (!token) return { ok: false, message: '请输入 GitHub Token' };
      const gistRaw =
        input?.gistId !== undefined ? input.gistId.trim() : config?.gistId ?? '';
      let gistId: string | undefined;
      if (gistRaw) gistId = assertGistId(gistRaw);
      const client = this.client(token);
      const user = await client.getUser();
      if (gistId) {
        const res = await client.getGistFile(gistId, SYNC_FILE);
        if (res.exists && typeof res.content === 'string' && res.content.trim() !== '') {
          let parsed: unknown;
          try {
            parsed = JSON.parse(res.content);
          } catch {
            return {
              ok: false,
              login: user.login,
              gistId,
              message: '云端同步文件不是合法 JSON',
            };
          }
          parseSyncDocument(parsed);
        }
      }
      return {
        ok: true,
        login: user.login,
        ...(gistId ? { gistId } : {}),
        message: gistId
          ? `连接成功：${user.login}（Gist ${gistId}）`
          : `连接成功：${user.login}`,
      };
    } catch (err) {
      return { ok: false, message: this.safeMessage(err) };
    }
  }

  async configure(input: SyncConfigureInput): Promise<SyncStatus> {
    const existing = this.loadConfig();
    const inp = input ?? {};
    const token =
      inp.token === undefined ? existing?.token ?? '' : inp.token === '' ? '' : inp.token.trim();
    if (!token) {
      if (inp.token === '' && existing?.token) {
        // 显式清除 Token：等同断开连接（保留远端 Gist 与本地数据）。
        await this.disconnect();
        return this.status();
      }
      throw new Error('请先输入 GitHub Token');
    }
    const autoSync = inp.autoSync === undefined ? existing?.autoSync ?? true : Boolean(inp.autoSync);
    const items = normalizeSyncItemFlags(inp.items ?? {}, existing?.items ?? DEFAULT_SYNC_ITEMS);

    let passphrase = existing?.passphrase;
    let passphraseChanged = false;
    let passphraseCleared = false;
    if (inp.passphrase === null) {
      if (passphrase) {
        passphrase = undefined;
        passphraseChanged = true;
        passphraseCleared = true;
      }
    } else if (typeof inp.passphrase === 'string' && inp.passphrase.trim() !== '') {
      if (inp.passphrase.length < 8) throw new Error('同步口令至少 8 位');
      if (inp.passphrase !== existing?.passphrase) {
        passphrase = inp.passphrase;
        passphraseChanged = true;
      }
    }
    if (items.secrets && !passphrase) {
      throw new Error('启用节点秘密同步需要设置同步口令（至少 8 位）');
    }

    const gistRaw = inp.gistId === undefined ? existing?.gistId ?? '' : inp.gistId.trim();
    let gistId: string | undefined;
    if (gistRaw) gistId = assertGistId(gistRaw);

    const client = this.client(token);
    const user = await client.getUser();
    if (gistId) await client.getGistFile(gistId, SYNC_FILE);

    const reencryptSecrets = passphraseChanged
      ? Boolean(existing?.passphrase) && Boolean(passphrase) && !passphraseCleared
      : Boolean(existing?.reencryptSecrets);
    const next: StoredSyncConfig = {
      version: 1,
      token,
      ...(gistId ? { gistId } : {}),
      login: user.login,
      autoSync,
      items,
      ...(passphrase ? { passphrase } : {}),
      ...(reencryptSecrets ? { reencryptSecrets: true } : {}),
    };
    this.saveConfig(next);

    const nextState: StoredSyncState = { ...this.state };
    delete nextState.lastError;
    this.state = nextState;
    this.configLoadError = null;
    this.addLogs([
      {
        at: this.nowDate().toISOString(),
        action: 'connect',
        summary: `已连接 GitHub（${user.login}）${
          gistId ? `，绑定 Gist ${gistId}` : '，首次同步时自动创建私有 Gist'
        }`,
      },
    ]);
    this.emitStatus();
    return this.status();
  }

  async disconnect(): Promise<void> {
    deleteSecureJson(this.deps.userDataDir, CONFIG_NAME);
    this.config = null;
    this.configLoadError = null;
    const next: StoredSyncState = { ...this.state };
    delete next.lastSyncAt;
    delete next.lastError;
    this.state = next;
    this.addLogs([
      {
        at: this.nowDate().toISOString(),
        action: 'disconnect',
        summary: '已断开连接并清除本地同步配置（远端 Gist 与本地数据保留）',
      },
    ]);
    this.emitStatus();
  }

  logs(): SyncLogEntry[] {
    return this.state.logs.map((l) => ({ ...l }));
  }

  clearLogs(): void {
    this.saveState({ ...this.state, logs: [] });
  }

  // -- 同步执行 ------------------------------------------------------------

  run(input: SyncRunInput): Promise<SyncRunResult> {
    if (this.runningPromise) return this.runningPromise;
    this.syncing = true;
    this.emitStatus();
    const promise = this.executeRun(input)
      .then((result) => {
        this.syncing = false;
        const status = this.status();
        this.emitStatus();
        return { ...result, status };
      })
      .catch((err: unknown) => {
        const msg = this.safeMessage(err);
        this.recordFailure(msg);
        this.syncing = false;
        this.emitStatus();
        throw new Error(msg);
      })
      .finally(() => {
        this.syncing = false;
        this.runningPromise = null;
      });
    this.runningPromise = promise;
    return promise;
  }

  private async executeRun(input: SyncRunInput): Promise<SyncRunResult> {
    const config = this.loadConfig();
    if (!config || !config.token) {
      throw new Error('尚未配置同步：请先在设置中填写 GitHub Token 并保存');
    }
    const mode = input?.mode;
    if (mode !== 'bidirectional' && mode !== 'push' && mode !== 'pull') {
      throw new Error('同步模式非法');
    }
    const rawLocal = (input as { local?: unknown } | null)?.local;
    if (!isRecord(rawLocal)) throw new Error('同步输入非法：缺少 local 快照');
    const pfProvided = Array.isArray(rawLocal.preflightHistory);
    const snapshot = parseLocalSyncSnapshot(rawLocal);
    const now = this.nowDate();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const flags = config.items;
    const prevFps = this.state.fingerprints;
    const client = this.client(config.token);
    const nodes = loadNodes(this.deps.userDataDir);
    const preflightList = pfProvided
      ? snapshot.preflightHistory
      : loadPreflightHistory(this.deps.userDataDir);

    // 1) 远端读取（404/损坏直接报错，不写本地）
    let remoteDoc: SyncDocument | null = null;
    if (config.gistId) {
      const res = await client.getGistFile(config.gistId, SYNC_FILE);
      if (res.exists && typeof res.content === 'string' && res.content.trim() !== '') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(res.content);
        } catch {
          throw new Error('云端同步文件不是合法 JSON');
        }
        remoteDoc = parseSyncDocument(parsed);
      }
    } else if (mode === 'pull') {
      throw new Error('尚未绑定 Gist，无法从云端下载');
    }
    if (mode === 'pull' && !remoteDoc) {
      throw new Error('云端同步文件不存在，无法下载');
    }
    const remoteBase: SyncDocument = remoteDoc ?? {
      schema: SYNC_SCHEMA,
      version: SYNC_VERSION,
      deviceId: '',
      generatedAt: '',
      collections: {},
    };

    // 2) 构建本地文档
    const localCollections: SyncCollections = {};
    if (flags.nodes) {
      const map: Record<string, unknown> = {};
      for (const n of nodes) map[n.id] = n;
      localCollections.nodes = buildEntries(map, prevFps.nodes ?? {}, nowIso).entries;
    }
    if (flags.nodeGroups) {
      const map: Record<string, unknown> = {};
      for (const g of snapshot.nodeGroups) map[g.id] = g;
      localCollections.nodeGroups = buildEntries(map, prevFps.nodeGroups ?? {}, nowIso).entries;
    }
    if (flags.scenarios) {
      const map: Record<string, unknown> = {};
      for (const s of snapshot.scenarios) map[s.id] = s;
      localCollections.scenarios = buildEntries(map, prevFps.scenarios ?? {}, nowIso).entries;
      localCollections.selectedScenarios = buildEntries(
        { current: snapshot.selectedScenarioIds },
        prevFps.selectedScenarios ?? {},
        nowIso,
      ).entries;
    }
    if (flags.appearance) {
      localCollections.appearance = buildEntries(
        { current: snapshot.appearance },
        prevFps.appearance ?? {},
        nowIso,
      ).entries;
    }
    if (flags.preflightHistory) {
      const map: Record<string, unknown> = {};
      for (const e of preflightList) map[e.id] = e;
      localCollections.preflightHistory = buildEntries(
        map,
        prevFps.preflightHistory ?? {},
        nowIso,
      ).entries;
    }

    // secrets：单条目集合 current（主进程直接经 Vault 读写，仅密文块上云）
    let skipSecrets = false;
    let secretsWarning: string | null = null;
    const passphrase = config.passphrase;
    if (flags.secrets) {
      if (!passphrase) throw new Error('启用节点秘密同步需要设置同步口令');
      const localSecrets: Record<string, SecretBundle> = {};
      for (const node of nodes) {
        try {
          const sec = this.deps.vault.getNodeSecret(node.id);
          if (sec && Object.keys(sec).length > 0) localSecrets[node.id] = sec;
        } catch {
          // 无法读取的本地秘密跳过，不阻塞其他同步项。
        }
      }
      const remoteEntry = remoteDoc?.collections.secrets?.current;
      let remoteSecrets: Record<string, SecretBundle> | null = null;
      let remoteDecryptOk = false;
      if (remoteEntry && remoteEntry.deleted !== true && remoteEntry.value !== undefined) {
        try {
          remoteSecrets = decryptSecrets(remoteEntry.value, passphrase);
          remoteDecryptOk = true;
        } catch {
          remoteDecryptOk = false;
        }
      }
      const hasLocalSecrets = Object.keys(localSecrets).length > 0;
      const hadTrackedSecrets = Boolean(prevFps.secrets?.current);
      if (hasLocalSecrets) {
        if (remoteEntry && remoteEntry.deleted === true && !config.reencryptSecrets) {
          // 远端 tombstone 覆盖本地秘密：不生成新条目，交给合并/应用删除本地秘密。
        } else if (
          remoteEntry &&
          remoteEntry.deleted !== true &&
          remoteDecryptOk &&
          remoteSecrets &&
          !config.reencryptSecrets &&
          stableStringify(remoteSecrets) === stableStringify(localSecrets)
        ) {
          localCollections.secrets = { current: cloneEntry(remoteEntry) };
        } else if (
          remoteEntry &&
          remoteEntry.deleted !== true &&
          !remoteDecryptOk &&
          !config.reencryptSecrets
        ) {
          skipSecrets = true;
          secretsWarning = '同步口令错误或加密数据损坏：已跳过节点秘密同步（本地与远端秘密均未改动）';
        } else {
          const block = encryptSecrets(localSecrets, passphrase);
          localCollections.secrets = { current: { updatedAt: nowIso, value: block } };
        }
      } else if (hadTrackedSecrets) {
        // 本机曾经同步过秘密且现在全部删除 → tombstone。
        localCollections.secrets = { current: { updatedAt: nowIso, deleted: true } };
      } else if (remoteEntry && remoteEntry.deleted !== true && remoteDecryptOk) {
        // 本地无秘密、远端有：不创建本地条目，让远端胜出并在应用阶段拉取到 Vault。
      } else if (remoteEntry && remoteEntry.deleted !== true && !remoteDecryptOk) {
        skipSecrets = true;
        secretsWarning = '同步口令错误或加密数据损坏：已跳过节点秘密同步（本地秘密未改动）';
      }
    }

    const localDoc: SyncDocument = {
      schema: SYNC_SCHEMA,
      version: SYNC_VERSION,
      deviceId: this.state.deviceId,
      generatedAt: nowIso,
      collections: localCollections,
    };

    // 3) 合并 / 覆盖
    let merged: SyncDocument;
    if (mode === 'bidirectional') {
      merged = mergeSyncDocuments(localDoc, remoteBase, flags, nowIso);
    } else {
      const collections: SyncCollections = {};
      for (const collection of SYNC_COLLECTIONS) {
        if (!isSyncCollectionEnabled(collection, flags)) {
          const remoteMap = remoteBase.collections[collection];
          if (remoteMap) collections[collection] = cloneCollection(remoteMap);
          continue;
        }
        if (mode === 'push') {
          const localMap =
            localDoc.collections[collection] ?? remoteBase.collections[collection] ?? {};
          collections[collection] = cloneCollection(localMap);
        } else {
          // pull
          if (!remoteDoc) throw new Error('云端同步文件不存在，无法下载');
          if (collection === 'secrets' && skipSecrets) {
            const remoteMap = remoteBase.collections.secrets;
            if (remoteMap) collections.secrets = cloneCollection(remoteMap);
            continue;
          }
          const source =
            remoteDoc.collections[collection] ?? localDoc.collections[collection] ?? {};
          collections[collection] = cloneCollection(source);
        }
      }
      merged = {
        schema: SYNC_SCHEMA,
        version: SYNC_VERSION,
        deviceId: this.state.deviceId,
        generatedAt: nowIso,
        collections,
      };
    }
    // 仅清理已启用集合的过期 tombstone；未启用集合保留远端原样（不删除远端内容）。
    merged = pruneTombstones(merged, nowMs, 30, flags);

    // 4) 写远端（仅差异 / 覆盖 / 首次创建）
    const mergedContent = serializeSyncDocument(merged);
    if (mergedContent.length > MAX_CONTENT_CHARS) {
      throw new Error('同步数据过大（超过 900KB），请在同步项中关闭「Preflight 历史」后重试');
    }
    let activeConfig: StoredSyncConfig = config;
    let gistId = config.gistId;
    if (!gistId) {
      const created = await client.createGist(merged, SYNC_FILE);
      gistId = created.gistId;
      activeConfig = { ...activeConfig, gistId };
      this.saveConfig(activeConfig);
      this.addLogs([
        { at: nowIso, action: 'connect', summary: `已创建私有 Gist：${gistId}` },
      ]);
    } else {
      const needsUpdate =
        mode === 'push' ||
        !remoteDoc ||
        stableStringify(merged.collections) !== stableStringify(remoteDoc.collections);
      if (needsUpdate) await client.updateGist(gistId, merged, SYNC_FILE);
    }

    // 5) 应用合并结果到本地
    let nodesChanged = false;
    let currentNodes: NodeMeta[] = nodes;
    if (flags.nodes) {
      const nextNodes: NodeMeta[] = [];
      for (const entry of Object.values(merged.collections.nodes ?? {})) {
        if (entry.deleted === true) continue;
        if (isNodeMeta(entry.value)) nextNodes.push(entry.value);
      }
      if (stableStringify(nodes) !== stableStringify(nextNodes)) {
        saveNodes(this.deps.userDataDir, nextNodes);
        nodesChanged = true;
      }
      currentNodes = nextNodes;
    }

    let nextGroups: NodeGroup[] = snapshot.nodeGroups;
    if (flags.nodeGroups) {
      nextGroups = normalizeNodeGroups(nonDeletedValues(merged.collections.nodeGroups));
    }

    let nextScenarios: Scenario[] = snapshot.scenarios;
    let nextSelected: string[] = snapshot.selectedScenarioIds;
    if (flags.scenarios) {
      const normalized = normalizeScenarios(nonDeletedValues(merged.collections.scenarios));
      if (normalized) nextScenarios = normalized;
      const selectedEntry = merged.collections.selectedScenarios?.current;
      if (selectedEntry && selectedEntry.deleted === true) {
        nextSelected = [];
      } else if (selectedEntry && Array.isArray(selectedEntry.value)) {
        nextSelected = [
          ...new Set(selectedEntry.value.filter((x): x is string => typeof x === 'string')),
        ];
      }
    }

    let nextAppearance: Appearance = snapshot.appearance;
    if (flags.appearance) {
      const entry = merged.collections.appearance?.current;
      if (entry && entry.deleted !== true && isRecord(entry.value)) {
        nextAppearance = {
          themeMode: normalizeThemeMode(entry.value.themeMode),
          accent: normalizeAccentColor(entry.value.accent),
        };
      }
    }

    let nextPreflight: PreflightHistoryEntry[] = preflightList;
    if (flags.preflightHistory) {
      nextPreflight = nonDeletedValues(merged.collections.preflightHistory).filter(
        isPreflightHistoryEntry,
      );
      const disk = loadPreflightHistory(this.deps.userDataDir);
      if (stableStringify(disk) !== stableStringify(nextPreflight)) {
        savePreflightHistory(this.deps.userDataDir, nextPreflight);
      }
    }

    if (flags.secrets && !skipSecrets && passphrase) {
      const entry = merged.collections.secrets?.current;
      let applyWarning: string | null = null;
      if (entry && entry.deleted === true) {
        for (const node of currentNodes) {
          try {
            if (this.deps.vault.getNodeSecret(node.id)) this.deps.vault.deleteNodeSecret(node.id);
          } catch {
            // 单个节点清理失败不阻塞。
          }
        }
      } else if (entry && entry.value !== undefined) {
        let remoteSecrets: Record<string, SecretBundle> | null = null;
        try {
          remoteSecrets = decryptSecrets(entry.value, passphrase);
        } catch {
          applyWarning = '节点秘密同步失败：同步口令错误或加密数据损坏（本地秘密未改动）';
        }
        if (remoteSecrets) {
          for (const node of currentNodes) {
            const sec = remoteSecrets[node.id];
            try {
              if (sec && Object.keys(sec).length > 0) {
                this.deps.vault.saveNodeSecret(node.id, sec);
              } else if (this.deps.vault.getNodeSecret(node.id)) {
                this.deps.vault.deleteNodeSecret(node.id);
              }
            } catch {
              // 单个节点写入失败不阻塞其他节点与同步项。
            }
          }
        }
      }
      if (applyWarning) secretsWarning = secretsWarning ?? applyWarning;
      if (!secretsWarning && activeConfig.reencryptSecrets) {
        const cleared: StoredSyncConfig = { ...activeConfig };
        delete cleared.reencryptSecrets;
        activeConfig = cleared;
        this.saveConfig(activeConfig);
      }
    }

    // 6) 更新指纹 + 日志 + 状态
    const nextFingerprints: Record<string, Record<string, SyncFingerprint>> = {
      ...this.state.fingerprints,
    };
    for (const collection of SYNC_COLLECTIONS) {
      if (!isSyncCollectionEnabled(collection, flags)) continue;
      if (collection === 'secrets' && skipSecrets) continue;
      nextFingerprints[collection] = fingerprintsFromEntries(
        merged.collections[collection] ?? {},
      );
    }

    let countMerged: SyncDocument = merged;
    if (skipSecrets) {
      const collections: SyncCollections = { ...merged.collections };
      delete collections.secrets;
      countMerged = { ...merged, collections };
    }
    const counts = countChanges(localDoc, countMerged, remoteDoc);
    const action: SyncLogEntry['action'] =
      mode === 'push' ? 'push' : mode === 'pull' ? 'pull' : 'merge';
    const baseMessage =
      mode === 'push' ? '已上传到云端' : mode === 'pull' ? '已从云端下载' : '同步完成';
    const countsText = `上传 ${counts.pushed} 项，拉取 ${counts.pulled} 项，冲突 ${counts.conflicts} 项`;
    const message = secretsWarning
      ? `${baseMessage}：${countsText}（${secretsWarning}）`
      : `${baseMessage}：${countsText}`;
    const successLog: SyncLogEntry = { at: nowIso, action, summary: message };
    const addedLogs: SyncLogEntry[] = secretsWarning
      ? [{ at: nowIso, action: 'error', summary: '部分同步项失败', error: secretsWarning }, successLog]
      : [successLog];
    const nextState: StoredSyncState = {
      ...this.state,
      fingerprints: nextFingerprints,
      lastSyncAt: nowIso,
      logs: [...addedLogs, ...this.state.logs].slice(0, MAX_LOGS),
    };
    if (secretsWarning) nextState.lastError = secretsWarning;
    else delete nextState.lastError;
    this.saveState(nextState);

    const nextSnapshot: LocalSyncSnapshot = {
      nodeGroups: nextGroups,
      scenarios: nextScenarios,
      selectedScenarioIds: nextSelected,
      appearance: nextAppearance,
      preflightHistory: nextPreflight,
    };
    return {
      status: this.status(),
      snapshot: nextSnapshot,
      nodesChanged,
      summary: counts,
      message,
    };
  }

  // -- 内部工具 ------------------------------------------------------------

  private client(token: string): GithubClient {
    if (this.deps.clientFactory) return this.deps.clientFactory(token);
    return createGithubClient(token, this.deps.fetchFn);
  }

  private nowDate(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private emitStatus(): void {
    try {
      this.deps.onStatus?.(this.status());
    } catch {
      // 推送失败不影响主流程。
    }
  }

  private loadConfig(): StoredSyncConfig | null {
    if (this.config !== undefined) return this.config;
    try {
      const raw = loadSecureJson<unknown>(
        this.deps.userDataDir,
        CONFIG_NAME,
        this.deps.safeStorage ?? null,
      );
      if (raw === null) {
        this.config = null;
        return null;
      }
      this.config = normalizeStoredConfig(raw);
      return this.config;
    } catch {
      this.config = null;
      this.configLoadError = '同步配置已损坏，请重新配置同步';
      const at = this.nowDate().toISOString();
      const errorLog: SyncLogEntry = {
        at,
        action: 'error',
        summary: this.configLoadError,
      };
      this.state = {
        ...this.state,
        lastError: this.configLoadError,
        logs: [errorLog, ...this.state.logs].slice(0, MAX_LOGS),
      };
      this.saveState(this.state);
      return null;
    }
  }

  private saveConfig(config: StoredSyncConfig): void {
    saveSecureJson(this.deps.userDataDir, CONFIG_NAME, config, this.deps.safeStorage ?? null);
    this.config = config;
    this.configLoadError = null;
  }

  private stateFilePath(): string {
    return path.join(this.deps.userDataDir, STATE_FILE);
  }

  private loadState(): StoredSyncState {
    try {
      const file = this.stateFilePath();
      if (!fs.existsSync(file)) return freshState();
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (
        !isRecord(raw) ||
        raw.version !== STATE_VERSION ||
        typeof raw.deviceId !== 'string' ||
        raw.deviceId.length === 0
      ) {
        return freshState();
      }
      const fingerprints: Record<string, Record<string, SyncFingerprint>> = {};
      if (isRecord(raw.fingerprints)) {
        for (const [collection, mapRaw] of Object.entries(raw.fingerprints)) {
          if (!isRecord(mapRaw)) continue;
          const map: Record<string, SyncFingerprint> = {};
          for (const [id, fpRaw] of Object.entries(mapRaw)) {
            if (!isRecord(fpRaw)) continue;
            if (typeof fpRaw.hash !== 'string' || typeof fpRaw.updatedAt !== 'string') continue;
            map[id] = {
              hash: fpRaw.hash,
              updatedAt: fpRaw.updatedAt,
              ...(fpRaw.deleted === true ? { deleted: true } : {}),
            };
          }
          fingerprints[collection] = map;
        }
      }
      const logs = Array.isArray(raw.logs) ? raw.logs.filter(isLogEntry).slice(0, MAX_LOGS) : [];
      const state: StoredSyncState = {
        version: STATE_VERSION,
        deviceId: raw.deviceId,
        fingerprints,
        logs,
      };
      if (typeof raw.lastSyncAt === 'string' && raw.lastSyncAt) state.lastSyncAt = raw.lastSyncAt;
      if (typeof raw.lastError === 'string' && raw.lastError) state.lastError = raw.lastError;
      return state;
    } catch {
      return freshState();
    }
  }

  private saveState(state: StoredSyncState): void {
    this.state = state;
    try {
      fs.mkdirSync(this.deps.userDataDir, { recursive: true });
      const file = this.stateFilePath();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // 状态落盘失败不阻塞本次同步结果（内存状态仍有效）。
    }
  }

  private addLogs(entries: SyncLogEntry[]): void {
    const logs = [...entries, ...this.state.logs].slice(0, MAX_LOGS);
    this.saveState({ ...this.state, logs });
  }

  private recordFailure(message: string): void {
    const at = this.nowDate().toISOString();
    const entry: SyncLogEntry = {
      at,
      action: 'error',
      summary: `同步失败：${message}`,
      error: message,
    };
    this.saveState({
      ...this.state,
      lastError: message,
      logs: [entry, ...this.state.logs].slice(0, MAX_LOGS),
    });
  }

  /** 错误消息脱敏：去除已保存的 token / 口令，压缩空白；永不包含秘密。 */
  private safeMessage(err: unknown): string {
    let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    if (!msg.trim()) msg = '同步失败';
    const cfg = this.config ?? null;
    const sensitive = [cfg?.token, cfg?.passphrase].filter(
      (s): s is string => typeof s === 'string' && s.length > 0,
    );
    for (const s of sensitive) msg = msg.split(s).join('***');
    return msg.replace(/\s+/g, ' ').trim();
  }
}

export { SYNC_FILE, SYNC_SCHEMA, SYNC_VERSION };
