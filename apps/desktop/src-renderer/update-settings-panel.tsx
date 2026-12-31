// 设置 · 更新管理面板 + 更新提示弹窗。
//
// - 只做展示与调用 store 动作（实际网络/下载/安装/偏好均在主进程）；
// - 预览模式（无 window.sqldiff.update）显示明确不可用说明，不崩溃；
// - 更新日志始终作为纯文本渲染（<pre>），不渲染 HTML；
// - 偏好仅展示/修改，不读写 localStorage（主进程 update-settings.json）。

import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type { SqlDiffApi } from '../src-main/preload';
import {
  DOWNLOAD_MIRROR_AUTO,
  DOWNLOAD_MIRROR_DIRECT,
  UPDATE_MIRROR_PRESETS,
  normalizeDownloadMirror,
  normalizeMirrorPrefix,
} from '../src-core/release';
import { useDesktopStore } from './store';
import {
  describeDownloadMirror,
  formatCheckedAt,
  formatPublishedAt,
  formatUpdateProgress,
  isUpdateBusy,
  resolveUpdateAction,
  updateActionLabel,
  updateModeDescription,
  updateModeLabel,
  updateStatusText,
  type UpdateActionKind,
} from './update-text';

function updateApiAvailable(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
    return Boolean(api?.update?.getState);
  } catch {
    return false;
  }
}

function DownloadMirrorPicker({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void | Promise<void>;
}): JSX.Element {
  const normalized = normalizeDownloadMirror(value);
  const presetMatch = UPDATE_MIRROR_PRESETS.some((p) => p.prefix === normalized);
  const isCustom =
    normalized !== DOWNLOAD_MIRROR_AUTO && normalized !== DOWNLOAD_MIRROR_DIRECT && !presetMatch;
  const [customOpen, setCustomOpen] = useState(false);
  const [draft, setDraft] = useState(isCustom ? normalized : '');
  const [error, setError] = useState('');

  useEffect(() => {
    const next = normalizeDownloadMirror(value);
    const nextPreset = UPDATE_MIRROR_PRESETS.some((p) => p.prefix === next);
    const nextCustom =
      next !== DOWNLOAD_MIRROR_AUTO && next !== DOWNLOAD_MIRROR_DIRECT && !nextPreset;
    if (nextCustom) setDraft(next);
    // 已保存的值变化后收起自定义编辑行；下拉框直接显示「自定义：<prefix>」选中项。
    setCustomOpen(false);
  }, [value]);

  const handleSelect = (raw: string): void => {
    if (raw === '__custom__') {
      setCustomOpen(true);
      setDraft(isCustom ? normalized : '');
      setError('');
      return;
    }
    setCustomOpen(false);
    setError('');
    void onChange(raw);
  };

  const saveCustom = (): void => {
    const prefix = normalizeMirrorPrefix(draft);
    if (!prefix) {
      setError('请输入合法的镜像前缀：以 https:// 开头、不含空白/查询串，例如 https://your-mirror.example/');
      return;
    }
    setError('');
    setDraft(prefix);
    void onChange(prefix);
  };

  const cancelCustom = (): void => {
    setCustomOpen(false);
    setError('');
    setDraft(isCustom ? normalized : '');
  };

  return (
    <div className="download-mirror-picker">
      <select
        className="slot-select download-mirror-select"
        aria-label="下载镜像"
        value={customOpen ? '__custom__' : normalized}
        disabled={disabled}
        onChange={(e) => handleSelect(e.target.value)}
      >
        <option value={DOWNLOAD_MIRROR_AUTO}>自动（镜像优先 + 官方直连回退）</option>
        <option value={DOWNLOAD_MIRROR_DIRECT}>官方直连（GitHub）</option>
        {UPDATE_MIRROR_PRESETS.map((p) => (
          <option key={p.id} value={p.prefix}>
            {p.label}
          </option>
        ))}
        {isCustom && !customOpen && <option value={normalized}>自定义：{normalized}</option>}
        <option value="__custom__">自定义镜像地址…</option>
      </select>
      {customOpen && (
        <div className="download-mirror-custom">
          <input
            className="form-input"
            aria-label="自定义镜像前缀"
            placeholder="https://your-mirror.example/"
            value={draft}
            disabled={disabled}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveCustom();
            }}
          />
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={saveCustom}>
            使用该镜像
          </button>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={cancelCustom}>
            取消
          </button>
        </div>
      )}
      {error && (
        <span className="settings-inline-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function UpdateProgressBar({
  percent,
  text,
}: {
  percent: number;
  text: string;
}): JSX.Element {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      className="progress update-progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-label={`下载进度 ${clamped}%`}
    >
      <div className="progress-fill" style={{ width: `${clamped}%` }} />
      <div className="progress-text">{text}</div>
    </div>
  );
}

