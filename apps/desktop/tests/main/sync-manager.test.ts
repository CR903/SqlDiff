// sync-manager 主进程编排单测（临时目录 + 假 GitHub 客户端 + 假 Vault + 可控时钟）。
// 覆盖：配置/测试连接/首次建 Gist/绑定/双向合并/冲突时间/push/pull 覆盖/禁用集合保留/
// tombstone/秘密端到端加密与错口令/口令更换重加密/断开/日志上限/单飞/错误脱敏/大 payload。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PreflightHistoryEntry } from '../../src-core/preflight-history';
import {
  SYNC_FILE,
  SYNC_SCHEMA,
  parseSyncDocument,
  serializeSyncDocument,
  type LocalSyncSnapshot,
  type SyncDocument,
  type SyncStatus,
} from '../../src-core/sync';
import type { NodeGroup, NodeMeta, SecretBundle } from '../../src-core/types';
import { secureFilePath } from '../../src-main/secure-store';
import { decryptSecrets } from '../../src-main/sync-crypto';
import type { GithubClient, GithubGistFileResult } from '../../src-main/sync-github';
import { SyncManager, type SyncManagerVaultLike } from '../../src-main/sync-manager';
import {
  loadNodes,
  loadPreflightHistory,
  saveNodes,
  savePreflightHistory,
} from '../../src-main/store-json';

const TMP_DIRS: string[] = [];
const TOKEN = 'fake-ghp-token-manager';
const PASSPHRASE = 'fake-sync-passphrase-123';

function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqldiff-sync-mgr-'));
  TMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  while (TMP_DIRS.length > 0) {
    fs.rmSync(TMP_DIRS.pop() as string, { recursive: true, force: true });
  }
});

