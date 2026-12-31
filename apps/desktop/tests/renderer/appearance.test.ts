// 渲染层外观 helper 与 store 动作：localStorage 读写、DOM 应用（data-theme/强调色/color-scheme）、
// 值相同时不写、system 模式下跟随系统深浅变化。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APPEARANCE_KEY,
  applyAppearanceToDom,
  clearAppearanceTransitionTimer,
  loadAppearance,
  persistAppearance,
  systemPrefersDark,
} from '../../src-renderer/appearance';
import { useDesktopStore } from '../../src-renderer/store';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function fakeRoot() {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  return {
    dataset: {} as Record<string, string>,
    style: {
      colorScheme: '',
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      getPropertyValue: (k: string) => props.get(k) ?? '',
    },
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    _props: props,
  };
}

let storage: ReturnType<typeof memoryStorage>;
let root: ReturnType<typeof fakeRoot>;

beforeEach(() => {
  storage = memoryStorage();
  root = fakeRoot();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
});

afterEach(() => {
  clearAppearanceTransitionTimer();
  vi.unstubAllGlobals();
  useDesktopStore.setState({ appearance: { themeMode: 'system', accent: '#3b82f6' }, systemPrefersDark: false });
});

describe('appearance helper：localStorage', () => {
  it('缺席 / 损坏回退默认；合法值解析并归一', () => {
    expect(loadAppearance()).toEqual({ themeMode: 'system', accent: '#3b82f6' });
    storage.setItem(APPEARANCE_KEY, '{broken');
    expect(loadAppearance()).toEqual({ themeMode: 'system', accent: '#3b82f6' });
    storage.setItem(APPEARANCE_KEY, JSON.stringify({ version: 1, themeMode: 'LIGHT', accent: '#ABC' }));
    expect(loadAppearance()).toEqual({ themeMode: 'light', accent: '#aabbcc' });
  });

  it('persistAppearance 写入统一格式', () => {
    persistAppearance({ themeMode: 'dark', accent: '#EC4899' });
    expect(JSON.parse(storage.getItem(APPEARANCE_KEY) as string)).toEqual({
      version: 1,
      themeMode: 'dark',
      accent: '#ec4899',
    });
  });

  it('systemPrefersDark 在无 matchMedia 环境安全回退 false', () => {
    vi.stubGlobal('window', {});
    expect(systemPrefersDark()).toBe(false);
  });
});

describe('appearance helper：applyAppearanceToDom', () => {
  it('写入 data-theme / 强调色变量 / 对比色 / color-scheme', () => {
    applyAppearanceToDom({ themeMode: 'system', accent: '#3b82f6' }, true);
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(root._props.get('--accent-base')).toBe('#3b82f6');
    expect(root._props.get('--accent-contrast')).toBe('#0f172a');

    applyAppearanceToDom({ themeMode: 'light', accent: '#0f172a' }, true);
    expect(root.dataset.theme).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(root._props.get('--accent-contrast')).toBe('#ffffff');

    applyAppearanceToDom({ themeMode: 'system', accent: '#3b82f6' }, false);
    expect(root.dataset.theme).toBe('light');
  });

  it('animate 时临时添加 .theme-transition 并在结束后移除', () => {
    vi.useFakeTimers();
    applyAppearanceToDom({ themeMode: 'dark', accent: '#3b82f6' }, false, { animate: true });
    expect(root.classList.contains('theme-transition')).toBe(true);
    vi.advanceTimersByTime(300);
    expect(root.classList.contains('theme-transition')).toBe(false);
    vi.useRealTimers();
  });
});

describe('store appearance 动作', () => {
  it('setThemeMode 持久化并应用 DOM；相同值不写', () => {
    useDesktopStore.setState({ appearance: { themeMode: 'system', accent: '#3b82f6' }, systemPrefersDark: true });
    useDesktopStore.getState().setThemeMode('light');
    expect(useDesktopStore.getState().appearance.themeMode).toBe('light');
    expect(root.dataset.theme).toBe('light');
    expect(JSON.parse(storage.getItem(APPEARANCE_KEY) as string).themeMode).toBe('light');

    storage.clear();
    useDesktopStore.getState().setThemeMode('light');
    expect(storage.getItem(APPEARANCE_KEY)).toBeNull();
  });

  it('setAccent 归一化并回退非法值', () => {
    useDesktopStore.getState().setAccent('#10B981');
    expect(useDesktopStore.getState().appearance.accent).toBe('#10b981');
    expect(root._props.get('--accent-base')).toBe('#10b981');

    useDesktopStore.getState().setAccent('bad-color');
    expect(useDesktopStore.getState().appearance.accent).toBe('#3b82f6');
  });

  it('setAppearance 整体应用外部值；相同时不写', () => {
    useDesktopStore.getState().setAppearance({ themeMode: 'dark', accent: '#8b5cf6' });
    expect(useDesktopStore.getState().appearance).toEqual({ themeMode: 'dark', accent: '#8b5cf6' });
    expect(root.dataset.theme).toBe('dark');
    expect(root._props.get('--accent-base')).toBe('#8b5cf6');

    storage.clear();
    useDesktopStore.getState().setAppearance({ themeMode: 'dark', accent: '#8B5CF6' });
    expect(storage.getItem(APPEARANCE_KEY)).toBeNull();
  });

  it('setSystemPrefersDark 仅 system 模式改 DOM，且不写 localStorage', () => {
    useDesktopStore.setState({ appearance: { themeMode: 'system', accent: '#3b82f6' }, systemPrefersDark: false });
    applyAppearanceToDom({ themeMode: 'system', accent: '#3b82f6' }, false);
    expect(root.dataset.theme).toBe('light');

    useDesktopStore.getState().setSystemPrefersDark(true);
    expect(root.dataset.theme).toBe('dark');
    expect(storage.getItem(APPEARANCE_KEY)).toBeNull();

    useDesktopStore.setState({ appearance: { themeMode: 'light', accent: '#3b82f6' }, systemPrefersDark: true });
    applyAppearanceToDom({ themeMode: 'light', accent: '#3b82f6' }, true);
    useDesktopStore.getState().setSystemPrefersDark(false);
    expect(root.dataset.theme).toBe('light');
  });
});