function UpdateActionIcon({ kind }: { kind: UpdateActionKind }): JSX.Element | null {
  if (kind === 'download') return <Download size={13} aria-hidden="true" />;
  if (kind === 'install') return <RotateCcw size={13} aria-hidden="true" />;
  if (kind === 'open-release') return <ExternalLink size={13} aria-hidden="true" />;
  return null;
}

export function UpdateSettingsPanel(): JSX.Element {
  const snapshot = useDesktopStore((s) => s.updateSnapshot);
  const refreshUpdateState = useDesktopStore((s) => s.refreshUpdateState);
  const checkUpdate = useDesktopStore((s) => s.checkUpdate);
  const downloadUpdate = useDesktopStore((s) => s.downloadUpdate);
  const installUpdate = useDesktopStore((s) => s.installUpdate);
  const setUpdatePrefs = useDesktopStore((s) => s.setUpdatePrefs);
  const openReleasePage = useDesktopStore((s) => s.openReleasePage);

  const apiAvailable = useMemo(() => updateApiAvailable(), []);

  useEffect(() => {
    if (!apiAvailable) return;
    void refreshUpdateState();
  }, [apiAvailable, refreshUpdateState]);

  if (!apiAvailable) {
    return (
      <section className="settings-section" aria-label="更新管理">
        <h3>更新管理</h3>
        <p className="settings-desc">
          检查 GitHub Releases 上的新版本，按平台选择应用内更新或下载安装包。
        </p>
        <div className="settings-placeholder" role="status">
          当前为预览模式（无主进程），更新管理不可用；请在 Electron 桌面端使用。
        </div>
      </section>
    );
  }

  const state = snapshot?.state;
  const prefs = snapshot?.prefs;
  const mode = snapshot?.mode ?? state?.mode ?? 'dev';
  const busy = isUpdateBusy(state);
  const action = resolveUpdateAction(state);
  const ignoredVersion = prefs?.ignoredVersion ?? null;
  const info = state?.info;
  const canIgnoreInfo =
    Boolean(info?.version) &&
    info?.version !== ignoredVersion &&
    (state?.phase === 'available' || state?.phase === 'not-available');

  const runAction = (kind: UpdateActionKind): void => {
    if (kind === 'download') void downloadUpdate();
    else if (kind === 'install') void installUpdate();
    else if (kind === 'open-release') void openReleasePage();
  };

  return (
    <section className="settings-section" aria-label="更新管理">
      <h3>更新管理</h3>
      <p className="settings-desc">{updateModeDescription(mode)}</p>

      <div className="sync-status-card update-status-card" role="status" aria-live="polite">
        <div className="sync-status-grid">
          <div className="sync-status-item">
            <span className="sync-status-label">当前版本</span>
            <span className="sync-status-value mono">
              v{state?.currentVersion ?? '-'}
            </span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">更新方式</span>
            <span className="sync-status-value">{updateModeLabel(mode)}</span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">上次检查</span>
            <span className="sync-status-value">{formatCheckedAt(state?.checkedAt)}</span>
          </div>
          <div className="sync-status-item">
            <span className="sync-status-label">当前状态</span>
            <span className="sync-status-value update-status-value">
              {updateStatusText(state, prefs)}
            </span>
          </div>
        </div>
        {state?.phase === 'downloading' && (
          <UpdateProgressBar
            percent={state.progress?.percent ?? 0}
            text={formatUpdateProgress(state.progress)}
          />
        )}
        {state?.error && (
          <div className="form-err" role="alert">
            {state.error}
          </div>
        )}
        {state?.fallbackReason && <div className="sync-warning">{state.fallbackReason}</div>}
      </div>

      <div className="settings-field">
        <span className="settings-field-title">自动检查</span>
        <label className="sync-check-row">
          <input
            type="checkbox"
            checked={prefs?.autoCheck ?? true}
            disabled={!snapshot}
            onChange={(e) => void setUpdatePrefs({ autoCheck: e.target.checked })}
          />
          <span className="sync-check-main">
            <span className="sync-check-label">自动检查更新</span>
            <span className="sync-check-desc">
              启动后约 3 秒检查一次，之后每小时检查一次；发现新版本会高亮顶部「检查更新」并显示「有更新」。遇到已忽略版本时静默跳过，失败不弹窗；关闭后不再自动发起检查请求。
            </span>
          </span>
        </label>
      </div>

      <div className="settings-field">
        <span className="settings-field-title">下载镜像</span>
        <DownloadMirrorPicker
          value={prefs?.downloadMirror ?? DOWNLOAD_MIRROR_AUTO}
          disabled={!snapshot}
          onChange={(v) => void setUpdatePrefs({ downloadMirror: v })}
        />
        <p className="settings-desc">
          当前：{describeDownloadMirror(prefs?.downloadMirror)}。仅对带 SHA-256 摘要的安装包启用镜像校验；镜像失败或校验不匹配自动回退官方直连，无摘要时强制直连。自定义镜像按「前缀 + 原始 GitHub 下载地址」拼接。
        </p>
      </div>

      <div className="settings-field">
        <span className="settings-field-title">操作</span>
        <div className="sync-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || !snapshot}
            onClick={() => void checkUpdate({ manual: true })}
          >
            <RefreshCw
              size={13}
              className={state?.phase === 'checking' ? 'update-spin' : undefined}
              aria-hidden="true"
            />
            {state?.phase === 'checking' ? '检查中…' : '立即检查'}
          </button>
          {action !== 'none' && action !== 'open-release' && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => runAction(action)}
            >
              <UpdateActionIcon kind={action} />
              {updateActionLabel(action, state)}
            </button>
          )}
          <button
            type="button"
            className={action === 'open-release' ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
            onClick={() => void openReleasePage()}
          >
            <ExternalLink size={13} aria-hidden="true" />
            打开发布页
          </button>
        </div>
      </div>

      <div className="settings-field">
        <span className="settings-field-title">忽略的版本</span>
        <div className="settings-actions-row">
          {ignoredVersion ? (
            <>
              <span className="sync-status-badge">已忽略 v{ignoredVersion}</span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void setUpdatePrefs({ ignoredVersion: null })}
              >
                取消忽略
              </button>
            </>
          ) : (
            <span className="settings-desc">
              未忽略任何版本。忽略后自动检查遇到该版本时静默跳过，手动检查仍会提示。
            </span>
          )}
          {canIgnoreInfo && info && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void setUpdatePrefs({ ignoredVersion: info.version })}
            >
              忽略 v{info.version}
            </button>
          )}
        </div>
      </div>

      <div className="settings-field">
        <span className="settings-field-title">更新日志</span>
        {info ? (
          <details className="update-logs-details">
            <summary>
              版本 v{info.version}
              {info.publishedAt ? ` · ${formatPublishedAt(info.publishedAt)}` : ''}
            </summary>
            <pre className="update-notes">{info.notes.trim() ? info.notes : '（无更新日志）'}</pre>
            <div className="hint update-release-link">{info.htmlUrl}</div>
          </details>
        ) : (
          <div className="settings-placeholder">检查到新版本后，这里会显示更新日志与发布日期。</div>
        )}
      </div>
    </section>
  );
}

