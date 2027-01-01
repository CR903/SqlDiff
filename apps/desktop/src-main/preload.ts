import { contextBridge, ipcRenderer } from 'electron';
import type {
  CompareRequest,
  CompareResult,
  ConnTestResult,
  ExportJSON,
  HistoryEntry,
  NodeMeta,
  SecretBundle,
  SshConfig,
} from '../src-core/types';
import type { Engine } from '../src-core/engine';
import type {
  SchemaSnapshot,
  SnapshotCaptureInput,
  SnapshotListResult,
} from '../src-core/snapshot';
import type { DBeaverExportResult } from './converters/dbeaver';
import type { DatagripExportResult } from './converters/datagrip';
import type { PreflightExportResult, PreflightRequest } from './preflight-run';
import type { PreflightHistoryEntry } from '../src-core/preflight-history';
import type { SaveRequest, SaveResult } from './save-file';
import type {
  SyncConfigureInput,
  SyncLogEntry,
  SyncRunInput,
  SyncRunResult,
  SyncStatus,
  SyncTestInput,
  SyncTestResult,
} from '../src-core/sync';
import type {
  UpdatePrefs,
  UpdatePrefsPatch,
  UpdateSnapshot,
} from './update-manager';

export type {
  SchemaSnapshot,
  SnapshotCaptureInput,
  SnapshotListResult,
  SnapshotMeta,
  SnapshotSourceInfo,
} from '../src-core/snapshot';
export type { DBeaverExportResult } from './converters/dbeaver';
export type { DatagripExportResult } from './converters/datagrip';
export type { PreflightExportResult, PreflightRequest } from './preflight-run';
export type { PreflightHistoryEntry } from '../src-core/preflight-history';
export type { SaveRequest, SaveResult } from './save-file';
export type {
  LocalSyncInput,
  LocalSyncSnapshot,
  SyncConfigureInput,
  SyncItemFlags,
  SyncLogEntry,
  SyncRunInput,
  SyncRunResult,
  SyncStatus,
  SyncTestInput,
  SyncTestResult,
} from '../src-core/sync';
export type {
  UpdateMode,
  UpdatePrefs,
  UpdatePrefsPatch,
  UpdateProgress,
  UpdateSnapshot,
  UpdateState,
} from './update-manager';

// M2：nodes CRUD / test / export / import / 老串导入 + history 接 vault。
// M3：conn.test / nodes.test 接真实 mysql2/ssh2（含延迟 ms），见 ./connection。
// M4：compare.run 接 core diff 引擎。
// M5：sql.format（sql-formatter）/ copy / export（DROP 二次确认在渲染层）。

/** 新建节点输入：meta 字段（id/createdAt 由 main 生成）+ 可选密钥（结构化表单字段，不拼串）。 */
export interface NodeCreateInput {
  alias: string;
  host: string;
  port?: number;
  /** 引擎（缺省 mysql）；主进程校验仅支持 mysql/mariadb/postgres。 */
  engine?: Engine;
  user: string;
  database: string;
  group?: string;
  tags?: string[];
  star?: boolean;
  pinned?: boolean;
  useCount?: number;
  ssh?: {
    enabled?: boolean;
    host?: string;
    port?: number;
    user?: string;
    authType?: 'password' | 'privateKey';
  };
  secret?: SecretBundle;
}

export interface NodeUpdateInput {
  id: string;
  /** ssh 允许部分更新（main 侧与 base 合并，缺省字段保留原值）。 */
  patch?: Partial<Omit<NodeMeta, 'id' | 'createdAt' | 'ssh'>> & { ssh?: Partial<SshConfig> };
  /** 传 null 表示删除该节点密钥；undefined 表示不动密钥。 */
  secret?: SecretBundle | null;
}

/** 数据表清单（表映射下拉用：同名自动 + 手动改 B）。 */
export interface DataTableLists {
  a: string[];
  b: string[];
}

export interface NodesImportResult {
  imported: number;
}

/** 主进程 -> 渲染的数据对比进度事件（compare.progress 通道）。 */
export type CompareProgressEvent =
  | { type: 'table'; table: string; status: string; detail?: string }
  | { type: 'fetch'; table: string; side: 'A' | 'B'; fetched: number; total: number };

