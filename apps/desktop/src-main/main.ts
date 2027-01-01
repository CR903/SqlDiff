import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import type {
  ConnTestResult,
  ExportJSON,
  HistoryEntry,
  NodeMeta,
  SecretBundle,
} from '../src-core/types';
import {
  crossEngineMessage,
  engineDefaultPort,
  isEngine,
  isSameEngine,
  normalizeEngine,
  resolveEngine,
  type Engine,
} from '../src-core/engine';
import type { NodeCreateInput, NodeUpdateInput, NodesImportResult } from './preload';
import { runCompareRequest } from './compare-run';
import {
  captureSnapshot,
  getSnapshot,
  importSnapshot,
  listSnapshots,
  removeSnapshot,
  renameSnapshot,
} from './snapshots';
import { runPreflight, type PreflightRequest } from './preflight-run';
import { format as formatSql } from 'sql-formatter';
import type { CompareRequest } from '../src-core/types';
import type { SnapshotCaptureInput } from '../src-core/snapshot';
import {
  appendHistory,
  clearHistory,
  clearPreflightHistory,
  getPreflightHistoryEntry,
  isHistoryEntry,
  loadHistory,
  loadNodes,
  loadPreflightHistory,
  resolveUserDataDir,
  saveNodes,
} from './store-json';
import { Vault, parseLegacyConnectionString, type SafeStorageLike } from './vault';
import { closeAll, closeTunnel } from './connection';
import { getEngineAdapter, type DbPoolLike } from './engines';
import { openAllowedExternal } from './external-link';
import { registerWillDownload } from './download';
import { parseSaveRequest, saveFiles } from './save-file';
import {
  createDBeaverExportResult,
  resolveDBeaverNodes,
  type DBeaverExportResult,
} from './converters/dbeaver';
import {
  createDatagripExportResult,
  resolveDatagripNodes,
  type DatagripExportResult,
} from './converters/datagrip';
import { SyncManager } from './sync-manager';
import type { SyncConfigureInput, SyncRunInput, SyncTestInput } from '../src-core/sync';
import {
  UpdateManager,
  type UpdatePrefsPatch,
  type UpdaterLike,
} from './update-manager';

// M2：vault（safeStorage + OS 钥匙串 / AES-GCM 回退）+ nodes.json / history.json 接线。
// M3：mysql2/promise + ssh2 单跳隧道池；nodes.test 走 vault 取密钥后调 testConnection，
// 另有 conn.test 直收 {node, secret}（渲染层内存密钥/表单免保存测试场景）。
// M4：compare.run 接 core diff 引擎（diffTable / diffTableField / diffProcedure 系，语义与老 mysqldiff 一致）。
// M5：compare.run 经 compare-run.ts（元数据拉取 + core 对比 + 历史落盘）；sql.format 走 sql-formatter。

let win: BrowserWindow | null = null;

interface MainContext {
  userDataDir: string;
  vault: Vault;
}

let ctx: MainContext | null = null;

function safeStorageAdapter(): SafeStorageLike | null {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return {
        isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
        encryptString: (plain: string) => safeStorage.encryptString(plain),
        decryptString: (enc: Buffer) => safeStorage.decryptString(enc),
      };
    }
  } catch {
    // 钥匙串不可用：走 AES-GCM 回退。
  }
  return null;
}

function getContext(): MainContext {
  if (ctx) return ctx;
  const userDataDir = resolveUserDataDir(process.env.SQLDIFF_USER_DATA_DIR || app.getPath('userData'));
  const storage = safeStorageAdapter();
  ctx = { userDataDir, vault: new Vault({ userDataDir, safeStorage: storage }) };
  return ctx;
}

// 配置同步（GitHub Gist）：延迟创建；状态变化经 'sync.status' 推送给渲染层。
let syncManager: SyncManager | null = null;

function getSyncManager(): SyncManager {
  if (syncManager) return syncManager;
  const { userDataDir, vault } = getContext();
  syncManager = new SyncManager({
    userDataDir,
    vault,
    safeStorage: safeStorageAdapter(),
    onStatus: (status) => {
      for (const window of BrowserWindow.getAllWindows()) {
        try {
          window.webContents.send('sync.status', status);
        } catch {
          // 窗口关闭/销毁时忽略推送失败。
        }
      }
    },
  });
  return syncManager;
}