export function UpdateDialog({ onClose }: { onClose: () => void }): JSX.Element | null {
  const snapshot = useDesktopStore((s) => s.updateSnapshot);
  const checkUpdate = useDesktopStore((s) => s.checkUpdate);
  const downloadUpdate = useDesktopStore((s) => s.downloadUpdate);
  const installUpdate = useDesktopStore((s) => s.installUpdate);
  const setUpdatePrefs = useDesktopStore((s) => s.setUpdatePrefs);
  const openReleasePage = useDesktopStore((s) => s.openReleasePage);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // 捕获阶段拦截 Esc：弹窗（z-index 50）叠在设置抽屉之上时只关闭最上层弹窗。
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const state = snapshot?.state;
  const prefs = snapshot?.prefs;
  const info = state?.info;
  const mode = snapshot?.mode ?? state?.mode ?? 'dev';
  const phase = state?.phase ?? 'checking';
  const busy = isUpdateBusy(state);
  const action = resolveUpdateAction(state);
  const ignored = info !== undefined && prefs?.ignoredVersion === info.version;
  const percent = state?.progress?.percent ?? 0;
  const checking = !state || phase === 'checking';
  const latest = phase === 'not-available';
  const checkFailed = phase === 'error' && !info;
  const showReleaseInfo =
    Boolean(info) &&
    (phase === 'available' ||
      phase === 'downloading' ||
      phase === 'downloaded' ||
      phase === 'error');
  const title =
    showReleaseInfo && info
      ? `发现新版本 v${info.version}`
      : checkFailed
        ? '检查更新失败'
        : latest
          ? '已是最新版本'
          : '检查更新';

  const runAction = (kind: UpdateActionKind): void => {
    if (kind === 'download') void downloadUpdate();
    else if (kind === 'install') void installUpdate();
    else if (kind === 'open-release') void openReleasePage();
  };

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal update-dialog" role="dialog" aria-modal="true" aria-label="更新提示">
        <div className="modal-head">
          <div className="modal-title">
            <RefreshCw
              size={15}
              className={checking ? 'update-spin' : undefined}
              aria-hidden="true"
            />
            {title}
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="关闭更新提示"
            title="关闭"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="update-dialog-meta">
          <span>当前版本 v{state?.currentVersion ?? '-'}</span>
          {showReleaseInfo && info?.publishedAt && (
            <span>发布日期 {formatPublishedAt(info.publishedAt)}</span>
          )}
          <span className="sync-status-badge">{updateModeLabel(mode)}</span>
        </div>

        {checking && (
          <div className="update-check-state" role="status" aria-live="polite">
            <RefreshCw size={15} className="update-spin" aria-hidden="true" />
            <span>正在检查 GitHub Releases 上的最新版本…</span>
          </div>
        )}
        {latest && (
          <div className="sync-note-ok" role="status">
            已是最新版本（当前 v{state?.currentVersion ?? '-'}）。
          </div>
        )}
        {checkFailed && (
          <div className="form-err" role="alert">
            {state?.error ?? '检查更新失败，请稍后重试'}
          </div>
        )}

        {showReleaseInfo && info && (
          <>
            <div className="settings-field update-mirror-field">
              <span className="settings-field-title">下载源</span>
              <DownloadMirrorPicker
                value={prefs?.downloadMirror ?? DOWNLOAD_MIRROR_AUTO}
                disabled={busy}
                onChange={(v) => void setUpdatePrefs({ downloadMirror: v })}
              />
              <span className="settings-desc">
                当前：{describeDownloadMirror(prefs?.downloadMirror)}（下载前可自由切换镜像/自定义地址）
              </span>
            </div>
            <div className="update-notes-block">
              <div className="settings-field-title">更新日志</div>
              {info.notes.trim() ? (
                <pre className="update-notes">{info.notes}</pre>
              ) : (
                <pre className="update-notes update-notes-empty">（无更新日志）</pre>
              )}
            </div>

            {phase === 'downloading' && (
              <UpdateProgressBar percent={percent} text={formatUpdateProgress(state?.progress)} />
            )}
            {state?.error && (
              <div className="form-err" role="alert">
                {state.error}
              </div>
            )}
            {phase === 'downloaded' && (
              <div className="sync-note-ok">
                {mode === 'updater'
                  ? '更新已下载完成，点击「重启并安装」即可完成更新。'
                  : '安装包已下载完成，点击「打开安装包」后请将 SqlDiff 拖入 Applications 覆盖。'}
              </div>
            )}
            {state?.fallbackReason && <div className="sync-warning">{state.fallbackReason}</div>}
          </>
        )}

        <div className="modal-actions">
          {!checking && (action !== 'open-release' || checkFailed) && (
            <button
              type="button"
              className="link-btn"
              onClick={() => void openReleasePage()}
            >
              <ExternalLink size={13} aria-hidden="true" />
              打开发布页
            </button>
          )}
          <span className="modal-actions-right">
            {checkFailed ? (
              <>
                <button type="button" className="btn btn-sm" onClick={onClose}>
                  关闭
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void checkUpdate({ manual: true })}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  重新检查
                </button>
              </>
            ) : showReleaseInfo && info ? (
              <>
                {phase === 'available' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void setUpdatePrefs({ ignoredVersion: ignored ? null : info.version })
                    }
                  >
                    {ignored ? '取消忽略' : '忽略此版本'}
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={onClose}>
                  关闭
                </button>
                {action !== 'none' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy}
                    onClick={() => runAction(action)}
                  >
                    <UpdateActionIcon kind={action} />
                    {action === 'download' && phase === 'downloading'
                      ? `下载中 ${Math.round(percent)}%`
                      : updateActionLabel(action, state)}
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="btn btn-sm" onClick={onClose}>
                关闭
              </button>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
