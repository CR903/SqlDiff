import { create } from 'zustand';
import type {
  CompareRequest,
  CompareSource,
  CompareStats,
  CompareVisibility,
  ConnTestResult,
  DataTablePair,
  DataTableStatus,
  DiffItem,
  ExportJSON,
  HistoryEntry,
  NodeGroup,
  NodeMeta,
  ResultSource,
  SecretBundle,
  StructureCoverage,
} from '../src-core/types';
import type {
  SchemaSnapshot,
  SnapshotCaptureInput,
  SnapshotMeta,
} from '../src-core/snapshot';
import {
  SNAPSHOT_NO_DATA_MESSAGE,
  compareSourceOfSlot,
  requestHasSnapshot,
  serializeSnapshot,
  snapshotLabel,
  snapshotMetaOf,
  type CompareSlotKind,
} from '../src-core/snapshot';
import type { PreflightReport } from '../src-core/preflight-types';
import { getSummary } from '../src-core/preflight';
import { sanitizeIpcError } from '../src-core/ipc-error';
import { crossEngineMessage, isSameEngine, resolveEngine, type Engine } from '../src-core/engine';
import {
  DEFAULT_NODE_GROUP,
  attachGroupsToExportDoc,
  extractGroupsFromExportDoc,
  isNodeInGroup,
  mergeImportedNodeGroups,
  moveNodeInGroupOrder,
  orderedNodeIdsForGroup,
  parseStoredNodeGroups,
  parseStoredNodeOrder,
  reconcileNodeGroups,
  removeNodeGroup as removeNodeGroupFromConfig,
  resolveNodeGroup,
  serializeStoredNodeGroups,
  serializeStoredNodeOrder,
  upsertNodeGroup,
  type NodeDropPosition,
  type NodeGroupOrder,
  type SaveNodeGroupInput,
  type SaveNodeGroupResult,
} from '../src-core/node-groups';
import {
  defaultScenarios,
  duplicateScenario as duplicateScenarioOf,
  parseStoredScenarios,
  parseStoredSelectedScenarioIds,
  requiredScopesForScenarios,
  resolveSelectedScenarioIds,
  serializeSelectedScenarioIds,
  serializeStoredScenarios,
  type Scenario,
} from '../src-core/scenario';
import {
  DEFAULT_BATCH_ROWS,
  DEFAULT_INSERT_BATCH,
  DEFAULT_ROW_THRESHOLD,
  MAX_BATCH_ROWS,
  MAX_INSERT_BATCH,
  MAX_ROW_THRESHOLD,
  MIN_BATCH_ROWS,
  MIN_INSERT_BATCH,
  MIN_ROW_THRESHOLD,
  normalizeBatchRows,
  normalizeInsertBatch,
  normalizeRowThreshold,
} from '../src-core/data-options';
import type {
  DataTableLists,
  DBeaverExportResult,
  DatagripExportResult,
  NodeCreateInput,
  SqlDiffApi,
  UpdatePrefsPatch,
  UpdateSnapshot,
} from '../src-main/preload';
import type {
  LocalSyncInput,
  LocalSyncSnapshot,
  SyncConfigureInput,
  SyncLogEntry,
  SyncRunMode,
  SyncRunResult,
  SyncStatus,
  SyncTestInput,
  SyncTestResult,
} from '../src-core/sync';
import {
  defaultAppearance,
  normalizeAccentColor,
  normalizeThemeMode,
  type Appearance,
  type ThemeMode,
} from '../src-core/appearance';
import {
  applyAppearanceToDom,
  loadAppearance,
  persistAppearance,
  systemPrefersDark as readSystemPrefersDark,
} from './appearance';
import { runDemoCompare } from './demo';

export type LeftTab = 'all' | 'hist' | 'mine' | 'fav';
export type SlotId = 'A' | 'B';

const LAST_COMBO_KEY = 'sqldiff.lastCombo';
const SCENARIOS_KEY = 'sqldiff.scenarios.v1';
const SELECTED_SCENARIOS_KEY = 'sqldiff.selectedScenarios.v1';
const NODE_GROUPS_KEY = 'sqldiff.nodeGroups.v1';
const NODE_ORDER_KEY = 'sqldiff.nodeOrder.v1';

function meta(
  id: string,
  alias: string,
  host: string,
  database: string,
  extra: Partial<NodeMeta> = {},
): NodeMeta {
  return {
    id,
    alias,
    host,
    port: 3306,
    user: 'root',
    database,
    ssh: { enabled: false, host: '', port: 22, user: '', authType: 'password' },
    createdAt: new Date().toISOString(),
    ...extra,
  };
}

// 无后端（Vite 直开）时的种子，仅用于展示三栏结构；有 IPC 时会被 nodes.list 覆盖。
const seedNodes: NodeMeta[] = [
  meta('n-prod', 'prod-主库', '10.0.1.12', 'shop', {
    group: '生产',
    tags: ['prod'],
    star: true,
    useCount: 42,
  }),
  meta('n-staging', 'staging-验证库', '10.0.2.8', 'shop', {
    group: '预发',
    tags: ['staging'],
    useCount: 27,
  }),
  meta('n-dev', '本地-dev', '127.0.0.1', 'shop_dev', {
    group: '本地',
    star: true,
    useCount: 15,
  }),
];

function getIpc(): SqlDiffApi | null {
  try {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as { sqldiff?: SqlDiffApi };
    return w.sqldiff ?? null;
  } catch {
    return null;
  }
}

function readLastCombo(): { aId: string | null; bId: string | null } {
  try {
    const raw = localStorage.getItem(LAST_COMBO_KEY);
    if (!raw) return { aId: null, bId: null };
    const parsed = JSON.parse(raw) as { aId?: unknown; bId?: unknown };
    return {
      aId: typeof parsed.aId === 'string' ? parsed.aId : null,
      bId: typeof parsed.bId === 'string' ? parsed.bId : null,
    };
  } catch {
    return { aId: null, bId: null };
  }
}

function writeLastCombo(aId: string | null, bId: string | null): void {
  try {
    localStorage.setItem(LAST_COMBO_KEY, JSON.stringify({ aId, bId }));
  } catch {
    // 离线存储失败不阻塞。
  }
}

function readStoredScenarios(): Scenario[] {
  try {
    const parsed = parseStoredScenarios(localStorage.getItem(SCENARIOS_KEY));
    return parsed ?? defaultScenarios();
  } catch {
    return defaultScenarios();
  }
}

function writeStoredScenarios(scenarios: Scenario[]): void {
  try {
    localStorage.setItem(SCENARIOS_KEY, serializeStoredScenarios(scenarios));
  } catch {
    // 离线存储失败不阻塞。
  }
}

function readStoredSelectedIds(scenarios: Scenario[]): string[] {
  try {
    const parsed = parseStoredSelectedScenarioIds(localStorage.getItem(SELECTED_SCENARIOS_KEY));
    return resolveSelectedScenarioIds(parsed, scenarios);
  } catch {
    // 读取失败按「未存过」处理，与首次启动默认（不含纯数据场景）保持一致。
    return resolveSelectedScenarioIds(null, scenarios);
  }
}

function writeStoredSelectedIds(ids: string[]): void {
  try {
    localStorage.setItem(SELECTED_SCENARIOS_KEY, serializeSelectedScenarioIds(ids));
  } catch {
    // 离线存储失败不阻塞。
  }
}

function readStoredNodeGroups(nodes: NodeMeta[]): NodeGroup[] {
  try {
    return parseStoredNodeGroups(localStorage.getItem(NODE_GROUPS_KEY), nodes);
  } catch {
    return parseStoredNodeGroups(null, nodes);
  }
}

function writeStoredNodeGroups(groups: NodeGroup[]): void {
  try {
    localStorage.setItem(NODE_GROUPS_KEY, serializeStoredNodeGroups(groups));
  } catch {
    // 离线存储失败不阻塞。
  }
}

function readStoredNodeOrder(): NodeGroupOrder {
  try {
    return parseStoredNodeOrder(localStorage.getItem(NODE_ORDER_KEY));
  } catch {
    return {};
  }
}

function writeStoredNodeOrder(order: NodeGroupOrder): void {
  try {
    localStorage.setItem(NODE_ORDER_KEY, serializeStoredNodeOrder(order));
  } catch {
    // 离线存储失败不阻塞。
  }
}

// 自动同步调度（renderer）：防抖 2s、最小间隔 10s、失败退避 30s、单飞 + pending 补跑。
const SYNC_DEBOUNCE_MS = 2000;
const SYNC_MIN_INTERVAL_MS = 10_000;
const SYNC_RETRY_BACKOFF_MS = 30_000;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncRetryAfter = 0;
let syncPendingAuto = false;
let syncInFlight = false;

const initialScenarios = readStoredScenarios();
const initialSelectedScenarioIds = readStoredSelectedIds(initialScenarios);
const initialNodeGroups = readStoredNodeGroups(seedNodes);
const initialNodeOrder = readStoredNodeOrder();
const initialAppearance = loadAppearance();
const initialSystemPrefersDark = readSystemPrefersDark();
// 首次启动（含预览模式）即持久化归一化分组，确保分组 id 跨刷新稳定（折叠状态按 id 记忆）。
writeStoredNodeGroups(initialNodeGroups);