function registerSyncIpc(): void {
  ipcMain.handle('sync.status', () => getSyncManager().status());
  ipcMain.handle('sync.testConnection', (_event, input?: SyncTestInput) =>
    getSyncManager().testConnection(input),
  );
  ipcMain.handle('sync.configure', (_event, input: SyncConfigureInput) =>
    getSyncManager().configure(input),
  );
  ipcMain.handle('sync.disconnect', () => getSyncManager().disconnect());
  ipcMain.handle('sync.run', (_event, input: SyncRunInput) => getSyncManager().run(input));
  ipcMain.handle('sync.logs', () => getSyncManager().logs());
  ipcMain.handle('sync.clearLogs', () => {
    getSyncManager().clearLogs();
  });
}

// 更新管理：延迟创建（启动后 10s 自动检查 / 24h 周期由管理器定时器驱动）；
// 状态变化经 'update.state' 推送给渲染层；electron-updater 延迟 require，避免启动期副作用。
let updateManager: UpdateManager | null = null;

function loadAutoUpdater(): UpdaterLike | null {
  try {
    const requireFromMain = createRequire(__filename);
    const mod = requireFromMain('electron-updater') as { autoUpdater?: UpdaterLike };
    return mod?.autoUpdater ?? null;
  } catch {
    return null;
  }
}

function getUpdateManager(): UpdateManager {
  if (updateManager) return updateManager;
  const { userDataDir } = getContext();
  updateManager = new UpdateManager({
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    userDataDir,
    downloadsDir: app.getPath('downloads'),
    execPath: process.execPath,
    autoUpdater: loadAutoUpdater(),
    shell: {
      openPath: (target) => shell.openPath(target),
      openExternal: (url) => shell.openExternal(url),
    },
    onStateChange: (snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        try {
          window.webContents.send('update.state', snapshot);
        } catch {
          // 窗口关闭/销毁时忽略推送失败。
        }
      }
    },
  });
  return updateManager;
}

function registerUpdateIpc(): void {
  ipcMain.handle('update.get-state', () => getUpdateManager().getSnapshot());
  ipcMain.handle('update.check', (_event, input?: { manual?: boolean }) =>
    getUpdateManager().check({ manual: input?.manual === true }),
  );
  ipcMain.handle('update.download', () => getUpdateManager().download());
  ipcMain.handle('update.install', () => getUpdateManager().install());
  ipcMain.handle('update.set-prefs', (_event, patch: unknown) =>
    getUpdateManager().setPrefs((patch ?? {}) as UpdatePrefsPatch),
  );
  ipcMain.handle('update.open-release', () => getUpdateManager().openRelease());
}

// -- 节点输入校验/归一化 ----------------------------------------------------

function assertNonEmpty(field: string, value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`nodes: 字段 ${field} 必填`);
  }
}

function normalizePort(raw: unknown, fallback: number, field: string): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`nodes: 字段 ${field} 须为 1-65535 的端口号`);
  }
  return n;
}

function normalizeEngineInput(raw: unknown): Engine {
  if (raw === undefined || raw === null || raw === '') return normalizeEngine(undefined);
  if (isEngine(raw)) return raw;
  throw new Error('nodes: engine 仅支持 mysql/mariadb/postgres');
}

