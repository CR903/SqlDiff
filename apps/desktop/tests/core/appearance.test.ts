// 主题与强调色纯逻辑：默认值、模式/颜色归一化、存储容错、系统主题解析、对比色。
import { describe, expect, it } from 'vitest';
import {
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  isValidAccentColor,
  normalizeAccentColor,
  normalizeThemeMode,
  parseAppearance,
  pickAccentContrast,
  resolveTheme,
  serializeAppearance,
} from '../../src-core/appearance';

describe('appearance：默认值与预设', () => {
  it('默认跟随系统 + 蓝色，6 个预设色均为合法小写 hex', () => {
    expect(DEFAULT_APPEARANCE).toEqual({ themeMode: 'system', accent: '#3b82f6' });
    expect(ACCENT_PRESETS).toHaveLength(6);
    for (const p of ACCENT_PRESETS) {
      expect(isValidAccentColor(p.color)).toBe(true);
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(p.label.length).toBeGreaterThan(0);
    }
  });
});

describe('appearance：模式归一化', () => {
  it('接受三种模式并忽略大小写/空白，其余回退 system', () => {
    expect(normalizeThemeMode('dark')).toBe('dark');
    expect(normalizeThemeMode('LIGHT')).toBe('light');
    expect(normalizeThemeMode('  System ')).toBe('system');
    expect(normalizeThemeMode(null)).toBe('system');
    expect(normalizeThemeMode('sepia')).toBe('system');
    expect(normalizeThemeMode(123)).toBe('system');
  });
});

describe('appearance：强调色归一化', () => {
  it('大小写 hex 与短 hex 归一为小写 #rrggbb', () => {
    expect(normalizeAccentColor('#3B82F6')).toBe('#3b82f6');
    expect(normalizeAccentColor(' #ABC ')).toBe('#aabbcc');
    expect(normalizeAccentColor('aabbcc')).toBe('#3b82f6');
  });

  it('非法值回退默认蓝（含 #rgba / 非字符串 / 空串）', () => {
    expect(normalizeAccentColor('#12345678')).toBe('#3b82f6');
    expect(normalizeAccentColor('#gggggg')).toBe('#3b82f6');
    expect(normalizeAccentColor('red')).toBe('#3b82f6');
    expect(normalizeAccentColor('')).toBe('#3b82f6');
    expect(normalizeAccentColor(undefined)).toBe('#3b82f6');
    expect(normalizeAccentColor(null)).toBe('#3b82f6');
    expect(normalizeAccentColor('#12345', '#ff0000')).toBe('#ff0000');
  });

  it('isValidAccentColor 区分合法与非法', () => {
    expect(isValidAccentColor('#abc')).toBe(true);
    expect(isValidAccentColor('#AABBCC')).toBe(true);
    expect(isValidAccentColor('#aabbccdd')).toBe(false);
    expect(isValidAccentColor('abc')).toBe(false);
    expect(isValidAccentColor(42)).toBe(false);
  });
});

describe('appearance：解析与序列化', () => {
  it('序列化往返一致并带版本号', () => {
    const raw = serializeAppearance({ themeMode: 'light', accent: '#EC4899' });
    expect(JSON.parse(raw)).toEqual({ version: 1, themeMode: 'light', accent: '#ec4899' });
    expect(parseAppearance(raw)).toEqual({ themeMode: 'light', accent: '#ec4899' });
  });

  it('损坏 / 缺席 / 非对象回退默认', () => {
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('{broken')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('null')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('[]')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('"dark"')).toEqual(DEFAULT_APPEARANCE);
  });

  it('部分字段非法时逐字段回退', () => {
    expect(parseAppearance(JSON.stringify({ themeMode: 'neon', accent: '#zzz' }))).toEqual(
      DEFAULT_APPEARANCE,
    );
    expect(parseAppearance(JSON.stringify({ themeMode: 'dark' }))).toEqual({
      themeMode: 'dark',
      accent: '#3b82f6',
    });
    expect(parseAppearance(JSON.stringify({ accent: '#10B981' }))).toEqual({
      themeMode: 'system',
      accent: '#10b981',
    });
  });
});

describe('appearance：系统主题解析', () => {
  it('system 跟随 prefersDark；显式模式忽略系统值', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('bogus' as never, true)).toBe('dark');
  });
});

describe('appearance：强调色对比文字', () => {
  it('蓝 / 黄 / 浅色返回深色文字，深色返回白色文字', () => {
    expect(pickAccentContrast('#3b82f6')).toBe('#0f172a');
    expect(pickAccentContrast('#facc15')).toBe('#0f172a');
    expect(pickAccentContrast('#ffffff')).toBe('#0f172a');
    expect(pickAccentContrast('#0f172a')).toBe('#ffffff');
    expect(pickAccentContrast('#111111')).toBe('#ffffff');
  });

  it('非法的强调色按默认蓝计算对比色', () => {
    expect(pickAccentContrast('not-a-color')).toBe(pickAccentContrast('#3b82f6'));
  });
});