/** 对比时的场景快照（避免对比后切场景/改规则，旧差异结果被立刻套到新场景上）。 */
function snapshotScenarios(scenarios: Scenario[]): Scenario[] {
  return scenarios.map((s) => ({
    id: s.id,
    name: s.name,
    enabled: s.enabled,
    rules: s.rules.map((r) => ({ ...r })),
  }));
}

/** 数据逐表状态 -> 中文（进度条文本用）。 */
function tableStatusText(status: string): string {
  if (status === 'running') return '对比中';
  if (status === 'done') return '完成';
  if (status === 'skipped') return '跳过（无可用行身份）';
  if (status === 'error') return '失败';
  if (status === 'confirm-needed') return '超阈待确认';
  return status;
}

interface DesktopState {
  /** 节点库 */
  nodes: NodeMeta[];
  /** 节点分组定义（renderer localStorage 持久化；含颜色，无秘密） */
  nodeGroups: NodeGroup[];
  /** 组内节点顺序（renderer localStorage 持久化；按分组 id 存节点 id 列表，无秘密） */
  nodeOrder: NodeGroupOrder;
  nodesLoading: boolean;
  /** 对比历史（新→旧，最多 20 条） */
  history: HistoryEntry[];
  leftTab: LeftTab;
  nodeKeyword: string;
  /** 对比槽 A/B（存节点 id；节点来源路径保持原语义） */
  slotA: string | null;
  slotB: string | null;
  /** A/B 槽来源类型（node=实时节点 / snapshot=离线快照）与快照 id。 */
  slotKindA: CompareSlotKind;
  slotKindB: CompareSlotKind;
  slotSnapA: string | null;
  slotSnapB: string | null;
  /** 离线 Schema 快照列表轻量 meta（主进程 IPC；仅内存缓存，不进 localStorage）。 */
  snapshots: SnapshotMeta[];
  /** 损坏/高版本导致无法列出的快照文件数（列表返回；列表为空时给提示）。 */
  snapshotsCorruptCount: number;
  snapshotsLoading: boolean;
  /** 场景配置（可增删改；localStorage 持久化，仅名称/规则，无秘密）。 */
  scenarios: Scenario[];
  /** 当前选中的场景 id（多选；驱动下一次对比范围与场景勾选）。 */
  selectedScenarioIds: string[];
  /** 上次对比时实际选中的场景 id 快照（任务板只展示这些场景的脚本）。 */
  comparedScenarioIds: string[];
  /** 上次对比时的场景规则快照（对比后编辑规则不立即改写已有任务卡）。 */
  comparedScenarios: Scenario[];
  tableFilter: string;
  /** 数据表映射（同名自动 + 手动改 B 下拉；空则服务端按同名交集跑）。 */
  dataPairs: DataTablePair[];
  /** A/B 表清单（映射下拉选项，载入后填充）。 */
  dataLists: DataTableLists;
  dataListsLoading: boolean;
  /** 逐表状态行（待比/进行中/完成/跳过/失败/待确认）。 */
  dataStatus: DataTableStatus[];
  /** 超阈大表已二次确认（重跑时透传 dataOptions.confirmOverThreshold）。 */
  confirmDataThreshold: boolean;
  /** 数据对比可调参数（R2：分页批量 / 行阈值 / INSERT 分批，非法越界回落默认+toast）。 */
  dataBatchRows: number;
  dataThreshold: number;
  dataInsertBatch: number;
  items: DiffItem[];
  /** 上次结果的差异统计（manifest 导出用；与 items 同批替换）。 */
  stats: CompareStats | null;
  /** 上次真实成功比较的请求（审查报告导出用）；demo/失败路径清空。 */
  lastCompareRequest: CompareRequest | null;
  /**
   * 按任务卡保存的 Preflight 结果（key = `${scenarioId}:${ruleId}`）。
   * 仅内存、不落盘；新对比/场景规则变更时清空，避免旧报告错位。
   */
  preflightResults: Record<string, PreflightReport>;
  /** 正在运行 Preflight 的任务卡 key（null = 无运行中）。 */
  preflightRunningKey: string | null;
  /** 对比进度 */
  comparing: boolean;
  progress: string;
  progressPct: number;
  /** 上次组合描述（记忆上次组合） */
  lastComboText: string;
  /**
   * 上次结果来源（real=主进程真实比较 / demo=本地示例降级）；null=尚无结果。
   * 常驻状态行渲染，不依赖 toast。缺省视为 real 与 core 契约一致。
   */
  resultSource: ResultSource | null;
  /** 上次结果的结构覆盖报告；null=未采集（demo 路径不产出）。 */
  coverage: StructureCoverage | null;
  /**
   * 上次结果的比较范围报告（授权盲区）；null=未采集（demo 路径不产出）。
   * 描述跨栏结果，故入 Zustand；明细展开态是 renderer-only，归 App 局部 useState。
   */
  visibility: CompareVisibility | null;
  /**
   * 真实比较失败的显式错误态（已 sanitize 的中文原因）；null=无错误。
   * 非 no-ipc 的失败不再回填示例数据，结果列表清空并展示此原因。
   */
  resultError: string | null;
  /** toast 轻提示 */
  toast: string | null;
  /** 外观偏好：主题模式 + 强调色（renderer localStorage 持久化，无秘密）。 */
  appearance: Appearance;
  /** 系统 prefers-color-scheme 当前是否偏好深色（system 模式解析依据）。 */
  systemPrefersDark: boolean;
  setLeftTab: (t: LeftTab) => void;
  setNodeKeyword: (kw: string) => void;
  assignNode: (id: string) => void;
  setSlot: (which: SlotId, id: string | null) => void;
  swapSlots: () => void;
  clearSlots: () => void;
  /** 切换 A/B 槽来源类型（节点 / 快照）；另一侧保持不变。 */
  setSlotKind: (which: SlotId, kind: CompareSlotKind) => void;
  /** 选择快照作为 A/B 来源（同时切到 snapshot 模式）。 */
  setSlotSnapshot: (which: SlotId, id: string | null) => void;
  /** 刷新快照列表（IPC；预览模式无后端时静默保持空列表）。 */
  refreshSnapshots: () => Promise<void>;
  createSnapshot: (input: SnapshotCaptureInput) => Promise<SchemaSnapshot>;
  renameSnapshot: (id: string, name: string) => Promise<SchemaSnapshot>;
  removeSnapshot: (id: string) => Promise<boolean>;
  importSnapshotDoc: (doc: unknown) => Promise<SchemaSnapshot>;
  /** 读取完整快照并序列化为导出 JSON（走 IPC get；不含任何秘密）。 */
  exportSnapshotJson: (id: string) => Promise<string>;
  /** 场景选择开关（多选；写 localStorage）。 */
  toggleScenarioSelected: (id: string) => void;
  setSelectedScenarioIds: (ids: string[]) => void;
  /** 保存场景（按 id upsert；写 localStorage 并清空按卡 Preflight 结果）。 */
  saveScenario: (scenario: Scenario) => void;
  /** 启用/停用场景：停用会移出当前选中集合，不显示在对比场景区。 */
  setScenarioEnabled: (id: string, enabled: boolean) => void;
  /** 复制场景（新 id / 新规则 id；选中副本）。 */
  duplicateScenarioById: (id: string) => void;
  removeScenario: (id: string) => void;
  /** 恢复内置默认场景并全选。 */
  resetScenarios: () => void;
  setTableFilter: (v: string) => void;
  setDataPairs: (pairs: DataTablePair[]) => void;
  setDataPairB: (index: number, b: string) => void;
  removeDataPair: (index: number) => void;
  addDataPair: (a: string, b: string) => void;
  setConfirmDataThreshold: (v: boolean) => void;
  /** 数据可调参数 setters（接受输入框字符串；非法/越界回落默认并 toast）。 */
  setDataBatchRows: (v: unknown) => void;
  setDataThreshold: (v: unknown) => void;
  setDataInsertBatch: (v: unknown) => void;
  refreshDataTables: () => Promise<void>;
  setToast: (msg: string | null) => void;
  toggleStar: (id: string) => void;
  refreshNodes: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  runCompare: () => Promise<void>;
  cancelCompare: () => Promise<void>;
  /**
   * 按任务卡运行 Preflight：只把该卡的表级 DDL 项传给主进程，结果写入 preflightResults[cardKey]。
   * 失败时写 toast，不 throw。v1 只处理表级 DDL 项（objectType === 'table'）。
   */
  runPreflight: (cardKey: string, cardItems: DiffItem[]) => Promise<void>;
  /** 新增 / 编辑节点（secret 为空表示不改动密钥；新建时可留空）。无主进程时抛错。 */
  saveNode: (input: NodeCreateInput, editingId?: string | null) => Promise<NodeMeta>;
  removeNode: (id: string) => Promise<void>;
  testNode: (id: string) => Promise<ConnTestResult>;
  /** 表单免保存测试：直收 {node, secret} 走 conn.test，不写 vault。 */
  testDraft: (node: NodeMeta, secret?: SecretBundle) => Promise<ConnTestResult>;
  exportDoc: () => Promise<ExportJSON>;
  exportDbeaver: (ids: string[]) => Promise<DBeaverExportResult>;
  exportDatagrip: (ids: string[]) => Promise<DatagripExportResult>;
  importDoc: (doc: ExportJSON) => Promise<number>;
  /** 新增/编辑分组；重命名会同步更新归属节点，失败不改动分组。 */
  saveNodeGroup: (input: SaveNodeGroupInput) => Promise<SaveNodeGroupResult>;
  /** 删除分组（默认分组拒绝）；其下节点清空 group 回落默认分组。 */
  removeNodeGroup: (id: string) => Promise<boolean>;
  /** 合并导入分组（同名更新颜色、新分组追加），返回合并后的分组列表。 */
  importNodeGroups: (groups: NodeGroup[]) => NodeGroup[];
  /** 拖拽移动节点到分组 / 组内排序；跨组同步 nodes.update，失败回滚并提示。 */
  moveNodeToGroup: (
    nodeId: string,
    targetGroupId: string,
    targetNodeId?: string | null,
    position?: NodeDropPosition,
  ) => Promise<boolean>;
  /** 切换主题模式（写 localStorage + 立即应用到 DOM）。 */
  setThemeMode: (mode: ThemeMode) => void;
  /** 设置强调色（归一化，非法值回退默认蓝；写 localStorage + 立即应用 DOM）。 */
  setAccent: (accent: string) => void;
  /** 整体应用外部/同步结果的外观（值相同不写）。 */
  setAppearance: (next: Appearance) => void;
  /** 更新系统深色偏好（仅 system 模式下重新应用 DOM，不写 localStorage）。 */
  setSystemPrefersDark: (prefersDark: boolean) => void;
  /** 配置同步状态（主进程 sync.status；null = 尚未读取或预览模式无 IPC）。 */
  syncStatus: SyncStatus | null;
  /** 配置同步日志（最近 100 条，新 → 旧；设置页展示最近 20 条）。 */
  syncLogs: SyncLogEntry[];
  /** 手动/自动同步执行中（UI 禁用按钮用；主进程另有单飞锁）。 */
  syncBusy: boolean;
  refreshSyncStatus: () => Promise<void>;
  setSyncStatus: (status: SyncStatus) => void;
  testSyncConnection: (input?: SyncTestInput) => Promise<SyncTestResult>;
  configureSync: (input: SyncConfigureInput) => Promise<SyncStatus>;
  disconnectSync: () => Promise<void>;
  /** 执行同步（bidirectional | push | pull）；silent 用于自动同步（不弹 toast）。 */
  runSync: (mode: SyncRunMode, opts?: { silent?: boolean }) => Promise<SyncRunResult | null>;
  clearSyncLogs: () => Promise<void>;
  /** 应用启动后调用：读取状态，已在配置且 autoSync 时执行一次双向同步。 */
  runStartupSync: () => Promise<void>;
  /** 检查更新快照（主进程 update.get-state / update.state 推送；null = 尚未读取或预览模式）。 */
  updateSnapshot: UpdateSnapshot | null;
  /** 更新提示弹窗开关（renderer-only UI 状态；顶部按钮/设置页均可打开）。 */
  updateDialogOpen: boolean;
  setUpdateDialogOpen: (open: boolean) => void;
  setUpdateSnapshot: (snapshot: UpdateSnapshot) => void;
  refreshUpdateState: () => Promise<void>;
  /** 手动/自动检查更新；手动检查有新版时自动打开更新提示弹窗，已最新/失败写 toast。 */
  checkUpdate: (opts?: { manual?: boolean }) => Promise<UpdateSnapshot | null>;
  /** 下载并安装：updater 走应用内下载；download 模式下载完成后自动打开安装包。 */
  downloadUpdate: () => Promise<void>;
  /** 安装/打开已下载的更新（updater→quitAndInstall，download→openPath）。 */
  installUpdate: () => Promise<boolean>;
  setUpdatePrefs: (patch: UpdatePrefsPatch) => Promise<void>;
  openReleasePage: () => Promise<void>;
}

