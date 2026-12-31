// 主题与强调色纯逻辑（浏览器 / Node 双端安全，无 React / Electron / Node API 依赖）。
// 负责：模式归一化、强调色归一化、存储解析/序列化、系统主题解析、强调色上的文字对比色。
// 首帧内联脚本（apps/desktop/index.html）需与本文件保持同一规则。

export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export interface Appearance {
  /** 主题模式：深色 / 浅色 / 跟随系统。 */
  themeMode: ThemeMode;
  /** 界面强调色，统一为小写 #rrggbb。 */
  accent: string;
}

export const APPEARANCE_STORAGE_VERSION = 1;
export const DEFAULT_ACCENT = '#3b82f6';

export const DEFAULT_APPEARANCE: Appearance = { themeMode: 'system', accent: DEFAULT_ACCENT };

/** 6 个预设强调色（均小写 #rrggbb）。 */
export const ACCENT_PRESETS: ReadonlyArray<{ id: string; label: string; color: string }> = [
  { id: 'blue', label: '蓝', color: '#3b82f6' },
  { id: 'purple', label: '紫', color: '#8b5cf6' },
  { id: 'green', label: '绿', color: '#10b981' },
  { id: 'orange', label: '橙', color: '#f97316' },
  { id: 'cyan', label: '青', color: '#06b6d4' },
  { id: 'pink', label: '粉', color: '#ec4899' },
];

const THEME_MODES: ReadonlyArray<ThemeMode> = ['dark', 'light', 'system'];

/** 深色文字色（与 CSS --text-strong 浅色值一致），用于计算强调色上的对比文字。 */
const DARK_TEXT = '#0f172a';
const LIGHT_TEXT = '#ffffff';

export function normalizeThemeMode(raw: unknown): ThemeMode {
  if (typeof raw !== 'string') return DEFAULT_APPEARANCE.themeMode;
  const v = raw.trim().toLowerCase();
  return (THEME_MODES as ReadonlyArray<string>).includes(v) ? (v as ThemeMode) : DEFAULT_APPEARANCE.themeMode;
}

/** 接受 #rgb / #rrggbb（大小写均可）→ 统一小写 #rrggbb；非法回退默认蓝。 */
export function normalizeAccentColor(raw: unknown, fallback: string = DEFAULT_ACCENT): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

export function isValidAccentColor(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) || /^#[0-9a-f]{3}$/.test(s);
}

export function defaultAppearance(): Appearance {
  return { ...DEFAULT_APPEARANCE };
}

/** 解析 localStorage 原文；损坏 / 缺席 / 字段非法均安全回退默认值。 */
export function parseAppearance(raw: string | null): Appearance {
  if (typeof raw !== 'string' || raw.trim() === '') return defaultAppearance();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultAppearance();
    }
    const obj = parsed as { themeMode?: unknown; accent?: unknown };
    return {
      themeMode: normalizeThemeMode(obj.themeMode),
      accent: normalizeAccentColor(obj.accent),
    };
  } catch {
    return defaultAppearance();
  }
}

export function serializeAppearance(a: Appearance): string {
  return JSON.stringify({
    version: APPEARANCE_STORAGE_VERSION,
    themeMode: normalizeThemeMode(a?.themeMode),
    accent: normalizeAccentColor(a?.accent),
  });
}

/** 根据模式与系统偏好解析出实际生效的深/浅主题。 */
export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  const m = normalizeThemeMode(mode);
  if (m === 'system') return systemPrefersDark ? 'dark' : 'light';
  return m;
}

function srgbChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** WCAG 相对亮度（0=黑，1=白）。输入非法时按默认蓝计算。 */
export function relativeLuminance(hex: string): number {
  const color = normalizeAccentColor(hex);
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** 在强调色底色上自动选择对比更高的文字色（#ffffff 或 #0f172a）。 */
export function pickAccentContrast(accent: string): '#ffffff' | '#0f172a' {
  const l = relativeLuminance(accent);
  const withWhite = contrastRatio(l, relativeLuminance(LIGHT_TEXT));
  const withDark = contrastRatio(l, relativeLuminance(DARK_TEXT));
  return withWhite >= withDark ? LIGHT_TEXT : DARK_TEXT;
}