function buildNodeMeta(input: Omit<NodeCreateInput, 'secret'> & { secret?: unknown }, base?: NodeMeta): NodeMeta {
  const src = { ...(base ?? {}), ...stripSecret(input) } as Partial<NodeMeta>;
  assertNonEmpty('alias', src.alias);
  assertNonEmpty('host', src.host);
  assertNonEmpty('user', src.user);
  assertNonEmpty('database', src.database);
  const engine = normalizeEngineInput(src.engine);
  const sshIn = (input as { ssh?: Record<string, unknown> }).ssh ?? {};
  const baseSsh = base?.ssh;
  const authType = sshIn.authType ?? baseSsh?.authType ?? 'password';
  if (authType !== 'password' && authType !== 'privateKey') {
    throw new Error('nodes: ssh.authType 仅支持 password/privateKey');
  }
  return {
    id: base?.id ?? randomUUID(),
    alias: (src.alias as string).trim(),
    host: (src.host as string).trim(),
    port: normalizePort(src.port, engineDefaultPort(engine), 'port'),
    engine,
    user: (src.user as string).trim(),
    database: (src.database as string).trim(),
    ...(typeof src.group === 'string' && src.group ? { group: src.group } : {}),
    ...(Array.isArray(src.tags) ? { tags: src.tags.filter((t): t is string => typeof t === 'string') } : {}),
    ...(typeof src.star === 'boolean' ? { star: src.star } : {}),
    ...(typeof src.pinned === 'boolean' ? { pinned: src.pinned } : {}),
    ...(typeof src.useCount === 'number' ? { useCount: Math.max(0, Math.floor(src.useCount)) } : {}),
    ssh: {
      enabled: Boolean(sshIn.enabled ?? baseSsh?.enabled ?? false),
      host: String(sshIn.host ?? baseSsh?.host ?? ''),
      port: normalizePort(sshIn.port ?? baseSsh?.port ?? 22, 22, 'ssh.port'),
      user: String(sshIn.user ?? baseSsh?.user ?? ''),
      authType,
    },
    createdAt: base?.createdAt ?? new Date().toISOString(),
  };
}

/** 创建/更新输入里的 secret 走 vault，不进 nodes.json。 */
function stripSecret<T extends { secret?: unknown }>(input: T): Omit<T, 'secret'> {
  const { secret: _secret, ...rest } = input;
  void _secret;
  return rest;
}

function applySecret(vault: Vault, id: string, secret: SecretBundle | null | undefined): void {
  if (secret === undefined) return;
  if (secret === null) {
    vault.deleteNodeSecret(id);
    return;
  }
  vault.saveNodeSecret(id, secret);
}

// -- IPC --------------------------------------------------------------------

