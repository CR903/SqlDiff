import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowRightLeft,
  Cable,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  Eraser,
  FileSearch,
  Folder,
  FolderCog,
  FolderOpen,
  GripVertical,
  History,
  Layers,
  LibraryBig,
  ListChecks,
  Maximize2,
  Pencil,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Star,
  Table2,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { useDesktopStore, type LeftTab, type SlotId } from './store';
import { resolveTheme } from '../src-core/appearance';
import { applyAppearanceToDom } from './appearance';
import { Topbar } from './topbar';
import { SettingsDrawer, type SettingsSection } from './settings-drawer';
import { SyncSettingsPanel } from './sync-settings-panel';
import { UpdateDialog, UpdateSettingsPanel } from './update-settings-panel';
import type { CompareRequest, CompareResult, CoverageReason, DataTableStatus, DiffItem, ExcludedObject, HistoryEntry, NodeGroup, NodeMeta, ObjectType, ResultSource, ReviewManifest, SecretBundle } from '../src-core/types';
import {
  DEFAULT_ENGINE,
  ENGINES,
  crossEngineMessage,
  defaultPortForEngineChange,
  engineDefaultPort,
  engineLabel,
  isSameEngine,
  resolveEngine,
  type Engine,
} from '../src-core/engine';
import { sanitizeIpcError } from '../src-core/ipc-error';
import { visibleNodes } from './node-filter';
import {
  DEFAULT_NODE_GROUP,
  NODE_GROUP_PALETTE,
  applyNodeGroupOrder,
  groupFilteredNodes,
  normalizeGroupColor,
  parseCollapsedGroupIds,
  parseGroupExportJSON,
  resolveNodeGroup,
  serializeCollapsedGroupIds,
  serializeGroupExportJSON,
  type NodeDropPosition,
  type NodeGroupOrder,
  type SaveNodeGroupInput,
  type SaveNodeGroupResult,
} from '../src-core/node-groups';
import { buildManifest, manifestFileNames, manifestToMarkdown, serializeManifest } from '../src-core/manifest';
import { applySuggestedEdit, deriveSuggestedEdits, diffItemIdOfSuggestion, preflightFileNames, preflightToDetailMarkdown, preflightToExecutiveMarkdown, serializePreflight, getSummary, type SuggestedEdit } from '../src-core/preflight';
import type { PreflightReport } from '../src-core/preflight-types';
import { PreflightHistoryModal } from './preflight-history';
import { SnapshotModal } from './snapshot-modal';
import {
  SNAPSHOT_NO_DATA_MESSAGE,
  compareSourceOfSlot,
  requestHasSnapshot,
  snapshotLabel,
  type CompareSlotKind,
  type SnapshotMeta,
} from '../src-core/snapshot';
import type { DataTableLists, DBeaverExportResult, DatagripExportResult, NodeCreateInput, SqlDiffApi } from '../src-main/preload';
import {
  buildExportText,
  copyText,
  exceedsClipboardLimit,
  exportSavedMessage,
  highlightSql,
  saveTextFile,
  saveTextFiles,
} from './sql';
import {
  draftToNodeInput,
  LEGACY_EXAMPLE,
  parseLegacyToDraft,
  validateDraft,
  type LegacyDraft,
} from './legacy-import';
import { recountStats } from '../src-core/compare-filter';
import {
  SCENARIO_ACTIONS,
  SCENARIO_OBJECTS,
  buildScenarioTaskCards,
  createRuleId,
  createScenarioId,
  defaultScenarios,
  itemsForRule,
  requiredScopesForScenarios,
  ruleLabel,
  scenarioActionLabel,
  scenarioObjectLabel,
  type Scenario,
  type ScenarioAction,
  type ScenarioObject,
  type ScenarioRule,
  type ScenarioTaskCard,
  type ScenarioGroup,
} from '../src-core/scenario';

// 两栏布局：左 NodeLibrary / 主区 CompareSlots + 场景任务板（右 SqlPreview 与旧 DiffTable 已移除）。
// 数据经 store 接 IPC（window.sqldiff），无后端时 store.runCompare 用本地示例快照降级。

const LEFT_TABS: Array<{ value: LeftTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'hist', label: '历史' },
  { value: 'mine', label: '我的' },
  { value: 'fav', label: '常用' },
];

/**
 * 任务卡 SQL 预览每次渲染/下拉加载的页大小：
 * 避免一次性高亮全量 SQL 产生数万 DOM 节点；滚动到底部再加载下一页，复制/导出/审查仍基于全量。
 */
const TASK_SQL_PAGE_SIZE = 30;
const COLLAPSED_GROUPS_KEY = 'sqldiff.collapsedNodeGroups.v1';

function riskClass(risk: string): string {
  if (risk === 'high') return 'risk-high';
  if (risk === 'medium') return 'risk-med';
  return 'risk-low';
}

function riskLabel(risk: string): string {
  if (risk === 'high') return '高危';
  if (risk === 'medium') return '中';
  return '低';
}

function groupColorStyle(color: string): CSSProperties {
  return { '--group-color': normalizeGroupColor(color) } as CSSProperties;
}

// ---------------------------------------------------------------------------
// 左栏：节点库
// ---------------------------------------------------------------------------

function NodeInfoPopover({
  node,
  group,
  latency,
  rect,
}: {
  node: NodeMeta;
  group: NodeGroup;
  latency?: number;
  rect: DOMRect;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gap = 10;
    const margin = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = rect.right + gap;
    if (left + w > window.innerWidth - margin) {
      left = Math.max(margin, rect.left - w - gap);
    }
    let top = rect.top - 4;
    if (top + h > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - h - margin);
    }
    setPos({ left, top });
  }, [rect, node, group, latency]);

  const engine = resolveEngine(node);
  const scheme = engine === 'postgres' ? 'postgresql' : engine === 'mariadb' ? 'mariadb' : 'mysql';
  const url = `${scheme}://${node.user}@${node.host}:${node.port}/${node.database}`;
  return createPortal(
    <div
      ref={ref}
      className="node-info-popover"
      role="tooltip"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      <div className="node-info-title">
        <span className="node-info-title-icon">
          <Database size={14} />
        </span>
        <span>{node.alias}</span>
      </div>
      <div className="node-info-row">
        <span>名称</span>
        <strong>{node.alias}</strong>
      </div>
      <div className="node-info-row">
        <span>URL</span>
        <span className="mono node-info-url">{url}</span>
      </div>
      <div className="node-info-row">
        <span>主机</span>
        <span className="mono">{node.host}</span>
      </div>
      <div className="node-info-row">
        <span>Port</span>
        <span className="mono">{node.port}</span>
      </div>
      <div className="node-info-row">
        <span>用户名</span>
        <span className="mono">{node.user}</span>
      </div>
      <div className="node-info-row">
        <span>数据库</span>
        <span className="mono">{node.database}</span>
      </div>
      <div className="node-info-row">
        <span>类型</span>
        <span>{engineLabel(engine)}</span>
      </div>
      <div className="node-info-row">
        <span>分组</span>
        <span className="node-info-group">
          <span className="node-group-swatch" style={{ background: normalizeGroupColor(group.color) }} />
          {group.name}
        </span>
      </div>
      <div className="node-info-row">
        <span>SSH</span>
        <span>
          {node.ssh.enabled
            ? `已启用 · ${node.ssh.host || '未填主机'}:${node.ssh.port} / ${node.ssh.user || '未填用户'}`
            : '未启用'}
        </span>
      </div>
      <div className="node-info-row">
        <span>连接测试</span>
        <span className={latency != null ? (latency < 200 ? 'risk-low' : 'risk-med') : ''}>
          {latency != null ? `${latency}ms` : '未测试'}
        </span>
      </div>
      {node.tags && node.tags.length > 0 && (
        <div className="node-info-row">
          <span>标签</span>
          <span>{node.tags.join('、')}</span>
        </div>
      )}
      <div className="node-info-row">
        <span>使用次数</span>
        <span>{node.useCount ?? 0}</span>
      </div>
    </div>,
    document.body,
  );
}

function NodeCard({
  node,
  group,
  latency,
  testing,
  dragging,
  dropIndicator,
  onPick,
  onToggleStar,
  onEdit,
  onRemove,
  onTest,
  onDragStartNode,
  onDragEndNode,
  onDragOverNode,
  onDropNode,
}: {
  node: NodeMeta;
  group: NodeGroup;
  latency?: number;
  testing?: boolean;
  dragging?: boolean;
  dropIndicator?: NodeDropPosition | null;
  onPick: (id: string) => void;
  onToggleStar: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onTest: (id: string) => void;
  onDragStartNode?: (id: string) => void;
  onDragEndNode?: () => void;
  onDragOverNode?: (e: React.DragEvent<HTMLDivElement>, nodeId: string) => void;
  onDropNode?: (e: React.DragEvent<HTMLDivElement>, nodeId: string) => void;
}) {
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const statusClass = latency == null ? 'unknown' : latency < 200 ? 'ok' : 'slow';
  const statusTitle =
    latency == null
      ? '未测试连接'
      : latency < 200
        ? `连接正常（${latency}ms）`
        : `连接延迟较高（${latency}ms）`;
  return (
    <>
      <div
        className={
          'node-row' +
          (dragging ? ' dragging' : '') +
          (dropIndicator ? ` drop-${dropIndicator}` : '')
        }
        style={groupColorStyle(group.color)}
        draggable
        tabIndex={0}
        aria-label={`节点 ${node.alias}，分组 ${group.name}`}
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData('text/plain', node.id);
          e.dataTransfer.effectAllowed = 'copyMove';
          onDragStartNode?.(node.id);
        }}
        onDragEnd={() => onDragEndNode?.()}
        onDragOver={(e) => onDragOverNode?.(e, node.id)}
        onDrop={(e) => onDropNode?.(e, node.id)}
        onClick={() => onPick(node.id)}
        onMouseEnter={(e) => setHoverRect(e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHoverRect(null)}
        onFocus={(e) => setHoverRect(e.currentTarget.getBoundingClientRect())}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHoverRect(null);
        }}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onPick(node.id);
          }
        }}
      >
        <span className="node-row-border" aria-hidden="true">
          <svg width="100%" height="100%">
            <rect
              className="node-row-border-rect"
              x="0"
              y="0"
              width="100%"
              height="100%"
              rx="8"
              ry="8"
              pathLength="100"
            />
          </svg>
        </span>
        <span className="node-row-grip" aria-hidden="true">
          <GripVertical size={12} />
        </span>
        <span className="node-row-icon">
          <Database size={14} />
        </span>
        <span className="node-row-alias">{node.alias}</span>
        <span className="node-row-engine" title={engineLabel(resolveEngine(node))}>
          {engineLabel(resolveEngine(node))}
        </span>
        {node.star && (
          <span className="node-row-star-mark" title="已收藏">
            ★
          </span>
        )}
        <span className={`node-status-dot ${statusClass}`} title={statusTitle} aria-label={statusTitle} />
        <span className="node-row-actions">
          <button
            className={node.star ? 'node-action-btn star on' : 'node-action-btn star'}
            title={node.star ? '取消收藏' : '收藏到我的'}
            aria-label={node.star ? '取消收藏' : '收藏到我的'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(node.id);
            }}
          >
            <Star size={12} fill={node.star ? 'currentColor' : 'none'} />
          </button>
          <button
            className="node-action-btn"
            title="测试连接（含延迟 ms）"
            aria-label="测试连接"
            disabled={testing}
            onClick={(e) => {
              e.stopPropagation();
              onTest(node.id);
            }}
          >
            <PlugZap size={12} />
          </button>
          <button
            className="node-action-btn"
            title="编辑节点"
            aria-label="编辑节点"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(node.id);
            }}
          >
            <Pencil size={12} />
          </button>
          <button
            className="node-action-btn danger"
            title="删除节点（密钥一并删除）"
            aria-label="删除节点"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(node.id);
            }}
          >
            <Trash2 size={12} />
          </button>
        </span>
      </div>
      {hoverRect && <NodeInfoPopover node={node} group={group} latency={latency} rect={hoverRect} />}
    </>
  );
}

function HistoryRow({
  entry,
  onRestore,
}: {
  entry: HistoryEntry;
  onRestore: (entry: HistoryEntry) => void;
}) {
  let when = entry.at;
  try {
    when = new Date(entry.at).toLocaleString();
  } catch {
    // 保持原串。
  }
  return (
    <button
      className="hist-row"
      onClick={() => onRestore(entry)}
      title={entry.aId && entry.bId ? '点击恢复该次 A / B 组合' : '该条无节点 id，仅展示'}
    >
      <div className="hist-main">
        {entry.aAlias} → {entry.bAlias}
      </div>
      <div className="hist-sub">
        {when} · {entry.diffCount} 条差异
      </div>
    </button>
  );
}