function node(id: string, alias = id, extra: Partial<NodeMeta> = {}): NodeMeta {
  return {
    id,
    alias,
    host: '127.0.0.1',
    port: 3306,
    user: 'u',
    database: 'db',
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const DEFAULT_GROUP: NodeGroup = { id: 'default', name: '默认分组', color: '#64748b' };
const PROD_GROUP: NodeGroup = { id: 'g-prod', name: '生产', color: '#ef4444' };

function localSnapshot(over: Partial<LocalSyncSnapshot> = {}): LocalSyncSnapshot {
  return {
    nodeGroups: [DEFAULT_GROUP, PROD_GROUP],
    scenarios: [
      {
        id: 's1',
        name: '场景一',
        enabled: true,
        rules: [{ id: 'r1', object: 'table', action: 'modify' }],
      },
    ],
    selectedScenarioIds: ['s1'],
    appearance: { themeMode: 'dark', accent: '#3b82f6' },
    preflightHistory: [],
    ...over,
  };
}

function emptySnapshot(over: Partial<LocalSyncSnapshot> = {}): LocalSyncSnapshot {
  return {
    nodeGroups: [DEFAULT_GROUP],
    scenarios: [],
    selectedScenarioIds: [],
    appearance: { themeMode: 'system', accent: '#3b82f6' },
    preflightHistory: [],
    ...over,
  };
}

function makeDoc(collections: SyncDocument['collections'], deviceId = 'dev-remote'): SyncDocument {
  return {
    schema: SYNC_SCHEMA,
    version: 1,
    deviceId,
    generatedAt: '2026-12-31T09:00:00.000Z',
    collections,
  };
}

function makePreflightEntry(id: string): PreflightHistoryEntry {
  return {
    id,
    at: '2026-12-31T09:00:00.000Z',
    bId: 'n1',
    bAlias: 'node-1',
    database: 'db',
    schemaVersion: 2,
    appVersion: '0.1.1',
    report: {
      issues: [],
      inferences: [],
      unknowns: [],
      verdict: { level: 'pass', blocking: 0, warnings: 0, unknowns: 0 },
    },
  } as unknown as PreflightHistoryEntry;
}

class FakeVault implements SyncManagerVaultLike {
  secrets = new Map<string, SecretBundle>();
  getNodeSecret(id: string): SecretBundle | null {
    return this.secrets.get(id) ?? null;
  }
  saveNodeSecret(id: string, secret: SecretBundle): void {
    this.secrets.set(id, { ...secret });
  }
  deleteNodeSecret(id: string): void {
    this.secrets.delete(id);
  }
}

class FakeGithub implements GithubClient {
  login = 'octocat';
  gistId = 'gist-created-1';
  files = new Map<string, string>();
  calls: Array<{ fn: string; gistId?: string }> = [];
  getUserError: string | null = null;
  getGistFileError: string | null = null;
  createGistError: string | null = null;
  updateGistError: string | null = null;
  delayMs = 0;
  private seq = 0;

  private wait(): Promise<void> {
    if (this.delayMs <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }

  private content(doc: SyncDocument | string): string {
    return typeof doc === 'string' ? doc : serializeSyncDocument(doc);
  }

  async getUser(): Promise<{ login: string }> {
    await this.wait();
    this.calls.push({ fn: 'getUser' });
    if (this.getUserError) throw new Error(this.getUserError);
    return { login: this.login };
  }

  async getGistFile(gistId: string, filename = SYNC_FILE): Promise<GithubGistFileResult> {
    await this.wait();
    this.calls.push({ fn: 'getGistFile', gistId });
    if (this.getGistFileError) throw new Error(this.getGistFileError);
    return {
      gistId,
      exists: this.files.has(filename),
      content: this.files.get(filename) ?? null,
    };
  }

  async createGist(doc: SyncDocument | string, filename = SYNC_FILE): Promise<{ gistId: string }> {
    await this.wait();
    this.calls.push({ fn: 'createGist' });
    if (this.createGistError) throw new Error(this.createGistError);
    this.seq += 1;
    this.gistId = `gist-created-${this.seq}`;
    this.files.set(filename, this.content(doc));
    return { gistId: this.gistId };
  }

  async updateGist(
    gistId: string,
    doc: SyncDocument | string,
    filename = SYNC_FILE,
  ): Promise<void> {
    await this.wait();
    this.calls.push({ fn: 'updateGist', gistId });
    if (this.updateGistError) throw new Error(this.updateGistError);
    this.files.set(filename, this.content(doc));
  }

  setRemoteDoc(doc: SyncDocument): void {
    this.files.set(SYNC_FILE, serializeSyncDocument(doc));
  }

  remoteDoc(): SyncDocument | null {
    const raw = this.files.get(SYNC_FILE);
    if (!raw) return null;
    return parseSyncDocument(JSON.parse(raw));
  }

  countCalls(fn: string): number {
    return this.calls.filter((c) => c.fn === fn).length;
  }
}

interface Setup {
  dir: string;
  vault: FakeVault;
  fake: FakeGithub;
  manager: SyncManager;
  events: SyncStatus[];
  clock: { ms: number; advance(delta: number): void };
}

function setup(
  opts: { dir?: string; fake?: FakeGithub; vault?: FakeVault; nowMs?: number } = {},
): Setup {
  const dir = opts.dir ?? makeTmp();
  const vault = opts.vault ?? new FakeVault();
  const fake = opts.fake ?? new FakeGithub();
  const clock = {
    ms: opts.nowMs ?? Date.parse('2026-12-31T10:00:00.000Z'),
    advance(delta: number) {
      this.ms += delta;
    },
  };
  const events: SyncStatus[] = [];
  const manager = new SyncManager({
    userDataDir: dir,
    vault,
    safeStorage: null,
    clientFactory: () => fake,
    now: () => new Date(clock.ms),
    onStatus: (s) => events.push(s),
  });
  return { dir, vault, fake, manager, events, clock };
}

describe('SyncManager 配置与连接', () => {
  it('未配置状态与默认同步项；testConnection 无 token 返回可读错误', async () => {
    const { manager, fake } = setup();
    const st = manager.status();
    expect(st.configured).toBe(false);
    expect(st.hasToken).toBe(false);
    expect(st.autoSync).toBe(true);
    expect(st.items).toEqual({
      nodes: true,
      nodeGroups: true,
      scenarios: true,
      appearance: true,
      preflightHistory: false,
      secrets: false,
    });
    expect(st.hasPassphrase).toBe(false);
    expect(manager.logs()).toEqual([]);
    const res = await manager.testConnection();
    expect(res.ok).toBe(false);
    expect(res.message).toContain('请输入 GitHub Token');
    expect(fake.calls).toHaveLength(0);
  });

  it('configure 校验：无 token / 口令过短 / 启用秘密无口令 / 非法 Gist ID 均拒绝', async () => {
    const { manager, fake, dir } = setup();
    await expect(manager.configure({})).rejects.toThrow('请先输入 GitHub Token');
    await expect(
      manager.configure({ token: TOKEN, passphrase: 'short', items: { secrets: true } }),
    ).rejects.toThrow('同步口令至少 8 位');
    await expect(
      manager.configure({ token: TOKEN, items: { secrets: true } }),
    ).rejects.toThrow('需要设置同步口令');
    await expect(
      manager.configure({ token: TOKEN, gistId: 'bad/id' }),
    ).rejects.toThrow('Gist ID 格式非法');
    expect(fake.calls).toHaveLength(0);
    expect(fs.existsSync(secureFilePath(dir, 'sync-config.json'))).toBe(false);
  });

  it('configure 成功：加密落盘（无明文 token/口令/login）、返回状态、保存登录名与口令标记', async () => {
    const { manager, fake, dir } = setup();
    const st = await manager.configure({
      token: `  ${TOKEN}  `,
      passphrase: PASSPHRASE,
      autoSync: false,
      items: { secrets: true, preflightHistory: true },
    });
    expect(st.configured).toBe(true);
    expect(st.hasToken).toBe(true);
    expect(st.login).toBe('octocat');
    expect(st.autoSync).toBe(false);
    expect(st.hasPassphrase).toBe(true);
    expect(st.items.secrets).toBe(true);
    expect(st.items.preflightHistory).toBe(true);
    expect(fake.countCalls('getUser')).toBe(1);

    const configPath = secureFilePath(dir, 'sync-config.json');
    expect(configPath.endsWith('sync-config.secure.json')).toBe(true);
    const raw = fs.readFileSync(configPath, 'utf8');
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain(PASSPHRASE);
    expect(raw).not.toContain('octocat');
    expect(raw).not.toContain('sync-config');

    expect(manager.logs()[0].action).toBe('connect');
    expect(JSON.stringify(manager.logs())).not.toContain(TOKEN);
    expect(JSON.stringify(manager.logs())).not.toContain(PASSPHRASE);
  });

  it('configure 绑定已有 Gist：校验 getGistFile；GitHub 失败时不保存配置', async () => {
    const { manager, fake } = setup();
    fake.files.set(SYNC_FILE, serializeSyncDocument(makeDoc({})));
    const st = await manager.configure({ token: TOKEN, gistId: ' gist-existing ' });
    expect(st.gistId).toBe('gist-existing');
    expect(fake.countCalls('getGistFile')).toBe(1);
    expect(fake.calls.find((c) => c.fn === 'getGistFile')?.gistId).toBe('gist-existing');

    const other = setup({ fake });
    fake.getUserError = 'GitHub Token 无效或已过期';
    await expect(other.manager.configure({ token: TOKEN })).rejects.toThrow('Token 无效或已过期');
    expect(fs.existsSync(secureFilePath(other.dir, 'sync-config.json'))).toBe(false);
    expect(other.manager.status().configured).toBe(false);
    fake.getUserError = null;
  });

  it('configure({ token: "" }) 显式清除 Token：等同断开（保留本地数据与远端）', async () => {
    const { manager, fake, dir, vault } = setup();
    await manager.configure({ token: TOKEN, passphrase: PASSPHRASE, items: { secrets: true } });
    saveNodes(dir, [node('n1')]);
    vault.secrets.set('n1', { password: 'p' });
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const callsBefore = fake.calls.length;
    const st = await manager.configure({ token: '' });
    expect(st.configured).toBe(false);
    expect(st.hasToken).toBe(false);
    expect(fs.existsSync(secureFilePath(dir, 'sync-config.json'))).toBe(false);
    expect(fake.calls.length).toBe(callsBefore);
    expect(manager.logs()[0].action).toBe('disconnect');
    expect(loadNodes(dir)).toHaveLength(1);
    expect(vault.secrets.has('n1')).toBe(true);
  });

  it('testConnection：校验 token 与已有 Gist、覆盖 token、404 错误可读', async () => {
    const { manager, fake } = setup();
    await manager.configure({ token: TOKEN, gistId: 'gist-existing' });
    fake.files.set(SYNC_FILE, serializeSyncDocument(makeDoc({})));

    let res = await manager.testConnection();
    expect(res.ok).toBe(true);
    expect(res.login).toBe('octocat');
    expect(res.gistId).toBe('gist-existing');

    res = await manager.testConnection({ token: 'other-token', gistId: '' });
    expect(res.ok).toBe(true);
    expect(res.gistId).toBeUndefined();
    expect(fake.countCalls('getUser')).toBe(3);

    fake.getGistFileError = 'Gist 不存在或无权访问';
    res = await manager.testConnection();
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Gist 不存在或无权访问');

    fake.getGistFileError = null;
    res = await manager.testConnection({ gistId: 'bad/id' });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Gist ID 格式非法');
  });

  it('同步配置文件损坏：status configured=false + 可读错误日志，重新 configure 可覆盖恢复', async () => {
    const { manager, fake, dir } = setup();
    const cfgPath = secureFilePath(dir, 'sync-config.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cfgPath, '{broken');
    const st = manager.status();
    expect(st.configured).toBe(false);
    expect(st.lastError).toContain('同步配置已损坏');
    expect(manager.logs()[0].action).toBe('error');

    const recovered = await manager.configure({ token: TOKEN });
    expect(recovered.configured).toBe(true);
    expect(recovered.hasToken).toBe(true);
    expect(recovered.lastError).toBeUndefined();
    expect(fake.countCalls('getUser')).toBe(1);
  });
});

describe('SyncManager 首次同步与双向合并', () => {
  it('首次同步：创建私有 Gist、保存 gistId、上传启用集合、无秘密项、二次同步不重复更新', async () => {
    const { manager, fake, dir, events } = setup();
    saveNodes(dir, [node('n1', '生产库')]);
    await manager.configure({ token: TOKEN });

    const snap = localSnapshot();
    const res = await manager.run({ mode: 'bidirectional', local: snap });
    expect(fake.countCalls('createGist')).toBe(1);
    expect(res.status.gistId).toBe('gist-created-1');
    expect(res.nodesChanged).toBe(false);
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.schema).toBe(SYNC_SCHEMA);
    expect(remote.version).toBe(1);
    expect(Object.keys(remote.collections).sort()).toEqual([
      'appearance',
      'nodeGroups',
      'nodes',
      'scenarios',
      'selectedScenarios',
    ]);
    expect(remote.collections.nodes?.n1.value).toMatchObject({ id: 'n1', alias: '生产库' });
    expect(remote.collections.secrets).toBeUndefined();
    expect(remote.collections.appearance?.current.value).toEqual({
      themeMode: 'dark',
      accent: '#3b82f6',
    });
    expect(res.snapshot.scenarios).toEqual(snap.scenarios);
    expect(res.snapshot.selectedScenarioIds).toEqual(['s1']);
    expect(res.message).toContain('同步完成');
    expect(manager.logs()[0].action).toBe('merge');
    expect(manager.logs().some((l) => l.action === 'connect' && l.summary.includes('创建私有 Gist'))).toBe(
      true,
    );

    // 状态事件：至少一次 syncing=true 与最终 syncing=false + lastSyncAt
    expect(events.some((e) => e.syncing)).toBe(true);
    const last = events[events.length - 1];
    expect(last.syncing).toBe(false);
    expect(last.lastSyncAt).toBeDefined();

    // 第二次：指纹未变 → 不再 updateGist，计数全 0
    const res2 = await manager.run({ mode: 'bidirectional', local: snap });
    expect(fake.countCalls('updateGist')).toBe(0);
    expect(res2.summary).toEqual({ pushed: 0, pulled: 0, conflicts: 0 });

    const stateRaw = fs.readFileSync(path.join(dir, 'sync-state.json'), 'utf8');
    expect(stateRaw).not.toContain(TOKEN);
    expect(stateRaw).not.toContain('fake-db-pass');
  });

  it('第二台设备绑定已有 Gist：拉取远端集合与节点，不产生重复写远端', async () => {
    const fake = new FakeGithub();
    const a = setup({ fake });
    saveNodes(a.dir, [node('n1', '生产库')]);
    await a.manager.configure({ token: TOKEN });
    await a.manager.run({ mode: 'bidirectional', local: localSnapshot() });

    const b = setup({
      fake,
      nowMs: a.clock.ms,
      dir: makeTmp(),
    });
    await b.manager.configure({ token: TOKEN, gistId: fake.gistId });
    const res = await b.manager.run({ mode: 'bidirectional', local: emptySnapshot() });
    expect(res.nodesChanged).toBe(true);
    expect(loadNodes(b.dir).map((n) => n.id)).toEqual(['n1']);
    expect(res.snapshot.scenarios.map((s) => s.id)).toEqual(['s1']);
    expect(res.snapshot.selectedScenarioIds).toEqual(['s1']);
    expect(res.snapshot.appearance).toEqual({ themeMode: 'dark', accent: '#3b82f6' });
    expect(res.snapshot.nodeGroups.some((g) => g.name === '生产')).toBe(true);
    expect(fake.countCalls('updateGist')).toBe(0);
  });

  it('时间戳冲突：本地新胜出、远端新胜出、远端独有拉取、远端未来外观胜出、计数正确', async () => {
    const { manager, fake, dir, clock } = setup();
    fake.setRemoteDoc(
      makeDoc({
        nodes: {
          'n-local': {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: node('n-local', 'remote-old'),
          },
          'n-remote-only': {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: node('n-remote-only', 'remote-only'),
          },
        },
        appearance: {
          current: {
            updatedAt: '2026-12-31T12:00:00.000Z',
            value: { themeMode: 'light', accent: '#10b981' },
          },
        },
      }),
    );
    await manager.configure({ token: TOKEN, gistId: 'gist-conflict' });
    saveNodes(dir, [node('n-local', 'local')]);

    const res = await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    clock.advance(60_000);
    expect(res.nodesChanged).toBe(true);
    const localNodes = loadNodes(dir);
    expect(localNodes.map((n) => n.id).sort()).toEqual(['n-local', 'n-remote-only']);
    expect(localNodes.find((n) => n.id === 'n-local')?.alias).toBe('local');
    expect(res.snapshot.appearance).toEqual({ themeMode: 'light', accent: '#10b981' });
    expect(res.summary.conflicts).toBe(2);
    expect(res.summary.pushed).toBeGreaterThanOrEqual(1);
    expect(res.summary.pulled).toBeGreaterThanOrEqual(2);
    expect(fake.countCalls('updateGist')).toBe(1);
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.nodes?.['n-local'].value).toMatchObject({ alias: 'local' });
    expect(remote.collections.appearance?.current.value).toEqual({
      themeMode: 'light',
      accent: '#10b981',
    });
  });

  it('本地条目被远端 tombstone 覆盖：删除本地节点并写回 nodes.json', async () => {
    const { manager, fake, dir } = setup();
    fake.setRemoteDoc(
      makeDoc({
        nodes: {
          n1: { updatedAt: '2026-12-31T12:00:00.000Z', deleted: true },
        },
      }),
    );
    await manager.configure({ token: TOKEN, gistId: 'gist-tombstone' });
    saveNodes(dir, [node('n1')]);
    const res = await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    expect(res.nodesChanged).toBe(true);
    expect(loadNodes(dir)).toEqual([]);
    expect(fake.remoteDoc()?.collections.nodes?.n1.deleted).toBe(true);
  });

  it('本地删除节点：生成稳定 tombstone 推送远端；超过 30 天后可 prune', async () => {
    const { manager, fake, dir, clock } = setup();
    await manager.configure({ token: TOKEN });
    saveNodes(dir, [node('n1')]);
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });

    clock.advance(60_000);
    saveNodes(dir, []);
    const res = await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    expect(res.nodesChanged).toBe(false);
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.nodes?.n1).toEqual({
      updatedAt: new Date(clock.ms).toISOString(),
      deleted: true,
    });
    const updatesAfterDelete = fake.countCalls('updateGist');

    // 再次同步：tombstone 时间不刷新、不重复 PATCH
    clock.advance(60_000);
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    expect(fake.countCalls('updateGist')).toBe(updatesAfterDelete);

    // 超过 30 天后 prune：远端不再保留 tombstone
    clock.advance(31 * 24 * 3600 * 1000);
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const pruned = fake.remoteDoc() as SyncDocument;
    expect(pruned.collections.nodes?.n1).toBeUndefined();
  });

  it('未启用同步项：不合并、不应用、远端对应集合原样保留', async () => {
    const { manager, fake, dir } = setup();
    const pf = makePreflightEntry('pf-remote');
    fake.setRemoteDoc(
      makeDoc({
        appearance: {
          current: {
            updatedAt: '2026-12-31T12:00:00.000Z',
            value: { themeMode: 'light', accent: '#10b981' },
          },
        },
        preflightHistory: {
          'pf-remote': { updatedAt: '2026-12-31T12:00:00.000Z', value: pf },
        },
      }),
    );
    await manager.configure({
      token: TOKEN,
      gistId: 'gist-disabled',
      items: { appearance: false, preflightHistory: false },
    });
    saveNodes(dir, [node('n1')]);
    const localPf = makePreflightEntry('pf-local');
    savePreflightHistory(dir, [localPf]);
    const res = await manager.run({
      mode: 'bidirectional',
      local: localSnapshot({ preflightHistory: [localPf] }),
    });
    expect(res.snapshot.appearance).toEqual({ themeMode: 'dark', accent: '#3b82f6' });
    expect(res.snapshot.preflightHistory.map((e) => e.id)).toEqual(['pf-local']);
    expect(loadPreflightHistory(dir).map((e) => e.id)).toEqual(['pf-local']);

    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.appearance?.current.value).toEqual({
      themeMode: 'light',
      accent: '#10b981',
    });
    expect(remote.collections.preflightHistory?.['pf-remote']).toBeDefined();
    expect(remote.collections.preflightHistory?.['pf-local']).toBeUndefined();
    expect(remote.collections.nodes?.n1).toBeDefined();
  });

  it('启用 Preflight 历史同步：上传本地历史，合并远端较新历史并写回本地文件', async () => {
    const { manager, fake, dir } = setup();
    const remotePf = makePreflightEntry('pf-remote');
    fake.setRemoteDoc(
      makeDoc({
        preflightHistory: {
          'pf-remote': { updatedAt: '2026-12-31T12:00:00.000Z', value: remotePf },
        },
      }),
    );
    await manager.configure({
      token: TOKEN,
      gistId: 'gist-pf',
      items: { preflightHistory: true },
    });
    saveNodes(dir, [node('n1')]);
    const localPf = makePreflightEntry('pf-local');
    savePreflightHistory(dir, [localPf]);
    const res = await manager.run({
      mode: 'bidirectional',
      local: localSnapshot({ preflightHistory: [localPf] }),
    });
    expect(res.snapshot.preflightHistory.map((e) => e.id).sort()).toEqual([
      'pf-local',
      'pf-remote',
    ]);
    expect(loadPreflightHistory(dir).map((e) => e.id).sort()).toEqual([
      'pf-local',
      'pf-remote',
    ]);
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.preflightHistory?.['pf-local']).toBeDefined();
  });
});

