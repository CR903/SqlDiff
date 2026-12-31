import { describe, expect, it } from 'vitest';
import {
  compareSemver,
  parseReleaseArgs,
  parseSemver,
  tagName,
  validateReleaseVersion,
} from '../../scripts/release.mjs';

describe('release 脚本纯逻辑', () => {
  it('parseSemver：接受 x.y.z 与 v 前缀、忽略预发布后缀；非法返回 null', () => {
    expect(parseSemver('0.2.0')).toEqual([0, 2, 0]);
    expect(parseSemver('v1.10.3')).toEqual([1, 10, 3]);
    expect(parseSemver('0.2.0-beta.1')).toEqual([0, 2, 0]);
    expect(parseSemver('v0.2.0+build.5')).toEqual([0, 2, 0]);
    expect(parseSemver('0.2')).toBeNull();
    expect(parseSemver('0.2.0.1')).toBeNull();
    expect(parseSemver('abc')).toBeNull();
    expect(parseSemver(null)).toBeNull();
    expect(parseSemver(undefined)).toBeNull();
  });

  it('compareSemver：按数值比较而非字典序；非法输入抛错', () => {
    expect(compareSemver('0.2.0', '0.1.1')).toBe(1);
    expect(compareSemver('0.1.1', '0.2.0')).toBe(-1);
    expect(compareSemver('0.10.0', '0.9.9')).toBe(1);
    expect(compareSemver('1.2.3', '1.2.3')).toBe(0);
    expect(compareSemver('v0.2.0', '0.2.0')).toBe(0);
    expect(() => compareSemver('bad', '0.2.0')).toThrow(/非法版本号/);
  });

  it('validateReleaseVersion：归一化 v 前缀、要求严格大于当前版本、拒绝非法/相同/更低版本', () => {
    expect(validateReleaseVersion('0.2.1', '0.2.0')).toBe('0.2.1');
    expect(validateReleaseVersion('v0.3.0', '0.2.0')).toBe('0.3.0');
    expect(() => validateReleaseVersion('', '0.2.0')).toThrow(/缺少版本号/);
    expect(() => validateReleaseVersion('0.2', '0.2.0')).toThrow(/x\.y\.z/);
    expect(() => validateReleaseVersion('0.2.0-rc.1', '0.2.0')).toThrow(/x\.y\.z/);
    expect(() => validateReleaseVersion('0.2.0', '0.2.0')).toThrow(/相同/);
    expect(() => validateReleaseVersion('0.1.9', '0.2.0')).toThrow(/必须大于当前版本/);
    expect(() => validateReleaseVersion('0.3.0', 'bad')).toThrow(/当前 package.json 版本号非法/);
  });

  it('tagName：生成 v 前缀 tag', () => {
    expect(tagName('0.2.1')).toBe('v0.2.1');
  });

  it('parseReleaseArgs：解析版本与开关，拒绝未知/重复参数', () => {
    expect(parseReleaseArgs(['0.2.1'])).toEqual({ version: '0.2.1', dryRun: false, noPush: false, help: false });
    expect(parseReleaseArgs(['--dry-run', 'v0.3.0', '--no-push'])).toEqual({
      version: 'v0.3.0',
      dryRun: true,
      noPush: true,
      help: false,
    });
    expect(parseReleaseArgs(['--help']).help).toBe(true);
    expect(() => parseReleaseArgs(['--unknown'])).toThrow(/未知参数/);
    expect(() => parseReleaseArgs(['0.2.1', '0.2.2'])).toThrow(/只能指定一个版本号/);
  });
});