function registerNodesIpc(): void {
  ipcMain.handle('nodes.list', () => loadNodes(getContext().userDataDir));

  ipcMain.handle('nodes.create', (_event, input: NodeCreateInput) => {
    const { userDataDir, vault } = getContext();
    if (!input || typeof input !== 'object') throw new Error('nodes: 创建参数非法');
    const meta = buildNodeMeta(input);
    const nodes = loadNodes(userDataDir);
    nodes.push(meta);
    saveNodes(userDataDir, nodes);
    try {
      applySecret(vault, meta.id, input.secret);
    } catch (err) {
      // meta 已落盘，密钥失败则回滚节点，避免"无密裸节点"残留。
      saveNodes(
        userDataDir,
        loadNodes(userDataDir).filter((n) => n.id !== meta.id),
      );
      throw err;
    }
    return meta;
  });

  ipcMain.handle('nodes.update', async (_event, input: NodeUpdateInput) => {
    const { userDataDir, vault } = getContext();
    if (!input || typeof input.id !== 'string') throw new Error('nodes: 更新缺少 id');
    const nodes = loadNodes(userDataDir);
    const idx = nodes.findIndex((n) => n.id === input.id);
    if (idx === -1) throw new Error(`nodes: 未找到节点 ${input.id}`);
    const merged: Omit<NodeCreateInput, 'secret'> & { secret?: SecretBundle | null } = {
      ...nodes[idx],
      ...(input.patch ?? {}),
      secret: input.secret,
    };
    const updated = buildNodeMeta(merged, nodes[idx]);
    const engineChanged = resolveEngine(nodes[idx]) !== resolveEngine(updated);
    nodes[idx] = updated;
    saveNodes(userDataDir, nodes);
    applySecret(vault, updated.id, input.secret);
    if (engineChanged) {
      // 引擎切换后旧隧道（目标端口不同）不能复用：关闭按 nodeId 缓存的隧道。
      try {
        await closeTunnel(updated.id);
      } catch {
        // 关闭失败不阻塞保存。
      }
    }
    return updated;
  });

  ipcMain.handle('nodes.delete', (_event, id: string) => {
    const { userDataDir, vault } = getContext();
    if (typeof id !== 'string' || !id) throw new Error('nodes: 删除缺少 id');
    const nodes = loadNodes(userDataDir);
    const kept = nodes.filter((n) => n.id !== id);
    if (kept.length === nodes.length) return false;
    saveNodes(userDataDir, kept);
    vault.deleteNodeSecret(id);
    return true;
  });

  // M3：真实连通测试（mysql2 直连或经 ssh2 单跳隧道，返回延迟 ms）。
  ipcMain.handle('nodes.test', async (_event, id: string): Promise<ConnTestResult> => {
    const { userDataDir, vault } = getContext();
    if (typeof id !== 'string' || !id) throw new Error('nodes: 测试缺少 id');
    const node = loadNodes(userDataDir).find((n) => n.id === id);
    if (!node) throw new Error(`nodes: 未找到节点 ${id}`);
    return getEngineAdapter(resolveEngine(node)).testConnection(node, vault.getNodeSecret(id) ?? {});
  });

  // M3：直收 {node, secret} 的连通测试（渲染层持有内存密钥时用，免走 vault 落盘）。
  ipcMain.handle(
    'conn.test',
    async (_event, payload: { node: NodeMeta; secret?: SecretBundle }): Promise<ConnTestResult> => {
      const node = payload?.node;
      if (!node || typeof node.id !== 'string') throw new Error('conn: 测试缺少合法 node');
      return getEngineAdapter(resolveEngine(node)).testConnection(node, payload.secret ?? {});
    },
  );

  ipcMain.handle('nodes.export', (): ExportJSON => {
    const { userDataDir, vault } = getContext();
    const nodes = loadNodes(userDataDir);
    return vault.exportEncrypted(
      nodes.map((meta) => ({ meta, secret: vault.getNodeSecret(meta.id) ?? {} })),
    );
  });

  ipcMain.handle('nodes.export-dbeaver', (_event, ids: unknown): DBeaverExportResult => {
    // DBeaver 兼容导出只读取 NodeMeta；此路径不接触 Vault，也不会接收 SecretBundle。
    const selected = resolveDBeaverNodes(loadNodes(getContext().userDataDir), ids);
    return createDBeaverExportResult(selected);
  });

  ipcMain.handle('nodes.export-datagrip', (_event, ids: unknown): DatagripExportResult => {
    // DataGrip 兼容导出只读取 NodeMeta；此路径不接触 Vault，也不会接收 SecretBundle。
    const selected = resolveDatagripNodes(loadNodes(getContext().userDataDir), ids);
    return createDatagripExportResult(selected);
  });

  ipcMain.handle('nodes.import', (_event, doc: ExportJSON): NodesImportResult => {
    const { userDataDir, vault } = getContext();
    const pairs = vault.importDecrypted(doc);
    const nodes = loadNodes(userDataDir);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const { meta, secret } of pairs) {
      // 旧导出 JSON 无 engine → 归一 mysql；非法值也回落 mysql（导入容忍优先）。
      const normalized: NodeMeta = { ...meta, engine: normalizeEngine(meta.engine) };
      byId.set(normalized.id, normalized);
      vault.saveNodeSecret(normalized.id, secret);
    }
    saveNodes(userDataDir, [...byId.values()]);
    return { imported: pairs.length };
  });

  // R7：老 CLI 连接串一键解析导入（密码含特殊字符请走表单，此处仅迁移）。
  ipcMain.handle('nodes.import-legacy', (_event, connStr: string, alias?: string) => {
    const { userDataDir, vault } = getContext();
    const { meta, secret } = parseLegacyConnectionString(connStr, alias);
    const normalized: NodeMeta = { ...meta, engine: resolveEngine(meta) };
    const nodes = loadNodes(userDataDir);
    nodes.push(normalized);
    saveNodes(userDataDir, nodes);
    try {
      vault.saveNodeSecret(normalized.id, secret);
    } catch (err) {
      saveNodes(
        userDataDir,
        loadNodes(userDataDir).filter((n) => n.id !== meta.id),
      );
      throw err;
    }
    return meta;
  });
}