export interface SqlDiffApi {
  nodes: {
    list: () => Promise<NodeMeta[]>;
    create: (input: NodeCreateInput) => Promise<NodeMeta>;
    update: (input: NodeUpdateInput) => Promise<NodeMeta>;
    /** 通道 'nodes.delete'（方法名避开保留字，用 remove）。 */
    remove: (id: string) => Promise<boolean>;
    /** M2 占位：存在性校验通过后返回 NOT_IMPLEMENTED，M3 接真实测试。 */
    test: (id: string) => Promise<ConnTestResult>;
    export: () => Promise<ExportJSON>;
    /** 仅导出节点拓扑到 DBeaver data-sources JSON，不读取或返回秘密。 */
    exportDbeaver: (ids: string[]) => Promise<DBeaverExportResult>;
    /** 仅导出节点拓扑到 DataGrip 三件套 XML（dataSources / local / sshConfigs），不读取或返回秘密。 */
    exportDatagrip: (ids: string[]) => Promise<DatagripExportResult>;
    import: (doc: ExportJSON) => Promise<NodesImportResult>;
    /** 老 CLI 连接串一键解析导入（兼容 Tools.js:10-31）。 */
    importLegacy: (connStr: string, alias?: string) => Promise<NodeMeta>;
  };
  history: {
    list: () => Promise<HistoryEntry[]>;
    append: (entry: HistoryEntry) => Promise<HistoryEntry[]>;
    clear: () => Promise<boolean>;
  };
  /** M3：连通测试直收 {node, secret}（nodes.test 按 id 走 vault，语义相同）。 */
  conn: {
    test: (node: NodeMeta, secret?: SecretBundle) => Promise<ConnTestResult>;
  };
  compare: {
    run: (req: CompareRequest) => Promise<CompareResult>;
    /** 取消进行中的数据拉取（AbortSignal，主进程侧中断分页循环）。 */
    cancel: () => Promise<boolean>;
    /** 订阅数据对比进度（返回取消订阅函数）。 */
    onProgress: (cb: (msg: CompareProgressEvent) => void) => () => void;
  };
  /**
   * 生产 Preflight v1：对已 diff 出的 DDL 项跑只读采集（information_schema /
   * SHOW GRANTS / 复制状态等）与在线 DDL 规则评估，返回 JSON + Markdown 报告文本。
   * 只读、不落盘、不执行 SQL；落盘统一走 file.save（kind:'bundle'）。
   */
  preflight: {
    run: (req: PreflightRequest) => Promise<PreflightExportResult>;
    /**
     * 多次 preflight 历史对比（10-04-history-diff）：独立历史视图的数据通道。
     * 写入只发生在 runPreflight 成功后；此处仅读/清。diff 由 renderer 侧
     * src-core/preflight-history 的 diffPreflight 纯函数计算，不走 IPC。
     */
    history: {
      list: () => Promise<PreflightHistoryEntry[]>;
      get: (id: string) => Promise<PreflightHistoryEntry>;
      clear: () => Promise<boolean>;
    };
  };
  data: {
    /** A/B 表清单（表映射下拉选项）。 */
    tables: (aId: string, bId: string) => Promise<DataTableLists>;
  };
  /**
   * P1-2 离线 Schema 快照：本地 `userData/snapshots/` 持久化（无秘密，不自动上传）。
   * list 返回轻量 meta + 损坏文件计数；get 返回完整快照；import 不覆盖现有快照。
   */
  snapshots: {
    list: () => Promise<SnapshotListResult>;
    get: (id: string) => Promise<SchemaSnapshot>;
    capture: (input: SnapshotCaptureInput) => Promise<SchemaSnapshot>;
    rename: (id: string, name: string) => Promise<SchemaSnapshot>;
    remove: (id: string) => Promise<boolean>;
    import: (doc: unknown) => Promise<SchemaSnapshot>;
  };
  sql: {
    format: (sql: string, engine?: Engine) => Promise<string>;
    copy: (text: string) => Promise<boolean>;
  };
  file: {
    /**
     * 导出落盘唯一通道：弹系统对话框让用户自选目录/文件名。
     * 单文件走「另存为」，多文件（报告 JSON+MD）走「选目录」一次写完。
     * 返回真实落盘路径；用户取消返回 `{ status: 'canceled' }`（不是错误）。
     */
    save: (request: SaveRequest) => Promise<SaveResult>;
  };
  app: {
    /** 应用版本（package.json version，审查报告头部用）。 */
    version: () => Promise<string>;
    /** 打开白名单内的外部链接（仅 https://github.com/CR903/SqlDiff*）；非法 URL 返回 false。 */
    openExternal: (url: string) => Promise<boolean>;
  };
  /**
   * 配置同步（GitHub 私有 Gist）：token 仅由渲染层输入一次交主进程加密保存，
   * 状态/日志/返回值永不回传 token/口令/秘密；节点秘密仅主进程经 Vault 读写。
   */
  sync: {
    status: () => Promise<SyncStatus>;
    testConnection: (input?: SyncTestInput) => Promise<SyncTestResult>;
    configure: (input: SyncConfigureInput) => Promise<SyncStatus>;
    disconnect: () => Promise<void>;
    run: (input: SyncRunInput) => Promise<SyncRunResult>;
    logs: () => Promise<SyncLogEntry[]>;
    clearLogs: () => Promise<void>;
    /** 订阅主进程状态推送（syncing/lastSyncAt/lastError 等）；返回取消订阅函数。 */
    onStatus: (cb: (status: SyncStatus) => void) => () => void;
  };
  /**
   * 检查更新与更新管理（主进程负责网络/下载/安装/偏好/定时器）：
   * 渲染层只经这些方法交互，不直接请求 GitHub、不打开任意 URL；
   * 状态经 `update.state` 推送，订阅返回取消函数。
   */
  update: {
    getState: () => Promise<UpdateSnapshot>;
    check: (input?: { manual?: boolean }) => Promise<UpdateSnapshot>;
    download: () => Promise<UpdateSnapshot>;
    install: () => Promise<boolean>;
    setPrefs: (patch: UpdatePrefsPatch) => Promise<UpdatePrefs>;
    openRelease: () => Promise<boolean>;
    onState: (cb: (snapshot: UpdateSnapshot) => void) => () => void;
  };
}

