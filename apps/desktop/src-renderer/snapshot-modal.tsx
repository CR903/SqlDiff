// P1-2 离线 Schema 快照管理弹窗：
// - 列表（名称 / 引擎 / 来源 / 创建时间 / 对象计数）、从节点创建（名称 + 可选表过滤）；
// - 重命名、删除确认、导入/导出快照 JSON、空状态、损坏文件提示；
// - 快照状态与操作全部走 store（IPC → 主进程 userData/snapshots），不写 localStorage；
// - 样式仅使用现有主题 token / modal 样式 / lucide 图标。

import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Download,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { engineLabel } from '../src-core/engine';
import { sanitizeIpcError } from '../src-core/ipc-error';
import {
  SNAPSHOT_NAME_MAX_LENGTH,
  defaultSnapshotName,
  normalizeSnapshotName,
  snapshotLabel,
  snapshotMetaOf,
  type SnapshotMeta,
} from '../src-core/snapshot';
import { useDesktopStore } from './store';
import { exportSavedMessage, saveTextFile } from './sql';

function formatCreatedAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleString();
}

function sourceText(s: SnapshotMeta): string {
  const parts: string[] = [];
  if (s.source.nodeAlias) parts.push(s.source.nodeAlias);
  if (s.source.database) parts.push(s.source.database);
  if (s.source.host) parts.push(`${s.source.host}${s.source.port ? `:${s.source.port}` : ''}`);
  return parts.length > 0 ? parts.join(' · ') : '导入';
}

function objectCountText(s: SnapshotMeta): string {
  const routines = s.procedureCount + s.functionCount;
  return `${s.tableCount} 表 / ${s.viewCount} 视图 / ${routines} 例程`;
}