function NodeLibrary({
  nodes,
  groups,
  nodeOrder,
  history,
  leftTab,
  keyword,
  nodesLoading,
  latencies,
  testingId,
  onTab,
  onKeyword,
  onPick,
  onToggleStar,
  onRestoreHistory,
  onEditNode,
  onRemoveNode,
  onTestNode,
  onMoveNode,
}: {
  nodes: NodeMeta[];
  groups: NodeGroup[];
  nodeOrder: NodeGroupOrder;
  history: HistoryEntry[];
  leftTab: LeftTab;
  keyword: string;
  nodesLoading: boolean;
  latencies: Record<string, number>;
  testingId: string | null;
  onTab: (t: LeftTab) => void;
  onKeyword: (kw: string) => void;
  onPick: (id: string) => void;
  onToggleStar: (id: string) => void;
  onRestoreHistory: (entry: HistoryEntry) => void;
  onEditNode: (id: string) => void;
  onRemoveNode: (id: string) => void;
  onTestNode: (id: string) => void;
  onMoveNode: (
    nodeId: string,
    targetGroupId: string,
    targetNodeId?: string | null,
    position?: NodeDropPosition,
  ) => Promise<boolean>;
}) {
  const kw = keyword.trim().toLowerCase();
  const histFiltered = kw
    ? history.filter((h) => `${h.aAlias}${h.bAlias}`.toLowerCase().includes(kw))
    : history;
  const list = applyNodeGroupOrder(visibleNodes(nodes, leftTab, keyword), groups, nodeOrder);
  const grouped = groupFilteredNodes(list, groups);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<
    | { kind: 'group'; groupId: string }
    | { kind: 'node'; groupId: string; nodeId: string; position: NodeDropPosition }
    | null
  >(null);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(() => {
    try {
      return new Set(parseCollapsedGroupIds(localStorage.getItem(COLLAPSED_GROUPS_KEY)));
    } catch {
      return new Set();
    }
  });
  const toggleGroupCollapsed = (id: string): void => {
    setCollapsedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(COLLAPSED_GROUPS_KEY, serializeCollapsedGroupIds(next));
      } catch {
        // 离线存储失败不阻塞折叠交互。
      }
      return next;
    });
  };
  const expandGroup = (id: string): void => {
    setCollapsedGroupIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      try {
        localStorage.setItem(COLLAPSED_GROUPS_KEY, serializeCollapsedGroupIds(next));
      } catch {
        // 离线存储失败不阻塞。
      }
      return next;
    });
  };
  const clearDragState = (): void => {
    setDraggingNodeId(null);
    setDropTarget(null);
  };
  const resolveDraggedId = (e: React.DragEvent): string | null => {
    const raw = e.dataTransfer.getData('text/plain') || draggingNodeId;
    return raw && nodes.some((n) => n.id === raw) ? raw : null;
  };
  const handleGroupDragOver = (e: React.DragEvent<HTMLDivElement>, groupId: string): void => {
    if (!draggingNodeId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget((prev) =>
      prev?.kind === 'group' && prev.groupId === groupId ? prev : { kind: 'group', groupId },
    );
  };
  const handleGroupDrop = (e: React.DragEvent<HTMLDivElement>, groupId: string): void => {
    const dragged = resolveDraggedId(e);
    if (!dragged) {
      clearDragState();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    clearDragState();
    void onMoveNode(dragged, groupId).then((ok) => {
      if (ok) expandGroup(groupId);
    });
  };
  const handleRowDragOver = (
    e: React.DragEvent<HTMLDivElement>,
    groupId: string,
    nodeId: string,
  ): void => {
    if (!draggingNodeId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (draggingNodeId === nodeId) {
      setDropTarget((prev) => (prev?.kind === 'node' ? null : prev));
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const position: NodeDropPosition =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropTarget((prev) =>
      prev?.kind === 'node' &&
      prev.groupId === groupId &&
      prev.nodeId === nodeId &&
      prev.position === position
        ? prev
        : { kind: 'node', groupId, nodeId, position },
    );
  };
  const handleRowDrop = (
    e: React.DragEvent<HTMLDivElement>,
    groupId: string,
    nodeId: string,
  ): void => {
    const dragged = resolveDraggedId(e);
    if (!dragged) {
      clearDragState();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const position: NodeDropPosition =
      dropTarget?.kind === 'node' && dropTarget.nodeId === nodeId ? dropTarget.position : 'after';
    clearDragState();
    if (dragged === nodeId) return;
    void onMoveNode(dragged, groupId, nodeId, position).then((ok) => {
      if (ok) expandGroup(groupId);
    });
  };
  return (
    <aside className="card pane-left">
      <div className="pane-head">
        <h2>
          <LibraryBig size={15} aria-hidden="true" />
          节点库
        </h2>
      </div>
      <div className="node-search-wrap">
        <Search size={13} className="node-search-icon" aria-hidden="true" />
        <input
          className="node-search"
          placeholder="搜索 别名 / host / 库名…"
          value={keyword}
          onChange={(e) => onKeyword(e.target.value)}
        />
      </div>
      <div className="ltabs">
        {LEFT_TABS.map((t) => (
          <button
            key={t.value}
            className={leftTab === t.value ? 'ltab active' : 'ltab'}
            onClick={() => onTab(t.value)}
          >
            {t.value === 'all' ? (
              <Layers size={12} aria-hidden="true" />
            ) : t.value === 'hist' ? (
              <History size={12} aria-hidden="true" />
            ) : t.value === 'mine' ? (
              <Star size={12} aria-hidden="true" />
            ) : (
              <Zap size={12} aria-hidden="true" />
            )}
            {t.label}
          </button>
        ))}
      </div>
      {leftTab === 'hist' ? (
        <div className="node-list">
          {histFiltered.map((h) => (
            <HistoryRow key={h.id} entry={h} onRestore={onRestoreHistory} />
          ))}
          {histFiltered.length === 0 && (
            <div className="empty">{nodesLoading ? '加载中…' : '暂无对比历史'}</div>
          )}
        </div>
      ) : (
        <div className="node-list">
          {grouped.map((section) => {
            const collapsed = collapsedGroupIds.has(section.group.id);
            const groupTotal = nodes.filter(
              (n) => resolveNodeGroup(n.group, groups).id === section.group.id,
            ).length;
            return (
              <div
                className={
                  'node-group-section' +
                  (collapsed ? ' collapsed' : '') +
                  (dropTarget?.kind === 'group' && dropTarget.groupId === section.group.id
                    ? ' drop-group'
                    : '')
                }
                key={section.group.id}
                style={groupColorStyle(section.group.color)}
                onDragOver={(e) => handleGroupDragOver(e, section.group.id)}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  setDropTarget((prev) =>
                    prev?.kind === 'group' && prev.groupId === section.group.id ? null : prev,
                  );
                }}
                onDrop={(e) => handleGroupDrop(e, section.group.id)}
              >
                <button
                  type="button"
                  className="node-group-head"
                  aria-expanded={!collapsed}
                  aria-label={`${collapsed ? '展开' : '折叠'}分组 ${section.group.name}`}
                  title={collapsed ? '展开分组' : '折叠分组'}
                  onClick={() => toggleGroupCollapsed(section.group.id)}
                >
                  <ChevronRight size={14} className="node-group-chevron" aria-hidden="true" />
                  {collapsed ? (
                    <Folder size={15} className="node-group-folder" aria-hidden="true" />
                  ) : (
                    <FolderOpen size={15} className="node-group-folder" aria-hidden="true" />
                  )}
                  <span className="node-group-name">{section.group.name}</span>
                  <span className="node-group-count">
                    {section.nodes.length}/{groupTotal}
                  </span>
                </button>
                {!collapsed && (
                  <div className="node-group-children">
                    {section.nodes.map((n) => (
                      <NodeCard
                        key={n.id}
                        node={n}
                        group={section.group}
                        latency={latencies[n.id]}
                        testing={testingId === n.id}
                        dragging={draggingNodeId === n.id}
                        dropIndicator={
                          dropTarget?.kind === 'node' &&
                          dropTarget.groupId === section.group.id &&
                          dropTarget.nodeId === n.id
                            ? dropTarget.position
                            : null
                        }
                        onPick={onPick}
                        onToggleStar={onToggleStar}
                        onEdit={onEditNode}
                        onRemove={onRemoveNode}
                        onTest={onTestNode}
                        onDragStartNode={(id) => {
                          setDraggingNodeId(id);
                          setDropTarget(null);
                        }}
                        onDragEndNode={clearDragState}
                        onDragOverNode={(e, id) => handleRowDragOver(e, section.group.id, id)}
                        onDropNode={(e, id) => handleRowDrop(e, section.group.id, id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {list.length === 0 && (
            <div className="empty">
              {leftTab === 'mine' ? '暂无收藏' : leftTab === 'fav' ? '暂无常用节点' : '暂无节点'}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// 节点分组管理弹窗：增删改 + 颜色 + 独立导入导出
// ---------------------------------------------------------------------------

function NodeGroupModal({
  groups,
  nodes,
  onClose,
  onSaveGroup,
  onRemoveGroup,
  onImportGroups,
  onToast,
}: {
  groups: NodeGroup[];
  nodes: NodeMeta[];
  onClose: () => void;
  onSaveGroup: (input: SaveNodeGroupInput) => Promise<SaveNodeGroupResult>;
  onRemoveGroup: (id: string) => Promise<boolean>;
  onImportGroups: (groups: NodeGroup[]) => NodeGroup[];
  onToast: (msg: string) => void;
}) {
  const [editing, setEditing] = useState<{ id: string | null; name: string; color: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const startAdd = (): void => {
    const unused = NODE_GROUP_PALETTE.find((c) => !groups.some((g) => g.color.toLowerCase() === c)) ?? NODE_GROUP_PALETTE[0];
    setError(null);
    setEditing({ id: null, name: '', color: unused });
  };

  const startEdit = (g: NodeGroup): void => {
    setError(null);
    setEditing({ id: g.id, name: g.name, color: normalizeGroupColor(g.color) });
  };

  const handleExport = async (): Promise<void> => {
    setError(null);
    try {
      const outcome = await saveTextFile(
        `sqldiff_node_groups_${Date.now()}.json`,
        serializeGroupExportJSON(groups),
        '导出节点分组配置',
      );
      if (outcome.status === 'canceled') return;
      const prefix = `已导出 ${groups.length} 个分组（无密码/密钥）`;
      onToast(
        outcome.status === 'saved'
          ? exportSavedMessage(prefix, outcome.filePath)
          : `${prefix}（当前为预览模式，文件由浏览器下载）`,
      );
    } catch (e) {
      const msg = sanitizeIpcError(e);
      setError(`导出分组失败：${msg}`);
    }
  };

  const handleImportFile = async (file: File): Promise<void> => {
    setError(null);
    try {
      const imported = parseGroupExportJSON(await file.text());
      const merged = onImportGroups(imported);
      onToast(`已导入 ${imported.length} 个分组（当前共 ${merged.length} 个，同名已合并）`);
    } catch (e) {
      setError(`导入分组失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (!editing) return;
    setError(null);
    const isDefault = editing.id === DEFAULT_NODE_GROUP.id;
    const input: SaveNodeGroupInput = {
      ...(editing.id ? { id: editing.id } : {}),
      name: isDefault ? DEFAULT_NODE_GROUP.name : editing.name,
      color: editing.color,
    };
    setBusy(true);
    try {
      const res = await onSaveGroup(input);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      onToast(editing.id ? `已更新分组：${res.group.name}` : `已新增分组：${res.group.name}`);
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (g: NodeGroup): Promise<void> => {
    if (g.id === DEFAULT_NODE_GROUP.id) return;
    if (!window.confirm(`删除分组「${g.name}」？其下节点将回落到默认分组。`)) return;
    setError(null);
    setBusy(true);
    try {
      const ok = await onRemoveGroup(g.id);
      if (!ok) {
        setError(`删除分组失败：${g.name}`);
        return;
      }
      onToast(`已删除分组：${g.name}（节点已回落默认分组）`);
      if (editing?.id === g.id) setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal node-group-modal" role="dialog" aria-label="节点分组管理">
        <div className="modal-head">
          <div className="modal-title">
            <FolderCog size={15} aria-hidden="true" />
            节点分组管理
          </div>
          <button className="modal-close" aria-label="关闭节点分组管理" title="关闭" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="node-group-tools">
          <button className="btn btn-sm btn-primary" onClick={startAdd} disabled={busy}>
            <Plus size={13} aria-hidden="true" />
            新增分组
          </button>
          <span className="node-group-tools-right">
            <button
              className="btn btn-sm"
              onClick={() => void handleExport()}
              title="导出分组名称与颜色（不含任何密码/密钥）"
            >
              <Download size={13} aria-hidden="true" />
              导出分组
            </button>
            <button
              className="btn btn-sm"
              onClick={() => fileRef.current?.click()}
              title="导入 SqlDiff 分组配置 JSON（同名合并颜色）"
            >
              <Upload size={13} aria-hidden="true" />
              导入分组
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleImportFile(f);
              }}
            />
          </span>
        </div>
        <div className="node-group-manage-list">
          {groups.map((g) => {
            const count = nodes.filter((n) => resolveNodeGroup(n.group, groups).id === g.id).length;
            const isDefault = g.id === DEFAULT_NODE_GROUP.id;
            return (
              <div
                className={editing?.id === g.id ? 'node-group-manage-row active' : 'node-group-manage-row'}
                key={g.id}
                style={groupColorStyle(g.color)}
              >
                <span className="node-group-swatch large" />
                <div className="node-group-manage-main">
                  <span className="node-group-manage-name">{g.name}</span>
                  {isDefault && <span className="badge b-obj">默认</span>}
                </div>
                <span className="node-group-manage-meta">
                  {count} 个节点 · {normalizeGroupColor(g.color).toUpperCase()}
                </span>
                <div className="node-group-manage-actions">
                  <button
                    className="mini-btn"
                    onClick={() => startEdit(g)}
                    aria-label={isDefault ? '修改默认分组颜色' : '编辑分组'}
                    title={isDefault ? '修改默认分组颜色' : '编辑分组'}
                  >
                    <Pencil size={12} aria-hidden="true" />
                  </button>
                  <button
                    className="mini-btn danger"
                    disabled={isDefault || busy}
                    onClick={() => void handleDelete(g)}
                    aria-label="删除分组"
                    title={isDefault ? '默认分组不可删除' : '删除分组（其下节点回落默认分组）'}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {editing && (
          <div className="node-group-editor">
            <div className="scenario-rules-head">
              <span>{editing.id ? '编辑分组' : '新增分组'}</span>
            </div>
            <label className="form-row">
              <span>名称 *</span>
              <input
                className="form-input"
                value={editing.id === DEFAULT_NODE_GROUP.id ? DEFAULT_NODE_GROUP.name : editing.name}
                disabled={editing.id === DEFAULT_NODE_GROUP.id}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="如：生产 / 预发 / 本地"
              />
            </label>
            <div className="form-row">
              <span>颜色</span>
              <div className="node-group-color-pick">
                <div className="node-group-palette" role="group" aria-label="预设分组颜色">
                  {NODE_GROUP_PALETTE.map((c) => {
                    const selected = normalizeGroupColor(editing.color) === c;
                    return (
                      <button
                        type="button"
                        key={c}
                        className={selected ? 'node-group-color-btn selected' : 'node-group-color-btn'}
                        style={{ background: c }}
                        aria-label={`选择颜色 ${c}`}
                        aria-pressed={selected}
                        title={c}
                        onClick={() => setEditing({ ...editing, color: c })}
                      />
                    );
                  })}
                </div>
                <label className="node-group-custom-color">
                  <span>自定义</span>
                  <input
                    type="color"
                    value={normalizeGroupColor(editing.color)}
                    aria-label="自定义分组颜色"
                    onChange={(e) => setEditing({ ...editing, color: e.target.value })}
                  />
                  <span className="mono">{normalizeGroupColor(editing.color).toUpperCase()}</span>
                </label>
              </div>
            </div>
            <div className="node-group-editor-actions">
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setEditing(null)}>
                <X size={13} aria-hidden="true" />
                取消
              </button>
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void handleSave()}>
                <Save size={13} aria-hidden="true" />
                {busy ? '保存中…' : '保存分组'}
              </button>
            </div>
          </div>
        )}
        {error && <div className="form-err">{error}</div>}
        <p className="form-hint">
          未设置分组、分组被删除或无法匹配的节点自动归入默认分组。分组颜色用于节点卡、A/B 槽与任务卡提醒；配置不含任何密码/密钥。
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 中上：对比槽
// ---------------------------------------------------------------------------

function Slot({
  which,
  kind,
  nodeId,
  snapshotId,
  nodes,
  snapshots,
  group,
  onDropNode,
  onSelect,
  onSetKind,
  onSelectSnapshot,
  onOpenSnapshots,
}: {
  which: 'A' | 'B';
  kind: CompareSlotKind;
  nodeId: string | null;
  snapshotId: string | null;
  nodes: NodeMeta[];
  snapshots: SnapshotMeta[];
  group: NodeGroup;
  onDropNode: (which: SlotId, id: string) => void;
  onSelect: (which: SlotId, id: string | null) => void;
  onSetKind: (which: SlotId, kind: CompareSlotKind) => void;
  onSelectSnapshot: (which: SlotId, id: string | null) => void;
  onOpenSnapshots: () => void;
}) {
  const node = kind === 'node' ? (nodes.find((n) => n.id === nodeId) ?? null) : null;
  const snap = kind === 'snapshot' ? (snapshots.find((s) => s.id === snapshotId) ?? null) : null;
  const filled = kind === 'node' ? !!node : !!snap;
  return (
    <div
      className={filled ? 'slot filled' : 'slot'}
      style={filled ? groupColorStyle(group.color) : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e) => {
        e.preventDefault();
        const id = e.dataTransfer.getData('text/plain');
        if (id) onDropNode(which, id);
      }}
    >
      <div className="slot-head">
        <div className="slot-label">{which === 'A' ? 'SOURCE · A' : 'TARGET · B'}</div>
        <select
          className="slot-kind-select"
          value={kind}
          aria-label={`${which} 侧来源类型`}
          title="切换来源：实时节点或离线快照"
          onChange={(e) => onSetKind(which, e.target.value as CompareSlotKind)}
        >
          <option value="node">节点</option>
          <option value="snapshot">快照</option>
        </select>
      </div>
      <div className="slot-body">
        {kind === 'node' ? (
          node ? (
            <>
              <div className="slot-node">
                {node.alias}
                <span className="slot-node-engine">{engineLabel(resolveEngine(node))}</span>
              </div>
              <div className="slot-node-sub">
                {node.host} · {node.database}
              </div>
              <div className="slot-group-badge">
                <span className="node-group-swatch" />
                {group.name}
              </div>
            </>
          ) : (
            '拖拽节点到此 / 下拉选择'
          )
        ) : snap ? (
          <>
            <div className="slot-node">
              {snapshotLabel(snap)}
              <span className="slot-node-engine">{engineLabel(snap.engine)}</span>
            </div>
            <div className="slot-node-sub">
              {snap.source.nodeAlias ? `${snap.source.nodeAlias} · ` : ''}
              {snap.source.database}
              {snap.source.host ? ` · ${snap.source.host}` : ''}
            </div>
            <div className="slot-group-badge">
              <span className="node-group-swatch" />
              离线快照 · {new Date(snap.createdAt).toLocaleDateString()}
            </div>
          </>
        ) : (
          '选择快照（可先在「管理快照」中创建）'
        )}
      </div>
      {kind === 'node' ? (
        <select
          className="slot-select"
          value={nodeId ?? ''}
          onChange={(e) => onSelect(which, e.target.value ? e.target.value : null)}
          title="下拉选择节点（二选一，可替代拖拽）"
        >
          <option value="">选择节点…</option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.alias}（{n.database}）
            </option>
          ))}
        </select>
      ) : (
        <>
          <select
            className="slot-select"
            value={snapshotId ?? ''}
            onChange={(e) => onSelectSnapshot(which, e.target.value ? e.target.value : null)}
            aria-label={`${which} 侧快照选择`}
            title="选择快照作为对比来源"
          >
            <option value="">选择快照…</option>
            {snapshots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{engineLabel(s.engine)}）
              </option>
            ))}
          </select>
          <button
            type="button"
            className="link-btn slot-snapshot-manage"
            onClick={onOpenSnapshots}
            title="打开 Schema 快照管理（创建 / 重命名 / 删除 / 导入导出）"
          >
            管理快照
          </button>
        </>
      )}
    </div>
  );
}

function ScenarioRulesPopover({
  scenario,
  anchorRect,
}: {
  scenario: Scenario;
  anchorRect: DOMRect;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gap = 8;
    const margin = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = anchorRect.left + anchorRect.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    let top = anchorRect.bottom + gap;
    if (top + h > window.innerHeight - margin) {
      top = Math.max(margin, anchorRect.top - h - gap);
    }
    setPos({ left, top });
  }, [anchorRect, scenario]);

  return createPortal(
    <div
      ref={ref}
      className="scenario-popover"
      role="tooltip"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      <div className="scenario-popover-head">
        <span className="scenario-popover-title">{scenario.name}</span>
        <span className="scenario-popover-sub">{scenario.rules.length} 条规则</span>
      </div>
      <div className="scenario-popover-list">
        {scenario.rules.map((r) => (
          <div className="scenario-popover-rule" key={r.id}>
            <span className="scenario-popover-object">{scenarioObjectLabel(r.object)}</span>
            <span className="scenario-popover-arrow">→</span>
            <span className="scenario-popover-action">{scenarioActionLabel(r.action)}</span>
          </div>
        ))}
        {scenario.rules.length === 0 && <div className="scenario-popover-empty">暂无规则</div>}
      </div>
    </div>,
    document.body,
  );
}

function CompareSlots({
  nodes,
  snapshots,
  groups,
  slotA,
  slotB,
  slotKindA,
  slotKindB,
  slotSnapA,
  slotSnapB,
  scenarios,
  selectedScenarioIds,
  tableFilter,
  comparing,
  progress,
  progressPct,
  lastComboText,
  collapsed,
  onDropNode,
  onSelect,
  onSwap,
  onClear,
  onSetSlotKind,
  onSetSlotSnapshot,
  onOpenSnapshots,
  onToggleScenario,
  onManageScenarios,
  onTableFilter,
  onRun,
  onCancel,
  onToggleCollapsed,
}: {
  nodes: NodeMeta[];
  snapshots: SnapshotMeta[];
  groups: NodeGroup[];
  slotA: string | null;
  slotB: string | null;
  slotKindA: CompareSlotKind;
  slotKindB: CompareSlotKind;
  slotSnapA: string | null;
  slotSnapB: string | null;
  scenarios: Scenario[];
  selectedScenarioIds: string[];
  tableFilter: string;
  comparing: boolean;
  progress: string;
  progressPct: number;
  lastComboText: string;
  collapsed: boolean;
  onDropNode: (which: SlotId, id: string) => void;
  onSelect: (which: SlotId, id: string | null) => void;
  onSwap: () => void;
  onClear: () => void;
  onSetSlotKind: (which: SlotId, kind: CompareSlotKind) => void;
  onSetSlotSnapshot: (which: SlotId, id: string | null) => void;
  onOpenSnapshots: () => void;
  onToggleScenario: (id: string) => void;
  onManageScenarios: () => void;
  onTableFilter: (v: string) => void;
  onRun: () => void;
  onCancel: () => void;
  onToggleCollapsed: () => void;
}) {
  const enabledScenarios = scenarios.filter((s) => s.enabled);
  const selectedScenarios = enabledScenarios.filter((s) => selectedScenarioIds.includes(s.id));
  const hasRunnableRules = selectedScenarios.some((s) => s.rules.length > 0);
  const sourceA = compareSourceOfSlot(slotKindA, slotA, slotSnapA);
  const sourceB = compareSourceOfSlot(slotKindB, slotB, slotSnapB);
  const canRun = !comparing && !!sourceA && !!sourceB && hasRunnableRules;
  const nodeA = slotKindA === 'node' ? (nodes.find((n) => n.id === slotA) ?? null) : null;
  const nodeB = slotKindB === 'node' ? (nodes.find((n) => n.id === slotB) ?? null) : null;
  const snapA = slotKindA === 'snapshot' ? (snapshots.find((s) => s.id === slotSnapA) ?? null) : null;
  const snapB = slotKindB === 'snapshot' ? (snapshots.find((s) => s.id === slotSnapB) ?? null) : null;
  const engineA = sourceA ? (sourceA.kind === 'node' ? (nodeA ? resolveEngine(nodeA) : null) : (snapA?.engine ?? null)) : null;
  const engineB = sourceB ? (sourceB.kind === 'node' ? (nodeB ? resolveEngine(nodeB) : null) : (snapB?.engine ?? null)) : null;
  const aliasA = nodeA?.alias ?? (snapA ? snapshotLabel(snapA) : '未选 A');
  const aliasB = nodeB?.alias ?? (snapB ? snapshotLabel(snapB) : '未选 B');
  const crossEngineMsg =
    engineA && engineB && !isSameEngine(engineA, engineB)
      ? crossEngineMessage(engineA, engineB)
      : null;
  const { includeData } = requiredScopesForScenarios(scenarios, selectedScenarioIds);
  const snapshotDataWarn =
    includeData && (slotKindA === 'snapshot' || slotKindB === 'snapshot')
      ? SNAPSHOT_NO_DATA_MESSAGE
      : null;
  const groupA = resolveNodeGroup(nodeA?.group, groups);
  const groupB = resolveNodeGroup(nodeB?.group, groups);
  const [hoveredScenario, setHoveredScenario] = useState<{ scenario: Scenario; rect: DOMRect } | null>(null);

  useEffect(() => {
    if (collapsed) setHoveredScenario(null);
  }, [collapsed]);
  return (
    <div className={collapsed ? 'card compare-card collapsed' : 'card compare-card'}>
      <div className="compare-body">
        <div className="compare-body-inner">
          <div className="slots">
            <Slot
              which="A"
              kind={slotKindA}
              nodeId={slotA}
              snapshotId={slotSnapA}
              nodes={nodes}
              snapshots={snapshots}
              group={groupA}
              onDropNode={onDropNode}
              onSelect={onSelect}
              onSetKind={onSetSlotKind}
              onSelectSnapshot={onSetSlotSnapshot}
              onOpenSnapshots={onOpenSnapshots}
            />
            <div className="slot-actions">
              <button className="btn" title="交换 A/B（替代老 --reverse）" onClick={onSwap}>
                <ArrowRightLeft size={14} aria-hidden="true" />
                交换
              </button>
              <button className="btn btn-ghost" onClick={onClear}>
                <Eraser size={14} aria-hidden="true" />
                清空
              </button>
            </div>
            <Slot
              which="B"
              kind={slotKindB}
              nodeId={slotB}
              snapshotId={slotSnapB}
              nodes={nodes}
              snapshots={snapshots}
              group={groupB}
              onDropNode={onDropNode}
              onSelect={onSelect}
              onSetKind={onSetSlotKind}
              onSelectSnapshot={onSetSlotSnapshot}
              onOpenSnapshots={onOpenSnapshots}
            />
          </div>
          <div className="scenario-pick-row">
            <div className="scenario-pick-head">
              <span className="scenario-pick-title">对比场景</span>
              <span className="hint">
                已选 {selectedScenarios.length} / {enabledScenarios.length}
              </span>
              <button className="link-btn" onClick={onManageScenarios} title="新增 / 编辑 / 复制 / 删除场景规则">
                <Settings2 size={13} aria-hidden="true" />
                管理场景
              </button>
            </div>
            <div className="scenario-chips" role="group" aria-label="对比场景选择">
              {enabledScenarios.map((s) => {
                const active = selectedScenarioIds.includes(s.id);
                return (
                  <label
                    key={s.id}
                    className={active ? 'scenario-chip active' : 'scenario-chip'}
                    onMouseEnter={(e) =>
                      setHoveredScenario({ scenario: s, rect: e.currentTarget.getBoundingClientRect() })
                    }
                    onMouseLeave={() => setHoveredScenario(null)}
                    onFocus={(e) =>
                      setHoveredScenario({ scenario: s, rect: e.currentTarget.getBoundingClientRect() })
                    }
                    onBlur={() => setHoveredScenario(null)}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => onToggleScenario(s.id)}
                    />
                    <span>{s.name}</span>
                    <span className="scenario-chip-count">{s.rules.length} 规则</span>
                  </label>
                );
              })}
              {enabledScenarios.length === 0 && (
                <span className="hint">{scenarios.length === 0 ? '暂无场景' : '暂无启用场景'}</span>
              )}
            </div>
          </div>
          <div className="scope-row">
            <input
              className="table-filter"
              placeholder="表搜索过滤…"
              title="表名子串过滤（只作用于表），对比时传给 compare.run"
              value={tableFilter}
              onChange={(e) => onTableFilter(e.target.value)}
            />
            <button className="btn btn-primary" disabled={!canRun} onClick={onRun} title="快捷键 ⌘/Ctrl + Enter">
              <Play size={14} aria-hidden="true" />
              {comparing ? '对比中…' : '对比'}
            </button>
            {comparing && (
              <button className="btn btn-ghost" onClick={onCancel} title="中断数据拉取（结构对比不可中断）">
                <X size={13} aria-hidden="true" />
                取消
              </button>
            )}
          </div>
          {comparing && (
            <div className="progress" role="progressbar" aria-label="对比进度">
              <div className="progress-fill" style={{ width: `${Math.max(4, progressPct)}%` }} />
              <span className="progress-text">{progress || '对比中…'}</span>
            </div>
          )}
          {crossEngineMsg && (
            <div className="compare-engine-warn" role="alert">
              {crossEngineMsg}
            </div>
          )}
          {snapshotDataWarn && (
            <div className="compare-engine-warn" role="alert">
              {snapshotDataWarn}
            </div>
          )}
          {lastComboText && <div className="compare-meta">上次：{lastComboText}</div>}
        </div>
      </div>
      {collapsed && (
        <div className="compare-collapsed-summary" aria-live="polite">
          <div className="compare-collapsed-item">
            <span className="compare-collapsed-label">A</span>
            {(nodeA || snapA) && <span className="node-group-swatch" style={{ background: normalizeGroupColor(groupA.color) }} />}
            <span className="mono">{aliasA}</span>
            {nodeA && <span className="hint">{groupA.name} · {nodeA.host} · {nodeA.database}</span>}
            {snapA && <span className="hint">离线快照 · {engineLabel(snapA.engine)} · {snapA.source.database}</span>}
          </div>
          <div className="compare-collapsed-item">
            <span className="compare-collapsed-label">B</span>
            {(nodeB || snapB) && <span className="node-group-swatch" style={{ background: normalizeGroupColor(groupB.color) }} />}
            <span className="mono">{aliasB}</span>
            {nodeB && <span className="hint">{groupB.name} · {nodeB.host} · {nodeB.database}</span>}
            {snapB && <span className="hint">离线快照 · {engineLabel(snapB.engine)} · {snapB.source.database}</span>}
          </div>
          <div className="compare-collapsed-item">
            <span className="compare-collapsed-label">场景 {selectedScenarios.length}/{enabledScenarios.length}</span>
            <span>{selectedScenarios.length > 0 ? selectedScenarios.map((s) => `${s.name}（${s.rules.length}）`).join('、') : '无'}</span>
          </div>
          {tableFilter && (
            <div className="compare-collapsed-item">
              <span className="compare-collapsed-label">表过滤</span>
              <span className="mono">{tableFilter}</span>
            </div>
          )}
          {lastComboText && (
            <div className="compare-collapsed-item compare-collapsed-last">
              <span className="compare-collapsed-label">上次</span>
              <span>{lastComboText}</span>
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className={collapsed ? 'compare-toggle collapsed' : 'compare-toggle'}
        aria-expanded={!collapsed}
        aria-label={collapsed ? '展开对比配置' : '收起对比配置，扩大任务卡区域'}
        title={collapsed ? '展开对比配置' : '收起对比配置，扩大任务卡区域查看 SQL'}
        onClick={onToggleCollapsed}
      >
        <span className="compare-toggle-chevron" />
      </button>
      {!collapsed && hoveredScenario && (
        <ScenarioRulesPopover scenario={hoveredScenario.scenario} anchorRect={hoveredScenario.rect} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 场景配置：场景 = 名称 + 多条规则（对象 × 动作）
// ---------------------------------------------------------------------------

function cloneScenario(s: Scenario): Scenario {
  return { id: s.id, name: s.name, enabled: s.enabled, rules: s.rules.map((r) => ({ ...r })) };
}

function nextUnusedRule(rules: ScenarioRule[]): { object: ScenarioObject; action: ScenarioAction } | null {
  const used = new Set(rules.map((r) => `${r.object}:${r.action}`));
  for (const o of SCENARIO_OBJECTS) {
    for (const a of SCENARIO_ACTIONS) {
      if (!used.has(`${o.value}:${a.value}`)) {
        return { object: o.value, action: a.value };
      }
    }
  }
  return null;
}

function ScenarioModal({
  scenarios,
  onClose,
  onSaveScenario,
  onSetScenarioEnabled,
  onDuplicateScenario,
  onRemoveScenario,
  onResetScenarios,
  onToast,
}: {
  scenarios: Scenario[];
  onClose: () => void;
  onSaveScenario: (scenario: Scenario) => void;
  onSetScenarioEnabled: (id: string, enabled: boolean) => void;
  onDuplicateScenario: (id: string) => void;
  onRemoveScenario: (id: string) => void;
  onResetScenarios: () => void;
  onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<Scenario | null>(() =>
    scenarios[0] ? cloneScenario(scenarios[0]) : null,
  );
  const [error, setError] = useState<string | null>(null);

  // 场景列表被外部动作（恢复默认 / 删除当前场景）替换时，把草稿同步到仍存在的场景。
  useEffect(() => {
    if (draft && scenarios.some((s) => s.id === draft.id)) return;
    setDraft(scenarios[0] ? cloneScenario(scenarios[0]) : null);
    setError(null);
    // 只在场景列表变化时校正，不覆盖用户正在编辑的草稿。
  }, [scenarios]);

  const selectScenario = (s: Scenario): void => {
    setDraft(cloneScenario(s));
    setError(null);
  };

  const handleAdd = (): void => {
    const s: Scenario = {
      id: createScenarioId(),
      name: `新场景 ${scenarios.length + 1}`,
      enabled: true,
      rules: [{ id: createRuleId(), object: 'table', action: 'add' }],
    };
    onSaveScenario(s);
    setDraft(cloneScenario(s));
    setError(null);
    onToast(`已新增场景：${s.name}`);
  };

  const toggleScenarioEnabled = (s: Scenario, enabled: boolean): void => {
    onSetScenarioEnabled(s.id, enabled);
    if (draft?.id === s.id) setDraft({ ...draft, enabled });
  };

  const handleDuplicate = (): void => {
    if (!draft) return;
    onDuplicateScenario(draft.id);
    setError(null);
    onToast(`已复制场景：${draft.name}`);
  };

  const handleRemove = (): void => {
    if (!draft) return;
    if (!window.confirm(`删除场景「${draft.name}」？其下所有规则一并删除。`)) return;
    const removedName = draft.name;
    const rest = scenarios.filter((s) => s.id !== draft.id);
    onRemoveScenario(draft.id);
    setDraft(rest[0] ? cloneScenario(rest[0]) : null);
    setError(null);
    onToast(`已删除场景：${removedName}`);
  };

  const handleReset = (): void => {
    if (!window.confirm('恢复默认场景配置？当前自定义场景将被覆盖。')) return;
    onResetScenarios();
    // 恢复默认后草稿必须回到默认场景：内置场景 id 未变，只靠 scenarios 变化
    // 无法区分「列表替换」与「用户编辑」，草稿会保留重置前的旧值，再保存就覆盖默认。
    const first = defaultScenarios()[0];
    setDraft(first ? cloneScenario(first) : null);
    setError(null);
    onToast('已恢复默认场景配置');
  };

  const updateRule = (ruleId: string, patch: Partial<ScenarioRule>): void => {
    setDraft((d) =>
      d ? { ...d, rules: d.rules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r)) } : d,
    );
    setError(null);
  };

  const removeRule = (ruleId: string): void => {
    setDraft((d) => (d ? { ...d, rules: d.rules.filter((r) => r.id !== ruleId) } : d));
    setError(null);
  };

  const addRule = (): void => {
    if (!draft) return;
    const next = nextUnusedRule(draft.rules);
    if (!next) {
      onToast('21 种对象 × 动作组合已全部覆盖');
      return;
    }
    setDraft({ ...draft, rules: [...draft.rules, { id: createRuleId(), ...next }] });
    setError(null);
  };

  const handleSave = (): void => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setError('场景名称不能为空');
      return;
    }
    if (draft.rules.length === 0) {
      setError('场景至少需要一条规则');
      return;
    }
    const seen = new Set<string>();
    for (const r of draft.rules) {
      const key = `${r.object}:${r.action}`;
      if (seen.has(key)) {
        setError(`规则重复：${ruleLabel(r)}（同场景内每个对象×动作只能出现一次）`);
        return;
      }
      seen.add(key);
    }
    onSaveScenario({ id: draft.id, name, enabled: draft.enabled !== false, rules: draft.rules.map((r) => ({ ...r })) });
    setDraft({ ...draft, name, enabled: draft.enabled !== false, rules: draft.rules.map((r) => ({ ...r })) });
    setError(null);
    onToast(`已保存场景：${name}`);
  };

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal-wide" role="dialog" aria-label="场景管理">
        <div className="modal-head">
          <div className="modal-title">
            <Settings2 size={15} aria-hidden="true" />
            场景管理
          </div>
          <button
            className="modal-close"
            aria-label="关闭场景管理"
            title="关闭"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="scenario-manage">
          <div className="scenario-manage-list">
            <button className="btn btn-sm btn-primary" onClick={handleAdd}>
              <Plus size={13} aria-hidden="true" />
              新建场景
            </button>
            <div className="scenario-manage-items">
              {scenarios.map((s) => (
                <div
                  key={s.id}
                  className={
                    (draft?.id === s.id ? 'scenario-manage-item active' : 'scenario-manage-item') +
                    (s.enabled ? '' : ' disabled')
                  }
                >
                  <button className="scenario-manage-select" onClick={() => selectScenario(s)}>
                    <span className="scenario-manage-name">{s.name}</span>
                    <span className="hint">{s.rules.length} 规则{s.enabled ? '' : ' · 已停用'}</span>
                  </button>
                  <label className="scenario-enable-toggle" title={s.enabled ? '停用场景' : '启用场景'}>
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={(e) => toggleScenarioEnabled(s, e.target.checked)}
                      aria-label={`${s.enabled ? '停用' : '启用'}场景 ${s.name}`}
                    />
                    <span>{s.enabled ? '启用' : '停用'}</span>
                  </label>
                </div>
              ))}
              {scenarios.length === 0 && <div className="empty">暂无场景，点上方新建或恢复默认</div>}
            </div>
            <button className="link-btn" onClick={handleReset}>
              <RotateCcw size={13} aria-hidden="true" />
              恢复默认场景
            </button>
          </div>
          <div className="scenario-manage-editor">
            {draft ? (
              <>
                <div className="form-row">
                  <span>场景名称</span>
                  <input
                    className="form-input"
                    value={draft.name}
                    onChange={(e) => {
                      setDraft({ ...draft, name: e.target.value });
                      setError(null);
                    }}
                    placeholder="场景名称"
                  />
                </div>
                <div className="scenario-rules-head">
                  <span>规则（对象 × 动作）</span>
                  <button className="mini-btn" onClick={addRule}>
                    <Plus size={12} aria-hidden="true" />
                    添加规则
                  </button>
                </div>
                <div className="scenario-rule-list">
                  {draft.rules.map((r, i) => (
                    <div className="scenario-rule-row" key={r.id}>
                      <span className="hint">#{i + 1}</span>
                      <select
                        className="slot-select"
                        value={r.object}
                        aria-label={`规则 ${i + 1} 对象`}
                        onChange={(e) =>
                          updateRule(r.id, { object: e.target.value as ScenarioObject })
                        }
                      >
                        {SCENARIO_OBJECTS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <select
                        className="slot-select"
                        value={r.action}
                        aria-label={`规则 ${i + 1} 动作`}
                        onChange={(e) =>
                          updateRule(r.id, { action: e.target.value as ScenarioAction })
                        }
                      >
                        {SCENARIO_ACTIONS.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                      <span className="badge b-obj">{ruleLabel(r)}</span>
                      <button
                        className="mini-btn danger"
                        title="删除该规则"
                        aria-label="删除该规则"
                        onClick={() => removeRule(r.id)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  {draft.rules.length === 0 && (
                    <div className="empty">暂无规则 — 点「添加规则」选择对象 × 动作</div>
                  )}
                </div>
                {error && <div className="form-err">{error}</div>}
              </>
            ) : (
              <div className="empty">选择左侧场景进行编辑，或点「新建场景」</div>
            )}
          </div>
        </div>
        <div className="modal-actions">
          <span className="modal-actions-right">
            {draft && (
              <>
                <button className="btn btn-ghost" onClick={handleDuplicate}>
                  <Copy size={13} aria-hidden="true" />
                  复制场景
                </button>
                <button className="btn btn-ghost" onClick={handleRemove}>
                  <Trash2 size={13} aria-hidden="true" />
                  删除场景
                </button>
              </>
            )}
            <button className="btn btn-primary" disabled={!draft} onClick={handleSave}>
              <Save size={13} aria-hidden="true" />
              保存场景
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 任务板：按场景分组，场景内每规则一张任务卡（横向滚动）
// ---------------------------------------------------------------------------

function cardPreflightDisabledReason(
  card: ScenarioTaskCard,
  resultSource: ResultSource | null,
  lastCompareRequest: CompareRequest | null,
  comparing: boolean,
  preflightRunningKey: string | null,
): string | null {
  if (resultSource !== 'real') return 'demo 结果不可运行 Preflight';
  if (lastCompareRequest == null) return '请先完成一次真实比较';
  if (requestHasSnapshot(lastCompareRequest)) return '快照对比不支持 Preflight';
  if (comparing) return '对比中不可运行 Preflight';
  if (preflightRunningKey != null) return 'Preflight 运行中…';
  if (!card.items.some((it) => it.objectType === 'table')) return 'Preflight 仅支持表级 DDL';
  return null;
}

function TaskCard({
  card,
  aName,
  bName,
  aGroup,
  bGroup,
  engine = DEFAULT_ENGINE,
  canReview,
  preflightReport,
  preflightRunning,
  preflightDisabledReason,
  overrides,
  expanded,
  onFullscreen,
  onReview,
  onShowRisk,
  onRunPreflight,
  onExportPreflight,
  onApplySuggestion,
  onRevertSuggestion,
  onToast,
}: {
  card: ScenarioTaskCard;
  aName: string;
  bName: string;
  aGroup: NodeGroup;
  bGroup: NodeGroup;
  engine?: Engine;
  canReview: boolean;
  preflightReport?: PreflightReport;
  preflightRunning: boolean;
  preflightDisabledReason: string | null;
  overrides: Record<string, string>;
  expanded?: boolean;
  onFullscreen?: () => void;
  onReview: (card: ScenarioTaskCard) => void;
  onShowRisk: (card: ScenarioTaskCard) => void;
  onRunPreflight: (card: ScenarioTaskCard) => void;
  onExportPreflight: (report: PreflightReport) => void;
  onApplySuggestion: (edit: SuggestedEdit) => void;
  onRevertSuggestion: (edit: SuggestedEdit) => void;
  onToast: (msg: string) => void;
}) {
  const items = card.items;
  const title = ruleLabel(card.rule);
  const hasDrop = items.some((it) => it.changeType === 'DROP');
  const [visibleCount, setVisibleCount] = useState(() => Math.min(items.length, TASK_SQL_PAGE_SIZE));
  const shownCount = Math.min(visibleCount, items.length);
  const capped = shownCount < items.length;

  useEffect(() => {
    setVisibleCount(Math.min(items.length, TASK_SQL_PAGE_SIZE));
  }, [items]);

  const previewText = useMemo(() => {
    if (items.length === 0) return '';
    return buildExportText(items.slice(0, shownCount), {
      aName,
      bName,
      at: new Date().toISOString(),
      engine,
    });
  }, [items, shownCount, aName, bName, engine]);
  const highlighted = useMemo(() => highlightSql(previewText), [previewText]);
  const maxRisk = items.some((it) => it.risk === 'high')
    ? 'high'
    : items.some((it) => it.risk === 'medium')
      ? 'medium'
      : 'low';

  const confirmDrop = (): boolean => {
    if (!hasDrop) return true;
    return window.confirm(`「${title}」含 DROP 高危语句，执行前请备份。确认复制吗？`);
  };

  const handleExport = async (): Promise<void> => {
    if (items.length === 0) {
      onToast('该任务卡暂无可导出的 SQL');
      return;
    }
    try {
      const fullText = buildExportText(items, { aName, bName, at: new Date().toISOString(), engine });
      const outcome = await saveTextFile(
        `sqldiff_${card.rule.object}_${card.rule.action}_${Date.now()}.sql`,
        fullText,
        `导出 SqlDiff SQL（${title}）`,
      );
      if (outcome.status === 'canceled') return;
      const prefix = `已导出「${title}」.sql（共 ${items.length} 条）`;
      onToast(
        outcome.status === 'saved'
          ? exportSavedMessage(prefix, outcome.filePath)
          : `${prefix}（当前为预览模式，文件由浏览器下载）`,
      );
    } catch (e) {
      onToast(`导出失败：${sanitizeIpcError(e)}`);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (items.length === 0) {
      onToast('该任务卡暂无可复制的 SQL');
      return;
    }
    const fullText = buildExportText(items, { aName, bName, at: new Date().toISOString(), engine });
    if (exceedsClipboardLimit(fullText)) {
      const kb = Math.ceil(fullText.length / 1024);
      const goExport = window.confirm(
        `共 ${items.length} 条 SQL（约 ${kb} KB），超出剪贴板承载上限。\n是否改为导出 .sql？`,
      );
      if (goExport) await handleExport();
      else onToast('内容过大，请使用「导出」');
      return;
    }
    if (!confirmDrop()) return;
    const ok = await copyText(fullText);
    onToast(ok ? `已复制全部 ${items.length} 条` : '复制失败，请改用「导出」');
  };

  const handleSqlScroll = (e: React.UIEvent<HTMLPreElement>): void => {
    if (visibleCount >= items.length) return;
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 64) {
      setVisibleCount((c) => Math.min(items.length, c + TASK_SQL_PAGE_SIZE));
    }
  };

  return (
    <div
      className={expanded ? 'card task-card expanded' : 'card task-card'}
      role="article"
      aria-label={`任务卡 ${title}`}
      style={
        {
          '--a-group-color': normalizeGroupColor(aGroup.color),
          '--b-group-color': normalizeGroupColor(bGroup.color),
        } as CSSProperties
      }
    >
      <div className="task-card-head">
        <div className="task-card-color-split" aria-hidden="true" />
        <div className="task-card-title">
          <span className="task-rule-label">{title}</span>
          <span className="badge b-obj">{items.length} 条</span>
          {!expanded && onFullscreen && (
            <button
              type="button"
              className="task-fullscreen-btn"
              aria-label={`全屏查看任务卡 ${title}`}
              title="全屏查看任务卡"
              onClick={(e) => {
                e.stopPropagation();
                onFullscreen();
              }}
            >
              <Maximize2 size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="task-card-direction">
          <span className="task-card-group-badge" style={groupColorStyle(aGroup.color)}>
            <span className="node-group-swatch" />A · {aGroup.name}
          </span>
          <span className="task-card-direction-arrow">→</span>
          <span className="task-card-group-badge" style={groupColorStyle(bGroup.color)}>
            <span className="node-group-swatch" />B · {bGroup.name}
          </span>
        </div>
        {hasDrop && (
          <div className="drop-alert task-drop-alert">
            <TriangleAlert size={14} aria-hidden="true" />
            含 DROP 高危语句，执行前请备份
          </div>
        )}
      </div>
      <div className="sql-mode">
        {items.length === 0
          ? '无命中'
          : capped
            ? `已显示 ${shownCount} / 共 ${items.length} 条 · 下滑加载更多`
            : `共 ${items.length} 条`}
      </div>
      {items.length > 0 ? (
        <pre
          className="sql-view task-sql-view"
          onScroll={handleSqlScroll}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      ) : (
        <pre className="sql-view task-sql-view">无命中</pre>
      )}
      <div className="task-card-actions">
        <button
          className="btn btn-sm btn-primary"
          disabled={items.length === 0}
          onClick={() => void handleCopy()}
          title="复制该任务卡全部 SQL（含头注释；含 DROP 需二次确认）"
        >
          <Copy size={13} aria-hidden="true" />
          复制
        </button>
        <button
          className="btn btn-sm"
          disabled={items.length === 0}
          onClick={() => void handleExport()}
          title="导出该任务卡全部 SQL 为 .sql"
        >
          <Download size={13} aria-hidden="true" />
          导出
        </button>
        <button
          className="btn btn-sm"
          disabled={!canReview}
          onClick={() => onReview(card)}
          title={canReview ? '打开该任务卡的审查报告预览（可导出 JSON + Markdown）' : '仅真实比较可生成审查报告预览'}
        >
          <FileSearch size={13} aria-hidden="true" />
          审查
        </button>
        <button
          className={`btn btn-sm risk-btn ${items.length > 0 ? riskClass(maxRisk) : ''}`}
          disabled={items.length === 0}
          onClick={() => onShowRisk(card)}
          title={
            items.length === 0
              ? '无命中差异，暂无风险说明'
              : `查看风险说明（${items.length} 条，最高${riskLabel(maxRisk)}风险）`
          }
        >
          <TriangleAlert size={13} aria-hidden="true" />
          风险
        </button>
        <button
          className="btn btn-sm"
          disabled={preflightDisabledReason != null}
          onClick={() => onRunPreflight(card)}
          title={preflightDisabledReason ?? '对该任务卡的表级 DDL 运行只读 Preflight 检查'}
        >
          <ShieldCheck size={13} aria-hidden="true" />
          {preflightRunning ? 'Preflight 运行中…' : 'Preflight'}
        </button>
      </div>
      {preflightReport && (
        <div className="task-card-preflight">
          <div
            className={`preflight-verdict preflight-verdict-${getSummary(preflightReport).decision.toLowerCase()}`}
            role="status"
            aria-live="polite"
          >
            <strong>{getSummary(preflightReport).decision}</strong>
            <span>
              · {preflightReport.verdict.blocking} blocking / {preflightReport.verdict.warnings} warnings / {preflightReport.verdict.unknowns} unknowns
            </span>
            <button
              type="button"
              className="btn btn-sm preflight-export-btn"
              onClick={() => onExportPreflight(preflightReport)}
              title="导出该任务卡的 Preflight 报告（JSON + 结论 Markdown + 详细 Markdown）"
            >
              导出 Preflight 报告
            </button>
          </div>
          <PreflightSuggestions
            report={preflightReport}
            items={items}
            overrides={overrides}
            onApply={onApplySuggestion}
            onRevert={onRevertSuggestion}
          />
        </div>
      )}
    </div>
  );
}

function ScenarioTaskBoard({
  groups,
  resultSource,
  lastCompareRequest,
  comparing,
  preflightResults,
  preflightRunningKey,
  overrides,
  aName,
  bName,
  aGroup,
  bGroup,
  engine = DEFAULT_ENGINE,
  notice,
  onReview,
  onShowRisk,
  onRunPreflight,
  onExportPreflight,
  onApplySuggestion,
  onRevertSuggestion,
  onToast,
  onFullscreen,
}: {
  groups: ScenarioGroup[];
  resultSource: ResultSource | null;
  lastCompareRequest: CompareRequest | null;
  comparing: boolean;
  preflightResults: Record<string, PreflightReport>;
  preflightRunningKey: string | null;
  overrides: Record<string, string>;
  aName: string;
  bName: string;
  aGroup: NodeGroup;
  bGroup: NodeGroup;
  engine?: Engine;
  notice: string | null;
  onReview: (card: ScenarioTaskCard) => void;
  onShowRisk: (card: ScenarioTaskCard) => void;
  onRunPreflight: (card: ScenarioTaskCard) => void;
  onExportPreflight: (report: PreflightReport) => void;
  onApplySuggestion: (edit: SuggestedEdit) => void;
  onRevertSuggestion: (edit: SuggestedEdit) => void;
  onToast: (msg: string) => void;
  onFullscreen: (card: ScenarioTaskCard) => void;
}) {
  const canReview = resultSource === 'real' && lastCompareRequest != null && !comparing;
  if (groups.length === 0) {
    return (
      <div className="task-board">
        {notice && (
          <div className="task-board-notice" role="status">
            {notice}
          </div>
        )}
        <div className="card">
          <div className="empty">暂无任务卡</div>
        </div>
      </div>
    );
  }
  const hasAnyCard = groups.some((g) => g.cards.length > 0);
  return (
    <div className="task-board">
      {notice && (
        <div className="task-board-notice" role="status">
          {notice}
        </div>
      )}
      {!hasAnyCard && (
        <div className="card">
          <div className="empty">所选场景暂无规则</div>
        </div>
      )}
      <div className="task-board-track" role="region" aria-label="场景任务卡">
        {groups.map((group) => (
          <section className="task-group" key={group.scenario.id} aria-label={`场景 ${group.scenario.name}`}>
            <div className="task-group-head">
              <h3>
                <ListChecks size={14} aria-hidden="true" />
                {group.scenario.name}
              </h3>
              <span className="hint">{group.cards.length} 条规则</span>
            </div>
            <div className="task-cards">
              {group.cards.map((card) => {
                const preflightDisabledReason = cardPreflightDisabledReason(
                  card,
                  resultSource,
                  lastCompareRequest,
                  comparing,
                  preflightRunningKey,
                );
                const report = preflightResults[card.key];
                return (
                  <TaskCard
                    key={card.key}
                    card={card}
                    aName={aName}
                    bName={bName}
                    aGroup={aGroup}
                    bGroup={bGroup}
                    engine={engine}
                    canReview={canReview}
                    preflightReport={report}
                    preflightRunning={preflightRunningKey === card.key}
                    preflightDisabledReason={preflightDisabledReason}
                    overrides={overrides}
                    onReview={onReview}
                    onShowRisk={onShowRisk}
                    onRunPreflight={onRunPreflight}
                    onExportPreflight={onExportPreflight}
                    onApplySuggestion={onApplySuggestion}
                    onRevertSuggestion={onRevertSuggestion}
                    onToast={onToast}
                    onFullscreen={() => onFullscreen(card)}
                  />
                );
              })}
              {group.cards.length === 0 && (
                <div className="card task-card-empty">
                  <div className="empty">该场景暂无规则</div>
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 任务卡全屏弹窗：复用同一 TaskCard（SQL 分页 / 复制 / 导出 / 审查 / 风险 / Preflight）
// ---------------------------------------------------------------------------

function TaskCardFullscreenModal({
  card,
  aName,
  bName,
  aGroup,
  bGroup,
  engine = DEFAULT_ENGINE,
  resultSource,
  lastCompareRequest,
  comparing,
  preflightReport,
  preflightRunning,
  preflightDisabledReason,
  overrides,
  onClose,
  onReview,
  onShowRisk,
  onRunPreflight,
  onExportPreflight,
  onApplySuggestion,
  onRevertSuggestion,
  onToast,
}: {
  card: ScenarioTaskCard;
  aName: string;
  bName: string;
  aGroup: NodeGroup;
  bGroup: NodeGroup;
  engine?: Engine;
  resultSource: ResultSource | null;
  lastCompareRequest: CompareRequest | null;
  comparing: boolean;
  preflightReport?: PreflightReport;
  preflightRunning: boolean;
  preflightDisabledReason: string | null;
  overrides: Record<string, string>;
  onClose: () => void;
  onReview: (card: ScenarioTaskCard) => void;
  onShowRisk: (card: ScenarioTaskCard) => void;
  onRunPreflight: (card: ScenarioTaskCard) => void;
  onExportPreflight: (report: PreflightReport) => void;
  onApplySuggestion: (edit: SuggestedEdit) => void;
  onRevertSuggestion: (edit: SuggestedEdit) => void;
  onToast: (msg: string) => void;
}) {
  const title = ruleLabel(card.rule);
  const canReview = resultSource === 'real' && lastCompareRequest != null && !comparing;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal task-card-fullscreen-modal"
        role="dialog"
        aria-label={`任务卡全屏查看 ${card.scenarioName} ${title}`}
      >
        <div className="modal-head">
          <div className="modal-title">
            <Maximize2 size={15} aria-hidden="true" />
            任务卡全屏查看 · {card.scenarioName} / {title}
          </div>
          <button
            className="modal-close"
            aria-label="关闭全屏任务卡"
            title="关闭（Esc）"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="task-card-fullscreen-body">
          <TaskCard
            card={card}
            aName={aName}
            bName={bName}
            aGroup={aGroup}
            bGroup={bGroup}
            engine={engine}
            canReview={canReview}
            preflightReport={preflightReport}
            preflightRunning={preflightRunning}
            preflightDisabledReason={preflightDisabledReason}
            overrides={overrides}
            expanded
            onReview={onReview}
            onShowRisk={onShowRisk}
            onRunPreflight={onRunPreflight}
            onExportPreflight={onExportPreflight}
            onApplySuggestion={onApplySuggestion}
            onRevertSuggestion={onRevertSuggestion}
            onToast={onToast}
          />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 审查报告预览弹窗（按任务卡收窄范围，可导出 JSON + Markdown）
// ---------------------------------------------------------------------------

function ReviewPreviewModal({
  title,
  manifest,
  onClose,
  onExport,
}: {
  title: string;
  manifest: ReviewManifest;
  onClose: () => void;
  onExport: () => void;
}) {
  const markdown = useMemo(() => manifestToMarkdown(manifest), [manifest]);
  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal-wide" role="dialog" aria-label="审查报告预览">
        <div className="modal-head">
          <div className="modal-title">
            <FileSearch size={15} aria-hidden="true" />
            审查报告预览 · {title}
          </div>
          <button
            className="modal-close"
            aria-label="关闭审查报告预览"
            title="关闭"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="review-meta hint">
          schemaVersion {manifest.schemaVersion} · {manifest.items.length} 条差异 · 覆盖状态 {manifest.coverageStatus.kind}
          {manifest.scope.scopes.length > 0 ? ` · 范围 ${manifest.scope.scopes.join('/')}` : ''}
          {manifest.scope.includeData ? ' + data' : ''}
        </div>
        <pre className="sql-view review-preview">{markdown}</pre>
        <div className="modal-actions">
          <span className="modal-actions-right">
            <button className="btn btn-primary" onClick={onExport}>
              <Download size={13} aria-hidden="true" />
              导出 JSON + Markdown
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 风险说明弹窗：点击任务卡按钮区的风险图标打开（卡内不再常驻大块风险说明）
// ---------------------------------------------------------------------------

function RiskModal({
  card,
  onClose,
}: {
  card: ScenarioTaskCard;
  onClose: () => void;
}) {
  const title = ruleLabel(card.rule);
  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal-wide" role="dialog" aria-label="风险说明">
        <div className="modal-head">
          <div className="modal-title">
            <TriangleAlert size={15} aria-hidden="true" />
            风险说明 · {card.scenarioName} / {title}（{card.items.length} 条）
          </div>
          <button
            className="modal-close"
            aria-label="关闭风险说明"
            title="关闭"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {card.items.length === 0 ? (
          <div className="empty">无命中</div>
        ) : (
          <div className="risk-modal-list">
            {card.items.map((it) => (
              <div className="risk-modal-row" key={it.id}>
                <div className="risk-modal-row-head">
                  <span className="mono">{it.objectName}</span>
                  <span className={`badge b-${it.changeType.toLowerCase()}`}>{it.changeType}</span>
                  <span className={riskClass(it.risk)}>{riskLabel(it.risk)}风险</span>
                </div>
                <div className="risk-modal-section">
                  <span className="risk-title">风险说明</span>
                  <span className="risk-text">{it.explain ?? '—'}</span>
                </div>
                <div className="risk-modal-section">
                  <span className="risk-title">回滚建议</span>
                  <span className="risk-text">{it.rollback ?? '—'}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SQL 生成联动：加速建议（预览 diff → 确认应用 → 可撤销，默认不改交付物）
// ---------------------------------------------------------------------------
//
// - 建议由 deriveSuggestedEdits(report) 派生（首批仅 LARGE_TABLE_INSTANT_ADD）；
// - 应用只改本地待导出文本（SqlPreview 用的 effective items），不触线上执行；
// - 匹配不上（SQL 已变化 / 已含 ALGORITHM）静默禁用，不硬套。

function PreflightSuggestions({
  report,
  items,
  overrides,
  onApply,
  onRevert,
}: {
  report: PreflightReport;
  items: DiffItem[];
  overrides: Record<string, string>;
  onApply: (edit: SuggestedEdit) => void;
  onRevert: (edit: SuggestedEdit) => void;
}) {
  const edits = useMemo(() => deriveSuggestedEdits(report), [report]);
  if (edits.length === 0) return null;
  const byId = new Map(items.map((it) => [it.id, it]));
  return (
    <div className="preflight-suggestions" role="region" aria-label="可应用的加速建议">
      <div className="preflight-suggestions-head">
        <strong>
          <Sparkles size={13} aria-hidden="true" />
          加速建议（{edits.length}）
        </strong>
      </div>
      {edits.map((edit) => {
        const diffItemId = diffItemIdOfSuggestion(edit.issueId);
        const original = diffItemId ? byId.get(diffItemId) : undefined;
        const applied = diffItemId ? overrides[diffItemId] != null : false;
        const preview = original ? applySuggestedEdit(original.sql, edit) : null;
        return (
          <div className="data-pair-row" key={edit.issueId} title={edit.reason}>
            <span className="mono">{edit.tableName}</span>
            <span className="hint">{edit.replace}</span>
            {original == null ? (
              <span className="hint">对应 DDL 已不在当前结果中（跳过）</span>
            ) : preview == null ? (
              <span className="hint">
                {applied ? '已应用' : '无法应用（SQL 已变化或已含 ALGORITHM，不硬套）'}
              </span>
            ) : (
              <span className="mono hint" title={`原文：${original.sql} → 建议：${preview}`}>
                {original.sql} → {preview}
              </span>
            )}
            {applied ? (
              <button className="mini-btn" onClick={() => onRevert(edit)} title="撤销本次应用，恢复原文">
                <Undo2 size={12} aria-hidden="true" />
                撤销
              </button>
            ) : (
              <button
                className="mini-btn"
                disabled={original == null || preview == null}
                onClick={() => onApply(edit)}
                title={edit.reason}
              >
                应用
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 数据对比：表映射 + 逐表状态 + 独立 INSERT/DELETE/UPDATE 三 Tab
// ---------------------------------------------------------------------------

const OBJECT_TYPE_LABEL: Record<ObjectType, string> = {
  table: '表',
  view: '视图',
  procedure: '过程',
  function: '函数',
};

/** 覆盖原因码的中文短文案（原因码来自 src-core/types，原因文本只在界面这一处维护）。 */
function coverageReasonText(r: CoverageReason): string {
  if (r === 'permission-denied') return '权限不足';
  if (r === 'object-missing') return '对象已不存在';
  if (r === 'aborted') return '已取消';
  return '未知原因';
}

/**
 * 被排除对象的哪一侧可见（ExcludedObject.side 的中文）。
 * 反直觉但必须直说：可见的那一侧正是「本该进入比较、却因另一侧授权不足拿不到」的一侧。
 */
function excludedSideText(s: ExcludedObject): string {
  return s.side === 'b-only' ? '仅 B 侧可见' : '仅 A 侧可见';
}

function dataStatusText(s: DataTableStatus): string {
  if (s.status === 'done')
    return `完成（A${s.countA ?? '?'}行/B${s.countB ?? '?'}行，I${s.insertCount ?? 0}/D${s.deleteCount ?? 0}/U${s.updateCount ?? 0}）`;
  if (s.status === 'running') return '进行中…';
  if (s.status === 'skipped')
    return `跳过（无可用行身份）${s.countA != null || s.countB != null ? `（A${s.countA ?? '?'}行/B${s.countB ?? '?'}行）` : ''} — ${s.message ?? ''}`;
  if (s.status === 'confirm-needed') return `超阈待确认 — ${s.message ?? ''}`;
  if (s.status === 'error') return `失败 — ${s.message ?? '未知错误'}`;
  return '待比';
}

/** 数据对比可调参数三输入（分页批量 / 行阈值 / INSERT 分批；失焦/回车提交，非法回落默认）。 */
function DataOptionsInputs({
  batchRows,
  threshold,
  insertBatch,
  onBatchRows,
  onThreshold,
  onInsertBatch,
}: {
  batchRows: number;
  threshold: number;
  insertBatch: number;
  onBatchRows: (v: string) => void;
  onThreshold: (v: string) => void;
  onInsertBatch: (v: string) => void;
}) {
  const [b, setB] = useState(String(batchRows));
  const [t, setT] = useState(String(threshold));
  const [i, setI] = useState(String(insertBatch));
  useEffect(() => setB(String(batchRows)), [batchRows]);
  useEffect(() => setT(String(threshold)), [threshold]);
  useEffect(() => setI(String(insertBatch)), [insertBatch]);
  return (
    <div className="data-pair-row" title="数据对比可调参数：非法/越界输入回落默认">
      <label title="主键范围分页批量（100-5000，默认 1000）">
        分页批量
        <input
          className="data-opt-input mono"
          inputMode="numeric"
          value={b}
          onChange={(e) => setB(e.target.value)}
          onBlur={() => onBatchRows(b)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <label title="单表行数阈值（10000-1000000，默认 100000；超阈仍需二次确认）">
        行阈值
        <input
          className="data-opt-input mono"
          inputMode="numeric"
          value={t}
          onChange={(e) => setT(e.target.value)}
          onBlur={() => onThreshold(t)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <label title="INSERT 多 VALUES 分批行数（100-2000，默认 500）">
        INSERT分批
        <input
          className="data-opt-input mono"
          inputMode="numeric"
          value={i}
          onChange={(e) => setI(e.target.value)}
          onBlur={() => onInsertBatch(i)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
    </div>
  );
}

function DataSection({
  lists,
  listsLoading,
  pairs,
  statusRows,
  needConfirm,
  batchRows,
  threshold,
  insertBatch,
  onLoadLists,
  onSetPairB,
  onRemovePair,
  onAddPair,
  onConfirmRerun,
  onBatchRows,
  onThreshold,
  onInsertBatch,
  onToast,
}: {
  lists: DataTableLists;
  listsLoading: boolean;
  pairs: Array<{ a: string; b: string }>;
  statusRows: DataTableStatus[];
  needConfirm: boolean;
  batchRows: number;
  threshold: number;
  insertBatch: number;
  onLoadLists: () => void;
  onSetPairB: (index: number, b: string) => void;
  onRemovePair: (index: number) => void;
  onAddPair: (a: string, b: string) => void;
  onConfirmRerun: () => void;
  onBatchRows: (v: string) => void;
  onThreshold: (v: string) => void;
  onInsertBatch: (v: string) => void;
  onToast: (msg: string) => void;
}) {
  const [addA, setAddA] = useState('');
  const [addB, setAddB] = useState('');
  return (
    <div className="card">
      <div className="pane-head">
        <h2>
          <Table2 size={15} aria-hidden="true" />
          数据表映射
        </h2>
        <button className="btn btn-sm" disabled={listsLoading} onClick={onLoadLists}>
          <RefreshCw size={13} aria-hidden="true" />
          {listsLoading ? '载入中…' : '载入表清单（同名自动配对）'}
        </button>
      </div>
      {pairs.length === 0 && <div className="empty">暂无映射</div>}
      <DataOptionsInputs
        batchRows={batchRows}
        threshold={threshold}
        insertBatch={insertBatch}
        onBatchRows={onBatchRows}
        onThreshold={onThreshold}
        onInsertBatch={onInsertBatch}
      />
      {pairs.map((p, i) => (
        <div className="data-pair-row" key={`${p.a}→${p.b}@${i}`}>
          <span className="mono">{p.a}</span>
          <span> → </span>
          <select
            className="slot-select"
            value={p.b}
            onChange={(e) => onSetPairB(i, e.target.value)}
            title="手动改 B 表映射"
          >
            {lists.b.includes(p.b) ? null : <option value={p.b}>{p.b}</option>}
            {lists.b.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <button
            className="mini-btn danger"
            title="删除本行映射"
            aria-label="删除本行映射"
            onClick={() => onRemovePair(i)}
          >
            <Trash2 size={12} aria-hidden="true" />
          </button>
        </div>
      ))}
      <div className="data-pair-row">
        <select className="slot-select" value={addA} onChange={(e) => setAddA(e.target.value)} title="A 表">
          <option value="">A 表…</option>
          {lists.a.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <span> → </span>
        <select className="slot-select" value={addB} onChange={(e) => setAddB(e.target.value)} title="B 表">
          <option value="">B 表…</option>
          {lists.b.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button
          className="mini-btn"
          onClick={() => {
            if (!addA || !addB) {
              onToast('请先选 A / B 表');
              return;
            }
            onAddPair(addA, addB);
            setAddA('');
            setAddB('');
          }}
        >
          <Plus size={12} aria-hidden="true" />
          加一行
        </button>
      </div>
      {statusRows.length > 0 && (
        <div className="data-status">
          {statusRows.map((s) => (
            <div
              className={`data-status-row st-${s.status}`}
              key={`${s.a}→${s.b}`}
              title={s.message ?? dataStatusText(s)}
            >
              <span className="mono">
                {s.a} → {s.b}
              </span>
              <span>{dataStatusText(s)}</span>
            </div>
          ))}
        </div>
      )}
      {needConfirm && (
        <div className="drop-alert">
          <TriangleAlert size={14} aria-hidden="true" />
          部分大表行数超阈（当前阈值 {threshold}），已跳过。请确认后重跑。
          <button className="btn btn-sm btn-primary" onClick={onConfirmRerun} title="二次确认超阈大表并重跑">
            <Play size={12} aria-hidden="true" />
            确认并重跑
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 节点导出弹窗：DBeaver JSON / DataGrip XML，共享选择流程与无秘密迁移提示
// ---------------------------------------------------------------------------

type NodeExportTarget = 'dbeaver' | 'datagrip';
type NodeExportOutcome =
  | { kind: 'dbeaver'; result: DBeaverExportResult; paths: string[] | null }
  | { kind: 'datagrip'; result: DatagripExportResult; paths: string[] | null };

function ExportModal({
  target,
  nodes,
  onClose,
  onExported,
}: {
  target: NodeExportTarget;
  nodes: NodeMeta[];
  onClose: () => void;
  onExported: (outcome: NodeExportOutcome) => void;
}) {
  const exportDbeaver = useDesktopStore((s) => s.exportDbeaver);
  const exportDatagrip = useDesktopStore((s) => s.exportDatagrip);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(nodes.map((node) => node.id)));
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedCount = selectedIds.size;

  const toggleNode = (id: string): void => {
    setError(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = (): void => {
    setError(null);
    setSelectedIds(new Set(nodes.map((node) => node.id)));
  };

  const selectNone = (): void => {
    setError(null);
    setSelectedIds(new Set());
  };

  // 按目标切换的文案与文件提示；结构与按钮保持同一套。
  const title = target === 'dbeaver' ? 'DBeaver' : 'DataGrip';
  const bannerText =
    target === 'dbeaver'
      ? '不会迁移密码/私钥，导入后需重新输入。私钥认证节点还需在 DBeaver 中重新选择密钥。'
      : '导出不会迁移密码、私钥或 passphrase；导入后需在 DataGrip 中重新输入。私钥认证节点还需在 DataGrip 中重新选择密钥。';
  const sshKeyWarning =
    target === 'dbeaver' ? '待补 SSH 私钥' : '待补 SSH 私钥（DataGrip 中重新选择）';
  const fileHint =
    target === 'dbeaver'
      ? '文件：data-sources-sqldiff.json'
      : '文件：dataSources.xml · dataSources.local.xml · sshConfigs.xml（按需）';

  const handleExport = async (): Promise<void> => {
    if (selectedCount === 0) {
      setError('请至少选择一个节点');
      return;
    }
    setExporting(true);
    setError(null);
    try {
      // 两个目标都统一走 saveTextFiles（bundle 通道）；
      // DBeaver 单文件也套 bundle，保持与多文件同一路径（Stage 2 遗留项）。
      let outcome: NodeExportOutcome;
      let saveStatus: 'saved' | 'canceled' | 'fallback' = 'fallback';
      if (target === 'dbeaver') {
        const result = await exportDbeaver([...selectedIds]);
        const save = await saveTextFiles(
          [{ name: result.fileName, content: result.content }],
          '导出 DBeaver 连接配置',
        );
        saveStatus = save.status;
        outcome = {
          kind: 'dbeaver',
          result,
          paths: save.status === 'saved' ? save.filePaths : null,
        };
      } else {
        const result = await exportDatagrip([...selectedIds]);
        const save = await saveTextFiles(
          result.files.map((f) => ({ name: f.fileName, content: f.content })),
          '导出 DataGrip 三件套 XML',
        );
        saveStatus = save.status;
        outcome = {
          kind: 'datagrip',
          result,
          paths: save.status === 'saved' ? save.filePaths : null,
        };
      }
      setExporting(false);
      // 取消保存 = 用户主动放弃，弹窗保留已选节点以便重试（与系统另存为的行为一致）。
      if (saveStatus === 'canceled') {
        setError('已取消导出，未写入文件');
        return;
      }
      onExported(outcome);
      onClose();
    } catch (e) {
      setExporting(false);
      setError(sanitizeIpcError(e));
    }
  };

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget && !exporting) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-label={`导出到 ${title}`}>
        <div className="modal-title">
          <Download size={15} aria-hidden="true" />
          导出到 {title}
        </div>
        <div className="dbeaver-export-warning">{bannerText}</div>
        <div className="dbeaver-select-actions">
          <span>已选 {selectedCount} / {nodes.length}</span>
          <span className="dbeaver-select-buttons">
            <button className="mini-btn" disabled={exporting || nodes.length === 0} onClick={selectAll}>
              <CheckCheck size={12} aria-hidden="true" />
              全选
            </button>
            <button className="mini-btn" disabled={exporting || selectedCount === 0} onClick={selectNone}>
              <Square size={12} aria-hidden="true" />
              全不选
            </button>
          </span>
        </div>
        <div className="dbeaver-node-list">
          {nodes.map((node) => (
            <label className="dbeaver-node-option" key={node.id}>
              <input
                type="checkbox"
                checked={selectedIds.has(node.id)}
                disabled={exporting}
                onChange={() => toggleNode(node.id)}
              />
              <span className="dbeaver-node-main">
                <span>{node.alias}</span>
                <span className="mono">{node.host}:{node.port} / {node.database}</span>
              </span>
              {node.ssh.enabled && node.ssh.authType === 'privateKey' && (
                <span className="dbeaver-node-warning">{sshKeyWarning}</span>
              )}
            </label>
          ))}
          {nodes.length === 0 && <div className="empty">暂无可导出的节点</div>}
        </div>
        {error && <div className="form-err">{error}</div>}
        <div className="modal-actions">
          <span className="form-hint">{fileHint}</span>
          <span className="modal-actions-right">
            <button className="btn btn-ghost" disabled={exporting} onClick={onClose}>
              <X size={13} aria-hidden="true" />
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={exporting || selectedCount === 0}
              onClick={() => void handleExport()}
            >
              <Download size={13} aria-hidden="true" />
              {exporting ? '导出中…' : `导出 ${selectedCount} 个节点`}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 节点表单：新增 / 编辑（R1 全字段）+ 免保存测试连接
// ---------------------------------------------------------------------------

function NodeModal({
  editing,
  groups,
  onClose,
  onSaved,
}: {
  editing: NodeMeta | null;
  groups: NodeGroup[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const saveNode = useDesktopStore((s) => s.saveNode);
  const testDraft = useDesktopStore((s) => s.testDraft);
  const [alias, setAlias] = useState(editing?.alias ?? '');
  const [host, setHost] = useState(editing?.host ?? '127.0.0.1');
  const initialEngine = resolveEngine(editing);
  const [engine, setEngine] = useState<Engine>(initialEngine);
  const [port, setPort] = useState(String(editing?.port ?? engineDefaultPort(initialEngine)));
  const [user, setUser] = useState(editing?.user ?? 'root');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState(editing?.database ?? '');
  const resolvedGroup = resolveNodeGroup(editing?.group, groups);
  const [group, setGroup] = useState(
    !editing?.group || resolvedGroup.id === DEFAULT_NODE_GROUP.id ? '' : resolvedGroup.name,
  );
  const [tags, setTags] = useState((editing?.tags ?? []).join(', '));
  const [star, setStar] = useState(editing?.star ?? false);
  const [sshEnabled, setSshEnabled] = useState(editing?.ssh.enabled ?? false);
  const [sshHost, setSshHost] = useState(editing?.ssh.host ?? '');
  const [sshPort, setSshPort] = useState(String(editing?.ssh.port ?? 22));
  const [sshUser, setSshUser] = useState(editing?.ssh.user ?? '');
  const [authType, setAuthType] = useState<'password' | 'privateKey'>(editing?.ssh.authType ?? 'password');
  const [sshPassword, setSshPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [testOk, setTestOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // 切换引擎：若端口仍是旧引擎默认端口则自动改为新引擎默认端口；自定义端口保持不变。
  const handleEngineChange = (next: Engine): void => {
    const parsed = port.trim() === '' ? Number.NaN : Number.parseInt(port.trim(), 10);
    const nextPort = Number.isFinite(parsed)
      ? defaultPortForEngineChange(engine, next, parsed)
      : engineDefaultPort(next);
    setEngine(next);
    if (!Number.isFinite(parsed) || nextPort !== parsed) setPort(String(nextPort));
  };

  const collect = (): NodeCreateInput => {
    const numPort = port.trim() === '' ? undefined : Number.parseInt(port.trim(), 10);
    const numSshPort = sshPort.trim() === '' ? undefined : Number.parseInt(sshPort.trim(), 10);
    const secret: SecretBundle = {};
    let hasSecret = false;
    if (password) {
      secret.password = password;
      hasSecret = true;
    }
    if (sshEnabled && authType === 'password' && sshPassword) {
      secret.sshPassword = sshPassword;
      hasSecret = true;
    }
    if (sshEnabled && authType === 'privateKey') {
      if (privateKey) {
        secret.privateKey = privateKey;
        hasSecret = true;
      }
      if (passphrase) {
        secret.passphrase = passphrase;
        hasSecret = true;
      }
    }
    return {
      alias: alias.trim(),
      host: host.trim(),
      engine,
      ...(numPort !== undefined ? { port: numPort } : {}),
      user: user.trim(),
      database: database.trim(),
      group: group.trim(),
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      star,
      ssh: {
        enabled: sshEnabled,
        ...(sshHost.trim() ? { host: sshHost.trim() } : {}),
        ...(numSshPort !== undefined ? { port: numSshPort } : {}),
        ...(sshUser.trim() ? { user: sshUser.trim() } : {}),
        authType,
      },
      // 编辑时留空密码 = 不动密钥；新建时透传（可空，由主进程 vault 落盘）。
      ...(editing ? (hasSecret ? { secret } : {}) : { secret }),
    };
  };

  const handleTest = async (): Promise<void> => {
    setTesting(true);
    setTestMsg(null);
    try {
      const input = collect();
      const node: NodeMeta = {
        id: editing?.id ?? 'draft',
        alias: input.alias || '未命名',
        host: input.host || '127.0.0.1',
        port: input.port ?? engineDefaultPort(input.engine ?? DEFAULT_ENGINE),
        engine: input.engine ?? DEFAULT_ENGINE,
        user: input.user || 'root',
        database: input.database,
        ...(input.group ? { group: input.group } : {}),
        ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
        ssh: {
          enabled: input.ssh?.enabled ?? false,
          host: input.ssh?.host ?? '',
          port: input.ssh?.port ?? 22,
          user: input.ssh?.user ?? '',
          authType: input.ssh?.authType ?? 'password',
        },
        createdAt: editing?.createdAt ?? new Date().toISOString(),
      };
      const r = await testDraft(node, input.secret ?? {});
      setTestOk(r.ok);
      setTestMsg(r.ok ? `连接成功，延迟 ${r.ms}ms` : `连接失败 [${r.code ?? 'UNKNOWN'}] ${r.message ?? ''}`);
    } catch (e) {
      setTestOk(false);
      setTestMsg(sanitizeIpcError(e));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    setErr(null);
    if (!alias.trim() || !host.trim() || !user.trim() || !database.trim()) {
      setErr('别名 / host / user / database 为必填');
      return;
    }
    setSaving(true);
    try {
      const input = collect();
      if (editing) {
        await saveNode(input, editing.id);
        onSaved(`已更新节点：${input.alias}`);
      } else {
        await saveNode(input);
        onSaved(`已新增节点：${input.alias}`);
      }
    } catch (e) {
      setErr(sanitizeIpcError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-label={editing ? '编辑节点' : '新增节点'}>
        <div className="modal-title">
          {editing ? <Pencil size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
          {editing ? '编辑节点' : '新增节点'}
        </div>
        <div className="form-grid">
          <label className="form-row">
            <span>别名 *</span>
            <input className="form-input" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="prod-主库" />
          </label>
          <label className="form-row">
            <span>引擎</span>
            <select
              className="form-input"
              value={engine}
              onChange={(e) => handleEngineChange(e.target.value as Engine)}
              aria-label="数据库引擎"
            >
              {ENGINES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </label>
          <label className="form-row">
            <span>host *</span>
            <input className="form-input mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="127.0.0.1" />
          </label>
          <label className="form-row">
            <span>port</span>
            <input
              className="form-input mono"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              placeholder={String(engineDefaultPort(engine))}
            />
          </label>
          <label className="form-row">
            <span>user *</span>
            <input className="form-input mono" value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" />
          </label>
          <label className="form-row">
            <span>password{editing ? '（留空不动）' : ''}</span>
            <input
              className="form-input mono"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={editing ? '留空则保留原密码' : '数据库密码（进钥匙串，不落盘明文）'}
            />
          </label>
          <label className="form-row">
            <span>database *</span>
            <input className="form-input mono" value={database} onChange={(e) => setDatabase(e.target.value)} placeholder="shop" />
          </label>
          <label className="form-row">
            <span>分组</span>
            <select className="form-input" value={group} onChange={(e) => setGroup(e.target.value)}>
              {groups.map((g) => (
                <option key={g.id} value={g.id === DEFAULT_NODE_GROUP.id ? '' : g.name}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label className="form-row">
            <span>标签（逗号分隔）</span>
            <input className="form-input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="prod, 核心" />
          </label>
          <label className="form-check">
            <input type="checkbox" checked={star} onChange={(e) => setStar(e.target.checked)} /> 收藏到我的（★）
          </label>
          <label className="form-check">
            <input type="checkbox" checked={sshEnabled} onChange={(e) => setSshEnabled(e.target.checked)} /> 启用 SSH 隧道（单跳，Windows 可用）
          </label>
          {sshEnabled && (
            <>
              <label className="form-row">
                <span>ssh host *</span>
                <input className="form-input mono" value={sshHost} onChange={(e) => setSshHost(e.target.value)} placeholder="10.0.0.1" />
              </label>
              <label className="form-row">
                <span>ssh port</span>
                <input className="form-input mono" value={sshPort} onChange={(e) => setSshPort(e.target.value)} placeholder="22" />
              </label>
              <label className="form-row">
                <span>ssh user *</span>
                <input className="form-input mono" value={sshUser} onChange={(e) => setSshUser(e.target.value)} placeholder="deploy" />
              </label>
              <label className="form-row">
                <span>SSH 认证</span>
                <select className="form-input" value={authType} onChange={(e) => setAuthType(e.target.value as 'password' | 'privateKey')}>
                  <option value="password">密码</option>
                  <option value="privateKey">密钥（privateKey + passphrase）</option>
                </select>
              </label>
              {authType === 'password' ? (
                <label className="form-row">
                  <span>ssh 密码{editing ? '（留空不动）' : ''}</span>
                  <input
                    className="form-input mono"
                    type="password"
                    value={sshPassword}
                    onChange={(e) => setSshPassword(e.target.value)}
                    placeholder={editing ? '留空则保留原密码' : 'SSH 密码'}
                  />
                </label>
              ) : (
                <>
                  <label className="form-row">
                    <span>私钥{editing ? '（留空不动）' : ''}</span>
                    <textarea
                      className="form-input mono form-textarea"
                      value={privateKey}
                      onChange={(e) => setPrivateKey(e.target.value)}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    />
                  </label>
                  <label className="form-row">
                    <span>passphrase（可选）</span>
                    <input
                      className="form-input mono"
                      type="password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="密钥口令（可空）"
                    />
                  </label>
                </>
              )}
            </>
          )}
        </div>
        {err && <div className="form-err">{err}</div>}
        {testMsg && <div className={testOk ? 'form-ok' : 'form-err'}>{testMsg}</div>}
        <div className="modal-actions">
          <button className="btn" disabled={testing} onClick={() => void handleTest()}>
            <PlugZap size={14} aria-hidden="true" />
            {testing ? '测试中…' : '测试连接'}
          </button>
          <span className="modal-actions-right">
            <button className="btn btn-ghost" onClick={onClose}>
              <X size={13} aria-hidden="true" />
              取消
            </button>
            <button className="btn btn-primary" disabled={saving} onClick={() => void handleSave()}>
              <Save size={13} aria-hidden="true" />
              {saving ? '保存中…' : '保存'}
            </button>
          </span>
        </div>
        <p className="form-hint">密码与密钥仅保存到系统钥匙串。</p>
      </div>
    </div>
  );
}

/**
 * 老 CLI 连接串导入弹窗（粘贴 → 可纠正字段 → 结构化入库）。
 *
 * 为什么不直接用 window.prompt：Electron 下 prompt 抛异常且无人捕获（实测确认），
 * 表现为「点了没反应」。
 *
 * 为什么解析结果要可编辑：老串用分隔符编码，而密码是任意字符，两者本质冲突
 * （实测：密码含 @ ~ # 能还原，含 + 必失败）。既然解析不可靠，就让用户来裁决——
 * 最终按结构化字段入库，不再让分隔符规则做第二次切割。
 */
function LegacyImportModal({ onClose, onImported }: { onClose: () => void; onImported: (msg: string) => void }) {
  const saveNode = useDesktopStore((s) => s.saveNode);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<LegacyDraft | null>(null);
  const [risks, setRisks] = useState<string[]>([]);
  const [parseMsg, setParseMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const draftErrs = useMemo(() => (draft ? validateDraft(draft) : []), [draft]);
  const set = <K extends keyof LegacyDraft>(k: K, v: LegacyDraft[K]): void =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  const handleParse = (raw: string): void => {
    setText(raw);
    setErr(null);
    if (!raw.trim()) {
      setDraft(null);
      setRisks([]);
      setParseMsg(null);
      return;
    }
    const p = parseLegacyToDraft(raw);
    if (p.level === 'error') {
      // 切不出草稿也给一个空表单，用户总能手填，不被卡死。
      setDraft(null);
      setRisks([]);
      setParseMsg(p.message);
      return;
    }
    setDraft(p.draft);
    setRisks(p.level === 'warn' ? p.risks : []);
    setParseMsg(null);
  };

  const handleImport = async (): Promise<void> => {
    if (!draft) {
      setErr('请先粘贴连接串，或点「填入示例」看看格式');
      return;
    }
    const invalid = validateDraft(draft);
    if (invalid.length > 0) {
      setErr(invalid.join('；'));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const m = await saveNode(draftToNodeInput(draft) as NodeCreateInput);
      onImported(`已导入老连接串：${m.alias}`);
    } catch (e) {
      setErr(sanitizeIpcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal modal-wide" role="dialog" aria-label="从老 CLI 连接串导入">
        <div className="modal-title">
          <Cable size={15} aria-hidden="true" />
          从老 CLI 连接串导入
        </div>
        <div className="form-grid">
          <div className="legacy-intro">
            <p>
              从命令行工具（老 mysqldiff）里复制一条连接串，粘到下面即可生成一个节点，<b>免去手填表单</b>。
            </p>
            <p>
              粘贴后会<b>自动拆成下面的字段，可以随意修改</b>——密码里有 <code>@</code> 等特殊符号时，
              请以你实际填写的内容为准。
            </p>
          </div>

          <div className="legacy-format">
            <div className="legacy-format-title">格式</div>
            <code className="legacy-format-code">用户名:密码@主机~库名#端口</code>
            <code className="legacy-format-code">+ssh用户名:ssh密码@ssh主机#ssh端口</code>
            <ul className="legacy-format-rules">
              <li><code>:</code> 分隔用户名与密码</li>
              <li><code>@</code> 之后是主机</li>
              <li><code>~</code> 之后是数据库名</li>
              <li><code>#</code> 之后是端口，可省略（默认 3306）</li>
              <li><code>+</code> 之后是 SSH 跳板段，<b>不需要跳板就整段省略</b>（SSH 端口默认 22）</li>
            </ul>
          </div>

          <label className="form-row">
            <span>连接串</span>
            <input
              className="form-input mono"
              value={text}
              onChange={(e) => handleParse(e.target.value)}
              placeholder="appuser:secret@10.0.0.8~shop#3306"
              autoFocus
            />
          </label>

          <div className="legacy-preview-row">
            <button className="btn btn-ghost btn-sm" onClick={() => handleParse(LEGACY_EXAMPLE)}>
              <Wand2 size={13} aria-hidden="true" />
              填入示例
            </button>
          </div>

          {parseMsg && (
            <div className="legacy-preview warn">
              <div>⚠ {parseMsg}</div>
            </div>
          )}

          {risks.length > 0 && (
            <div className="legacy-preview warn">
              <div><b>请核对下面的字段是否正确</b></div>
              {risks.map((r) => <div key={r}>· {r}</div>)}
            </div>
          )}

          {draft && (
            <div className="legacy-fields">
              <div className="legacy-fields-title">确认字段（可直接修改）</div>
              <label className="form-row">
                <span>别名</span>
                <input className="form-input" value={draft.alias} onChange={(e) => set('alias', e.target.value)} />
              </label>
              <label className="form-row">
                <span>主机</span>
                <input className="form-input mono" value={draft.host} onChange={(e) => set('host', e.target.value)} />
              </label>
              <label className="form-row">
                <span>端口</span>
                <input className="form-input mono" value={draft.port} onChange={(e) => set('port', e.target.value)} />
              </label>
              <label className="form-row">
                <span>用户名</span>
                <input className="form-input" value={draft.user} onChange={(e) => set('user', e.target.value)} />
              </label>
              <label className="form-row">
                <span>密码</span>
                <input
                  className="form-input mono"
                  type="password"
                  value={draft.password}
                  onChange={(e) => set('password', e.target.value)}
                  placeholder="可留空，之后再补"
                />
              </label>
              <label className="form-row">
                <span>库名</span>
                <input className="form-input mono" value={draft.database} onChange={(e) => set('database', e.target.value)} />
              </label>
              <label className="form-check">
                <input
                  type="checkbox"
                  checked={draft.sshEnabled}
                  onChange={(e) => set('sshEnabled', e.target.checked)}
                />
                走 SSH 跳板
              </label>
              {draft.sshEnabled && (
                <>
                  <label className="form-row">
                    <span>跳板主机</span>
                    <input className="form-input mono" value={draft.sshHost} onChange={(e) => set('sshHost', e.target.value)} />
                  </label>
                  <label className="form-row">
                    <span>跳板端口</span>
                    <input className="form-input mono" value={draft.sshPort} onChange={(e) => set('sshPort', e.target.value)} />
                  </label>
                  <label className="form-row">
                    <span>SSH 用户名</span>
                    <input className="form-input" value={draft.sshUser} onChange={(e) => set('sshUser', e.target.value)} />
                  </label>
                  <label className="form-row">
                    <span>SSH 密码</span>
                    <input
                      className="form-input mono"
                      type="password"
                      value={draft.sshPassword}
                      onChange={(e) => set('sshPassword', e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}

          {err && <div className="form-err">{err}</div>}

          <div className="modal-actions">
            <span className="modal-actions-right">
              <button className="btn btn-ghost" disabled={busy} onClick={onClose}>
                <X size={13} aria-hidden="true" />
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || !draft || draftErrs.length > 0}
                onClick={() => void handleImport()}
              >
                {busy ? '导入中…' : '导入'}
              </button>
            </span>
          </div>
          <p className="form-hint">
            密码会加密进系统钥匙串，nodes.json 只存元数据。密码含 <code>@</code> <code>~</code> <code>#</code> 时可能被切错位，
            建议改用「＋ 新增」手填表单。
          </p>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// App 组装
// ---------------------------------------------------------------------------

export default function App() {
  const nodes = useDesktopStore((s) => s.nodes);
  const nodeGroups = useDesktopStore((s) => s.nodeGroups);
  const nodeOrder = useDesktopStore((s) => s.nodeOrder);
  const history = useDesktopStore((s) => s.history);
  const leftTab = useDesktopStore((s) => s.leftTab);
  const nodeKeyword = useDesktopStore((s) => s.nodeKeyword);
  const nodesLoading = useDesktopStore((s) => s.nodesLoading);
  const slotA = useDesktopStore((s) => s.slotA);
  const slotB = useDesktopStore((s) => s.slotB);
  const slotKindA = useDesktopStore((s) => s.slotKindA);
  const slotKindB = useDesktopStore((s) => s.slotKindB);
  const slotSnapA = useDesktopStore((s) => s.slotSnapA);
  const slotSnapB = useDesktopStore((s) => s.slotSnapB);
  const snapshots = useDesktopStore((s) => s.snapshots);
  const scenarios = useDesktopStore((s) => s.scenarios);
  const selectedScenarioIds = useDesktopStore((s) => s.selectedScenarioIds);
  const comparedScenarioIds = useDesktopStore((s) => s.comparedScenarioIds);
  const comparedScenarios = useDesktopStore((s) => s.comparedScenarios);
  const dataPairs = useDesktopStore((s) => s.dataPairs);
  const dataLists = useDesktopStore((s) => s.dataLists);
  const dataListsLoading = useDesktopStore((s) => s.dataListsLoading);
  const dataStatus = useDesktopStore((s) => s.dataStatus);
  const dataBatchRows = useDesktopStore((s) => s.dataBatchRows);
  const dataThreshold = useDesktopStore((s) => s.dataThreshold);
  const dataInsertBatch = useDesktopStore((s) => s.dataInsertBatch);
  const tableFilter = useDesktopStore((s) => s.tableFilter);
  const items = useDesktopStore((s) => s.items);
  const lastCompareRequest = useDesktopStore((s) => s.lastCompareRequest);
  const comparing = useDesktopStore((s) => s.comparing);
  const progress = useDesktopStore((s) => s.progress);
  const progressPct = useDesktopStore((s) => s.progressPct);
  const lastComboText = useDesktopStore((s) => s.lastComboText);
  const resultSource = useDesktopStore((s) => s.resultSource);
  const coverage = useDesktopStore((s) => s.coverage);
  const visibility = useDesktopStore((s) => s.visibility);
  const resultError = useDesktopStore((s) => s.resultError);
  const toast = useDesktopStore((s) => s.toast);
  const preflightResults = useDesktopStore((s) => s.preflightResults);
  const preflightRunningKey = useDesktopStore((s) => s.preflightRunningKey);
  const appearance = useDesktopStore((s) => s.appearance);
  const systemPrefersDark = useDesktopStore((s) => s.systemPrefersDark);

  const setLeftTab = useDesktopStore((s) => s.setLeftTab);
  const setNodeKeyword = useDesktopStore((s) => s.setNodeKeyword);
  const assignNode = useDesktopStore((s) => s.assignNode);
  const setSlot = useDesktopStore((s) => s.setSlot);
  const swapSlots = useDesktopStore((s) => s.swapSlots);
  const clearSlots = useDesktopStore((s) => s.clearSlots);
  const setSlotKind = useDesktopStore((s) => s.setSlotKind);
  const setSlotSnapshot = useDesktopStore((s) => s.setSlotSnapshot);
  const refreshSnapshots = useDesktopStore((s) => s.refreshSnapshots);
  const toggleScenarioSelected = useDesktopStore((s) => s.toggleScenarioSelected);
  const saveScenario = useDesktopStore((s) => s.saveScenario);
  const setScenarioEnabled = useDesktopStore((s) => s.setScenarioEnabled);
  const duplicateScenarioById = useDesktopStore((s) => s.duplicateScenarioById);
  const removeScenario = useDesktopStore((s) => s.removeScenario);
  const resetScenarios = useDesktopStore((s) => s.resetScenarios);
  const setDataPairB = useDesktopStore((s) => s.setDataPairB);
  const setDataBatchRows = useDesktopStore((s) => s.setDataBatchRows);
  const setDataThreshold = useDesktopStore((s) => s.setDataThreshold);
  const setDataInsertBatch = useDesktopStore((s) => s.setDataInsertBatch);
  const removeDataPair = useDesktopStore((s) => s.removeDataPair);
  const addDataPair = useDesktopStore((s) => s.addDataPair);
  const setConfirmDataThreshold = useDesktopStore((s) => s.setConfirmDataThreshold);
  const refreshDataTables = useDesktopStore((s) => s.refreshDataTables);
  const setTableFilter = useDesktopStore((s) => s.setTableFilter);
  const setToast = useDesktopStore((s) => s.setToast);
  const toggleStar = useDesktopStore((s) => s.toggleStar);
  const refreshNodes = useDesktopStore((s) => s.refreshNodes);
  const refreshHistory = useDesktopStore((s) => s.refreshHistory);
  const runCompare = useDesktopStore((s) => s.runCompare);
  const cancelCompare = useDesktopStore((s) => s.cancelCompare);
  const runPreflight = useDesktopStore((s) => s.runPreflight);
  const removeNode = useDesktopStore((s) => s.removeNode);
  const testNode = useDesktopStore((s) => s.testNode);
  const exportDoc = useDesktopStore((s) => s.exportDoc);
  const importDoc = useDesktopStore((s) => s.importDoc);
  const saveNodeGroup = useDesktopStore((s) => s.saveNodeGroup);
  const removeNodeGroup = useDesktopStore((s) => s.removeNodeGroup);
  const importNodeGroups = useDesktopStore((s) => s.importNodeGroups);
  const moveNodeToGroup = useDesktopStore((s) => s.moveNodeToGroup);
  const setThemeMode = useDesktopStore((s) => s.setThemeMode);
  const setAccent = useDesktopStore((s) => s.setAccent);
  const setSystemPrefersDark = useDesktopStore((s) => s.setSystemPrefersDark);
  const refreshSyncStatus = useDesktopStore((s) => s.refreshSyncStatus);
  const setSyncStatus = useDesktopStore((s) => s.setSyncStatus);
  const runStartupSync = useDesktopStore((s) => s.runStartupSync);
  const updateSnapshot = useDesktopStore((s) => s.updateSnapshot);
  const updateDialogOpen = useDesktopStore((s) => s.updateDialogOpen);
  const setUpdateDialogOpen = useDesktopStore((s) => s.setUpdateDialogOpen);
  const setUpdateSnapshot = useDesktopStore((s) => s.setUpdateSnapshot);
  const refreshUpdateState = useDesktopStore((s) => s.refreshUpdateState);
  const checkUpdate = useDesktopStore((s) => s.checkUpdate);

  // 节点管理本地状态：表单 Modal + 导出 Modal（DBeaver/DataGrip）+ 老串导入 Modal + 单卡测试延迟。
  const [nodeModal, setNodeModal] = useState<{ editingId: string | null } | null>(null);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [snapshotModalOpen, setSnapshotModalOpen] = useState(false);
  const [exportTarget, setExportTarget] = useState<NodeExportTarget | null>(null);
  const [legacyImportOpen, setLegacyImportOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  // 覆盖明细展开态：renderer-only UI 状态（state-management.md：不进 Zustand）。
  const [coverageOpen, setCoverageOpen] = useState(false);
  // 授权盲区明细展开态：同为 renderer-only UI 状态（与覆盖明细分开，两张卡各自开合）。
  const [visibilityOpen, setVisibilityOpen] = useState(false);
  // Preflight 历史对比弹窗：renderer-only UI 状态（独立视图，不动现有 preflight 面板逻辑）。
  const [preflightHistoryOpen, setPreflightHistoryOpen] = useState(false);
  // 场景管理弹窗：renderer-only UI 状态（配置本身在 store + localStorage）。
  const [scenarioModalOpen, setScenarioModalOpen] = useState(false);
  // 审查报告预览弹窗：renderer-only UI 状态（manifest 为当前卡的纯函数投影）。
  const [reviewPreview, setReviewPreview] = useState<{ title: string; manifest: ReviewManifest } | null>(null);
  // 风险说明弹窗：renderer-only UI 状态（点击任务卡按钮区的风险图标打开）。
  const [riskCard, setRiskCard] = useState<ScenarioTaskCard | null>(null);
  // 任务卡全屏弹窗：只存任务卡 key，卡片数据从当前 scenarioGroups 实时派生。
  const [fullscreenCardKey, setFullscreenCardKey] = useState<string | null>(null);
  // 对比配置区收起/展开：renderer-only UI 状态，收起后把垂直空间让给任务卡查看 SQL。
  const [compareCollapsed, setCompareCollapsed] = useState(false);
  // 左侧节点库收起/展开：renderer-only UI 状态，收起后把横向空间让给主区域。
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  // 设置滑出层：renderer-only UI 状态（分类与主题/配色/同步/更新/关于内容独立于领域状态）。
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('theme');
  // SQL 联动：已应用的加速改写（diffItemId → 改写后 SQL；空 = 默认不改交付物，可撤销）。
  const [suggestedSqlOverrides, setSuggestedSqlOverrides] = useState<Record<string, string>>({});

  // 首屏：经 IPC 拉节点 + 历史（失败则保留种子/空历史，离线可用）。
  useEffect(() => {
    void refreshNodes().catch(() => undefined);
    void refreshHistory().catch(() => undefined);
    void refreshSnapshots().catch(() => undefined);
  }, []);

  // 配置同步：读取状态 + 订阅主进程状态推送；启动 2s 后若已配置且 autoSync 触发一次双向同步。
  useEffect(() => {
    void refreshSyncStatus();
    let unsub: (() => void) | undefined;
    try {
      const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
      unsub = api?.sync?.onStatus?.((status) => setSyncStatus(status));
    } catch {
      unsub = undefined;
    }
    const timer = setTimeout(() => {
      void runStartupSync();
    }, 2000);
    return () => {
      clearTimeout(timer);
      try {
        unsub?.();
      } catch {
        // 忽略取消订阅异常。
      }
    };
  }, [refreshSyncStatus, setSyncStatus, runStartupSync]);

  // 检查更新：读取快照 + 订阅主进程 update.state 推送（更新进度/检查结果实时刷新）。
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
      unsub = api?.update?.onState?.((snapshot) => setUpdateSnapshot(snapshot));
    } catch {
      unsub = undefined;
    }
    void refreshUpdateState();
    return () => {
      try {
        unsub?.();
      } catch {
        // 忽略取消订阅异常。
      }
    };
  }, [refreshUpdateState, setUpdateSnapshot]);

  // 外观：把主题/强调色应用到 <html>（首帧已由 index.html 内联脚本先写一次，这里保持一致）。
  useEffect(() => {
    applyAppearanceToDom(appearance, systemPrefersDark);
  }, [appearance, systemPrefersDark]);

  // 跟随系统：监听 prefers-color-scheme（仅 system 模式的视觉会变；偏好变更由 store 应用 DOM）。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent): void => setSystemPrefersDark(e.matches);
    setSystemPrefersDark(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, [setSystemPrefersDark]);

  // toast 轻提示 2.2s 自动消失（与 mock 一致）。
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(t);
  }, [toast, setToast]);

  // 快捷键 ⌘/Ctrl + Enter 对比。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void runCompare();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [runCompare]);

  // 场景驱动对比：数据场景决定是否展示数据映射区；任务板由所选场景规则派生。
  const needsData = useMemo(
    () => requiredScopesForScenarios(scenarios, selectedScenarioIds).includeData,
    [scenarios, selectedScenarioIds],
  );
  // SQL 联动：待导出/展示文本统一叠加已应用的加速改写（原始 items 仍供 Preflight / 匹配）。
  const effectiveItems = useMemo(
    () =>
      items.map((it) =>
        suggestedSqlOverrides[it.id] != null ? { ...it, sql: suggestedSqlOverrides[it.id] } : it,
      ),
    [items, suggestedSqlOverrides],
  );
  // 任务板只使用「上次对比时的场景快照」：对比后再改场景勾选/规则，不会把旧 items 立刻套到新场景。
  // 当前取消勾选的场景立即隐藏；新增但未参与上次对比的场景不展示 SQL（需重新对比）。
  const boardScenarioIds = useMemo(
    () => selectedScenarioIds.filter((id) => comparedScenarioIds.includes(id)),
    [selectedScenarioIds, comparedScenarioIds],
  );
  const scenarioGroups = useMemo(
    () => buildScenarioTaskCards(effectiveItems, comparedScenarios, boardScenarioIds),
    [effectiveItems, comparedScenarios, boardScenarioIds],
  );
  const fullscreenCard = useMemo(() => {
    if (!fullscreenCardKey) return null;
    for (const g of scenarioGroups) {
      const found = g.cards.find((c) => c.key === fullscreenCardKey);
      if (found) return found;
    }
    return null;
  }, [fullscreenCardKey, scenarioGroups]);
  useEffect(() => {
    if (fullscreenCardKey && !fullscreenCard) setFullscreenCardKey(null);
  }, [fullscreenCardKey, fullscreenCard]);
  const nodeA = slotKindA === 'node' ? (nodes.find((n) => n.id === slotA) ?? null) : null;
  const nodeB = slotKindB === 'node' ? (nodes.find((n) => n.id === slotB) ?? null) : null;
  const groupA = resolveNodeGroup(nodeA?.group, nodeGroups);
  const groupB = resolveNodeGroup(nodeB?.group, nodeGroups);
  const scenarioSelectionChanged = useMemo(() => {
    if (resultSource == null) return false;
    if (selectedScenarioIds.length !== comparedScenarioIds.length) return true;
    return selectedScenarioIds.some((id) => !comparedScenarioIds.includes(id));
  }, [resultSource, selectedScenarioIds, comparedScenarioIds]);
  const scenarioConfigChanged = useMemo(() => {
    if (resultSource == null) return false;
    return JSON.stringify(scenarios) !== JSON.stringify(comparedScenarios);
  }, [resultSource, scenarios, comparedScenarios]);
  const taskBoardNotice =
    scenarioSelectionChanged || scenarioConfigChanged ? '场景已变更，重新对比后更新' : null;
  const needConfirm = useMemo(
    () => dataStatus.some((t) => t.status === 'confirm-needed'),
    [dataStatus],
  );

  // 当前 A/B 来源标签（节点别名或「快照：name」），任务卡/审查报告/历史展示共用。
  const sourceLabelOf = (which: SlotId): string => {
    const kind = which === 'A' ? slotKindA : slotKindB;
    if (kind === 'node') {
      const id = which === 'A' ? slotA : slotB;
      return nodes.find((n) => n.id === id)?.alias ?? 'db';
    }
    const snapId = which === 'A' ? slotSnapA : slotSnapB;
    const meta = snapshots.find((s) => s.id === snapId);
    return meta ? snapshotLabel(meta) : snapId ? `快照：${snapId}` : '快照未选';
  };

  // SQL 格式化方言：优先取上次真实比较的目标侧引擎（快照取快照 engine），否则取当前 B 槽来源引擎。
  const compareEngine: Engine = (() => {
    const req = lastCompareRequest;
    if (req) {
      const bSource = req.bSource;
      if (bSource?.kind === 'snapshot') {
        return snapshots.find((s) => s.id === bSource.snapshotId)?.engine ?? DEFAULT_ENGINE;
      }
      const bNodeId = bSource?.kind === 'node' ? bSource.nodeId : req.bId;
      const node = nodes.find((n) => n.id === bNodeId);
      if (node) return resolveEngine(node);
    }
    if (slotKindB === 'node') return resolveEngine(nodes.find((n) => n.id === slotB));
    const meta = snapshots.find((s) => s.id === slotSnapB);
    return meta?.engine ?? DEFAULT_ENGINE;
  })();

  const restoreHistory = (entry: HistoryEntry): void => {
    if (!entry.aId || !entry.bId) {
      // 快照对比等条目按设计不写节点 id，只能展示不能恢复。
      setToast('该历史条目不包含节点组合（如快照对比），仅展示');
      return;
    }
    const ids = new Set(nodes.map((n) => n.id));
    if (ids.has(entry.aId) && ids.has(entry.bId)) {
      setSlot('A', entry.aId);
      setSlot('B', entry.bId);
      setToast(`已恢复组合：${entry.aAlias} → ${entry.bAlias}`);
      return;
    }
    setToast('该历史条目的节点已不存在，仅展示');
  };

  // 覆盖跳过计数：仅在存在未检查对象时出现；全部成功时界面保持安静。
  const skippedCount = coverage?.skipped.length ?? 0;
  // 授权盲区（比较范围）提示：excluded 非空 → 有对象因授权未参与比较；
  // reliable=false → 连"是否完整"都无法证明，措辞必须更强（绝不暗示范围已完整）。
  const visExcludedCount = visibility?.excluded.length ?? 0;
  const visUnreliable = visibility != null && !visibility.reliable;
  const visShow = visibility != null && (visExcludedCount > 0 || visUnreliable);
  const visCompared = visibility?.compared ?? 0;
  // 来源标识常驻状态行（不依赖 2.2s toast）；真实成功无前缀，避免噪音。
  const sourcePrefix = resultSource === 'demo' ? '本地示例 · ' : '';
  // 每次新结果都收起明细（结果替换即重置，与 resultError 同批）。
  useEffect(() => {
    setCoverageOpen(false);
  }, [coverage]);
  useEffect(() => {
    setVisibilityOpen(false);
  }, [visibility]);

  const status = comparing
    ? (progress || '对比中…')
    : sourcePrefix + (lastComboText || `就绪 · ${items.length} 条差异`);

  const handleTestNode = (id: string): void => {
    setTestingId(id);
    void testNode(id)
      .then((r) => {
        if (r.ok) {
          setLatencies((m) => ({ ...m, [id]: r.ms }));
          const n = nodes.find((x) => x.id === id);
          setToast(`连接成功：${n?.alias ?? id}（${r.ms}ms）`);
        } else {
          setToast(`连接失败 [${r.code ?? 'UNKNOWN'}]：${r.message ?? '未知错误'}`);
        }
      })
      .catch((e: unknown) => setToast(sanitizeIpcError(e)))
      .finally(() => setTestingId(null));
  };

  const handleRemoveNode = (id: string): void => {
    const n = nodes.find((x) => x.id === id);
    if (!window.confirm(`删除节点 ${n?.alias ?? id}？密钥一并删除，该操作不可撤销。`)) return;
    void removeNode(id)
      .then(() => setToast(`已删除节点：${n?.alias ?? id}`))
      .catch((e: unknown) => setToast(sanitizeIpcError(e)));
  };

  const handleExport = async (): Promise<void> => {
    try {
      const doc = await exportDoc();
      const outcome = await saveTextFile(
        `sqldiff_nodes_${Date.now()}.json`,
        JSON.stringify(doc, null, 2),
        '导出 SqlDiff 节点配置',
      );
      if (outcome.status === 'canceled') return;
      const prefix = `已导出 ${doc.nodes.length} 个节点（密码已加密，无明文）`;
      setToast(
        outcome.status === 'saved'
          ? exportSavedMessage(prefix, outcome.filePath)
          : `${prefix}（当前为预览模式，文件由浏览器下载）`,
      );
    } catch (e) {
      setToast(sanitizeIpcError(e));
    }
  };

  const handleDbeaverExported = (result: DBeaverExportResult, filePath: string): void => {
    const warning = result.warnings[0]
      ? `；${result.warnings.length} 条 SSH 密钥待补：${result.warnings[0]}`
      : '';
    const prefix = `已生成 DBeaver 配置（${result.exportedCount} 个节点，未迁移密码/私钥）${warning}`;
    setToast(filePath ? exportSavedMessage(prefix, filePath) : `${prefix}（当前为预览模式，文件由浏览器下载）`);
  };

  const handleDatagripExported = (result: DatagripExportResult, filePaths: string[]): void => {
    const warning = result.warnings.length > 0
      ? `；${result.warnings.length} 条提示（含 SSH 私钥待补 / 拓扑折叠）：${result.warnings[0]}`
      : '';
    const prefix = `已导出 ${result.files.length} 个 XML（${result.exportedCount} 个节点，未迁移密码/私钥）${warning}`;
    const dir = filePaths[0]?.replace(/[/\\][^/\\]*$/, '') ?? '';
    setToast(dir ? exportSavedMessage(`${prefix}，目录`, dir) : `${prefix}（当前为预览模式，文件由浏览器下载）`);
  };

  // 统一出口：ExportModal 内部按 target 调 store 并保存，此处只做 toast 汇总。
  const handleExported = (outcome: NodeExportOutcome): void => {
    if (outcome.kind === 'dbeaver') {
      handleDbeaverExported(outcome.result, outcome.paths?.[0] ?? '');
    } else {
      handleDatagripExported(outcome.result, outcome.paths ?? []);
    }
  };

  const handleImportFile = (file: File): void => {
    void file
      .text()
      .then((text) => importDoc(JSON.parse(text) as Parameters<typeof importDoc>[0]))
      .then((count) => setToast(`已导入 ${count} 个节点，密码免重输`))
      .catch((e: unknown) => setToast(`导入失败：${sanitizeIpcError(e)}`));
  };

  const handleImportLegacy = (): void => {
    // 原实现用 window.prompt，Electron 下会抛异常且此处无人捕获 → 点击毫无反应（已实测确认）。
    // 改为打开带格式说明与解析预览的弹窗。
    setLegacyImportOpen(true);
  };

  const openSettings = (section: SettingsSection = 'theme'): void => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  // 检查更新（手动）：已发现新版本/已下载时直接打开弹窗；否则立即打开弹窗显示检查中状态，再异步检查。
  const handleCheckUpdate = (): void => {
    if (updateState?.phase === 'available' || updateState?.phase === 'downloaded') {
      setUpdateDialogOpen(true);
      return;
    }
    void checkUpdate({ manual: true });
  };

  // 外部链接：统一走主进程白名单校验后的 app.openExternal（仅允许 https://github.com/CR903/SqlDiff*）。
  const handleOpenExternal = async (url: string): Promise<void> => {
    try {
      const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
      if (!api?.app?.openExternal) {
        setToast('当前为预览模式，无法打开外部链接');
        return;
      }
      const ok = await api.app.openExternal(url);
      if (!ok) setToast('该链接不在允许的外部链接白名单内');
    } catch (e) {
      setToast(`打开链接失败：${sanitizeIpcError(e)}`);
    }
  };

  // SQL 联动：新结果 / Preflight 结果变化时清空已应用改写（id 复用但 SQL 可能已变，避免错套）。
  useEffect(() => {
    setSuggestedSqlOverrides({});
  }, [items, preflightResults]);

  // 任务卡 Preflight：只把该规则命中的原始 items 交给 store（内部再筛表级 DDL）。
  const handleRunPreflightCard = (card: ScenarioTaskCard): void => {
    void runPreflight(card.key, itemsForRule(items, card.rule));
  };

  const handleApplySuggestion = (edit: SuggestedEdit): void => {
    const diffItemId = diffItemIdOfSuggestion(edit.issueId);
    if (!diffItemId) {
      setToast('无法应用：建议编号异常');
      return;
    }
    const original = items.find((it) => it.id === diffItemId);
    if (!original) {
      setToast('无法应用：对应 DDL 已不在当前结果中');
      return;
    }
    const next = applySuggestedEdit(original.sql, edit);
    if (!next) {
      setToast('无法应用：SQL 已变化或已含 ALGORITHM，不硬套');
      return;
    }
    if (!window.confirm(`预览 diff：\n\n原文：${original.sql}\n\n建议：${next}\n\n确认应用到待导出 DDL？（可撤销，默认不改交付物）`)) return;
    setSuggestedSqlOverrides((m) => ({ ...m, [diffItemId]: next }));
    setToast(`已应用 ${edit.replace}（表 ${edit.tableName}，可撤销）`);
  };

  const handleRevertSuggestion = (edit: SuggestedEdit): void => {
    const diffItemId = diffItemIdOfSuggestion(edit.issueId);
    if (!diffItemId) return;
    setSuggestedSqlOverrides((m) => {
      if (m[diffItemId] == null) return m;
      const next = { ...m };
      delete next[diffItemId];
      return next;
    });
    setToast(`已撤销 ${edit.tableName} 的加速改写（恢复原文）`);
  };

  const handleExportPreflight = async (result: PreflightReport): Promise<void> => {
    try {
      const names = preflightFileNames(result.checkedAt);
      const jsonContent = serializePreflight(result);
      const markdownContent = preflightToExecutiveMarkdown(result);
      const detailMarkdownContent = preflightToDetailMarkdown(result);
      const outcome = await saveTextFiles(
        [
          { name: names.jsonFileName, content: jsonContent },
          { name: names.markdownFileName, content: markdownContent },
          { name: names.detailMarkdownFileName, content: detailMarkdownContent },
        ],
        '导出 Preflight 报告（JSON + 结论 Markdown + 详细 Markdown）',
      );
      if (outcome.status === 'canceled') return;
      if (outcome.status === 'saved') {
        const dir = outcome.filePaths[0]?.replace(/[/\\][^/\\]*$/, '') ?? '';
        setToast(exportSavedMessage('已导出 Preflight 报告：JSON + 结论 + 详细 Markdown，目录', dir));
      } else {
        setToast('已导出 Preflight 报告（当前为预览模式，文件由浏览器下载）');
      }
    } catch (e) {
      setToast(`导出失败：${sanitizeIpcError(e)}`);
    }
  };

  const handleOpenReview = async (card: ScenarioTaskCard): Promise<void> => {
    if (resultSource !== 'real' || !lastCompareRequest) {
      setToast('仅真实比较可生成审查报告预览');
      return;
    }
    try {
      const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff ?? null;
      const appVersion = api ? await api.app.version() : '0.0.0';
      const cardItems = card.items;
      const result: CompareResult = {
        items: cardItems,
        stats: recountStats(cardItems),
        ...(dataStatus.length > 0 ? { dataTables: dataStatus } : {}),
        source: resultSource,
        ...(coverage ? { coverage } : {}),
        ...(visibility ? { visibility } : {}),
      };
      const manifest = buildManifest({
        result,
        request: lastCompareRequest,
        aAlias: sourceLabelOf('A'),
        bAlias: sourceLabelOf('B'),
        appVersion,
      });
      setReviewPreview({
        title: `${card.scenarioName} · ${ruleLabel(card.rule)}`,
        manifest,
      });
    } catch (e) {
      setToast(`生成审查报告失败：${sanitizeIpcError(e)}`);
    }
  };

  const handleExportReview = async (): Promise<void> => {
    if (!reviewPreview) return;
    try {
      const m = reviewPreview.manifest;
      const names = manifestFileNames(m.exportedAt);
      const outcome = await saveTextFiles(
        [
          { name: names.jsonFileName, content: serializeManifest(m) },
          { name: names.markdownFileName, content: manifestToMarkdown(m) },
        ],
        '导出审查报告（JSON + Markdown）',
      );
      if (outcome.status === 'canceled') return;
      const statusNote = m.coverageStatus.kind === 'ok' ? '' : `（覆盖状态：${m.coverageStatus.kind}）`;
      const prefix = `已导出审查报告：JSON + Markdown${statusNote}`;
      if (outcome.status === 'saved') {
        const dir = outcome.filePaths[0]?.replace(/[/\\][^/\\]*$/, '') ?? '';
        setToast(exportSavedMessage(`${prefix}，目录`, dir));
      } else {
        setToast(`${prefix}（当前为预览模式，文件由浏览器下载）`);
      }
      setReviewPreview(null);
    } catch (e) {
      setToast(`导出失败：${sanitizeIpcError(e)}`);
    }
  };

  const resolvedTheme = resolveTheme(appearance.themeMode, systemPrefersDark);
  const updateState = updateSnapshot?.state;
  const updateBusy = updateState?.phase === 'checking';
  const updateBadge =
    updateState?.phase === 'available' || updateState?.phase === 'downloaded';
  const updateVersion =
    updateState?.phase === 'available' ? updateState.info?.version ?? null : null;

  return (
    <div className="app">
      <Topbar
        nodes={nodes}
        nodesLoading={nodesLoading}
        onOpenGroups={() => setGroupModalOpen(true)}
        onOpenSnapshots={() => setSnapshotModalOpen(true)}
        onNewNode={() => setNodeModal({ editingId: null })}
        onImportFile={handleImportFile}
        onImportLegacy={handleImportLegacy}
        onExportJSON={() => void handleExport()}
        onExportDbeaver={() => setExportTarget('dbeaver')}
        onExportDatagrip={() => setExportTarget('datagrip')}
        onOpenPreflightHistory={() => setPreflightHistoryOpen(true)}
        onOpenSettings={openSettings}
        onCheckUpdate={handleCheckUpdate}
        updateBusy={updateBusy}
        updateBadge={updateBadge}
        updateVersion={updateVersion}
        themeMode={appearance.themeMode}
        resolvedTheme={resolvedTheme}
        onSetThemeMode={setThemeMode}
        onOpenGithub={() => void handleOpenExternal('https://github.com/CR903/SqlDiff')}
      />

      <main className={leftCollapsed ? 'layout left-collapsed' : 'layout'}>
        <NodeLibrary
          nodes={nodes}
          groups={nodeGroups}
          nodeOrder={nodeOrder}
          history={history}
          leftTab={leftTab}
          keyword={nodeKeyword}
          nodesLoading={nodesLoading}
          latencies={latencies}
          testingId={testingId}
          onTab={setLeftTab}
          onKeyword={setNodeKeyword}
          onPick={assignNode}
          onToggleStar={toggleStar}
          onRestoreHistory={restoreHistory}
          onEditNode={(id) => setNodeModal({ editingId: id })}
          onRemoveNode={handleRemoveNode}
          onTestNode={handleTestNode}
          onMoveNode={moveNodeToGroup}
        />

        <section className="pane-center">
          <CompareSlots
            nodes={nodes}
            snapshots={snapshots}
            groups={nodeGroups}
            slotA={slotA}
            slotB={slotB}
            slotKindA={slotKindA}
            slotKindB={slotKindB}
            slotSnapA={slotSnapA}
            slotSnapB={slotSnapB}
            scenarios={scenarios}
            selectedScenarioIds={selectedScenarioIds}
            tableFilter={tableFilter}
            comparing={comparing}
            progress={progress}
            progressPct={progressPct}
            lastComboText={lastComboText}
            collapsed={compareCollapsed}
            onDropNode={setSlot}
            onSelect={setSlot}
            onSwap={() => {
              swapSlots();
              setToast('已交换 A ⇄ B（等价老 --reverse）');
            }}
            onClear={clearSlots}
            onSetSlotKind={setSlotKind}
            onSetSlotSnapshot={setSlotSnapshot}
            onOpenSnapshots={() => setSnapshotModalOpen(true)}
            onToggleScenario={toggleScenarioSelected}
            onManageScenarios={() => setScenarioModalOpen(true)}
            onTableFilter={setTableFilter}
            onRun={() => void runCompare()}
            onCancel={() => void cancelCompare()}
            onToggleCollapsed={() => setCompareCollapsed((v) => !v)}
          />
          {needsData && !compareCollapsed && (
            <DataSection
              lists={dataLists}
              listsLoading={dataListsLoading}
              pairs={dataPairs}
              statusRows={dataStatus}
              needConfirm={needConfirm}
              batchRows={dataBatchRows}
              threshold={dataThreshold}
              insertBatch={dataInsertBatch}
              onLoadLists={() => void refreshDataTables()}
              onSetPairB={setDataPairB}
              onRemovePair={removeDataPair}
              onAddPair={addDataPair}
              onConfirmRerun={() => {
                setConfirmDataThreshold(true);
                void runCompare();
              }}
              onBatchRows={setDataBatchRows}
              onThreshold={setDataThreshold}
              onInsertBatch={setDataInsertBatch}
              onToast={setToast}
            />
          )}
          {/*
            结构覆盖明细：常驻计数在 footer，此处仅在用户点开时渲染（复用数据侧 statusRows 行式，
            不新增独立面板）。skipped 为空时整块不出现，界面保持安静。
          */}
          {skippedCount > 0 && coverageOpen && coverage && (
            <div className="card coverage-card">
              <div className="coverage-head">
                以下 {skippedCount} 个对象未取到 SHOW CREATE，已跳过且不参与差异 —— 「无差异」不等于「已全部检查」
              </div>
              <div className="data-status" role="table" aria-label="结构覆盖未检查对象明细">
                {coverage.skipped.map((s, i) => (
                  <div
                    className="data-status-row st-skipped"
                    key={`${s.objectType}:${s.name}:${i}`}
                    title={coverageReasonText(s.reason)}
                  >
                    <span className="mono">
                      {s.name} <span className="hint">{OBJECT_TYPE_LABEL[s.objectType]}</span>
                    </span>
                    <span>{coverageReasonText(s.reason)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/*
            授权盲区明细（常驻计数在 footer，此处仅在用户点开时渲染）：
            复用覆盖卡片的 coverage-card / data-status-row / st-skipped 行式，不新增独立面板。
            excluded 为空且判据可靠时整块不出现，界面保持安静。
          */}
          {visShow && visibilityOpen && visibility && (
            <div className="card coverage-card">
              <div className="coverage-head">
                {visUnreliable
                  ? `授权范围无法确认，已按最保守范围比较：仅比较 A / B 双方均可见的 ${visCompared} 个对象`
                  : `本次比较范围为 A / B 双方均可见的 ${visCompared} 个对象`}
                {visExcludedCount > 0 &&
                  `；以下 ${visExcludedCount} 个对象因连接账号的授权看不到另一侧，未参与比较（不会据此生成 CREATE / DROP）`}
              </div>
              {visExcludedCount === 0 && (
                <div className="hint">
                  本次没有对象因授权被排除。此提示只说明「比较范围未能被证明完整」，
                  已按双方均可见的对象集合比较；它不代表两个 schema 一致。
                </div>
              )}
              <div className="data-status" role="table" aria-label="因授权未参与比较的对象明细">
                {visibility.excluded.map((x, i) => (
                  <div
                    className="data-status-row st-skipped"
                    key={`${x.objectType}:${x.name}:${x.side}:${i}`}
                    title="该对象只有一侧可见，无法判断它是否真的存在于另一侧"
                  >
                    <span className="mono">
                      {x.name} <span className="hint">{OBJECT_TYPE_LABEL[x.objectType]}</span>
                    </span>
                    <span>{excludedSideText(x)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/*
            真实比较失败（Q1 决策）：结果区渲染显式错误卡，替代差异列表 ——
            同时避免 DiffTable 的「空空如也」空态被误读成「两库一致」。
          */}
          {resultError ? (
            <div className="card result-error" role="alert">
              <div className="empty">
                对比失败：{resultError}
              </div>
            </div>
          ) : resultSource === null ? (
            <div className="card">
              <div className="empty">尚未对比</div>
            </div>
          ) : (
            <ScenarioTaskBoard
              groups={scenarioGroups}
              resultSource={resultSource}
              lastCompareRequest={lastCompareRequest}
              comparing={comparing}
              preflightResults={preflightResults}
              preflightRunningKey={preflightRunningKey}
              overrides={suggestedSqlOverrides}
              aName={sourceLabelOf('A')}
              bName={sourceLabelOf('B')}
              aGroup={groupA}
              bGroup={groupB}
              engine={compareEngine}
              onReview={(card) => void handleOpenReview(card)}
              onRunPreflight={handleRunPreflightCard}
              onExportPreflight={(report) => void handleExportPreflight(report)}
              onApplySuggestion={handleApplySuggestion}
              onRevertSuggestion={handleRevertSuggestion}
              notice={taskBoardNotice}
              onShowRisk={(card) => setRiskCard(card)}
              onToast={setToast}
              onFullscreen={(card) => setFullscreenCardKey(card.key)}
            />
          )}
        </section>
        <button
          type="button"
          className={leftCollapsed ? 'left-panel-toggle collapsed' : 'left-panel-toggle'}
          aria-expanded={!leftCollapsed}
          aria-label={leftCollapsed ? '展开节点库' : '收起节点库'}
          title={leftCollapsed ? '展开节点库' : '收起节点库'}
          onClick={() => setLeftCollapsed((v) => !v)}
        >
          <ChevronLeft size={14} className="left-panel-toggle-chevron" aria-hidden="true" />
        </button>
      </main>

      {/*
        状态行（常驻，不依赖 2.2s toast）：
        - 来源前缀：demo → 「本地示例 · 」；真实成功不加前缀（失败时 lastComboText 本身写「对比失败」）。
        - 覆盖计数：仅在存在未检查对象时出现，点击展开/收起中栏明细；全部成功时不渲染任何提示位。
        - 比较范围：excluded 非空 → 「N 个对象因授权未参与比较」；判据不可靠 → 更强措辞
          「授权范围无法确认，已按最保守范围比较」。excluded 为空且判据可靠时不渲染。
      */}
      <footer className="statusbar">
        <span>{status}</span>
        {skippedCount > 0 && (
          <button
            className="linkish"
            onClick={() => setCoverageOpen((v) => !v)}
            aria-expanded={coverageOpen}
            title={coverageOpen ? '收起未检查对象明细' : '查看未检查对象明细'}
          >
            · {skippedCount} 个对象未检查{coverageOpen ? '（收起明细）' : '（查看明细）'}
          </button>
        )}
        {visShow && (
          <button
            className="linkish"
            onClick={() => setVisibilityOpen((v) => !v)}
            aria-expanded={visibilityOpen}
            title={visibilityOpen ? '收起比较范围明细' : '查看比较范围明细'}
          >
            {visUnreliable
              ? '· 授权范围无法确认，已按最保守范围比较'
              : `· ${visExcludedCount} 个对象因授权未参与比较`}
            {visibilityOpen ? '（收起明细）' : '（查看明细）'}
          </button>
        )}
      </footer>
      {exportTarget && (
        <ExportModal
          target={exportTarget}
          nodes={nodes}
          onClose={() => setExportTarget(null)}
          onExported={handleExported}
        />
      )}
      {groupModalOpen && (
        <NodeGroupModal
          groups={nodeGroups}
          nodes={nodes}
          onClose={() => setGroupModalOpen(false)}
          onSaveGroup={saveNodeGroup}
          onRemoveGroup={removeNodeGroup}
          onImportGroups={importNodeGroups}
          onToast={setToast}
        />
      )}
      {snapshotModalOpen && (
        <SnapshotModal onClose={() => setSnapshotModalOpen(false)} onToast={setToast} />
      )}
      {nodeModal && (
        <NodeModal
          editing={nodeModal.editingId ? (nodes.find((n) => n.id === nodeModal.editingId) ?? null) : null}
          groups={nodeGroups}
          onClose={() => setNodeModal(null)}
          onSaved={(msg) => {
            setNodeModal(null);
            setToast(msg);
          }}
        />
      )}
      {legacyImportOpen && (
        <LegacyImportModal
          onClose={() => setLegacyImportOpen(false)}
          onImported={(msg) => {
            setLegacyImportOpen(false);
            setToast(msg);
          }}
        />
      )}
      {preflightHistoryOpen && (
        <PreflightHistoryModal
          onClose={() => setPreflightHistoryOpen(false)}
          onToast={setToast}
        />
      )}
      <SettingsDrawer
        open={settingsOpen}
        section={settingsSection}
        onSectionChange={setSettingsSection}
        onClose={() => setSettingsOpen(false)}
        appearance={appearance}
        resolvedTheme={resolvedTheme}
        onSetThemeMode={setThemeMode}
        onSetAccent={setAccent}
        onOpenNodeGroups={() => {
          setSettingsOpen(false);
          setGroupModalOpen(true);
        }}
        syncPanel={<SyncSettingsPanel />}
        updatePanel={<UpdateSettingsPanel />}
        onOpenExternal={(url) => void handleOpenExternal(url)}
      />
      {scenarioModalOpen && (
        <ScenarioModal
          scenarios={scenarios}
          onClose={() => setScenarioModalOpen(false)}
          onSaveScenario={saveScenario}
          onSetScenarioEnabled={setScenarioEnabled}
          onDuplicateScenario={duplicateScenarioById}
          onRemoveScenario={removeScenario}
          onResetScenarios={resetScenarios}
          onToast={setToast}
        />
      )}
      {reviewPreview && (
        <ReviewPreviewModal
          title={reviewPreview.title}
          manifest={reviewPreview.manifest}
          onClose={() => setReviewPreview(null)}
          onExport={() => void handleExportReview()}
        />
      )}
      {fullscreenCard && (
        <TaskCardFullscreenModal
          card={fullscreenCard}
          aName={sourceLabelOf('A')}
          bName={sourceLabelOf('B')}
          aGroup={groupA}
          bGroup={groupB}
          engine={compareEngine}
          resultSource={resultSource}
          lastCompareRequest={lastCompareRequest}
          comparing={comparing}
          preflightReport={preflightResults[fullscreenCard.key]}
          preflightRunning={preflightRunningKey === fullscreenCard.key}
          preflightDisabledReason={cardPreflightDisabledReason(
            fullscreenCard,
            resultSource,
            lastCompareRequest,
            comparing,
            preflightRunningKey,
          )}
          overrides={suggestedSqlOverrides}
          onClose={() => setFullscreenCardKey(null)}
          onReview={(card) => void handleOpenReview(card)}
          onShowRisk={(card) => setRiskCard(card)}
          onRunPreflight={handleRunPreflightCard}
          onExportPreflight={(report) => void handleExportPreflight(report)}
          onApplySuggestion={handleApplySuggestion}
          onRevertSuggestion={handleRevertSuggestion}
          onToast={setToast}
        />
      )}
      {riskCard && <RiskModal card={riskCard} onClose={() => setRiskCard(null)} />}
      {updateDialogOpen && <UpdateDialog onClose={() => setUpdateDialogOpen(false)} />}
      {toast && <div className="toast show">{toast}</div>}
    </div>
  );
}
