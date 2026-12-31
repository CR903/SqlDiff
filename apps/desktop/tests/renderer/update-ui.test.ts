// 更新管理/更新提示的纯展示助手单测（无 DOM）。

import { describe, expect, it } from 'vitest';
import type { UpdateState } from '../../src-main/preload';
import {
  describeDownloadMirror,
  formatBytes,
  formatCheckedAt,
  formatPublishedAt,
  formatUpdateProgress,
  isUpdateBusy,
  resolveUpdateAction,
  updateActionLabel,
  updateButtonLabel,
  updateButtonTitle,
  updateModeDescription,
  updateModeLabel,
  updateStatusText,
} from '../../src-renderer/update-text';

function state(over: Partial<UpdateState> = {}): UpdateState {
  return {
    phase: 'idle',
    mode: 'download',
    currentVersion: '0.1.1',
    ...over,
  };
}

describe('update mode labels/descriptions', () => {
  it('labels and describes updater / download / dev modes', () => {
    expect(updateModeLabel('updater')).toBe('应用内自动更新');
    expect(updateModeLabel('download')).toBe('下载安装包安装');
    expect(updateModeLabel('dev')).toBe('开发模式（仅检查）');
    expect(updateModeDescription('updater')).toContain('自动更新');
    expect(updateModeDescription('download')).toContain('dmg');
    expect(updateModeDescription('dev')).toContain('开发模式');
  });
});

