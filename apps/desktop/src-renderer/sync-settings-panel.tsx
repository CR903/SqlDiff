// 设置 · 配置同步面板（GitHub 私有 Gist 多设备同步）。
//
// - 只做展示与调用 store 动作；token / 口令为瞬态表单状态，不回显、不入 localStorage。
// - 预览模式（无 window.sqldiff.sync）显示明确不可用说明，不崩溃。
// - 同步项 / 自动同步 / 口令校验在界面先行校验，主进程再校验一次。

import { useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  Download,
  PlugZap,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  SyncConfigureInput,
  SyncItemFlags,
  SyncLogAction,
  SyncLogEntry,
} from '../src-core/sync';
import type { SqlDiffApi } from '../src-main/preload';
import { useDesktopStore } from './store';

const DEFAULT_FLAGS: SyncItemFlags = {
  nodes: true,
  nodeGroups: true,
  scenarios: true,
  appearance: true,
  preflightHistory: false,
  secrets: false,
};

const ITEM_DEFS: ReadonlyArray<{
  key: keyof SyncItemFlags;
  label: string;
  desc: string;
}> = [
  { key: 'nodes', label: '节点', desc: '节点元数据（主机/端口/库名等，不含秘密）' },
  { key: 'nodeGroups', label: '节点分组', desc: '分组定义与颜色' },
  { key: 'scenarios', label: '场景', desc: '场景规则与当前勾选状态' },
  { key: 'appearance', label: '界面偏好', desc: '主题模式与强调色' },
  { key: 'preflightHistory', label: 'Preflight 历史', desc: '历史报告（体积较大，默认不勾选）' },
  { key: 'secrets', label: '节点秘密', desc: '密码/私钥/口令，使用同步口令端到端加密' },
];

const ACTION_LABELS: Record<SyncLogAction, string> = {
  connect: '连接',
  disconnect: '断开',
  merge: '合并',
  push: '上传',
  pull: '下载',
  error: '错误',
};

function syncApiAvailable(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
    return Boolean(api?.sync);
  } catch {
    return false;
  }
}

function formatAt(at: string | undefined): string {
  if (!at) return '-';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleString();
}

function logTime(entry: SyncLogEntry): string {
  const d = new Date(entry.at);
  if (Number.isNaN(d.getTime())) return entry.at;
  return d.toLocaleString();
}

