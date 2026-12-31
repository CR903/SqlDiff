import { describe, expect, it } from 'vitest';
import { isAllowedExternalUrl, openAllowedExternal } from '../../src-main/external-link';

describe('isAllowedExternalUrl', () => {
  it('allows the repository page and its sub-paths over https', () => {
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff/')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff/releases/latest')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff/issues')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff?tab=readme')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff#readme')).toBe(true);
    expect(isAllowedExternalUrl('  https://github.com/CR903/SqlDiff  ')).toBe(true);
  });

  it('rejects other protocols', () => {
    expect(isAllowedExternalUrl('http://github.com/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('ftp://github.com/CR903/SqlDiff')).toBe(false);
  });

  it('rejects other hosts and lookalike hosts', () => {
    expect(isAllowedExternalUrl('https://evil.com/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com.evil.com/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://evilgithub.com/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://gist.github.com/CR903/SqlDiff')).toBe(false);
  });

  it('rejects other repositories or paths outside the prefix', () => {
    expect(isAllowedExternalUrl('https://github.com/other/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiffEvil')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff/../evil')).toBe(false);
  });

  it('rejects non-default ports and userinfo', () => {
    expect(isAllowedExternalUrl('https://github.com:8443/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://user@github.com/CR903/SqlDiff')).toBe(false);
    expect(isAllowedExternalUrl('https://user:pass@github.com/CR903/SqlDiff')).toBe(false);
    // 显式默认端口会被 URL 归一化为无端口，视为同一 https 地址。
    expect(isAllowedExternalUrl('https://github.com:443/CR903/SqlDiff')).toBe(true);
  });

  it('rejects embedded whitespace and control characters', () => {
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff\n/evil')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff\t/tree')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/SqlDiff /x')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/CR903/\r\nSqlDiff')).toBe(false);
  });

  it('rejects non-strings, empty strings and garbage', () => {
    expect(isAllowedExternalUrl(null)).toBe(false);
    expect(isAllowedExternalUrl(undefined)).toBe(false);
    expect(isAllowedExternalUrl(42)).toBe(false);
    expect(isAllowedExternalUrl('')).toBe(false);
    expect(isAllowedExternalUrl('   ')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
  });
});

describe('openAllowedExternal', () => {
  it('calls the opener only for allowed urls', async () => {
    const opened: string[] = [];
    const ok = await openAllowedExternal('https://github.com/CR903/SqlDiff/issues', (u) => {
      opened.push(u);
    });
    expect(ok).toBe(true);
    expect(opened).toEqual(['https://github.com/CR903/SqlDiff/issues']);
  });

  it('refuses to call the opener for disallowed urls', async () => {
    const opened: string[] = [];
    const ok = await openAllowedExternal('http://example.com', (u) => {
      opened.push(u);
    });
    expect(ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it('returns false when the opener rejects', async () => {
    const ok = await openAllowedExternal('https://github.com/CR903/SqlDiff', () =>
      Promise.reject(new Error('boom')),
    );
    expect(ok).toBe(false);
  });
});