describe('SyncManager 显式覆盖模式（push / pull）', () => {
  it('push：本地覆盖远端启用集合，未启用集合（Preflight 历史）原样保留', async () => {
    const { manager, fake, dir } = setup({
      nowMs: Date.parse('2026-12-31T08:00:00.000Z'),
    });
    const pf = makePreflightEntry('pf-keep');
    fake.setRemoteDoc(
      makeDoc({
        nodes: {
          'n-old': {
            updatedAt: '2026-12-31T13:00:00.000Z',
            value: node('n-old', 'old'),
          },
        },
        preflightHistory: {
          'pf-keep': { updatedAt: '2026-12-31T13:00:00.000Z', value: pf },
        },
        appearance: {
          current: {
            updatedAt: '2026-12-31T13:00:00.000Z',
            value: { themeMode: 'light', accent: '#10b981' },
          },
        },
      }),
    );
    await manager.configure({ token: TOKEN, gistId: 'gist-push' });
    saveNodes(dir, [node('n-local', 'local')]);

    const push = await manager.run({ mode: 'push', local: localSnapshot() });
    expect(push.message).toContain('已上传到云端');
    expect(manager.logs()[0].action).toBe('push');
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.nodes?.['n-old']).toBeUndefined();
    expect(remote.collections.nodes?.['n-local']).toBeDefined();
    expect(remote.collections.appearance?.current.value).toEqual({
      themeMode: 'dark',
      accent: '#3b82f6',
    });
    expect(remote.collections.preflightHistory?.['pf-keep']).toBeDefined();
  });

  it('pull：云端覆盖本地启用集合（节点/场景/外观/勾选），不写远端', async () => {
    const { manager, fake, dir } = setup({
      nowMs: Date.parse('2026-12-31T08:00:00.000Z'),
    });
    const remotePf = makePreflightEntry('pf-remote');
    fake.setRemoteDoc(
      makeDoc({
        nodes: {
          'n-pulled': {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: node('n-pulled', 'pulled'),
          },
        },
        nodeGroups: {
          default: { updatedAt: '2026-01-01T00:00:00.000Z', value: DEFAULT_GROUP },
          'g-remote': {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: { id: 'g-remote', name: '远端分组', color: '#22c55e' },
          },
        },
        scenarios: {
          's-remote': {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: {
              id: 's-remote',
              name: '远端场景',
              enabled: true,
              rules: [{ id: 'r1', object: 'table', action: 'modify' }],
            },
          },
        },
        selectedScenarios: {
          current: { updatedAt: '2026-01-01T00:00:00.000Z', value: ['s-remote'] },
        },
        appearance: {
          current: {
            updatedAt: '2026-01-01T00:00:00.000Z',
            value: { themeMode: 'light', accent: '#f97316' },
          },
        },
        preflightHistory: {
          'pf-remote': { updatedAt: '2026-01-01T00:00:00.000Z', value: remotePf },
        },
      }),
    );
    await manager.configure({ token: TOKEN, gistId: 'gist-pull' });
    saveNodes(dir, [node('n-local', 'local')]);
    const updatesBefore = fake.countCalls('updateGist');

    const res = await manager.run({ mode: 'pull', local: localSnapshot() });
    expect(res.nodesChanged).toBe(true);
    expect(loadNodes(dir).map((n) => n.id)).toEqual(['n-pulled']);
    expect(res.snapshot.scenarios.map((s) => s.id)).toEqual(['s-remote']);
    expect(res.snapshot.selectedScenarioIds).toEqual(['s-remote']);
    expect(res.snapshot.appearance).toEqual({ themeMode: 'light', accent: '#f97316' });
    expect(res.snapshot.nodeGroups.some((g) => g.name === '远端分组')).toBe(true);
    // preflightHistory 未启用：保持本地快照
    expect(res.snapshot.preflightHistory).toEqual([]);
    expect(res.message).toContain('已从云端下载');
    expect(manager.logs()[0].action).toBe('pull');
    expect(fake.countCalls('updateGist')).toBe(updatesBefore);
  });

  it('未绑定 Gist 时 pull 报错并记错误日志；失败不影响本地数据', async () => {
    const { manager, dir } = setup();
    await manager.configure({ token: TOKEN });
    saveNodes(dir, [node('n1')]);
    await expect(manager.run({ mode: 'pull', local: localSnapshot() })).rejects.toThrow(
      '尚未绑定 Gist',
    );
    expect(loadNodes(dir).map((n) => n.id)).toEqual(['n1']);
    expect(manager.logs()[0].action).toBe('error');
    expect(manager.status().lastError).toContain('尚未绑定 Gist');
  });

  it('已绑定 Gist 但云端同步文件缺失时 pull 报错（即使同步项全关闭也不写远端）', async () => {
    const { manager, fake } = setup();
    await manager.configure({
      token: TOKEN,
      gistId: 'gist-empty-file',
      items: {
        nodes: false,
        nodeGroups: false,
        scenarios: false,
        appearance: false,
        preflightHistory: false,
      },
    });
    await expect(manager.run({ mode: 'pull', local: localSnapshot() })).rejects.toThrow(
      '云端同步文件不存在，无法下载',
    );
    expect(fake.countCalls('updateGist')).toBe(0);
    expect(fake.countCalls('createGist')).toBe(0);
  });

  it('未启用集合的过期 tombstone 不清理、不改写远端（未启用集合原样保留）', async () => {
    const { manager, fake } = setup();
    fake.setRemoteDoc(
      makeDoc({
        preflightHistory: {
          old: { updatedAt: '2025-01-01T00:00:00.000Z', deleted: true },
        },
      }),
    );
    await manager.configure({
      token: TOKEN,
      gistId: 'gist-disabled-tombstone',
      items: {
        nodes: false,
        nodeGroups: false,
        scenarios: false,
        appearance: false,
        preflightHistory: false,
      },
    });
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.preflightHistory?.old).toEqual({
      updatedAt: '2025-01-01T00:00:00.000Z',
      deleted: true,
    });
    expect(fake.countCalls('updateGist')).toBe(0);
  });
});

