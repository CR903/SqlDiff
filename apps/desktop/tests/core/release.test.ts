// 检查更新纯逻辑单测：版本解析/比较、GitHub Release 解析、资产选择、下载 URL 白名单。

import { describe, expect, it } from 'vitest';
import {
  RELEASE_API_URL,
  RELEASE_PAGE_URL,
  ReleaseParseError,
  DOWNLOAD_MIRROR_AUTO,
  DOWNLOAD_MIRROR_DIRECT,
  UPDATE_MIRROR_PRESETS,
  UPDATE_MIRROR_PREFIXES,
  buildDownloadCandidates,
  normalizeDownloadMirror,
  normalizeMirrorPrefix,
  isAllowedDownloadUrl,
  isNewerVersion,
  normalizeVersion,
  parseAssetSha256,
  parseGithubRelease,
  parseVersion,
  pickReleaseAsset,
  type ReleaseInfo,
} from '../../src-core/release';

const GOLDEN_RELEASE = {
  tag_name: 'v0.2.0',
  name: 'SqlDiff v0.2.0',
  body: '## 更新\n\n- 支持检查更新\n- 修复若干问题',
  html_url: 'https://github.com/CR903/SqlDiff/releases/tag/v0.2.0',
  published_at: '2026-12-30T10:00:00Z',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: 'SqlDiff-0.2.0-arm64.dmg',
      browser_download_url: 'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg',
      size: 123456,
    },
    {
      name: 'SqlDiff-0.2.0-x64.dmg',
      browser_download_url: 'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-x64.dmg',
      size: 123457,
    },
    {
      name: 'SqlDiff-Setup-0.2.0.exe',
      browser_download_url: 'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-Setup-0.2.0.exe',
      size: 234567,
    },
    // 非法资产：非 https / 缺 name / 非对象
    { name: 'evil.exe', browser_download_url: 'http://evil.example/evil.exe' },
    { name: '', browser_download_url: 'https://github.com/x' },
    null,
  ],
};

describe('release constants', () => {
  it('points at the CR903/SqlDiff GitHub source', () => {
    expect(RELEASE_API_URL).toBe('https://api.github.com/repos/CR903/SqlDiff/releases/latest');
    expect(RELEASE_PAGE_URL).toBe('https://github.com/CR903/SqlDiff/releases/latest');
  });
});

describe('parseVersion / normalizeVersion', () => {
  it('parses plain and v-prefixed versions', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('v0.1.1')).toEqual([0, 1, 1]);
    expect(parseVersion(' v10.200.3000 ')).toEqual([10, 200, 3000]);
  });

  it('ignores prerelease and build metadata when comparing', () => {
    expect(parseVersion('v1.2.3-beta.1')).toEqual([1, 2, 3]);
    expect(parseVersion('1.2.3+build.9')).toEqual([1, 2, 3]);
    expect(normalizeVersion('v1.2.3-rc.1')).toBe('1.2.3');
  });

  it('rejects missing segments, non-numeric and empty input', () => {
    for (const bad of ['', '1', '1.2', '1.2.x', 'v1.2.3.4', 'abc', '1..3', null, undefined, 123]) {
      expect(() => parseVersion(bad as unknown)).toThrow(ReleaseParseError);
    }
  });
});

