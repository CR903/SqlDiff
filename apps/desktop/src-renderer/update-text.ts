// 更新管理/更新提示的纯展示助手（无 DOM / IPC 依赖，便于单测）。
// 所有面向用户的文案集中在此，组件只负责结构、样式与调用 store 动作。

import type {
  UpdateMode,
  UpdatePrefs,
  UpdateProgress,
  UpdateState,
} from '../src-main/preload';
import {
  DOWNLOAD_MIRROR_AUTO,
  DOWNLOAD_MIRROR_DIRECT,
  UPDATE_MIRROR_PRESETS,
  normalizeDownloadMirror,
} from '../src-core/release';

/** 下载镜像配置的展示文案（auto / direct / 预设 / 自定义前缀）。 */
export function describeDownloadMirror(raw: unknown): string {
  const config = normalizeDownloadMirror(raw);
  if (config === DOWNLOAD_MIRROR_AUTO) return '自动（镜像优先 + 官方直连回退）';
  if (config === DOWNLOAD_MIRROR_DIRECT) return '官方直连（GitHub）';
  const preset = UPDATE_MIRROR_PRESETS.find((p) => p.prefix === config);
  return preset ? preset.label : `自定义（${config}）`;
}

export type UpdateActionKind = 'download' | 'install' | 'open-release' | 'none';

export function updateModeLabel(mode: UpdateMode): string {
  if (mode === 'updater') return '应用内自动更新';
  if (mode === 'download') return '下载安装包安装';
  return '开发模式（仅检查）';
}

export function updateModeDescription(mode: UpdateMode): string {
  if (mode === 'updater') {
    return '通过 GitHub Releases 自动更新：发现新版本后在应用内下载并安装，完成后重启生效。';
  }
  if (mode === 'download') {
    return '未签名 macOS（或当前平台降级路径）：发现新版本后下载对应架构的 dmg 安装包到下载目录，打开后请拖入 Applications 覆盖。';
  }
  return '开发模式（未打包）：仅检查更新并打开发布页，禁用应用内下载与安装。';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

export function formatUpdateProgress(progress: UpdateProgress | undefined): string {
  const percent = Math.max(0, Math.min(100, Math.round(progress?.percent ?? 0)));
  const transferred = progress?.transferred ?? 0;
  const total = progress?.total ?? 0;
  if (total > 0) {
    return `${percent}% · ${formatBytes(transferred)} / ${formatBytes(total)}`;
  }
  if (transferred > 0) return `${percent}% · ${formatBytes(transferred)}`;
  return `${percent}%`;
}

export function formatCheckedAt(at: string | undefined): string {
  if (!at) return '尚未检查';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleString();
}

export function formatPublishedAt(at: string | undefined): string {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleDateString();
}

export function updateStatusText(
  state: UpdateState | undefined,
  prefs?: UpdatePrefs,
): string {
  if (!state) return '尚未读取更新状态';
  switch (state.phase) {
    case 'idle':
      return '空闲';
    case 'checking':
      return '正在检查更新…';
    case 'available':
      return state.info?.version ? `发现新版本 v${state.info.version}` : '发现新版本';
    case 'not-available': {
      if (state.info && prefs?.ignoredVersion === state.info.version) {
        return `已忽略版本 v${state.info.version}`;
      }
      return '已是最新版本';
    }
    case 'downloading':
      return `正在下载 ${formatUpdateProgress(state.progress)}`;
    case 'downloaded':
      return state.downloadedPath
        ? `安装包已下载：${state.downloadedPath}`
        : '更新已下载，等待安装';
    case 'error':
      return `更新失败：${state.error ?? '未知错误'}`;
    default:
      return '空闲';
  }
}

export function isUpdateBusy(state: UpdateState | undefined): boolean {
  return state?.phase === 'checking' || state?.phase === 'downloading';
}

export function resolveUpdateAction(state: UpdateState | undefined): UpdateActionKind {
  if (!state) return 'none';
  if (state.phase === 'available') {
    if (state.mode === 'dev') return 'open-release';
    // 忽略的版本仍允许手动下载（仅在自动检查时静默）。
    return 'download';
  }
  if (state.phase === 'downloaded') {
    if (state.mode === 'updater') return 'install';
    if (state.mode === 'download') return 'install';
    return 'none';
  }
  if (state.phase === 'error') {
    if (state.mode === 'dev') return 'open-release';
    if (state.info) return 'download';
    return 'open-release';
  }
  return 'none';
}

export function updateActionLabel(
  kind: UpdateActionKind,
  state: UpdateState | undefined,
): string {
  if (kind === 'download') return state?.phase === 'error' ? '重试下载' : '下载并安装';
  if (kind === 'install') {
    return state?.mode === 'updater' ? '重启并安装' : '打开安装包';
  }
  if (kind === 'open-release') return '打开发布页';
  return '';
}

/** 顶部栏「检查更新」按钮文案：检查中/发现新版本高亮/默认。 */
export function updateButtonLabel(busy: boolean, hasUpdate: boolean): string {
  if (busy) return '检查中';
  if (hasUpdate) return '有更新';
  return '检查更新';
}

/** 顶部栏「检查更新」按钮 title 提示（含新版本号）。 */
export function updateButtonTitle(input: {
  busy: boolean;
  hasUpdate: boolean;
  version?: string | null;
}): string {
  if (input.busy) return '正在检查更新…';
  if (input.hasUpdate) {
    return input.version ? `发现新版本 v${input.version}，点击查看` : '发现新版本，点击查看';
  }
  return '检查更新';
}
