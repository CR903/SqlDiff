// 渲染层外观 helper：localStorage 读写 + 把主题/强调色应用到 <html>。
// DOM 应用集中在这里（data-theme、--accent-base、--accent-contrast、color-scheme），
// 组件只调用 Zustand 动作，不直接写 localStorage 或 <html> 样式。

import {
  defaultAppearance,
  parseAppearance,
  pickAccentContrast,
  resolveTheme,
  serializeAppearance,
  type Appearance,
  type ResolvedTheme,
} from '../src-core/appearance';

export const APPEARANCE_KEY = 'sqldiff.appearance.v1';

export interface ApplyAppearanceOptions {
  /** 切换主题时给 <html> 临时加 .theme-transition 颜色过渡（减少动态效果偏好下由 CSS 禁用）。 */
  animate?: boolean;
}

export function loadAppearance(): Appearance {
  try {
    return parseAppearance(localStorage.getItem(APPEARANCE_KEY));
  } catch {
    return defaultAppearance();
  }
}

export function persistAppearance(a: Appearance): void {
  try {
    localStorage.setItem(APPEARANCE_KEY, serializeAppearance(a));
  } catch {
    // 离线存储失败不阻塞。
  }
}

/** 当前系统是否偏好深色（无 matchMedia 环境安全回退 false）。 */
export function systemPrefersDark(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolvedThemeOf(a: Appearance, prefersDark: boolean): ResolvedTheme {
  return resolveTheme(a.themeMode, prefersDark);
}

let transitionTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 把外观应用到 <html>：
 * - data-theme = 解析后的 dark/light（CSS token 切换依据，首帧脚本也会先写一次）
 * - --accent-base / --accent-contrast 行内 CSS 变量
 * - color-scheme 让原生控件/滚动条跟随主题
 */
export function applyAppearanceToDom(
  a: Appearance,
  prefersDark: boolean,
  opts: ApplyAppearanceOptions = {},
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root) return;
  const resolved = resolveTheme(a.themeMode, prefersDark);
  root.dataset.theme = resolved;
  root.style.setProperty('--accent-base', a.accent);
  root.style.setProperty('--accent-contrast', pickAccentContrast(a.accent));
  root.style.colorScheme = resolved;
  if (opts.animate) {
    root.classList.add('theme-transition');
    if (transitionTimer) clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => {
      root.classList.remove('theme-transition');
      transitionTimer = null;
    }, 260);
  }
}

/** 仅测试用：清理过渡定时器。 */
export function clearAppearanceTransitionTimer(): void {
  if (transitionTimer) {
    clearTimeout(transitionTimer);
    transitionTimer = null;
  }
}