describe('SyncManager 节点秘密端到端加密', { timeout: 30_000 }, () => {
  it('启用 secrets + 口令：远端仅存密文块（无明文口令/秘密）；第二台设备用同口令解密恢复', async () => {
    const fake = new FakeGithub();
    const a = setup({ fake });
    saveNodes(a.dir, [node('n1')]);
    a.vault.secrets.set('n1', { password: 'fake-db-pass', sshPassword: 'fake-ssh-pass' });
    await a.manager.configure({
      token: TOKEN,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    const resA = await a.manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const remote = fake.remoteDoc() as SyncDocument;
    const block = remote.collections.secrets?.current.value as Record<string, unknown>;
    expect(block.enc).toBe('aes-256-gcm');
    expect(block.kdf).toBe('pbkdf2-sha256');
    expect(block.iterations).toBe(310_000);
    expect(typeof block.salt).toBe('string');
    expect(typeof block.iv).toBe('string');
    expect(typeof block.data).toBe('string');
    const remoteRaw = JSON.stringify(remote);
    expect(remoteRaw).not.toContain('fake-db-pass');
    expect(remoteRaw).not.toContain('fake-ssh-pass');
    expect(remoteRaw).not.toContain(PASSPHRASE);
    expect(remoteRaw).not.toContain(TOKEN);
    expect(decryptSecrets(block, PASSPHRASE)).toEqual({
      n1: { password: 'fake-db-pass', sshPassword: 'fake-ssh-pass' },
    });
    expect(resA.message).not.toContain(PASSPHRASE);
    expect(JSON.stringify(a.manager.logs())).not.toContain('fake-db-pass');
    // 本机秘密保持
    expect(a.vault.secrets.get('n1')?.password).toBe('fake-db-pass');

    // 第二台设备：无本地秘密，同口令拉取并解密写入 Vault
    const b = setup({ fake, nowMs: a.clock.ms });
    saveNodes(b.dir, []);
    await b.manager.configure({
      token: TOKEN,
      gistId: fake.gistId,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    const resB = await b.manager.run({ mode: 'bidirectional', local: emptySnapshot() });
    expect(loadNodes(b.dir).map((n) => n.id)).toEqual(['n1']);
    expect(b.vault.secrets.get('n1')).toEqual({
      password: 'fake-db-pass',
      sshPassword: 'fake-ssh-pass',
    });
    expect(resB.message).not.toContain(PASSPHRASE);
    expect(fake.countCalls('updateGist')).toBe(0);

    // 第三台设备同口令无本地秘密但再次运行不产生循环写
    const resB2 = await b.manager.run({ mode: 'bidirectional', local: resB.snapshot });
    expect(resB2.summary.pulled).toBe(0);
    expect(fake.countCalls('updateGist')).toBe(0);

    // 相同本地秘密再次同步不重复加密上传
    a.clock.advance(60_000);
    await a.manager.run({ mode: 'bidirectional', local: resA.snapshot });
    expect(fake.countCalls('updateGist')).toBe(0);
  });

  it('错口令设备：跳过秘密应用、保留本地秘密与远端密文，其他同步项继续并给出可读错误', async () => {
    const fake = new FakeGithub();
    const a = setup({ fake });
    saveNodes(a.dir, [node('n1', 'n1')]);
    a.vault.secrets.set('n1', { password: 'fake-db-pass' });
    await a.manager.configure({
      token: TOKEN,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    await a.manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const blockBefore = fake.remoteDoc()?.collections.secrets?.current.value;

    const c = setup({ fake, nowMs: a.clock.ms + 60_000 });
    saveNodes(c.dir, [node('n1', 'n1')]);
    c.vault.secrets.set('n1', { password: 'local-only-pass' });
    await c.manager.configure({
      token: TOKEN,
      gistId: fake.gistId,
      passphrase: 'wrong-passphrase-xyz',
      items: { secrets: true },
    });
    const res = await c.manager.run({ mode: 'bidirectional', local: emptySnapshot() });
    // 其他同步项继续：场景从远端拉取
    expect(res.snapshot.scenarios.map((s) => s.id)).toEqual(['s1']);
    // 本地秘密未被覆盖或删除
    expect(c.vault.secrets.get('n1')?.password).toBe('local-only-pass');
    // 远端密文保持不变
    expect(fake.remoteDoc()?.collections.secrets?.current.value).toEqual(blockBefore);
    expect(res.message).toContain('同步口令错误或加密数据损坏');
    expect(res.status.lastError).toContain('同步口令错误或加密数据损坏');
    expect(c.manager.logs()[0].action).toBe('error');
    const logs = JSON.stringify(c.manager.logs());
    expect(logs).not.toContain('local-only-pass');
    expect(logs).not.toContain('wrong-passphrase-xyz');
  });

  it('更换口令：重新加密上传并用新口令可解、旧口令失败；随后不再重复上传', async () => {
    const { manager, fake, dir, vault, clock } = setup();
    saveNodes(dir, [node('n1')]);
    vault.secrets.set('n1', { password: 'fake-db-pass' });
    const items = { secrets: true };
    await manager.configure({ token: TOKEN, passphrase: PASSPHRASE, items });
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const oldBlock = fake.remoteDoc()?.collections.secrets?.current.value;

    clock.advance(60_000);
    const NEW_PASS = 'fake-new-passphrase-456';
    await manager.configure({ passphrase: NEW_PASS, items });
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const newBlock = fake.remoteDoc()?.collections.secrets?.current.value;
    expect(newBlock).not.toEqual(oldBlock);
    expect(decryptSecrets(newBlock, NEW_PASS)).toEqual({ n1: { password: 'fake-db-pass' } });
    expect(() => decryptSecrets(newBlock, PASSPHRASE)).toThrow('同步口令错误或加密数据损坏');

    const updates = fake.countCalls('updateGist');
    clock.advance(60_000);
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    expect(fake.countCalls('updateGist')).toBe(updates);
  });

  it('删除全部秘密：推送 tombstone；已同步设备拉取 tombstone 后清除本地秘密', async () => {
    const fake = new FakeGithub();
    const a = setup({ fake });
    saveNodes(a.dir, [node('n1')]);
    a.vault.secrets.set('n1', { password: 'fake-db-pass' });
    await a.manager.configure({
      token: TOKEN,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    const resA = await a.manager.run({ mode: 'bidirectional', local: localSnapshot() });

    const b = setup({ fake, nowMs: a.clock.ms });
    saveNodes(b.dir, []);
    await b.manager.configure({
      token: TOKEN,
      gistId: fake.gistId,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    const resB = await b.manager.run({ mode: 'bidirectional', local: emptySnapshot() });
    expect(b.vault.secrets.get('n1')?.password).toBe('fake-db-pass');

    // A 删除本地秘密 → tombstone
    a.clock.advance(60_000);
    a.vault.secrets.delete('n1');
    await a.manager.run({ mode: 'bidirectional', local: resA.snapshot });
    const remote = fake.remoteDoc() as SyncDocument;
    expect(remote.collections.secrets?.current.deleted).toBe(true);

    // B 拉取 tombstone → 清除本地秘密
    b.clock.ms = a.clock.ms + 60_000;
    await b.manager.run({ mode: 'bidirectional', local: resB.snapshot });
    expect(b.vault.secrets.has('n1')).toBe(false);
  });
});

describe('SyncManager 错误、日志、单飞与断开', () => {
  it('GitHub 错误可读、记录错误日志与 lastError，日志/状态文件不含 token', async () => {
    const { manager, fake } = setup();
    await manager.configure({ token: TOKEN });
    fake.createGistError = '网络错误，无法连接 GitHub';
    await expect(
      manager.run({ mode: 'bidirectional', local: localSnapshot() }),
    ).rejects.toThrow('网络错误，无法连接 GitHub');
    expect(manager.status().lastError).toBe('网络错误，无法连接 GitHub');
    expect(manager.logs()[0].action).toBe('error');
    expect(manager.logs()[0].error).toBe('网络错误，无法连接 GitHub');
    const stateRaw = fs.readFileSync(
      path.join((manager as unknown as { deps: { userDataDir: string } }).deps.userDataDir, 'sync-state.json'),
      'utf8',
    );
    expect(stateRaw).not.toContain(TOKEN);
  });

  it('错误消息中的 token / 口令被脱敏为 ***', async () => {
    const { manager, fake } = setup();
    await manager.configure({
      token: TOKEN,
      passphrase: PASSPHRASE,
      items: { secrets: true },
    });
    fake.createGistError = `boom ${TOKEN} and ${PASSPHRASE}`;
    const err = await manager
      .run({ mode: 'bidirectional', local: localSnapshot() })
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(TOKEN);
    expect((err as Error).message).not.toContain(PASSPHRASE);
    expect((err as Error).message).toContain('***');
    const logs = JSON.stringify(manager.logs());
    expect(logs).not.toContain(TOKEN);
    expect(logs).not.toContain(PASSPHRASE);
  });

  it('日志最多保留 100 条', async () => {
    const { manager, fake } = setup();
    await manager.configure({ token: TOKEN });
    fake.createGistError = '网络错误，无法连接 GitHub';
    for (let i = 0; i < 105; i += 1) {
      await manager
        .run({ mode: 'bidirectional', local: localSnapshot() })
        .catch(() => undefined);
    }
    const logs = manager.logs();
    expect(logs).toHaveLength(100);
    expect(logs[0].action).toBe('error');
    expect(manager.logs()).not.toBe(logs); // 返回副本
  });

  it('单飞：并发 run 返回同一 promise 且只执行一次远端创建', async () => {
    const { manager, fake } = setup();
    fake.delayMs = 15;
    await manager.configure({ token: TOKEN });
    const snap = localSnapshot();
    const p1 = manager.run({ mode: 'bidirectional', local: snap });
    const p2 = manager.run({ mode: 'bidirectional', local: snap });
    expect(p2).toBe(p1);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(fake.countCalls('createGist')).toBe(1);
    expect(r1.status.syncing).toBe(false);
  });

  it('payload 超过 900KB 拒绝且不创建/更新远端', async () => {
    const { manager, fake, dir } = setup();
    await manager.configure({ token: TOKEN });
    saveNodes(dir, [node('n1', 'x'.repeat(950_000))]);
    await expect(
      manager.run({ mode: 'bidirectional', local: localSnapshot() }),
    ).rejects.toThrow('同步数据过大');
    expect(fake.countCalls('createGist')).toBe(0);
    expect(fake.countCalls('updateGist')).toBe(0);
  });

  it('disconnect 清除本地配置与日志 error，状态归零；远端与本地节点不受影响', async () => {
    const { manager, fake, dir, vault } = setup();
    await manager.configure({ token: TOKEN, passphrase: PASSPHRASE, items: { secrets: true } });
    saveNodes(dir, [node('n1')]);
    vault.secrets.set('n1', { password: 'p' });
    await manager.run({ mode: 'bidirectional', local: localSnapshot() });
    const remoteBefore = fake.remoteDoc();
    const callsBefore = fake.calls.length;

    await manager.disconnect();
    expect(fake.calls.length).toBe(callsBefore);
    expect(fs.existsSync(secureFilePath(dir, 'sync-config.json'))).toBe(false);
    const st = manager.status();
    expect(st.configured).toBe(false);
    expect(st.hasToken).toBe(false);
    expect(st.hasPassphrase).toBe(false);
    expect(st.lastSyncAt).toBeUndefined();
    expect(st.lastError).toBeUndefined();
    expect(manager.logs()[0].action).toBe('disconnect');
    expect(loadNodes(dir).map((n) => n.id)).toEqual(['n1']);
    expect(vault.secrets.has('n1')).toBe(true);
    expect(fake.remoteDoc()).toEqual(remoteBefore);

    await expect(
      manager.run({ mode: 'bidirectional', local: localSnapshot() }),
    ).rejects.toThrow('尚未配置同步');
    await expect(manager.disconnect()).resolves.toBeUndefined();
  });

  it('clearLogs 清空日志', async () => {
    const { manager } = setup();
    await manager.configure({ token: TOKEN });
    expect(manager.logs().length).toBeGreaterThan(0);
    manager.clearLogs();
    expect(manager.logs()).toEqual([]);
  });
});