function registerHistoryIpc(): void {
  ipcMain.handle('history.list', () => loadHistory(getContext().userDataDir));

  ipcMain.handle('history.append', (_event, entry: HistoryEntry) => {
    const { userDataDir } = getContext();
    const normalized: HistoryEntry = {
      ...entry,
      id: typeof entry?.id === 'string' && entry.id ? entry.id : randomUUID(),
      at: typeof entry?.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
    };
    if (!isHistoryEntry(normalized)) throw new Error('history: 条目缺少 aAlias/bAlias/diffCount');
    return appendHistory(userDataDir, normalized);
  });

  ipcMain.handle('history.clear', () => {
    clearHistory(getContext().userDataDir);
    return true;
  });
}

function registerSnapshotsIpc(): void {
  ipcMain.handle('snapshots.list', () => listSnapshots(getContext()));
  ipcMain.handle('snapshots.get', (_event, id: string) => getSnapshot(getContext(), id));
  ipcMain.handle('snapshots.capture', (_event, input: unknown) =>
    captureSnapshot(getContext(), (input ?? {}) as SnapshotCaptureInput),
  );
  ipcMain.handle('snapshots.rename', (_event, id: string, name: unknown) =>
    renameSnapshot(getContext(), id, name),
  );
  ipcMain.handle('snapshots.delete', (_event, id: string) => removeSnapshot(getContext(), id));
  ipcMain.handle('snapshots.import', (_event, doc: unknown) => importSnapshot(getContext(), doc));
}