describe('format helpers', () => {
  it('formats bytes across units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12 MB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });

  it('formats progress with/without total', () => {
    expect(formatUpdateProgress(undefined)).toBe('0%');
    expect(formatUpdateProgress({ percent: 42.4, transferred: 0, total: 0 })).toBe('42%');
    expect(formatUpdateProgress({ percent: 150, transferred: 5, total: 0 })).toBe('100% · 5 B');
    expect(
      formatUpdateProgress({ percent: 50, transferred: 1024, total: 2048 }),
    ).toBe('50% · 1 KB / 2 KB');
  });

  it('formats timestamps and tolerates empty/invalid values', () => {
    expect(formatCheckedAt(undefined)).toBe('尚未检查');
    expect(formatCheckedAt('not-a-date')).toBe('not-a-date');
    expect(formatCheckedAt('2026-12-31T08:00:00.000Z')).not.toBe('尚未检查');
    expect(formatPublishedAt(undefined)).toBe('');
    expect(formatPublishedAt('bad')).toBe('bad');
    expect(formatPublishedAt('2026-12-30T10:00:00Z')).not.toBe('');
  });
});

describe('updateStatusText', () => {
  it('covers every phase', () => {
    expect(updateStatusText(undefined)).toBe('尚未读取更新状态');
    expect(updateStatusText(state({ phase: 'idle' }))).toBe('空闲');
    expect(updateStatusText(state({ phase: 'checking' }))).toBe('正在检查更新…');
    expect(
      updateStatusText(state({ phase: 'available', info: { version: '0.2.0', tagName: 'v0.2.0', notes: '', htmlUrl: 'https://github.com/x', assets: [] } })),
    ).toBe('发现新版本 v0.2.0');
    expect(updateStatusText(state({ phase: 'available' }))).toBe('发现新版本');
    expect(updateStatusText(state({ phase: 'not-available' }))).toBe('已是最新版本');
    expect(
      updateStatusText(
        state({
          phase: 'not-available',
          info: { version: '0.2.0', tagName: 'v0.2.0', notes: '', htmlUrl: 'https://github.com/x', assets: [] },
        }),
        { autoCheck: true, ignoredVersion: '0.2.0', downloadMirror: 'auto' },
      ),
    ).toBe('已忽略版本 v0.2.0');
    expect(
      updateStatusText(
        state({ phase: 'downloading', progress: { percent: 30, transferred: 3, total: 10 } }),
      ),
    ).toContain('正在下载 30%');
    expect(
      updateStatusText(state({ phase: 'downloaded' })).startsWith('更新已下载'),
    ).toBe(true);
    expect(
      updateStatusText(state({ phase: 'downloaded', downloadedPath: '/tmp/a.dmg' })),
    ).toBe('安装包已下载：/tmp/a.dmg');
    expect(updateStatusText(state({ phase: 'error', error: '网络错误' }))).toBe(
      '更新失败：网络错误',
    );
    expect(updateStatusText(state({ phase: 'error' }))).toBe('更新失败：未知错误');
  });

  it('isUpdateBusy is true only for checking/downloading', () => {
    expect(isUpdateBusy(undefined)).toBe(false);
    expect(isUpdateBusy(state({ phase: 'checking' }))).toBe(true);
    expect(isUpdateBusy(state({ phase: 'downloading' }))).toBe(true);
    expect(isUpdateBusy(state({ phase: 'available' }))).toBe(false);
    expect(isUpdateBusy(state({ phase: 'downloaded' }))).toBe(false);
    expect(isUpdateBusy(state({ phase: 'error' }))).toBe(false);
  });
});

describe('resolveUpdateAction / updateActionLabel', () => {
  const info = {
    version: '0.2.0',
    tagName: 'v0.2.0',
    notes: '',
    htmlUrl: 'https://github.com/x',
    assets: [],
  };

  it('maps phases and modes to the primary action', () => {
    expect(resolveUpdateAction(undefined)).toBe('none');
    expect(resolveUpdateAction(state({ phase: 'checking' }))).toBe('none');
    expect(resolveUpdateAction(state({ phase: 'idle' }))).toBe('none');
    expect(
      resolveUpdateAction(state({ phase: 'available', mode: 'updater', info })),
    ).toBe('download');
    expect(
      resolveUpdateAction(state({ phase: 'available', mode: 'download', info })),
    ).toBe('download');
    expect(
      resolveUpdateAction(state({ phase: 'available', mode: 'dev', info })),
    ).toBe('open-release');
    expect(
      resolveUpdateAction(state({ phase: 'downloaded', mode: 'updater', info })),
    ).toBe('install');
    expect(
      resolveUpdateAction(state({ phase: 'downloaded', mode: 'download', info })),
    ).toBe('install');
    expect(
      resolveUpdateAction(state({ phase: 'downloaded', mode: 'dev', info })),
    ).toBe('none');
    expect(
      resolveUpdateAction(state({ phase: 'error', mode: 'download', info })),
    ).toBe('download');
    expect(resolveUpdateAction(state({ phase: 'error', mode: 'download' }))).toBe(
      'open-release',
    );
    expect(resolveUpdateAction(state({ phase: 'error', mode: 'dev', info }))).toBe(
      'open-release',
    );
  });

  it('returns labels per action and phase/mode', () => {
    expect(updateActionLabel('download', state({ phase: 'available' }))).toBe('下载并安装');
    expect(updateActionLabel('download', state({ phase: 'error' }))).toBe('重试下载');
    expect(
      updateActionLabel('install', state({ phase: 'downloaded', mode: 'updater' })),
    ).toBe('重启并安装');
    expect(
      updateActionLabel('install', state({ phase: 'downloaded', mode: 'download' })),
    ).toBe('打开安装包');
    expect(updateActionLabel('open-release', state())).toBe('打开发布页');
    expect(updateActionLabel('none', state())).toBe('');
  });
});


describe('topbar update button highlight helpers', () => {
  it('labels busy / has-update / default states', () => {
    expect(updateButtonLabel(false, false)).toBe('检查更新');
    expect(updateButtonLabel(true, false)).toBe('检查中');
    expect(updateButtonLabel(false, true)).toBe('有更新');
    expect(updateButtonLabel(true, true)).toBe('检查中');
  });

  it('titles include the detected version when highlighted', () => {
    expect(updateButtonTitle({ busy: true, hasUpdate: false })).toBe('正在检查更新…');
    expect(updateButtonTitle({ busy: false, hasUpdate: false })).toBe('检查更新');
    expect(updateButtonTitle({ busy: false, hasUpdate: true, version: '0.2.0' })).toBe(
      '发现新版本 v0.2.0，点击查看',
    );
    expect(updateButtonTitle({ busy: false, hasUpdate: true })).toBe('发现新版本，点击查看');
  });
});


describe('describeDownloadMirror', () => {
  it('describes auto / direct / preset / custom mirror settings', () => {
    expect(describeDownloadMirror('auto')).toContain('自动');
    expect(describeDownloadMirror('direct')).toContain('官方直连');
    expect(describeDownloadMirror('https://gh-proxy.org/')).toContain('gh-proxy.org');
    expect(describeDownloadMirror('https://my-mirror.example/gh/')).toContain(
      '自定义（https://my-mirror.example/gh/）',
    );
    expect(describeDownloadMirror('bad')).toContain('自动');
    expect(describeDownloadMirror(undefined)).toContain('自动');
  });
});