/**
 * 应用同步返回的合并结果快照：直接写 localStorage/state（不经过会触发自动同步的公开动作，
 * 避免"应用结果 → 再次调度同步"的无意义循环）。
 */
function applySyncSnapshotToStore(snapshot: LocalSyncSnapshot, nodesChanged: boolean): void {
  const current = useDesktopStore.getState();
  // nodes 已由主进程合并写回时，current.nodes 尚未刷新，不能用它 reconcile：
  // 否则远端删除分组后，本地旧节点仍引用旧分组名，会把已删除的分组重新“复活”。
  const groups = reconcileNodeGroups(snapshot.nodeGroups, nodesChanged ? [] : current.nodes);
  const groupsChanged = JSON.stringify(groups) !== JSON.stringify(current.nodeGroups);
  if (groupsChanged) writeStoredNodeGroups(groups);

  const scenarios = snapshot.scenarios;
  const scenariosChanged = JSON.stringify(scenarios) !== JSON.stringify(current.scenarios);
  if (scenariosChanged) writeStoredScenarios(scenarios);

  const selected = snapshot.selectedScenarioIds;
  const selectedChanged = JSON.stringify(selected) !== JSON.stringify(current.selectedScenarioIds);
  if (selectedChanged) writeStoredSelectedIds(selected);

  const nextAppearance: Appearance = {
    themeMode: normalizeThemeMode(snapshot.appearance?.themeMode),
    accent: normalizeAccentColor(snapshot.appearance?.accent),
  };
  const appearanceChanged =
    nextAppearance.themeMode !== current.appearance.themeMode ||
    nextAppearance.accent !== current.appearance.accent;
  if (appearanceChanged) {
    persistAppearance(nextAppearance);
    applyAppearanceToDom(nextAppearance, current.systemPrefersDark);
  }

  useDesktopStore.setState({
    ...(groupsChanged ? { nodeGroups: groups } : {}),
    ...(scenariosChanged ? { scenarios } : {}),
    ...(selectedChanged ? { selectedScenarioIds: selected } : {}),
    ...(scenariosChanged || selectedChanged || appearanceChanged
      ? { preflightResults: {}, preflightRunningKey: null }
      : {}),
    ...(appearanceChanged ? { appearance: nextAppearance } : {}),
  });

  if (nodesChanged) {
    void useDesktopStore
      .getState()
      .refreshNodes()
      .catch(() => undefined);
  }
}

function scheduleAutoSync(delay: number = SYNC_DEBOUNCE_MS): void {
  const api = getIpc();
  if (!api?.sync) return;
  if (syncTimer) clearTimeout(syncTimer);
  const wait = Math.max(0, delay);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void runScheduledSync();
  }, wait);
}

async function runScheduledSync(): Promise<void> {
  const api = getIpc();
  if (!api?.sync) return;
  let status = useDesktopStore.getState().syncStatus;
  if (!status) {
    await useDesktopStore.getState().refreshSyncStatus();
    status = useDesktopStore.getState().syncStatus;
  }
  if (!status?.configured || !status.autoSync) return;
  if (status.syncing || useDesktopStore.getState().syncBusy || syncInFlight) {
    syncPendingAuto = true;
    return;
  }
  const now = Date.now();
  if (now < syncRetryAfter) {
    scheduleAutoSync(syncRetryAfter - now);
    return;
  }
  const lastAt = status.lastSyncAt ? Date.parse(status.lastSyncAt) : NaN;
  if (Number.isFinite(lastAt) && now - lastAt < SYNC_MIN_INTERVAL_MS) {
    scheduleAutoSync(SYNC_MIN_INTERVAL_MS - (now - lastAt));
    return;
  }
  await useDesktopStore.getState().runSync('bidirectional', { silent: true });
}