describe('isNewerVersion', () => {
  it('compares numerically segment by segment', () => {
    expect(isNewerVersion('0.2.0', '0.1.1')).toBe(true);
    expect(isNewerVersion('v0.2.0', '0.1.1')).toBe(true);
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.10', '0.1.9')).toBe(true);
    expect(isNewerVersion('0.1.1', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.1', '0.1.1')).toBe(false);
    expect(isNewerVersion('v0.1.1', '0.1.1')).toBe(false);
  });

  it('returns false for invalid versions instead of throwing', () => {
    expect(isNewerVersion('bad', '0.1.1')).toBe(false);
    expect(isNewerVersion('0.2.0', 'bad')).toBe(false);
    expect(isNewerVersion(null, undefined)).toBe(false);
  });
});

describe('parseGithubRelease', () => {
  it('parses a golden Release JSON and filters invalid assets', () => {
    const info = parseGithubRelease(GOLDEN_RELEASE);
    expect(info.version).toBe('0.2.0');
    expect(info.tagName).toBe('v0.2.0');
    expect(info.name).toBe('SqlDiff v0.2.0');
    expect(info.notes).toContain('支持检查更新');
    expect(info.htmlUrl).toBe('https://github.com/CR903/SqlDiff/releases/tag/v0.2.0');
    expect(info.publishedAt).toBe('2026-12-30T10:00:00Z');
    expect(info.assets).toHaveLength(3);
    expect(info.assets[0]).toEqual({
      name: 'SqlDiff-0.2.0-arm64.dmg',
      browser_download_url:
        'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg',
      size: 123456,
    });
  });

  it('defaults notes to empty string and assets to empty array', () => {
    const info = parseGithubRelease({
      tag_name: 'v1.0.0',
      html_url: 'https://github.com/CR903/SqlDiff/releases/tag/v1.0.0',
    });
    expect(info.notes).toBe('');
    expect(info.assets).toEqual([]);
    expect(info.name).toBeUndefined();
  });

  it('rejects missing/invalid tag_name, html_url and non-object input', () => {
    expect(() => parseGithubRelease(null)).toThrow(ReleaseParseError);
    expect(() => parseGithubRelease([])).toThrow(ReleaseParseError);
    expect(() => parseGithubRelease({ html_url: 'https://github.com/x' })).toThrow(ReleaseParseError);
    expect(() =>
      parseGithubRelease({ tag_name: 'not-a-version', html_url: 'https://github.com/x' }),
    ).toThrow(ReleaseParseError);
    expect(() => parseGithubRelease({ tag_name: 'v1.0.0' })).toThrow(ReleaseParseError);
    expect(() =>
      parseGithubRelease({ tag_name: 'v1.0.0', html_url: 'http://github.com/x' }),
    ).toThrow(ReleaseParseError);
    expect(() =>
      parseGithubRelease({ tag_name: 'v1.0.0', html_url: 'https://evil.example/x' }),
    ).toThrow(ReleaseParseError);
  });
});

describe('pickReleaseAsset', () => {
  const info: ReleaseInfo = parseGithubRelease(GOLDEN_RELEASE);

  it('selects the Windows Setup exe (case-insensitive)', () => {
    expect(pickReleaseAsset(info, 'win32', 'x64')?.name).toBe('SqlDiff-Setup-0.2.0.exe');
    const lower = {
      ...info,
      assets: [{ name: 'sqldiff setup.exe', browser_download_url: 'https://github.com/a/b' }],
    };
    expect(pickReleaseAsset(lower, 'win32', 'x64')?.name).toBe('sqldiff setup.exe');
  });

  it('prefers version-named exe when no Setup asset exists', () => {
    const noSetup = {
      ...info,
      assets: [
        { name: 'other.exe', browser_download_url: 'https://github.com/a/other.exe' },
        { name: 'SqlDiff-0.2.0.exe', browser_download_url: 'https://github.com/a/ver.exe' },
      ],
    };
    expect(pickReleaseAsset(noSetup, 'win32', 'x64')?.name).toBe('SqlDiff-0.2.0.exe');
  });

  it('selects the dmg matching current arch (arm64 / x64 / x86_64)', () => {
    expect(pickReleaseAsset(info, 'darwin', 'arm64')?.name).toBe('SqlDiff-0.2.0-arm64.dmg');
    expect(pickReleaseAsset(info, 'darwin', 'x64')?.name).toBe('SqlDiff-0.2.0-x64.dmg');
    const x86 = {
      ...info,
      assets: [
        { name: 'SqlDiff-0.2.0-arm64.dmg', browser_download_url: 'https://github.com/a/arm.dmg' },
        { name: 'SqlDiff-0.2.0-x86_64.dmg', browser_download_url: 'https://github.com/a/x86.dmg' },
      ],
    };
    expect(pickReleaseAsset(x86, 'darwin', 'x64')?.name).toBe('SqlDiff-0.2.0-x86_64.dmg');
  });

  it('falls back to the first dmg when no architecture matches', () => {
    const onlyArm = {
      ...info,
      assets: [{ name: 'SqlDiff-0.2.0-arm64.dmg', browser_download_url: 'https://github.com/a/arm.dmg' }],
    };
    expect(pickReleaseAsset(onlyArm, 'darwin', 'x64')?.name).toBe('SqlDiff-0.2.0-arm64.dmg');
  });

  it('respects asset order for the no-arch fallback', () => {
    const noArch = {
      ...info,
      assets: [
        { name: 'first.dmg', browser_download_url: 'https://github.com/a/first.dmg' },
        { name: 'second.dmg', browser_download_url: 'https://github.com/a/second.dmg' },
      ],
    };
    expect(pickReleaseAsset(noArch, 'darwin', 'arm64')?.name).toBe('first.dmg');
  });

  it('returns null when no matching asset or unsupported platform', () => {
    expect(pickReleaseAsset(info, 'darwin', 'arm64')?.name).not.toBeNull();
    expect(pickReleaseAsset({ ...info, assets: [] }, 'win32', 'x64')).toBeNull();
    expect(
      pickReleaseAsset(
        { ...info, assets: [{ name: 'only.dmg', browser_download_url: 'https://github.com/a/a.dmg' }] },
        'win32',
        'x64',
      ),
    ).toBeNull();
    expect(
      pickReleaseAsset(
        { ...info, assets: [{ name: 'only.exe', browser_download_url: 'https://github.com/a/a.exe' }] },
        'darwin',
        'arm64',
      ),
    ).toBeNull();
    expect(pickReleaseAsset(info, 'other', 'x64')).toBeNull();
  });
});

describe('isAllowedDownloadUrl', () => {
  it('allows https GitHub hosts from the whitelist', () => {
    expect(isAllowedDownloadUrl('https://github.com/CR903/SqlDiff/releases/download/v1/a.dmg')).toBe(true);
    expect(isAllowedDownloadUrl('https://api.github.com/repos/CR903/SqlDiff/releases/latest')).toBe(true);
    expect(isAllowedDownloadUrl('https://objects.githubusercontent.com/foo.dmg')).toBe(true);
    expect(isAllowedDownloadUrl('https://release-assets.githubusercontent.com/foo.dmg')).toBe(true);
    expect(isAllowedDownloadUrl('https://GitHub.com/CR903/SqlDiff')).toBe(true);
  });

  it('rejects other hosts, http, credentials, ports and malformed URLs', () => {
    expect(isAllowedDownloadUrl('https://evil.example/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('http://github.com/CR903/SqlDiff/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('https://raw.githubusercontent.com/CR903/SqlDiff/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com.evil.example/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('https://user:pass@github.com/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com:8443/a.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com/a b.dmg')).toBe(false);
    expect(isAllowedDownloadUrl('not a url')).toBe(false);
    expect(isAllowedDownloadUrl('')).toBe(false);
    expect(isAllowedDownloadUrl(null)).toBe(false);
    expect(isAllowedDownloadUrl(123)).toBe(false);
    expect(isAllowedDownloadUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedDownloadUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('asset digest + accelerated download candidates', () => {
  const DIRECT = 'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg';
  const SHA = 'a'.repeat(64);

  it('parseAssetSha256 accepts only sha256:<64 hex> and lowercases it', () => {
    expect(parseAssetSha256(`sha256:${SHA}`)).toBe(SHA);
    expect(parseAssetSha256(`sha256:${'A'.repeat(64)}`)).toBe(SHA);
    expect(parseAssetSha256(`SHA256:${SHA}`)).toBeNull();
    expect(parseAssetSha256(`sha256:${'a'.repeat(63)}`)).toBeNull();
    expect(parseAssetSha256('md5:abcd')).toBeNull();
    expect(parseAssetSha256(null)).toBeNull();
    expect(parseAssetSha256(123)).toBeNull();
  });

  it('parseGithubRelease keeps valid digest and drops invalid ones', () => {
    const info = parseGithubRelease({
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/CR903/SqlDiff/releases/tag/v0.2.0',
      assets: [
        { name: 'a.dmg', browser_download_url: DIRECT, size: 10, digest: `sha256:${'B'.repeat(64)}` },
        { name: 'b.dmg', browser_download_url: DIRECT, digest: 'sha256:bad' },
        { name: 'c.dmg', browser_download_url: DIRECT, digest: 42 },
      ],
    });
    expect(info.assets[0].digest).toBe(`sha256:${'b'.repeat(64)}`);
    expect(info.assets[1].digest).toBeUndefined();
    expect(info.assets[2].digest).toBeUndefined();
  });

  it('buildDownloadCandidates uses mirrors only when a valid digest exists, with direct as last fallback', () => {
    expect(buildDownloadCandidates({ browser_download_url: DIRECT })).toEqual([DIRECT]);
    expect(buildDownloadCandidates({ browser_download_url: DIRECT, digest: 'sha256:bad' })).toEqual([DIRECT]);
    expect(buildDownloadCandidates({ browser_download_url: DIRECT, digest: `sha256:${SHA}` })).toEqual([
      ...UPDATE_MIRROR_PREFIXES.map((p) => `${p}${DIRECT}`),
      DIRECT,
    ]);
    expect(
      buildDownloadCandidates({ browser_download_url: 'https://evil.example/a.dmg', digest: `sha256:${SHA}` }),
    ).toEqual([]);
  });
});


describe('download mirror configuration', () => {
  const DIRECT = 'https://github.com/CR903/SqlDiff/releases/download/v0.2.0/SqlDiff-0.2.0-arm64.dmg';
  const SHA = 'c'.repeat(64);

  it('presets cover several mirrors with https prefixes', () => {
    expect(UPDATE_MIRROR_PRESETS.length).toBeGreaterThanOrEqual(2);
    for (const preset of UPDATE_MIRROR_PRESETS) {
      expect(preset.id).toBeTruthy();
      expect(preset.label).toBeTruthy();
      expect(normalizeMirrorPrefix(preset.prefix)).toBe(preset.prefix);
    }
  });

  it('normalizeMirrorPrefix validates and normalizes https mirror prefixes', () => {
    expect(normalizeMirrorPrefix('https://mirror.example')).toBe('https://mirror.example/');
    expect(normalizeMirrorPrefix('https://mirror.example/gh')).toBe('https://mirror.example/gh/');
    expect(normalizeMirrorPrefix('  https://Mirror.Example/gh/  ')).toBe('https://mirror.example/gh/');
    expect(normalizeMirrorPrefix('http://mirror.example/')).toBeNull();
    expect(normalizeMirrorPrefix('https://user:pass@mirror.example/')).toBeNull();
    expect(normalizeMirrorPrefix('https://mirror.example/?a=1')).toBeNull();
    expect(normalizeMirrorPrefix('https://mirror.example/#x')).toBeNull();
    expect(normalizeMirrorPrefix('https://mirror.example/a b/')).toBeNull();
    expect(normalizeMirrorPrefix('not a url')).toBeNull();
    expect(normalizeMirrorPrefix('')).toBeNull();
    expect(normalizeMirrorPrefix(null)).toBeNull();
  });

  it('normalizeDownloadMirror accepts auto/direct/prefix and falls back to auto', () => {
    expect(normalizeDownloadMirror('auto')).toBe(DOWNLOAD_MIRROR_AUTO);
    expect(normalizeDownloadMirror(' direct ')).toBe(DOWNLOAD_MIRROR_DIRECT);
    expect(normalizeDownloadMirror('https://mirror.example/gh')).toBe('https://mirror.example/gh/');
    expect(normalizeDownloadMirror('ftp://bad')).toBe(DOWNLOAD_MIRROR_AUTO);
    expect(normalizeDownloadMirror(undefined)).toBe(DOWNLOAD_MIRROR_AUTO);
  });

  it('buildDownloadCandidates respects direct / preset / custom configs (with digest only)', () => {
    const asset = { browser_download_url: DIRECT, digest: `sha256:${SHA}` };
    expect(buildDownloadCandidates(asset, 'direct')).toEqual([DIRECT]);
    expect(buildDownloadCandidates(asset, UPDATE_MIRROR_PRESETS[1].prefix)).toEqual([
      `${UPDATE_MIRROR_PRESETS[1].prefix}${DIRECT}`,
      DIRECT,
    ]);
    expect(buildDownloadCandidates(asset, 'https://my-mirror.example/gh')).toEqual([
      `https://my-mirror.example/gh/${DIRECT}`,
      DIRECT,
    ]);
    // 无摘要时即使选择镜像也只允许直连
    expect(
      buildDownloadCandidates({ browser_download_url: DIRECT }, 'https://my-mirror.example/gh/'),
    ).toEqual([DIRECT]);
    // 非法配置回退 auto 行为
    expect(buildDownloadCandidates(asset, 'ftp://bad')).toEqual([
      ...UPDATE_MIRROR_PREFIXES.map((prefix) => `${prefix}${DIRECT}`),
      DIRECT,
    ]);
  });
});