export function SyncSettingsPanel(): JSX.Element {
  const status = useDesktopStore((s) => s.syncStatus);
  const logs = useDesktopStore((s) => s.syncLogs);
  const syncBusy = useDesktopStore((s) => s.syncBusy);
  const refreshSyncStatus = useDesktopStore((s) => s.refreshSyncStatus);
  const testSyncConnection = useDesktopStore((s) => s.testSyncConnection);
  const configureSync = useDesktopStore((s) => s.configureSync);
  const runSync = useDesktopStore((s) => s.runSync);
  const disconnectSync = useDesktopStore((s) => s.disconnectSync);
  const clearSyncLogs = useDesktopStore((s) => s.clearSyncLogs);
  const setToast = useDesktopStore((s) => s.setToast);

  const apiAvailable = useMemo(() => syncApiAvailable(), []);
  const [token, setToken] = useState('');
  const [gistId, setGistId] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [items, setItems] = useState<SyncItemFlags>(DEFAULT_FLAGS);
  const [autoSync, setAutoSync] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [localBusy, setLocalBusy] = useState(false);

  useEffect(() => {
    if (!apiAvailable) return;
    void refreshSyncStatus();
    // refreshSyncStatus 引用稳定（Zustand action）。
  }, [apiAvailable, refreshSyncStatus]);

  // 仅在已保存状态真正变化时回填表单（避免状态推送覆盖用户正在编辑的草稿）。
  const statusKey = [
    status?.configured ? '1' : '0',
    status?.hasToken ? '1' : '0',
    status?.hasPassphrase ? '1' : '0',
    status?.gistId ?? '',
    status?.autoSync ? '1' : '0',
    JSON.stringify(status?.items ?? {}),
  ].join('|');
  useEffect(() => {
    if (!status) return;
    setItems({ ...status.items });
    setAutoSync(status.autoSync);
    setGistId(status.gistId ?? '');
  }, [statusKey]);

  if (!apiAvailable) {
    return (
      <section className="settings-section" aria-label="配置同步设置">
        <h3>配置同步</h3>
        <p className="settings-desc">
          使用私有 GitHub Gist 在多台设备间同步节点、分组、场景与界面偏好；节点秘密通过同步口令端到端加密。
        </p>
        <div className="settings-placeholder" role="status">
          当前为预览模式（无主进程），配置同步不可用；请在 Electron 桌面端使用。
        </div>
      </section>
    );
  }

  const busy = localBusy || syncBusy || Boolean(status?.syncing);
  const passphraseTyped = passphrase.trim().length > 0;
  const passphraseTooShort = passphraseTyped && passphrase.length < 8;
  const passphraseAvailable =
    Boolean(status?.hasPassphrase) || (passphraseTyped && passphrase.length >= 8);
  const tokenMissing = !status?.hasToken && token.trim() === '';
  const secretsNeedsPassphrase = items.secrets && !passphraseAvailable;
  const canSave =
    !busy && !tokenMissing && !secretsNeedsPassphrase && !passphraseTooShort;
  const configured = Boolean(status?.configured && status?.hasToken);
  const lastError = status?.lastError ?? null;

  const toggleItem = (key: keyof SyncItemFlags): void => {
    setFormError(null);
    setItems((cur) => ({ ...cur, [key]: !cur[key] }));
  };

  const handleTest = async (): Promise<void> => {
    setFormError(null);
    setTestResult(null);
    setLocalBusy(true);
    try {
      const res = await testSyncConnection({
        ...(token.trim() ? { token: token.trim() } : {}),
        gistId: gistId.trim(),
      });
      setTestResult({ ok: res.ok, message: res.message });
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : '测试连接失败' });
    } finally {
      setLocalBusy(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (tokenMissing) {
      setFormError('请输入 GitHub Token');
      return;
    }
    if (items.secrets && !passphraseAvailable) {
      setFormError('启用节点秘密同步需要设置同步口令（至少 8 位）');
      return;
    }
    if (passphraseTooShort) {
      setFormError('同步口令至少 8 位');
      return;
    }
    setLocalBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const input: SyncConfigureInput = {
        ...(token.trim() ? { token: token.trim() } : {}),
        gistId: gistId.trim(),
        autoSync,
        items,
        ...(passphraseTyped ? { passphrase } : {}),
      };
      await configureSync(input);
      setToken('');
      setPassphrase('');
      setNotice('同步配置已保存并连接');
      setToast('同步配置已保存');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存同步配置失败';
      setFormError(msg);
      setToast(msg);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleClearPassphrase = async (): Promise<void> => {
    if (!status?.hasPassphrase) return;
    if (items.secrets) {
      setFormError('请先取消勾选「节点秘密」再清除同步口令');
      return;
    }
    if (
      !window.confirm('清除已保存的同步口令？清除后需重新输入才能再次启用节点秘密同步。')
    ) {
      return;
    }
    setLocalBusy(true);
    setFormError(null);
    try {
      await configureSync({ passphrase: null });
      setPassphrase('');
      setNotice('已清除同步口令');
      setToast('已清除同步口令');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '清除同步口令失败';
      setFormError(msg);
      setToast(msg);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleRun = async (mode: 'bidirectional' | 'push' | 'pull'): Promise<void> => {
    if (mode === 'push') {
      if (
        !window.confirm(
          '上传到云端会用本机配置覆盖云端同步数据（未勾选的同步项不受影响）。确定继续？',
        )
      ) {
        return;
      }
    } else if (mode === 'pull') {
      if (
        !window.confirm(
          '从云端下载会用云端配置覆盖本机对应数据（未勾选的同步项不受影响），可能删除本地条目。确定继续？',
        )
      ) {
        return;
      }
    }
    setLocalBusy(true);
    setFormError(null);
    setNotice(null);
    setTestResult(null);
    try {
      const result = await runSync(mode);
      if (result) {
        setNotice(result.message);
      } else {
        const st = useDesktopStore.getState().syncStatus;
        setFormError(st?.lastError ?? '同步失败，请查看同步日志');
      }
    } finally {
      setLocalBusy(false);
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    if (
      !window.confirm(
        '断开连接将清除本机保存的 GitHub Token、Gist 绑定与同步口令（不删除远端 Gist，也不修改本地数据）。确定继续？',
      )
    ) {
      return;
    }
    setLocalBusy(true);
    setFormError(null);
    try {
      await disconnectSync();
      setToken('');
      setGistId('');
      setPassphrase('');
      setItems(DEFAULT_FLAGS);
      setAutoSync(true);
      setTestResult(null);
      setNotice('已断开连接并清除本地同步配置');
      setToast('已断开同步连接');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '断开连接失败';
      setFormError(msg);
      setToast(msg);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleClearLogs = async (): Promise<void> => {
    setLocalBusy(true);
    try {
      await clearSyncLogs();
    } finally {
      setLocalBusy(false);
    }
  };

  const recentLogs = logs.slice(0, 20);

  return (
    <section className="settings-section" aria-label="配置同步设置">
      <h3>配置同步</h3>
      <p className="settings-desc">
        使用私有 GitHub Gist 在多台设备间同步配置；默认在启动与本地变更后自动双向合并。
        Token 仅保存在本机加密文件中，不会回显或写入日志。
      </p>

      <div className="sync-status-card" role="status" aria-live="polite">
        <div className="sync-status-head">
          <span className="sync-status-badge">
            <Cloud size={13} aria-hidden="true" />
            {configured ? '已连接' : '未配置'}
          </span>
          {busy && (
            <span className="sync-status-syncing">
              <RefreshCw size={12} aria-hidden="true" />
              同步中…
            </span>
          )}
          {status?.login && <span className="sync-status-login">{status.login}</span>}
        </div>
        <div className="sync-status-grid">
          <div className="sync-status-item">
            <span className="sync-status-label">GitHub 账号</span>
            <span className="sync-status-value">{status?.login ?? '-'}</span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">Gist ID</span>
            <span className="sync-status-value">{status?.gistId ?? '首次同步时自动创建'}</span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">上次同步</span>
            <span className="sync-status-value">{formatAt(status?.lastSyncAt)}</span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">同步口令</span>
            <span className="sync-status-value">
              {status?.hasPassphrase ? '已设置（不回显）' : '未设置'}
            </span>
          </div>
        </div>
      </div>

      <div className="settings-field">
        <label className="settings-field-title" htmlFor="sync-token-input">
          GitHub Token（Personal Access Token）
        </label>
        <div className="sync-input-row">
          <input
            id="sync-token-input"
            className="form-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={
              status?.hasToken
                ? '已保存（••••），输入新 Token 可替换'
                : '输入 Token（需 gist 权限）'
            }
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              setFormError(null);
            }}
            disabled={busy}
          />
        </div>
        <p className="settings-desc">
          需要 classic token 的 gist scope，或 fine-grained token 的 Gists: Read and write 权限。
        </p>
      </div>

      <div className="settings-field">
        <label className="settings-field-title" htmlFor="sync-gist-input">
          Gist ID（可选）
        </label>
        <input
          id="sync-gist-input"
          className="form-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="留空 = 首次同步自动创建私有 Gist；填写 = 绑定已有 Gist"
          value={gistId}
          onChange={(e) => {
            setGistId(e.target.value);
            setFormError(null);
          }}
          disabled={busy}
        />
      </div>

      <div className="settings-field">
        <span className="settings-field-title">同步项</span>
        <div className="sync-check-list">
          {ITEM_DEFS.map((def) => {
            const secretDisabled =
              def.key === 'secrets' && !items.secrets && !passphraseAvailable;
            const disabled = busy || secretDisabled;
            return (
              <label
                key={def.key}
                className={
                  items[def.key] ? 'sync-check-row active' : 'sync-check-row'
                }
                title={secretDisabled ? '请先设置同步口令（至少 8 位）' : undefined}
              >
                <input
                  type="checkbox"
                  checked={items[def.key]}
                  disabled={disabled}
                  onChange={() => toggleItem(def.key)}
                />
                <span className="sync-check-main">
                  <span className="sync-check-label">{def.label}</span>
                  <span className="sync-check-desc">{def.desc}</span>
                </span>
              </label>
            );
          })}
        </div>
        {secretsNeedsPassphrase && (
          <span className="settings-inline-err" role="alert">
            启用节点秘密同步需要设置同步口令（至少 8 位）
          </span>
        )}
      </div>

      <div className="settings-field">
        <label className="settings-field-title" htmlFor="sync-passphrase-input">
          <ShieldCheck size={13} aria-hidden="true" />
          同步口令
        </label>
        <div className="sync-passphrase-row">
          <input
            id="sync-passphrase-input"
            className="form-input"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            placeholder={
              status?.hasPassphrase
                ? '已设置（不回显），输入新口令可替换'
                : '至少 8 位；换设备输入相同口令可恢复节点秘密'
            }
            value={passphrase}
            onChange={(e) => {
              setPassphrase(e.target.value);
              setFormError(null);
            }}
            disabled={busy}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleClearPassphrase()}
            disabled={busy || !status?.hasPassphrase}
            title="清除已保存的同步口令"
          >
            <Trash2 size={13} aria-hidden="true" />
            清除口令
          </button>
        </div>
        <p className="settings-desc">
          节点秘密使用口令派生密钥（PBKDF2-SHA256 + AES-256-GCM）端到端加密；口令不会出现在日志或明文文件中。
        </p>
        {passphraseTooShort && (
          <span className="settings-inline-err" role="alert">
            同步口令至少 8 位
          </span>
        )}
      </div>

      <div className="settings-field">
        <label className="sync-switch-row">
          <input
            type="checkbox"
            checked={autoSync}
            disabled={busy}
            onChange={(e) => {
              setAutoSync(e.target.checked);
              setFormError(null);
            }}
          />
          <span>自动同步（启动时 + 本地变更后防抖 2 秒，双向合并）</span>
        </label>
      </div>

      {status?.configured && !autoSync && (
        <p className="sync-warning">自动同步已关闭：仅在手动点击「立即同步」时合并。</p>
      )}
      <p className="sync-warning">
        首次同步会把本机配置与云端合并（时间较新的条目胜出），建议先确认云端是否有重要配置。
      </p>

      {formError && (
        <div className="form-err" role="alert">
          {formError}
        </div>
      )}
      {notice && (
        <div className="sync-note-ok" role="status">
          {notice}
        </div>
      )}
      {testResult && (
        <div
          className={testResult.ok ? 'sync-note-ok' : 'form-err'}
          role={testResult.ok ? 'status' : 'alert'}
        >
          {testResult.message}
        </div>
      )}
      {lastError && !formError && (
        <div className="form-err" role="alert">
          上次同步错误：{lastError}
        </div>
      )}

      <div className="settings-field">
        <span className="settings-field-title">连接与操作</span>
        <div className="sync-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleTest()}
            disabled={busy}
          >
            <PlugZap size={13} aria-hidden="true" />
            测试连接
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleSave()}
            disabled={!canSave}
            title={tokenMissing ? '请先输入 GitHub Token' : undefined}
          >
            <Save size={13} aria-hidden="true" />
            保存并连接
          </button>
        </div>
      </div>

      <div className="settings-field">
        <span className="settings-field-title">同步操作</span>
        <div className="sync-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleRun('bidirectional')}
            disabled={busy || !configured}
            title={!configured ? '请先保存并连接' : undefined}
          >
            <RefreshCw size={13} aria-hidden="true" />
            立即同步
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleRun('push')}
            disabled={busy || !configured}
            title={!configured ? '请先保存并连接' : undefined}
          >
            <Upload size={13} aria-hidden="true" />
            上传到云端
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleRun('pull')}
            disabled={busy || !configured}
            title={!configured ? '请先保存并连接' : undefined}
          >
            <Download size={13} aria-hidden="true" />
            从云端下载
          </button>
          <button
            type="button"
            className="btn btn-sm sync-danger-btn"
            onClick={() => void handleDisconnect()}
            disabled={busy || !status?.configured}
            title="清除本地同步配置（不删除远端 Gist）"
          >
            <Trash2 size={13} aria-hidden="true" />
            断开连接
          </button>
        </div>
      </div>

      <div className="settings-field">
        <div className="sync-logs-head">
          <span className="settings-field-title">同步日志（最近 20 条）</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleClearLogs()}
            disabled={busy || logs.length === 0}
          >
            <Trash2 size={13} aria-hidden="true" />
            清空日志
          </button>
        </div>
        {recentLogs.length === 0 ? (
          <div className="settings-placeholder">暂无同步日志</div>
        ) : (
          <div className="sync-logs" aria-label="同步日志列表">
            {recentLogs.map((entry, idx) => (
              <div
                key={`${entry.at}-${entry.action}-${idx}`}
                className={`sync-log-row${entry.action === 'error' ? ' error' : ''}`}
              >
                <div className="sync-log-head">
                  <span className={`sync-log-action${entry.action === 'error' ? ' error' : ''}`}>
                    {ACTION_LABELS[entry.action]}
                  </span>
                  <span className="sync-log-time">{logTime(entry)}</span>
                </div>
                <div className="sync-log-summary">{entry.summary}</div>
                {entry.error && entry.error !== entry.summary && (
                  <div className="sync-log-error">{entry.error}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