export const useDesktopStore = create<DesktopState>()((set, get) => ({
  nodes: seedNodes,
  nodeGroups: initialNodeGroups,
  nodeOrder: initialNodeOrder,
  nodesLoading: false,
  history: [],
  leftTab: 'all',
  nodeKeyword: '',
  slotA: null,
  slotB: null,
  slotKindA: 'node',
  slotKindB: 'node',
  slotSnapA: null,
  slotSnapB: null,
  snapshots: [],
  snapshotsCorruptCount: 0,
  snapshotsLoading: false,
  scenarios: initialScenarios,
  selectedScenarioIds: initialSelectedScenarioIds,
  comparedScenarioIds: [],
  comparedScenarios: [],
  tableFilter: '',
  dataPairs: [],
  dataLists: { a: [], b: [] },
  dataListsLoading: false,
  dataStatus: [],
  confirmDataThreshold: false,
  dataBatchRows: DEFAULT_BATCH_ROWS,
  dataThreshold: DEFAULT_ROW_THRESHOLD,
  dataInsertBatch: DEFAULT_INSERT_BATCH,
  items: [],
  stats: null,
  lastCompareRequest: null,
  preflightResults: {},
  preflightRunningKey: null,
  comparing: false,
  progress: '',
  progressPct: 0,
  lastComboText: '',
  resultSource: null,
  coverage: null,
  visibility: null,
  resultError: null,
  toast: null,
  appearance: initialAppearance,
  systemPrefersDark: initialSystemPrefersDark,
  syncStatus: null,
  syncLogs: [],
  syncBusy: false,
  updateSnapshot: null,
  updateDialogOpen: false,
  setLeftTab: (t) => set({ leftTab: t }),
  setNodeKeyword: (kw) => set({ nodeKeyword: kw }),
  assignNode: (id) =>
    set((s) => {
      const hasA = s.slotKindA === 'node' ? !!s.slotA : !!s.slotSnapA;
      const hasB = s.slotKindB === 'node' ? !!s.slotB : !!s.slotSnapB;
      const next: Partial<DesktopState> = !hasA
        ? { slotA: id, slotKindA: 'node' }
        : !hasB
          ? { slotB: id, slotKindB: 'node' }
          : s.slotKindA === 'node' && s.slotA === id
            ? {}
            : { slotB: id, slotKindB: 'node' };
      const kindA = next.slotKindA ?? s.slotKindA;
      const kindB = next.slotKindB ?? s.slotKindB;
      const aId = next.slotA !== undefined ? next.slotA : s.slotA;
      const bId = next.slotB !== undefined ? next.slotB : s.slotB;
      // 只有节点来源才写入上次组合；快照槽不携带节点 id（不把被隐藏的旧节点误记成组合）。
      writeLastCombo(
        kindA === 'node' ? (aId ?? null) : null,
        kindB === 'node' ? (bId ?? null) : null,
      );
      return next;
    }),
  setSlot: (which, id) =>
    set((s) => {
      const next: Partial<DesktopState> =
        which === 'A'
          ? { slotA: id, slotKindA: 'node' }
          : { slotB: id, slotKindB: 'node' };
      const aId = which === 'A' ? id : s.slotKindA === 'node' ? s.slotA : null;
      const bId = which === 'B' ? id : s.slotKindB === 'node' ? s.slotB : null;
      writeLastCombo(aId, bId);
      return next;
    }),
  swapSlots: () =>
    set((s) => {
      writeLastCombo(
        s.slotKindB === 'node' ? s.slotB : null,
        s.slotKindA === 'node' ? s.slotA : null,
      );
      return {
        slotA: s.slotB,
        slotB: s.slotA,
        slotSnapA: s.slotSnapB,
        slotSnapB: s.slotSnapA,
        slotKindA: s.slotKindB,
        slotKindB: s.slotKindA,
      };
    }),
  clearSlots: () => {
    writeLastCombo(null, null);
    set({
      slotA: null,
      slotB: null,
      slotKindA: 'node',
      slotKindB: 'node',
      slotSnapA: null,
      slotSnapB: null,
    });
  },
  setSlotKind: (which, kind) =>
    set(which === 'A' ? { slotKindA: kind } : { slotKindB: kind }),
  setSlotSnapshot: (which, id) =>
    set(
      which === 'A'
        ? { slotKindA: 'snapshot' as CompareSlotKind, slotSnapA: id }
        : { slotKindB: 'snapshot' as CompareSlotKind, slotSnapB: id },
    ),

  refreshSnapshots: async () => {
    const api = getIpc();
    if (!api?.snapshots) return;
    set({ snapshotsLoading: true });
    try {
      const res = await api.snapshots.list();
      const items = Array.isArray(res?.items) ? res.items : [];
      const corruptCount = typeof res?.corruptCount === 'number' ? res.corruptCount : 0;
      set({ snapshots: items, snapshotsCorruptCount: corruptCount });
    } catch {
      // 后端不可用保留当前缓存列表（预览模式为空列表）。
    } finally {
      set({ snapshotsLoading: false });
    }
  },

  createSnapshot: async (input) => {
    const api = getIpc();
    if (!api?.snapshots) {
      throw new Error('当前为预览模式（无主进程），请在 Electron 中创建快照');
    }
    try {
      const created = await api.snapshots.capture(input);
      await get().refreshSnapshots();
      return created;
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  renameSnapshot: async (id, name) => {
    const api = getIpc();
    if (!api?.snapshots) {
      throw new Error('当前为预览模式（无主进程），请在 Electron 中重命名快照');
    }
    try {
      const updated = await api.snapshots.rename(id, name);
      const meta = snapshotMetaOf(updated);
      set((s) => ({
        snapshots: s.snapshots.map((m) => (m.id === updated.id ? meta : m)),
      }));
      return updated;
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  removeSnapshot: async (id) => {
    const api = getIpc();
    if (!api?.snapshots) {
      throw new Error('当前为预览模式（无主进程），请在 Electron 中删除快照');
    }
    try {
      const ok = await api.snapshots.remove(id);
      if (!ok) return false;
      set((s) => ({
        snapshots: s.snapshots.filter((m) => m.id !== id),
        slotSnapA: s.slotSnapA === id ? null : s.slotSnapA,
        slotSnapB: s.slotSnapB === id ? null : s.slotSnapB,
      }));
      return true;
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  importSnapshotDoc: async (doc) => {
    const api = getIpc();
    if (!api?.snapshots) {
      throw new Error('当前为预览模式（无主进程），请在 Electron 中导入快照');
    }
    try {
      const imported = await api.snapshots.import(doc);
      await get().refreshSnapshots();
      return imported;
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  exportSnapshotJson: async (id) => {
    const api = getIpc();
    if (!api?.snapshots) {
      throw new Error('当前为预览模式（无主进程），请在 Electron 中导出快照');
    }
    try {
      const snapshot = await api.snapshots.get(id);
      return serializeSnapshot(snapshot);
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },
  toggleScenarioSelected: (id) => {
    set((s) => {
      const next = s.selectedScenarioIds.includes(id)
        ? s.selectedScenarioIds.filter((x) => x !== id)
        : [...s.selectedScenarioIds, id];
      writeStoredSelectedIds(next);
      return { selectedScenarioIds: next };
    });
    scheduleAutoSync();
  },
  setSelectedScenarioIds: (ids) => {
    writeStoredSelectedIds(ids);
    set({ selectedScenarioIds: [...new Set(ids)] });
    scheduleAutoSync();
  },
  saveScenario: (scenario) => {
    set((s) => {
      const exists = s.scenarios.some((x) => x.id === scenario.id);
      const scenarios = exists
        ? s.scenarios.map((x) => (x.id === scenario.id ? scenario : x))
        : [...s.scenarios, scenario];
      let selectedScenarioIds = s.selectedScenarioIds;
      if (!scenario.enabled) {
        selectedScenarioIds = selectedScenarioIds.filter((x) => x !== scenario.id);
      } else if (!exists) {
        selectedScenarioIds = [...selectedScenarioIds, scenario.id];
      }
      writeStoredScenarios(scenarios);
      writeStoredSelectedIds(selectedScenarioIds);
      return {
        scenarios,
        selectedScenarioIds,
        preflightResults: {},
        preflightRunningKey: null,
      };
    });
    scheduleAutoSync();
  },
  setScenarioEnabled: (id, enabled) => {
    set((s) => {
      const scenarios = s.scenarios.map((x) => (x.id === id ? { ...x, enabled } : x));
      const selectedScenarioIds = enabled
        ? s.selectedScenarioIds
        : s.selectedScenarioIds.filter((x) => x !== id);
      writeStoredScenarios(scenarios);
      writeStoredSelectedIds(selectedScenarioIds);
      return {
        scenarios,
        selectedScenarioIds,
        preflightResults: {},
        preflightRunningKey: null,
      };
    });
    scheduleAutoSync();
  },
  duplicateScenarioById: (id) => {
    set((s) => {
      const src = s.scenarios.find((x) => x.id === id);
      if (!src) return {};
      const copy = duplicateScenarioOf(src);
      const scenarios = [...s.scenarios, copy];
      const selectedScenarioIds = copy.enabled
        ? [...s.selectedScenarioIds, copy.id]
        : s.selectedScenarioIds;
      writeStoredScenarios(scenarios);
      writeStoredSelectedIds(selectedScenarioIds);
      return {
        scenarios,
        selectedScenarioIds,
        preflightResults: {},
        preflightRunningKey: null,
      };
    });
    scheduleAutoSync();
  },
  removeScenario: (id) => {
    set((s) => {
      const scenarios = s.scenarios.filter((x) => x.id !== id);
      const selectedScenarioIds = s.selectedScenarioIds.filter((x) => x !== id);
      writeStoredScenarios(scenarios);
      writeStoredSelectedIds(selectedScenarioIds);
      return {
        scenarios,
        selectedScenarioIds,
        preflightResults: {},
        preflightRunningKey: null,
      };
    });
    scheduleAutoSync();
  },
  resetScenarios: () => {
    const scenarios = defaultScenarios();
    const selectedScenarioIds = scenarios.map((s) => s.id);
    writeStoredScenarios(scenarios);
    writeStoredSelectedIds(selectedScenarioIds);
    set({
      scenarios,
      selectedScenarioIds,
      preflightResults: {},
      preflightRunningKey: null,
    });
    scheduleAutoSync();
  },
  setTableFilter: (v) => set({ tableFilter: v }),
  setDataPairs: (pairs) => set({ dataPairs: pairs }),
  setDataPairB: (index, b) =>
    set((s) => ({ dataPairs: s.dataPairs.map((p, i) => (i === index ? { ...p, b } : p)) })),
  removeDataPair: (index) => set((s) => ({ dataPairs: s.dataPairs.filter((_, i) => i !== index) })),
  addDataPair: (a, b) => {
    if (!a || !b) return;
    set((s) =>
      s.dataPairs.some((p) => p.a === a && p.b === b) ? {} : { dataPairs: [...s.dataPairs, { a, b }] },
    );
  },
  setConfirmDataThreshold: (v) => set({ confirmDataThreshold: v }),
  setDataBatchRows: (v) => {
    const r = normalizeBatchRows(v);
    set({
      dataBatchRows: r.value,
      ...(r.adjusted
        ? { toast: `分页批量非法/越界，已回落默认 ${DEFAULT_BATCH_ROWS}（范围 ${MIN_BATCH_ROWS}-${MAX_BATCH_ROWS}）` }
        : {}),
    });
  },
  setDataThreshold: (v) => {
    const r = normalizeRowThreshold(v);
    set({
      dataThreshold: r.value,
      ...(r.adjusted
        ? { toast: `行阈值非法/越界，已回落默认 ${DEFAULT_ROW_THRESHOLD}（范围 ${MIN_ROW_THRESHOLD}-${MAX_ROW_THRESHOLD}，超阈仍需二次确认）` }
        : {}),
    });
  },
  setDataInsertBatch: (v) => {
    const r = normalizeInsertBatch(v);
    set({
      dataInsertBatch: r.value,
      ...(r.adjusted
        ? { toast: `INSERT 分批非法/越界，已回落默认 ${DEFAULT_INSERT_BATCH}（范围 ${MIN_INSERT_BATCH}-${MAX_INSERT_BATCH}）` }
        : {}),
    });
  },
  refreshDataTables: async () => {
    const s = get();
    const api = getIpc();
    if (!api) {
      set({ toast: '当前为预览模式（无主进程），请在 Electron 中运行以载入表清单' });
      return;
    }
    const sourceA = compareSourceOfSlot(s.slotKindA, s.slotA, s.slotSnapA);
    const sourceB = compareSourceOfSlot(s.slotKindB, s.slotB, s.slotSnapB);
    if (!sourceA || !sourceB) {
      set({ toast: '请先在 A / B 槽各放入一个节点或快照' });
      return;
    }
    if (sourceA.kind === 'snapshot' || sourceB.kind === 'snapshot') {
      set({ toast: SNAPSHOT_NO_DATA_MESSAGE });
      return;
    }
    set({ dataListsLoading: true });
    try {
      const lists = await api.data.tables(sourceA.nodeId, sourceB.nodeId);
      const inB = new Set(lists.b);
      const auto = lists.a.filter((t) => inB.has(t)).map((t) => ({ a: t, b: t }));
      set({
        dataLists: lists,
        dataPairs: auto,
        toast: `已载入表清单：A ${lists.a.length} / B ${lists.b.length}，同名配对 ${auto.length} 对`,
      });
    } catch (err) {
      // P1a：IPC 错误剥前缀展示（conn 测试等同规则）。
      set({ toast: sanitizeIpcError(err) });
    } finally {
      set({ dataListsLoading: false });
    }
  },
  setToast: (msg) => set({ toast: msg }),
  toggleStar: (id) => {
    const cur = get().nodes.find((n) => n.id === id);
    if (!cur) return;
    const star = !cur.star;
    set((s) => ({ nodes: s.nodes.map((n) => (n.id === id ? { ...n, star } : n)) }));
    const api = getIpc();
    if (api) {
      void api.nodes
        .update({ id, patch: { star } })
        .catch(() => undefined);
    }
    scheduleAutoSync();
  },

  refreshNodes: async () => {
    const api = getIpc();
    if (!api) return;
    set({ nodesLoading: true });
    try {
      const nodes = await api.nodes.list();
      if (Array.isArray(nodes) && nodes.length > 0) {
        const nodeGroups = reconcileNodeGroups(get().nodeGroups, nodes);
        writeStoredNodeGroups(nodeGroups);
        set({ nodes, nodeGroups });
        // 记忆上次组合：IPC 节点到位后恢复 A/B。
        const { slotA, slotB } = get();
        if (!slotA && !slotB) {
          const last = readLastCombo();
          const ids = new Set(nodes.map((n) => n.id));
          set({
            slotA: last.aId && ids.has(last.aId) ? last.aId : null,
            slotB: last.bId && ids.has(last.bId) ? last.bId : null,
          });
        }
      }
    } catch {
      // 后端不可用时保留种子节点，保证离线可用。
    } finally {
      set({ nodesLoading: false });
    }
  },

  refreshHistory: async () => {
    const api = getIpc();
    if (!api) return;
    try {
      const history = await api.history.list();
      if (Array.isArray(history)) set({ history });
    } catch {
      // 忽略，保持空历史。
    }
  },

  saveNode: async (input, editingId) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以管理节点');
    if (editingId) {
      const { secret, ...rest } = input;
      const updated = await api.nodes.update({
        id: editingId,
        patch: { ...rest },
        secret,
      });
      set((s) => ({ nodes: s.nodes.map((n) => (n.id === editingId ? updated : n)) }));
      scheduleAutoSync();
      return updated;
    }
    const created = await api.nodes.create(input);
    set((s) => ({ nodes: [...s.nodes, created] }));
    scheduleAutoSync();
    return created;
  },

  removeNode: async (id) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以管理节点');
    await api.nodes.remove(id);
    set((s) => {
      const nodeOrder: NodeGroupOrder = {};
      for (const [groupId, ids] of Object.entries(s.nodeOrder)) {
        const kept = ids.filter((x) => x !== id);
        if (kept.length > 0) nodeOrder[groupId] = kept;
      }
      writeStoredNodeOrder(nodeOrder);
      return {
        nodes: s.nodes.filter((n) => n.id !== id),
        nodeOrder,
        slotA: s.slotA === id ? null : s.slotA,
        slotB: s.slotB === id ? null : s.slotB,
      };
    });
    scheduleAutoSync();
  },

  testNode: async (id) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以测试连接');
    return api.nodes.test(id);
  },

  testDraft: async (node, secret) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以测试连接');
    return api.conn.test(node, secret ?? {});
  },

  exportDoc: async () => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以导出节点');
    const doc = await api.nodes.export();
    return attachGroupsToExportDoc(doc, get().nodeGroups);
  },

  exportDbeaver: async (ids) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以导出 DBeaver 配置');
    try {
      return await api.nodes.exportDbeaver(ids);
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  exportDatagrip: async (ids) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以导出 DataGrip 配置');
    try {
      return await api.nodes.exportDatagrip(ids);
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  importDoc: async (doc) => {
    const api = getIpc();
    if (!api) throw new Error('当前为预览模式（无主进程），请在 Electron 中运行以导入节点');
    // 先校验文件内分组配置，非法时在导入节点前失败，避免半导入。
    const incomingGroups = extractGroupsFromExportDoc(doc);
    const r = await api.nodes.import(doc);
    if (incomingGroups) {
      const nodeGroups = reconcileNodeGroups(
        mergeImportedNodeGroups(get().nodeGroups, incomingGroups),
        get().nodes,
      );
      writeStoredNodeGroups(nodeGroups);
      set({ nodeGroups });
    }
    await get().refreshNodes();
    scheduleAutoSync();
    return r.imported;
  },

  saveNodeGroup: async (input) => {
    const state = get();
    const result = upsertNodeGroup(state.nodeGroups, input);
    if (!result.ok || !result.renamedFrom) {
      if (result.ok) {
        writeStoredNodeGroups(result.groups);
        set({ nodeGroups: result.groups });
        scheduleAutoSync();
      }
      return result;
    }
    // 重命名：先同步所有归属节点的 group 名称，全部成功后再落分组配置。
    const affected = state.nodes.filter((n) => isNodeInGroup(n, { name: result.renamedFrom as string }));
    const api = getIpc();
    if (api && affected.length > 0) {
      try {
        await Promise.all(
          affected.map((n) =>
            api.nodes.update({ id: n.id, patch: { group: result.group.name } }),
          ),
        );
      } catch (e) {
        return { ok: false, error: `重命名分组失败：${sanitizeIpcError(e)}` };
      }
    }
    const nextNodes = state.nodes.map((n) =>
      isNodeInGroup(n, { name: result.renamedFrom as string })
        ? { ...n, group: result.group.name }
        : n,
    );
    writeStoredNodeGroups(result.groups);
    set({ nodes: nextNodes, nodeGroups: result.groups });
    scheduleAutoSync();
    return result;
  },

  removeNodeGroup: async (id) => {
    const state = get();
    const result = removeNodeGroupFromConfig(state.nodeGroups, id);
    if (!result.ok) return false;
    const affected = state.nodes.filter((n) => isNodeInGroup(n, result.removed));
    const api = getIpc();
    if (api && affected.length > 0) {
      try {
        await Promise.all(affected.map((n) => api.nodes.update({ id: n.id, patch: { group: '' } })));
      } catch {
        return false;
      }
    }
    const affectedIds = new Set(affected.map((n) => n.id));
    const nextNodes = state.nodes.map((n) => {
      if (!affectedIds.has(n.id)) return n;
      const { group: _group, ...rest } = n;
      void _group;
      return rest;
    });
    const nodeOrder: NodeGroupOrder = { ...state.nodeOrder };
    delete nodeOrder[result.removed.id];
    writeStoredNodeOrder(nodeOrder);
    writeStoredNodeGroups(result.groups);
    set({ nodes: nextNodes, nodeGroups: result.groups, nodeOrder });
    scheduleAutoSync();
    return true;
  },

  importNodeGroups: (groups) => {
    const state = get();
    const merged = reconcileNodeGroups(
      mergeImportedNodeGroups(state.nodeGroups, groups),
      state.nodes,
    );
    writeStoredNodeGroups(merged);
    set({ nodeGroups: merged });
    scheduleAutoSync();
    return merged;
  },

  moveNodeToGroup: async (nodeId, targetGroupId, targetNodeId, position = 'after') => {
    const state = get();
    const node = state.nodes.find((n) => n.id === nodeId);
    const targetGroup = state.nodeGroups.find((g) => g.id === targetGroupId);
    if (!node || !targetGroup) return false;
    if (targetNodeId === nodeId) return true;
    const sourceGroup = resolveNodeGroup(node.group, state.nodeGroups);
    const targetNode = targetNodeId ? state.nodes.find((n) => n.id === targetNodeId) : null;
    if (targetNodeId && !targetNode) return false;
    if (targetNode && resolveNodeGroup(targetNode.group, state.nodeGroups).id !== targetGroupId) {
      return false;
    }

    const sourceIds = orderedNodeIdsForGroup(state.nodes, state.nodeGroups, state.nodeOrder, sourceGroup.id);
    const targetIds =
      sourceGroup.id === targetGroupId
        ? sourceIds
        : orderedNodeIdsForGroup(state.nodes, state.nodeGroups, state.nodeOrder, targetGroupId);
    const baseOrder: NodeGroupOrder = {
      ...state.nodeOrder,
      [sourceGroup.id]: sourceIds,
      [targetGroupId]: targetIds,
    };
    const nextOrder = moveNodeInGroupOrder(
      baseOrder,
      sourceGroup.id,
      targetGroupId,
      nodeId,
      targetNode ? targetNode.id : null,
      position,
    );
    const groupChanged = sourceGroup.id !== targetGroupId;
    const nextGroupName = targetGroup.id === DEFAULT_NODE_GROUP.id ? undefined : targetGroup.name;
    const orderChanged = JSON.stringify(nextOrder) !== JSON.stringify(state.nodeOrder);
    if (!groupChanged && !orderChanged) return true;

    const nextNodes = groupChanged
      ? state.nodes.map((n) => {
          if (n.id !== nodeId) return n;
          if (nextGroupName === undefined) {
            const { group: _group, ...rest } = n;
            void _group;
            return rest;
          }
          return { ...n, group: nextGroupName };
        })
      : state.nodes;
    writeStoredNodeOrder(nextOrder);
    set({
      nodeOrder: nextOrder,
      ...(groupChanged ? { nodes: nextNodes } : {}),
    });
    if (!groupChanged) return true;
    const api = getIpc();
    if (!api) {
      scheduleAutoSync();
      return true;
    }
    try {
      await api.nodes.update({ id: nodeId, patch: { group: nextGroupName ?? '' } });
      scheduleAutoSync();
      return true;
    } catch (e) {
      writeStoredNodeOrder(state.nodeOrder);
      set({
        nodeOrder: state.nodeOrder,
        nodes: state.nodes,
        toast: `移动节点分组失败：${sanitizeIpcError(e)}`,
      });
      return false;
    }
  },

  setThemeMode: (mode) => {
    const cur = get().appearance;
    const next: Appearance = { ...cur, themeMode: normalizeThemeMode(mode) };
    if (next.themeMode === cur.themeMode) return;
    persistAppearance(next);
    set({ appearance: next });
    applyAppearanceToDom(next, get().systemPrefersDark, { animate: true });
    scheduleAutoSync();
  },

  setAccent: (accent) => {
    const cur = get().appearance;
    const next: Appearance = { ...cur, accent: normalizeAccentColor(accent) };
    if (next.accent === cur.accent) return;
    persistAppearance(next);
    set({ appearance: next });
    applyAppearanceToDom(next, get().systemPrefersDark, { animate: true });
    scheduleAutoSync();
  },

  setAppearance: (nextInput) => {
    const cur = get().appearance;
    const next: Appearance = {
      themeMode: normalizeThemeMode(nextInput?.themeMode ?? defaultAppearance().themeMode),
      accent: normalizeAccentColor(nextInput?.accent ?? defaultAppearance().accent),
    };
    if (next.themeMode === cur.themeMode && next.accent === cur.accent) return;
    persistAppearance(next);
    set({ appearance: next });
    applyAppearanceToDom(next, get().systemPrefersDark);
    scheduleAutoSync();
  },

  setSystemPrefersDark: (prefersDark) => {
    if (get().systemPrefersDark === prefersDark) return;
    set({ systemPrefersDark: prefersDark });
    const cur = get().appearance;
    if (cur.themeMode === 'system') {
      applyAppearanceToDom(cur, prefersDark);
    }
  },

  runCompare: async () => {
    const s = get();
    if (s.comparing) return;
    const sourceA = compareSourceOfSlot(s.slotKindA, s.slotA, s.slotSnapA);
    const sourceB = compareSourceOfSlot(s.slotKindB, s.slotB, s.slotSnapB);
    if (!sourceA || !sourceB) {
      set({ toast: '请先在 A / B 槽各放入一个节点或快照' });
      return;
    }
    const engineOfSource = (src: CompareSource): Engine | null => {
      if (src.kind === 'node') {
        const n = s.nodes.find((x) => x.id === src.nodeId);
        return n ? resolveEngine(n) : null;
      }
      const meta = s.snapshots.find((m) => m.id === src.snapshotId);
      return meta ? meta.engine : null;
    };
    const engineA = engineOfSource(sourceA);
    const engineB = engineOfSource(sourceB);
    if (engineA && engineB && !isSameEngine(engineA, engineB)) {
      // 跨引擎拒绝：renderer 侧先行拦截（不发起 IPC / 不进入 comparing）；主进程 compare.run 同样校验。
      set({ toast: crossEngineMessage(engineA, engineB) });
      return;
    }
    const { tableFilter, dataPairs, confirmDataThreshold } = s;
    const { scopes, includeData } = requiredScopesForScenarios(s.scenarios, s.selectedScenarioIds);
    if (s.selectedScenarioIds.length === 0 || (scopes.length === 0 && !includeData)) {
      set({ toast: '请至少选择一个场景（且场景含规则）再对比' });
      return;
    }
    const usesSnapshot = sourceA.kind === 'snapshot' || sourceB.kind === 'snapshot';
    if (includeData && usesSnapshot) {
      // 快照不含行数据：明确拒绝（不假装无差异、不发起 IPC）；主进程同样校验。
      set({ toast: SNAPSHOT_NO_DATA_MESSAGE });
      return;
    }
    // 对比开始时冻结场景选择/规则：对比完成后切换勾选或编辑场景，不会把旧 items 套到新场景。
    const selectedIdsAtCompare = [...s.selectedScenarioIds];
    const scenariosAtCompare = snapshotScenarios(s.scenarios);
    const api = getIpc();
    const { dataBatchRows, dataThreshold, dataInsertBatch } = s;
    const nodes = s.nodes;
    const labelOfSource = (src: CompareSource): string => {
      if (src.kind === 'node') return nodes.find((n) => n.id === src.nodeId)?.alias ?? src.nodeId;
      const meta = s.snapshots.find((m) => m.id === src.snapshotId);
      return meta ? snapshotLabel(meta) : `快照：${src.snapshotId}`;
    };
    const labelA = labelOfSource(sourceA);
    const labelB = labelOfSource(sourceB);
    const nodeIds = [sourceA, sourceB]
      .filter((src): src is Extract<CompareSource, { kind: 'node' }> => src.kind === 'node')
      .map((src) => src.nodeId);
    set({ comparing: true, progressPct: 8, progress: usesSnapshot ? '读取快照 / 连接 …' : '连接 A / B …' });
    const tick = (pct: number, text: string): void => {
      set({ progressPct: pct, progress: text });
    };
    // 数据进度订阅（主进程 compare.progress 事件；demo/无后端时为空）。
    const unsub = api
      ? api.compare.onProgress((msg) => {
          if (msg.type === 'fetch') {
            const pct =
              msg.total > 0 ? 30 + Math.min(60, Math.round((msg.fetched / msg.total) * 60)) : 50;
            tick(pct, `数据 ${msg.table} 拉取 ${msg.side}: ${msg.fetched}/${msg.total}`);
          } else {
            tick(50, `数据 ${msg.table}：${tableStatusText(msg.status)}${msg.detail ? `（${msg.detail}）` : ''}`);
          }
        })
      : null;
    try {
      if (api) {
        tick(30, '拉取元数据（information_schema + SHOW CREATE）…');
        const request: CompareRequest = {
          aId: sourceA.kind === 'node' ? sourceA.nodeId : '',
          bId: sourceB.kind === 'node' ? sourceB.nodeId : '',
          aSource: sourceA,
          bSource: sourceB,
          scopes: includeData ? [...scopes, 'data'] : scopes,
          tableFilter,
          includeData,
          ...(dataPairs.length > 0 ? { dataTables: dataPairs } : {}),
          ...(includeData
            ? {
                dataOptions: {
                  batchRows: dataBatchRows,
                  insertBatch: dataInsertBatch,
                  threshold: dataThreshold,
                  ...(confirmDataThreshold ? { confirmOverThreshold: true } : {}),
                },
              }
            : {}),
        };
        const result = await api.compare.run(request);
        tick(85, '分类 + 风险评估…');
        const dataNote =
          result.dataTables && result.dataTables.length > 0
            ? ` · 数据 ${result.dataTables.length} 表（I${result.stats.DML.INSERT}/D${result.stats.DML.DELETE}/U${result.stats.DML.UPDATE}）`
            : '';
        const needConfirm = (result.dataTables ?? []).some((t) => t.status === 'confirm-needed');
        // 执行范围如实拼接：结构为空时不能输出误导性的前导斜杠（`· /data`），
        // 该文案会写进历史，用户据此判断这次到底比了什么。
        const ranScopes = [...scopes, ...(includeData ? ['data' as const] : [])].join('/');
        set({
          items: result.items,
          stats: result.stats,
          lastCompareRequest: request,
          dataStatus: result.dataTables ?? [],
          confirmDataThreshold: false,
          resultSource: result.source ?? 'real',
          coverage: result.coverage ?? null,
          visibility: result.visibility ?? null,
          resultError: null,
          comparedScenarioIds: selectedIdsAtCompare,
          comparedScenarios: scenariosAtCompare,
          preflightResults: {},
          preflightRunningKey: null,
          lastComboText: `${labelA} → ${labelB} · ${ranScopes} · ${new Date().toLocaleTimeString()} · ${result.stats.ALL} 条差异${dataNote}`,
          toast: needConfirm
            ? '对比完成：部分大表超阈待确认，请二次确认后重跑'
            : `对比完成：发现 ${result.stats.ALL} 条差异${dataNote}`,
        });
        // 成功后刷新历史 + 本地使用频次（常用 Tab 排序依据），频次顺手持久化到主进程。
        // 快照侧没有节点 id：仅对 node 来源递增频次。
        set((prev) => ({
          nodes: prev.nodes.map((n) =>
            nodeIds.includes(n.id) ? { ...n, useCount: (n.useCount ?? 0) + 1 } : n,
          ),
        }));
        for (const id of nodeIds) {
          const n = get().nodes.find((x) => x.id === id);
          if (n && api) {
            void api.nodes
              .update({ id, patch: { useCount: n.useCount ?? 1 } })
              .catch(() => undefined);
          }
        }
        void get()
          .refreshHistory()
          .catch(() => undefined);
        scheduleAutoSync();
      } else {
        throw new Error('no-ipc');
      }
    } catch (err) {
      // 两条路径分流（Q1）：开发/演示态（no-ipc）保留本地示例降级；
      // 真实比较失败不再回填示例数据 —— 否则密码错误时用户看到的是一份
      // 格式完整的假 diff。结果清空并进入显式错误态。
      const clean = sanitizeIpcError(err);
      if (clean === 'no-ipc') {
        const demo = runDemoCompare(scopes, tableFilter);
        set({
          items: demo.items,
          stats: demo.stats,
          lastCompareRequest: null,
          dataStatus: [],
          confirmDataThreshold: false,
          resultSource: demo.source ?? 'demo',
          coverage: null,
          visibility: null,
          resultError: null,
          comparedScenarioIds: selectedIdsAtCompare,
          comparedScenarios: scenariosAtCompare,
          preflightResults: {},
          preflightRunningKey: null,
          lastComboText: `${labelA} → ${labelB} · 本地示例数据`,
          toast: `已用本地示例数据演示（${demo.stats.ALL} 条，数据对比需 Electron 后端）`,
        });
        return;
      }
      set({
        items: [],
        stats: null,
        lastCompareRequest: null,
        dataStatus: [],
        confirmDataThreshold: false,
        resultSource: null,
        coverage: null,
        visibility: null,
        resultError: clean,
        comparedScenarioIds: [],
        comparedScenarios: [],
        preflightResults: {},
        preflightRunningKey: null,
        lastComboText: `${labelA} → ${labelB} · 对比失败`,
        toast: `后端对比失败：${clean}`,
      });
    } finally {
      try {
        unsub?.();
      } catch {
        // 忽略取消订阅异常。
      }
      tick(100, '');
      set({ comparing: false, progressPct: 0, progress: '' });
    }
  },

  cancelCompare: async () => {
    const api = getIpc();
    if (!api) return;
    try {
      await api.compare.cancel();
      set({ toast: '已发送取消请求，正在中断数据拉取…' });
    } catch {
      // 忽略。
    }
  },

  runPreflight: async (cardKey, cardItems) => {
    const s = get();
    if (s.preflightRunningKey != null || s.comparing) return;
    if (s.resultSource !== 'real') {
      set({ toast: '仅真实比较可运行 Preflight' });
      return;
    }
    const api = getIpc();
    if (!api) {
      set({ toast: '无后端：Preflight 不可用' });
      return;
    }
    const req = s.lastCompareRequest;
    if (!req) {
      set({ toast: '请先完成一次真实比较' });
      return;
    }
    if (requestHasSnapshot(req)) {
      // 快照对比不访问数据库、不产出 Preflight 报告（不能假装检查过）。
      set({ toast: '快照对比不支持 Preflight，请改用实时节点对比' });
      return;
    }
    // v1 只处理表级 DDL；数据 / 视图 / 例程跳过（preflight-collect 侧也做了兜底）。
    const tableItems = cardItems.filter((i) => i.objectType === 'table');
    if (tableItems.length === 0) {
      set({ toast: '该任务卡无可检查的表级 DDL 项' });
      return;
    }
    // bId -> { alias, database } 从 nodes 现查（CompareRequest 只存 id）。
    const bNode = s.nodes.find((n) => n.id === req.bId);
    if (!bNode) {
      set({ toast: '目标节点（B）已不存在，请重新选择' });
      return;
    }
    if (resolveEngine(bNode) === 'postgres') {
      // P1-1：PostgreSQL Preflight 明确不支持；在调用 IPC 前拦截并提示（主进程同样拒绝）。
      set({ toast: 'Preflight/加速建议当前仅支持 MySQL 与 MariaDB' });
      return;
    }
    set({ preflightRunningKey: cardKey });
    try {
      const result = await api.preflight.run({
        bId: req.bId,
        items: tableItems,
        bAlias: bNode.alias,
        bDatabase: bNode.database,
      });
      const report = JSON.parse(result.jsonContent) as PreflightReport;
      set((prev) => ({
        preflightResults: { ...prev.preflightResults, [cardKey]: report },
        preflightRunningKey: null,
        toast: `Preflight 完成：${getSummary(report).decision}`,
      }));
      // Preflight 成功后主进程会追加 preflight-history；触发自动同步。
      scheduleAutoSync();
    } catch (err) {
      set({
        preflightRunningKey: null,
        toast: `Preflight 失败：${sanitizeIpcError(err)}`,
      });
    }
  },

  refreshSyncStatus: async () => {
    const api = getIpc();
    if (!api?.sync) {
      set({ syncStatus: null, syncLogs: [] });
      return;
    }
    try {
      const [status, logs] = await Promise.all([api.sync.status(), api.sync.logs()]);
      set({ syncStatus: status, syncLogs: Array.isArray(logs) ? logs : [] });
    } catch {
      // 忽略：保留上次状态。
    }
  },

  setSyncStatus: (status) => set({ syncStatus: status }),

  testSyncConnection: async (input) => {
    const api = getIpc();
    if (!api?.sync) {
      return { ok: false, message: '当前为预览模式（无主进程），配置同步不可用' };
    }
    try {
      return await api.sync.testConnection(input);
    } catch (err) {
      return { ok: false, message: sanitizeIpcError(err) };
    }
  },

  configureSync: async (input) => {
    const api = getIpc();
    if (!api?.sync) throw new Error('当前为预览模式（无主进程），配置同步不可用');
    try {
      const status = await api.sync.configure(input);
      set({ syncStatus: status });
      try {
        const logs = await api.sync.logs();
        if (Array.isArray(logs)) set({ syncLogs: logs });
      } catch {
        // 忽略日志刷新失败。
      }
      return status;
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  disconnectSync: async () => {
    const api = getIpc();
    if (!api?.sync) throw new Error('当前为预览模式（无主进程），配置同步不可用');
    try {
      await api.sync.disconnect();
      await get().refreshSyncStatus();
    } catch (err) {
      throw new Error(sanitizeIpcError(err));
    }
  },

  runSync: async (mode, opts) => {
    const silent = opts?.silent === true;
    const api = getIpc();
    if (!api?.sync) {
      if (!silent) set({ toast: '当前为预览模式（无主进程），无法执行同步' });
      return null;
    }
    if (syncInFlight) return null;
    syncInFlight = true;
    set({ syncBusy: true });
    try {
      let preflightHistory: LocalSyncInput['preflightHistory'];
      try {
        const list = await api.preflight.history.list();
        if (Array.isArray(list)) preflightHistory = list;
      } catch {
        // 读取历史失败时不传该字段（主进程回退读取自己的历史文件）；
        // 不能传空数组，否则会被当成“本地已清空历史”而误删远端。
        preflightHistory = undefined;
      }
      const current = get();
      const local: LocalSyncInput = {
        nodeGroups: current.nodeGroups,
        scenarios: current.scenarios,
        selectedScenarioIds: current.selectedScenarioIds,
        appearance: current.appearance,
        ...(preflightHistory !== undefined ? { preflightHistory } : {}),
      };
      const result = await api.sync.run({ mode, local });
      applySyncSnapshotToStore(result.snapshot, result.nodesChanged);
      try {
        const logs = await api.sync.logs();
        if (Array.isArray(logs)) set({ syncLogs: logs });
      } catch {
        // 忽略日志刷新失败。
      }
      set({ syncStatus: result.status });
      syncRetryAfter = 0;
      if (!silent) set({ toast: result.message });
      return result;
    } catch (err) {
      syncRetryAfter = Date.now() + SYNC_RETRY_BACKOFF_MS;
      const msg = sanitizeIpcError(err);
      if (!silent) set({ toast: `同步失败：${msg}` });
      try {
        const [status, logs] = await Promise.all([api.sync.status(), api.sync.logs()]);
        set({
          syncStatus: status,
          ...(Array.isArray(logs) ? { syncLogs: logs } : {}),
        });
      } catch {
        // 忽略状态刷新失败。
      }
      return null;
    } finally {
      syncInFlight = false;
      set({ syncBusy: false });
      if (syncPendingAuto) {
        syncPendingAuto = false;
        scheduleAutoSync(1000);
      }
    }
  },

  clearSyncLogs: async () => {
    const api = getIpc();
    if (!api?.sync) return;
    try {
      await api.sync.clearLogs();
      const logs = await api.sync.logs();
      set({ syncLogs: Array.isArray(logs) ? logs : [] });
    } catch {
      // 忽略清理失败。
    }
  },

  runStartupSync: async () => {
    const api = getIpc();
    if (!api?.sync) return;
    await get().refreshSyncStatus();
    const status = get().syncStatus;
    if (!status?.configured || !status.autoSync || status.syncing) return;
    await get().runSync('bidirectional', { silent: true });
  },

  setUpdateDialogOpen: (open) => set({ updateDialogOpen: open }),

  setUpdateSnapshot: (snapshot) => set({ updateSnapshot: snapshot }),

  refreshUpdateState: async () => {
    const api = getIpc();
    if (!api?.update) return;
    try {
      const snapshot = await api.update.getState();
      if (snapshot) set({ updateSnapshot: snapshot });
    } catch {
      // 忽略：保留上次快照。
    }
  },

  checkUpdate: async (opts) => {
    const manual = opts?.manual === true;
    const api = getIpc();
    if (!api?.update) {
      if (manual) set({ toast: '当前为预览模式（无主进程），无法检查更新' });
      return null;
    }
    if (manual) {
      // 先打开弹窗并乐观切到 checking，避免网络慢时点击无反馈；真实状态由主进程事件/结果覆盖。
      let base = get().updateSnapshot;
      if (!base) {
        try {
          const fetched = await api.update.getState();
          if (fetched) {
            base = fetched;
            set({ updateSnapshot: fetched });
          }
        } catch {
          // 忽略：弹窗仍会以 checking 状态打开。
        }
      }
      if (base) {
        set({
          updateDialogOpen: true,
          updateSnapshot: {
            ...base,
            state: { ...base.state, phase: 'checking', error: undefined, progress: undefined },
          },
        });
      } else {
        set({ updateDialogOpen: true });
      }
    }
    try {
      const snapshot = await api.update.check({ manual });
      set({ updateSnapshot: snapshot });
      if (manual) {
        if (snapshot.state.phase === 'available') {
          set({ updateDialogOpen: true });
        } else if (snapshot.state.phase === 'not-available') {
          set({ toast: '已是最新版本' });
        } else if (snapshot.state.phase === 'error') {
          set({ toast: `检查更新失败：${snapshot.state.error ?? '未知错误'}` });
        }
      }
      return snapshot;
    } catch (err) {
      const message = sanitizeIpcError(err);
      if (manual) {
        set((s) => ({
          toast: `检查更新失败：${message}`,
          ...(s.updateSnapshot
            ? {
                updateSnapshot: {
                  ...s.updateSnapshot,
                  state: {
                    ...s.updateSnapshot.state,
                    phase: 'error' as const,
                    error: message,
                    progress: undefined,
                  },
                },
              }
            : {}),
        }));
      }
      return null;
    }
  },

  downloadUpdate: async () => {
    const api = getIpc();
    if (!api?.update) {
      set({ toast: '当前为预览模式（无主进程），无法下载更新' });
      return;
    }
    try {
      const snapshot = await api.update.download();
      set({ updateSnapshot: snapshot });
      if (snapshot.state.phase === 'error') {
        set({ toast: `下载更新失败：${snapshot.state.error ?? '未知错误'}` });
        return;
      }
      if (snapshot.state.phase === 'downloaded') {
        if (snapshot.mode === 'download') {
          const opened = await api.update.install();
          set({
            toast: opened
              ? '已下载并打开安装包，请拖入 Applications 覆盖'
              : `已下载到 ${snapshot.state.downloadedPath ?? '下载目录'}，请手动打开安装包`,
          });
        } else if (snapshot.mode === 'updater') {
          set({ toast: '更新已下载，点击「重启并安装」完成更新' });
        }
      }
    } catch (err) {
      set({ toast: `下载更新失败：${sanitizeIpcError(err)}` });
    }
  },

  installUpdate: async () => {
    const api = getIpc();
    if (!api?.update) {
      set({ toast: '当前为预览模式（无主进程），无法安装更新' });
      return false;
    }
    try {
      const ok = await api.update.install();
      if (!ok) {
        set({ toast: '无法安装更新：请打开发布页手动下载' });
      } else if (get().updateSnapshot?.mode === 'download') {
        set({ toast: '已打开安装包，请拖入 Applications 覆盖' });
      }
      return ok;
    } catch (err) {
      set({ toast: `安装更新失败：${sanitizeIpcError(err)}` });
      return false;
    }
  },

  setUpdatePrefs: async (patch) => {
    const api = getIpc();
    if (!api?.update) {
      set({ toast: '当前为预览模式（无主进程），无法修改更新偏好' });
      return;
    }
    try {
      const prefs = await api.update.setPrefs(patch);
      set((s) =>
        s.updateSnapshot ? { updateSnapshot: { ...s.updateSnapshot, prefs } } : {},
      );
      // 主进程已同步广播 update.state；再取一次快照，避免忽略版本后状态短暂滞后。
      try {
        const snapshot = await api.update.getState();
        if (snapshot) set({ updateSnapshot: snapshot });
      } catch {
        // 忽略刷新失败，保留刚写入的 prefs。
      }
      if (patch.ignoredVersion) set({ updateDialogOpen: false });
    } catch (err) {
      set({ toast: `保存更新偏好失败：${sanitizeIpcError(err)}` });
    }
  },

  openReleasePage: async () => {
    const api = getIpc();
    if (!api?.update) {
      set({ toast: '当前为预览模式（无主进程），无法打开发布页' });
      return;
    }
    try {
      const ok = await api.update.openRelease();
      if (!ok) set({ toast: '打开发布页失败' });
    } catch (err) {
      set({ toast: `打开发布页失败：${sanitizeIpcError(err)}` });
    }
  },
}));