function formatBytes(n: number | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function SnapshotModal({
  onClose,
  onToast,
}: {
  onClose: () => void;
  onToast: (msg: string) => void;
}): JSX.Element {
  const nodes = useDesktopStore((s) => s.nodes);
  const snapshots = useDesktopStore((s) => s.snapshots);
  const corruptCount = useDesktopStore((s) => s.snapshotsCorruptCount);
  const loading = useDesktopStore((s) => s.snapshotsLoading);
  const refreshSnapshots = useDesktopStore((s) => s.refreshSnapshots);
  const createSnapshot = useDesktopStore((s) => s.createSnapshot);
  const renameSnapshot = useDesktopStore((s) => s.renameSnapshot);
  const removeSnapshot = useDesktopStore((s) => s.removeSnapshot);
  const importSnapshotDoc = useDesktopStore((s) => s.importSnapshotDoc);
  const exportSnapshotJson = useDesktopStore((s) => s.exportSnapshotJson);

  const [nodeId, setNodeId] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [tableFilter, setTableFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void refreshSnapshots();
  }, [refreshSnapshots]);

  // 节点异步载入后默认选第一个节点，并给一个建议名称（用户未改过名称时联动）。
  useEffect(() => {
    if (!nodeId && nodes.length > 0) {
      setNodeId(nodes[0].id);
      if (!nameTouched) setName(defaultSnapshotName(nodes[0].alias));
    }
  }, [nodes, nodeId, nameTouched]);

  const handleNodeChange = (nextId: string): void => {
    setNodeId(nextId);
    const node = nodes.find((n) => n.id === nextId);
    if (node && !nameTouched) setName(defaultSnapshotName(node.alias));
  };

  const handleCreate = async (): Promise<void> => {
    setError(null);
    if (!nodeId) {
      setError('请选择要采集快照的节点');
      return;
    }
    let normalized: string;
    try {
      normalized = normalizeSnapshotName(name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    const duplicate = snapshots.some((m) => m.name === normalized);
    setBusy(true);
    try {
      const created = await createSnapshot({
        nodeId,
        name: normalized,
        ...(tableFilter.trim() ? { tableFilter: tableFilter.trim() } : {}),
      });
      onToast(
        `已创建${snapshotLabel(created)}（${objectCountText(snapshotMetaOf(created))}）${
          duplicate ? ' · 与现有快照同名' : ''
        }`,
      );
      setNameTouched(false);
      const node = nodes.find((n) => n.id === nodeId);
      if (node) setName(defaultSnapshotName(node.alias));
    } catch (e) {
      setError(`创建快照失败：${sanitizeIpcError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const startRename = (row: SnapshotMeta): void => {
    setError(null);
    setRenamingId(row.id);
    setRenameDraft(row.name);
  };

  const handleRename = async (id: string): Promise<void> => {
    setError(null);
    let normalized: string;
    try {
      normalized = normalizeSnapshotName(renameDraft);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setBusy(true);
    try {
      const updated = await renameSnapshot(id, normalized);
      onToast(`已重命名快照：${updated.name}`);
      setRenamingId(null);
    } catch (e) {
      setError(`重命名失败：${sanitizeIpcError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (row: SnapshotMeta): Promise<void> => {
    if (!window.confirm(`删除快照「${row.name}」？该操作不可撤销。`)) return;
    setError(null);
    setBusy(true);
    try {
      const ok = await removeSnapshot(row.id);
      if (!ok) {
        setError(`删除快照失败：${row.name}`);
        return;
      }
      onToast(`已删除快照：${row.name}`);
      if (renamingId === row.id) setRenamingId(null);
    } catch (e) {
      setError(`删除失败：${sanitizeIpcError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (row: SnapshotMeta): Promise<void> => {
    setError(null);
    try {
      const json = await exportSnapshotJson(row.id);
      const outcome = await saveTextFile(
        `sqldiff_snapshot_${row.id}.json`,
        json,
        '导出 Schema 快照 JSON',
      );
      if (outcome.status === 'canceled') return;
      const prefix = `已导出${snapshotLabel(row)}（无密码/私钥）`;
      onToast(
        outcome.status === 'saved'
          ? exportSavedMessage(prefix, outcome.filePath)
          : `${prefix}（当前为预览模式，文件由浏览器下载）`,
      );
    } catch (e) {
      setError(`导出失败：${sanitizeIpcError(e)}`);
    }
  };

  const handleImportFile = async (file: File): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const imported = await importSnapshotDoc(await file.text());
      onToast(`已导入${snapshotLabel(imported)}`);
    } catch (e) {
      setError(`导入快照失败：${sanitizeIpcError(e)}`);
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
      <div className="modal snapshot-modal" role="dialog" aria-label="Schema 快照管理">
        <div className="modal-head">
          <div className="modal-title">
            <Camera size={15} aria-hidden="true" />
            Schema 快照
          </div>
          <button className="modal-close" aria-label="关闭 Schema 快照管理" title="关闭" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="snapshot-create-row">
          <label className="snapshot-field">
            <span>节点 *</span>
            <select
              className="slot-select"
              value={nodeId}
              disabled={nodes.length === 0 || busy}
              onChange={(e) => handleNodeChange(e.target.value)}
              title="选择要采集结构快照的节点"
            >
              <option value="">选择节点…</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.alias}（{n.database}）
                </option>
              ))}
            </select>
          </label>
          <label className="snapshot-field snapshot-field-grow">
            <span>名称 *</span>
            <input
              className="form-input"
              value={name}
              maxLength={SNAPSHOT_NAME_MAX_LENGTH}
              placeholder="如：prod-2026-12-31"
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
            />
            {name.trim() && snapshots.some((m) => m.name === name.trim()) && (
              <span className="snapshot-dup-hint" role="status">
                已存在同名快照（允许重名，请留意区分）
              </span>
            )}
          </label>
          <label className="snapshot-field">
            <span>表过滤（可选）</span>
            <input
              className="form-input"
              value={tableFilter}
              placeholder="表名子串"
              title="只采集名称包含该子串的表（视图/例程不受影响）"
              onChange={(e) => setTableFilter(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn btn-sm btn-primary snapshot-create-btn"
            disabled={busy || !nodeId || !name.trim()}
            onClick={() => void handleCreate()}
            title="只读采集节点结构元数据（表/视图/例程 DDL + 授权可见性），不含行数据与秘密"
          >
            <Camera size={13} aria-hidden="true" />
            {busy ? '创建中…' : '创建快照'}
          </button>
        </div>

        {corruptCount > 0 && (
          <div className="form-err" role="status">
            检测到 {corruptCount} 个损坏或版本过高的快照文件，已安全跳过（不会覆盖现有文件）
          </div>
        )}

        <div className="snapshot-tools">
          <span className="hint snapshot-count">
            共 {snapshots.length} 个快照{loading ? ' · 刷新中…' : ''}
          </span>
          <span className="snapshot-tools-right">
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading || busy}
              onClick={() => void refreshSnapshots()}
              title="重新读取本地快照列表"
            >
              <RefreshCw size={13} aria-hidden="true" />
              刷新
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              title="导入 SqlDiff Schema 快照 JSON（不会覆盖已有快照）"
            >
              <Upload size={13} aria-hidden="true" />
              导入快照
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

        <div className="snapshot-list">
          {snapshots.length === 0 ? (
            <div className="empty snapshot-empty">
              暂无快照。选择上方节点并点击「创建快照」，即可保存一份不含密钥的结构快照；之后可在 A / B
              槽选择「快照」来源进行离线对比。
            </div>
          ) : (
            snapshots.map((row) => (
              <div className="snapshot-row" key={row.id}>
                <div className="snapshot-row-main">
                  {renamingId === row.id ? (
                    <input
                      className="form-input snapshot-rename-input"
                      value={renameDraft}
                      maxLength={SNAPSHOT_NAME_MAX_LENGTH}
                      autoFocus
                      aria-label="快照新名称"
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRename(row.id);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                    />
                  ) : (
                    <div className="snapshot-row-title">
                      <span className="snapshot-name">{snapshotLabel(row)}</span>
                      <span className="slot-node-engine">{engineLabel(row.engine)}</span>
                    </div>
                  )}
                  <div className="snapshot-row-meta">
                    <span title="来源节点与数据库">{sourceText(row)}</span>
                    <span>·</span>
                    <span title="创建时间">{formatCreatedAt(row.createdAt)}</span>
                    <span>·</span>
                    <span title="对象计数">{objectCountText(row)}</span>
                    {row.sizeBytes != null && (
                      <>
                        <span>·</span>
                        <span title="快照文件大小">{formatBytes(row.sizeBytes)}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="snapshot-row-actions">
                  {renamingId === row.id ? (
                    <>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={busy}
                        onClick={() => void handleRename(row.id)}
                        aria-label="保存快照名称"
                        title="保存名称"
                      >
                        <Save size={12} aria-hidden="true" />
                        保存
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={busy}
                        onClick={() => setRenamingId(null)}
                        aria-label="取消重命名"
                        title="取消"
                      >
                        <X size={12} aria-hidden="true" />
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={busy}
                        onClick={() => startRename(row)}
                        aria-label={`重命名快照 ${row.name}`}
                        title="重命名"
                      >
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={busy}
                        onClick={() => void handleExport(row)}
                        aria-label={`导出快照 ${row.name}`}
                        title="导出快照 JSON（不含密码/私钥）"
                      >
                        <Download size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn danger"
                        disabled={busy}
                        onClick={() => void handleDelete(row)}
                        aria-label={`删除快照 ${row.name}`}
                        title="删除快照（不可撤销）"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {error && <div className="form-err">{error}</div>}

        <p className="form-hint">
          快照只包含结构与可见性/覆盖信息（表/视图/例程 DDL），不含密码、私钥或连接串凭据，也不会自动上传。
          快照对比暂不支持数据对比。
        </p>
      </div>
    </div>
  );
}