const api: SqlDiffApi = {
  nodes: {
    list: () => ipcRenderer.invoke('nodes.list') as Promise<NodeMeta[]>,
    create: (input: NodeCreateInput) => ipcRenderer.invoke('nodes.create', input) as Promise<NodeMeta>,
    update: (input: NodeUpdateInput) => ipcRenderer.invoke('nodes.update', input) as Promise<NodeMeta>,
    remove: (id: string) => ipcRenderer.invoke('nodes.delete', id) as Promise<boolean>,
    test: (id: string) => ipcRenderer.invoke('nodes.test', id) as Promise<ConnTestResult>,
    export: () => ipcRenderer.invoke('nodes.export') as Promise<ExportJSON>,
    exportDbeaver: (ids: string[]) =>
      ipcRenderer.invoke('nodes.export-dbeaver', ids) as Promise<DBeaverExportResult>,
    exportDatagrip: (ids: string[]) =>
      ipcRenderer.invoke('nodes.export-datagrip', ids) as Promise<DatagripExportResult>,
    import: (doc: ExportJSON) => ipcRenderer.invoke('nodes.import', doc) as Promise<NodesImportResult>,
    importLegacy: (connStr: string, alias?: string) =>
      ipcRenderer.invoke('nodes.import-legacy', connStr, alias) as Promise<NodeMeta>,
  },
  history: {
    list: () => ipcRenderer.invoke('history.list') as Promise<HistoryEntry[]>,
    append: (entry: HistoryEntry) => ipcRenderer.invoke('history.append', entry) as Promise<HistoryEntry[]>,
    clear: () => ipcRenderer.invoke('history.clear') as Promise<boolean>,
  },
  conn: {
    test: (node: NodeMeta, secret?: SecretBundle) =>
      ipcRenderer.invoke('conn.test', { node, secret }) as Promise<ConnTestResult>,
  },
  compare: {
    run: (req: CompareRequest) => ipcRenderer.invoke('compare.run', req) as Promise<CompareResult>,
    cancel: () => ipcRenderer.invoke('compare.cancel') as Promise<boolean>,
    onProgress: (cb: (msg: CompareProgressEvent) => void) => {
      const handler = (_event: unknown, msg: CompareProgressEvent): void => cb(msg);
      ipcRenderer.on('compare.progress', handler as (...args: unknown[]) => void);
      return () => ipcRenderer.removeListener('compare.progress', handler as (...args: unknown[]) => void);
    },
  },
  preflight: {
    run: (req: PreflightRequest) =>
      ipcRenderer.invoke('preflight:run', req) as Promise<PreflightExportResult>,
    history: {
      list: () =>
        ipcRenderer.invoke('preflight-history.list') as Promise<PreflightHistoryEntry[]>,
      get: (id: string) =>
        ipcRenderer.invoke('preflight-history.get', id) as Promise<PreflightHistoryEntry>,
      clear: () => ipcRenderer.invoke('preflight-history.clear') as Promise<boolean>,
    },
  },
  data: {
    tables: (aId: string, bId: string) =>
      ipcRenderer.invoke('data.tables', aId, bId) as Promise<DataTableLists>,
  },
  snapshots: {
    list: () => ipcRenderer.invoke('snapshots.list') as Promise<SnapshotListResult>,
    get: (id: string) => ipcRenderer.invoke('snapshots.get', id) as Promise<SchemaSnapshot>,
    capture: (input: SnapshotCaptureInput) =>
      ipcRenderer.invoke('snapshots.capture', input) as Promise<SchemaSnapshot>,
    rename: (id: string, name: string) =>
      ipcRenderer.invoke('snapshots.rename', id, name) as Promise<SchemaSnapshot>,
    remove: (id: string) => ipcRenderer.invoke('snapshots.delete', id) as Promise<boolean>,
    import: (doc: unknown) => ipcRenderer.invoke('snapshots.import', doc) as Promise<SchemaSnapshot>,
  },
  sql: {
    format: (sql: string, engine?: Engine) =>
      ipcRenderer.invoke('sql.format', sql, engine) as Promise<string>,
    copy: (text: string) => ipcRenderer.invoke('sql.copy', text) as Promise<boolean>,
  },
  file: {
    save: (request: SaveRequest) => ipcRenderer.invoke('file.save', request) as Promise<SaveResult>,
  },
  app: {
    version: () => ipcRenderer.invoke('app.version') as Promise<string>,
    openExternal: (url: string) =>
      ipcRenderer.invoke('app.open-external', url) as Promise<boolean>,
  },
  sync: {
    status: () => ipcRenderer.invoke('sync.status') as Promise<SyncStatus>,
    testConnection: (input?: SyncTestInput) =>
      ipcRenderer.invoke('sync.testConnection', input) as Promise<SyncTestResult>,
    configure: (input: SyncConfigureInput) =>
      ipcRenderer.invoke('sync.configure', input) as Promise<SyncStatus>,
    disconnect: () => ipcRenderer.invoke('sync.disconnect') as Promise<void>,
    run: (input: SyncRunInput) => ipcRenderer.invoke('sync.run', input) as Promise<SyncRunResult>,
    logs: () => ipcRenderer.invoke('sync.logs') as Promise<SyncLogEntry[]>,
    clearLogs: () => ipcRenderer.invoke('sync.clearLogs') as Promise<void>,
    onStatus: (cb: (status: SyncStatus) => void) => {
      const handler = (_event: unknown, status: SyncStatus): void => cb(status);
      ipcRenderer.on('sync.status', handler as (...args: unknown[]) => void);
      return () =>
        ipcRenderer.removeListener('sync.status', handler as (...args: unknown[]) => void);
    },
  },
  update: {
    getState: () => ipcRenderer.invoke('update.get-state') as Promise<UpdateSnapshot>,
    check: (input?: { manual?: boolean }) =>
      ipcRenderer.invoke('update.check', input ?? { manual: false }) as Promise<UpdateSnapshot>,
    download: () => ipcRenderer.invoke('update.download') as Promise<UpdateSnapshot>,
    install: () => ipcRenderer.invoke('update.install') as Promise<boolean>,
    setPrefs: (patch: UpdatePrefsPatch) =>
      ipcRenderer.invoke('update.set-prefs', patch) as Promise<UpdatePrefs>,
    openRelease: () => ipcRenderer.invoke('update.open-release') as Promise<boolean>,
    onState: (cb: (snapshot: UpdateSnapshot) => void) => {
      const handler = (_event: unknown, snapshot: UpdateSnapshot): void => cb(snapshot);
      ipcRenderer.on('update.state', handler as (...args: unknown[]) => void);
      return () =>
        ipcRenderer.removeListener('update.state', handler as (...args: unknown[]) => void);
    },
  },
};

contextBridge.exposeInMainWorld('sqldiff', api);

declare global {
  interface Window {
    sqldiff: SqlDiffApi;
  }
}