function registerIpc(): void {
  registerNodesIpc();
  registerHistoryIpc();
  registerSyncIpc();
  registerUpdateIpc();
  registerSnapshotsIpc();
  // 审查报告 manifest 头部需要应用版本（renderer 无法直接读 package.json）。
  ipcMain.handle('app.version', () => app.getVersion());
  // 外部链接（关于页 GitHub / Issues 等）：白名单校验通过才触发 shell.openExternal；非法返回 false。
  ipcMain.handle('app.open-external', (_event, url: unknown) =>
    openAllowedExternal(url, (target) => shell.openExternal(target)),
  );
  // 数据对比取消：进行中的 compare.run 分页循环经 AbortSignal 中断。
  let dataAbort: AbortController | null = null;
  ipcMain.handle('compare.cancel', () => {
    if (dataAbort) {
      dataAbort.abort();
      return true;
    }
    return false;
  });
  // 数据表映射下拉：A/B 表清单（只读 SHOW 全表名，不拉 DDL）。
  ipcMain.handle('data.tables', async (_event, aId: string, bId: string) => {
    const { userDataDir, vault } = getContext();
    if (typeof aId !== 'string' || !aId || typeof bId !== 'string' || !bId) {
      throw new Error('data: 缺少 A / B 节点 id');
    }
    const nodes = loadNodes(userDataDir);
    const nodeA = nodes.find((n) => n.id === aId);
    const nodeB = nodes.find((n) => n.id === bId);
    if (!nodeA || !nodeB) throw new Error('data: A / B 节点不存在，请重新选择');
    const engineA = resolveEngine(nodeA);
    const engineB = resolveEngine(nodeB);
    if (!isSameEngine(engineA, engineB)) {
      throw new Error(`data: ${crossEngineMessage(engineA, engineB)}`);
    }
    const adapter = getEngineAdapter(engineA);
    let poolA: DbPoolLike | null = null;
    let poolB: DbPoolLike | null = null;
    try {
      [poolA, poolB] = await Promise.all([
        adapter.createPool(nodeA, vault.getNodeSecret(aId) ?? {}),
        adapter.createPool(nodeB, vault.getNodeSecret(bId) ?? {}),
      ]);
      const [a, b] = await Promise.all([
        adapter.listTables(poolA, nodeA),
        adapter.listTables(poolB, nodeB),
      ]);
      return { a, b };
    } finally {
      await Promise.allSettled([poolA?.end(), poolB?.end()]);
    }
  });
  // M5：compare.run 经 compare-run.ts（元数据拉取 + core 对比 + 历史落盘；scope 含 data 时追加数据对比）。
  ipcMain.handle('compare.run', (event, req: CompareRequest) => {
    const ctrl = new AbortController();
    dataAbort = ctrl;
    const sender = event.sender;
    const post = (msg: unknown): void => {
      try {
        sender.send('compare.progress', msg);
      } catch {
        // 窗口已关时忽略。
      }
    };
    return runCompareRequest(
      req,
      getContext(),
      {
        signal: ctrl.signal,
        onTable: (table, status, detail) => post({ type: 'table', table, status, detail }),
        onFetchProgress: (table, side, fetched, total) =>
          post({ type: 'fetch', table, side, fetched, total }),
      },
    ).finally(() => {
      if (dataAbort === ctrl) dataAbort = null;
    });
  });
  // 生产 Preflight v1：对已 diff 出的 DDL 项跑只读采集与规则评估，返回 JSON+MD 报告文本。
  // 只读、不落盘、不执行 SQL；落盘统一走 file.save。secret 从 vault 按 nodeId 取，不进 IPC。
  ipcMain.handle('preflight:run', (_event, req: PreflightRequest) => {
    const { userDataDir, vault } = getContext();
    return runPreflight(req, { userDataDir }, {}, {
      secretProvider: (id) => vault.getNodeSecret(id) ?? {},
      appVersion: app.getVersion(),
    });
  });
  // 多次 preflight 历史对比（10-04-history-diff）：独立历史视图的数据通道。
  // 写入只发生在 runPreflight 成功后（main 侧直写）；此处仅暴露读/清，UI 不直接碰文件。
  ipcMain.handle('preflight-history.list', () => loadPreflightHistory(getContext().userDataDir));
  ipcMain.handle('preflight-history.get', (_event, id: string) => {
    if (typeof id !== 'string' || !id) throw new Error('preflight-history: 缺少 id');
    const entry = getPreflightHistoryEntry(getContext().userDataDir, id);
    if (!entry) throw new Error(`preflight-history: 未找到报告 ${id}`);
    return entry;
  });
  ipcMain.handle('preflight-history.clear', () => {
    clearPreflightHistory(getContext().userDataDir);
    return true;
  });
  // M5：sql.format 经 sql-formatter（按引擎选方言：postgres → postgresql，其余 mysql）；失败回落原文。
  ipcMain.handle('sql.format', (event, sql: string, engine?: unknown) => {
    void event;
    const text = typeof sql === 'string' ? sql : String(sql ?? '');
    if (!text.trim()) return text;
    const dialect = resolveEngine({ engine }) === 'postgres' ? 'postgresql' : 'mysql';
    try {
      return formatSql(text, { language: dialect, keywordCase: 'upper' });
    } catch {
      return text;
    }
  });
  ipcMain.handle('sql.copy', (_event, text: string) => {
    try {
      clipboard.writeText(String(text ?? ''));
      return true;
    } catch {
      return false;
    }
  });

  // 导出落盘唯一通道：弹系统对话框让用户自选位置，成功回传真实绝对路径。
  // 此前走渲染层 Blob + will-download 静默落 Downloads，渲染层拿不到回执，
  // 只能报一句乐观的「已导出」——用户不知道落在哪，也无法改位置。
  ipcMain.handle('file.save', async (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return saveFiles(
      {
        dialog: {
          showSaveDialog: (options) =>
            win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options),
          showOpenDialog: (options) =>
            win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options),
        },
        writer: fs,
        getDefaultDir: () => app.getPath('downloads'),
      },
      parseSaveRequest(payload),
    );
  });
}

// -- 窗口 --------------------------------------------------------------------

function rendererEntry(): string {
  return path.join(__dirname, '../../dist-renderer/index.html');
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#0b0f14',
    title: 'SqlDiff 桌面版',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(rendererEntry());
  }

  win.on('closed', () => {
    win = null;
  });
}

void app.whenReady().then(() => {
  registerIpc();
  // 启动即创建更新管理器：注册 10s 启动检查 + 24h 周期定时器（读取用户偏好；失败不阻塞启动）。
  try {
    getUpdateManager();
  } catch {
    // 更新初始化失败不影响应用其他功能。
  }
  // 导出兜底：正规路径走 file.save 另存为对话框；此处静默落 Downloads 只兜渲染层 Blob 回落。
  registerWillDownload(session.defaultSession, () => app.getPath('downloads'));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// M3：退出前关闭全部 SSH 隧道（复用池不断开会悬挂; closeAll 内部幂等）。
app.on('before-quit', () => {
  updateManager?.dispose();
  void closeAll().catch(() => undefined);
});
