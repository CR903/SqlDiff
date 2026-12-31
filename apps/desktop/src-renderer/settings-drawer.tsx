// 设置滑出层（右侧 drawer）：主题 / 配色 / 配置同步 / 更新管理 / 关于我们。
// - 只做展示与调用回调，不直接写 localStorage 或 <html>（外观动作在 store）。
// - syncPanel / updatePanel 由后续子任务注入；缺省显示明确占位说明。
// - 外链统一经 onOpenExternal（主进程白名单校验后的 app.openExternal）。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Cloud,
  ExternalLink,
  GitCompareArrows,
  Info,
  Palette,
  RefreshCw,
  Settings,
  SunMoon,
  X,
} from 'lucide-react';
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  type Appearance,
  type ResolvedTheme,
  type ThemeMode,
} from '../src-core/appearance';
import type { SqlDiffApi } from '../src-main/preload';

export type SettingsSection = 'theme' | 'color' | 'sync' | 'update' | 'about';

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: 'theme', label: '主题' },
  { id: 'color', label: '配色' },
  { id: 'sync', label: '配置同步' },
  { id: 'update', label: '更新管理' },
  { id: 'about', label: '关于我们' },
];

const GITHUB_REPO_URL = 'https://github.com/CR903/SqlDiff';
const GITHUB_ISSUES_URL = 'https://github.com/CR903/SqlDiff/issues';

const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; note: string }> = [
  { value: 'dark', label: '深色', note: '暗色界面，适合长时间夜间使用' },
  { value: 'light', label: '浅色', note: '浅色界面，明亮环境下更清晰' },
  { value: 'system', label: '跟随系统', note: '随操作系统深色/浅色偏好自动切换' },
];

const LICENSES: ReadonlyArray<{ name: string; license: string }> = [
  { name: 'Electron', license: 'MIT' },
  { name: 'React', license: 'MIT' },
  { name: 'Zustand', license: 'MIT' },
  { name: 'lucide-react', license: 'ISC' },
  { name: 'mysql2', license: 'MIT' },
  { name: 'ssh2', license: 'MIT' },
  { name: 'sql-formatter', license: 'MIT' },
];

function SectionIcon({ section }: { section: SettingsSection }): JSX.Element {
  switch (section) {
    case 'theme':
      return <SunMoon size={15} aria-hidden="true" />;
    case 'color':
      return <Palette size={15} aria-hidden="true" />;
    case 'sync':
      return <Cloud size={15} aria-hidden="true" />;
    case 'update':
      return <RefreshCw size={15} aria-hidden="true" />;
    case 'about':
      return <Info size={15} aria-hidden="true" />;
  }
}

function themeLabel(theme: ResolvedTheme): string {
  return theme === 'dark' ? '深色' : '浅色';
}

function ThemePanel({
  appearance,
  resolvedTheme,
  onSetThemeMode,
}: {
  appearance: Appearance;
  resolvedTheme: ResolvedTheme;
  onSetThemeMode: (m: ThemeMode) => void;
}): JSX.Element {
  return (
    <section className="settings-section" aria-label="主题设置">
      <h3>主题</h3>
      <p className="settings-desc">选择界面外观；切换后立即应用到整个窗口并保存到本机。</p>
      <div className="settings-radio-row" role="radiogroup" aria-label="主题模式">
        {THEME_OPTIONS.map((opt) => {
          const checked = appearance.themeMode === opt.value;
          return (
            <label
              key={opt.value}
              className={checked ? 'settings-radio active' : 'settings-radio'}
            >
              <input
                type="radio"
                name="theme-mode"
                value={opt.value}
                checked={checked}
                onChange={() => onSetThemeMode(opt.value)}
              />
              <span className="settings-radio-label">{opt.label}</span>
              <span className="settings-radio-note">{opt.note}</span>
            </label>
          );
        })}
      </div>
      <div className="settings-current" role="status" aria-live="polite">
        当前生效：{themeLabel(resolvedTheme)}
        {appearance.themeMode === 'system'
          ? `（跟随系统，当前系统偏好：${themeLabel(resolvedTheme)}）`
          : ''}
      </div>
      <p className="settings-desc">
        即时预览：单选后顶部栏、任务卡与弹窗立即切换；首帧防闪脚本按同一规则解析，下次启动不闪回。
      </p>
    </section>
  );
}

function ColorPanel({
  appearance,
  onSetAccent,
  onOpenNodeGroups,
}: {
  appearance: Appearance;
  onSetAccent: (hex: string) => void;
  onOpenNodeGroups: () => void;
}): JSX.Element {
  const [draft, setDraft] = useState(appearance.accent);
  const [hexError, setHexError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(appearance.accent);
    setHexError(null);
  }, [appearance.accent]);

  const handleHexChange = (raw: string): void => {
    setDraft(raw);
    const text = raw.trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(text)) {
      setHexError('请输入 #rrggbb 格式的 6 位十六进制颜色');
      return;
    }
    setHexError(null);
    onSetAccent(text.toLowerCase());
  };

  return (
    <section className="settings-section" aria-label="配色设置">
      <h3>配色</h3>
      <p className="settings-desc">选择界面强调色；按钮、链接、选中态与焦点环随之变化，不会影响节点分组颜色。</p>
      <div className="settings-field">
        <span className="settings-field-title">预设强调色</span>
        <div className="color-swatches">
          {ACCENT_PRESETS.map((p) => {
            const selected = appearance.accent === p.color;
            return (
              <button
                key={p.id}
                type="button"
                className={selected ? 'color-swatch selected' : 'color-swatch'}
                style={{ backgroundColor: p.color }}
                aria-label={`预设强调色：${p.label}`}
                aria-pressed={selected}
                title={p.label}
                onClick={() => onSetAccent(p.color)}
              />
            );
          })}
        </div>
      </div>
      <div className="settings-field">
        <span className="settings-field-title">自定义颜色</span>
        <div className="color-custom">
          <input
            type="color"
            aria-label="自定义强调色"
            value={appearance.accent}
            onChange={(e) => onSetAccent(e.target.value)}
          />
          <span
            className="color-hex-preview"
            style={{ backgroundColor: appearance.accent }}
            aria-hidden="true"
          />
          <input
            className="form-input color-hex-input"
            aria-label="强调色十六进制值"
            placeholder="#3b82f6"
            value={draft}
            onChange={(e) => handleHexChange(e.target.value)}
          />
          <button className="btn btn-sm" type="button" onClick={() => onSetAccent(DEFAULT_ACCENT)}>
            恢复默认蓝
          </button>
        </div>
        {hexError && (
          <span className="settings-inline-err" role="alert">
            {hexError}
          </span>
        )}
      </div>
      <div className="settings-field">
        <span className="settings-field-title">节点分组颜色</span>
        <div className="settings-actions-row">
          <button className="btn btn-sm" type="button" onClick={onOpenNodeGroups}>
            <Palette size={13} aria-hidden="true" />
            打开节点分组管理
          </button>
          <span className="settings-desc">分组颜色在节点分组管理中配置（关闭设置后打开弹窗）。</span>
        </div>
      </div>
    </section>
  );
}

function PlaceholderPanel({ title, message }: { title: string; message: string }): JSX.Element {
  return (
    <section className="settings-section" aria-label={`${title}设置`}>
      <h3>{title}</h3>
      <div className="settings-placeholder">{message}</div>
    </section>
  );
}

function AboutPanel({ onOpenExternal }: { onOpenExternal: (url: string) => void }): JSX.Element {
  const [version, setVersion] = useState<string>('-');

  useEffect(() => {
    let cancelled = false;
    try {
      const api = (window as unknown as { sqldiff?: SqlDiffApi }).sqldiff;
      if (!api?.app?.version) {
        setVersion('-');
        return;
      }
      void api.app.version()
        .then((v) => {
          if (!cancelled) setVersion(typeof v === 'string' && v.trim() ? v.trim() : '-');
        })
        .catch(() => {
          if (!cancelled) setVersion('-');
        });
    } catch {
      setVersion('-');
    }
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="settings-section" aria-label="关于我们">
      <div className="about-head">
        <div className="brand about-logo">
          <GitCompareArrows size={24} aria-hidden="true" />
        </div>
        <div>
          <div className="about-name">SqlDiff 桌面版</div>
          <div className="about-version">版本 v{version}</div>
        </div>
      </div>
      <p className="settings-desc">
        离线可用的 MySQL 结构与数据对比工具：只读拉取元数据、生成可审查的差异 DDL，不在本地执行任何生成 SQL。
      </p>
      <div className="settings-field">
        <span className="settings-field-title">项目与反馈</span>
        <div className="about-links">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenExternal(GITHUB_REPO_URL)}
            title={GITHUB_REPO_URL}
          >
            <ExternalLink size={13} aria-hidden="true" />
            GitHub 仓库
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenExternal(GITHUB_ISSUES_URL)}
            title={GITHUB_ISSUES_URL}
          >
            <ExternalLink size={13} aria-hidden="true" />
            问题反馈（Issues）
          </button>
        </div>
      </div>
      <div className="settings-field">
        <span className="settings-field-title">开源依赖许可</span>
        <div className="about-license-list">
          {LICENSES.map((l) => (
            <div className="about-license-row" key={l.name}>
              <span className="about-license-name">{l.name}</span>
              <span className="about-license-tag">{l.license}</span>
            </div>
          ))}
        </div>
        <p className="settings-desc">
          以上依赖均按其各自的开源许可证分发；完整许可证文本见各依赖包内 LICENSE 文件。
        </p>
      </div>
      <div className="about-copy">© 2026 SqlDiff</div>
    </section>
  );
}

export interface SettingsDrawerProps {
  open: boolean;
  section: SettingsSection;
  onSectionChange: (s: SettingsSection) => void;
  onClose: () => void;
  appearance: Appearance;
  resolvedTheme: ResolvedTheme;
  onSetThemeMode: (m: ThemeMode) => void;
  onSetAccent: (hex: string) => void;
  onOpenNodeGroups: () => void;
  syncPanel?: ReactNode;
  updatePanel?: ReactNode;
  onOpenExternal: (url: string) => void;
}

export function SettingsDrawer({
  open,
  section,
  onSectionChange,
  onClose,
  appearance,
  resolvedTheme,
  onSetThemeMode,
  onSetAccent,
  onOpenNodeGroups,
  syncPanel,
  updatePanel,
  onOpenExternal,
}: SettingsDrawerProps): JSX.Element | null {
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    drawerRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div className="settings-mask" onClick={onClose} aria-hidden="true" />
      <aside
        ref={drawerRef}
        className="settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        tabIndex={-1}
      >
        <div className="settings-head">
          <div className="settings-title">
            <Settings size={16} aria-hidden="true" />
            设置
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="关闭设置"
            title="关闭"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="settings-body">
          <nav className="settings-nav" aria-label="设置分类">
            {SETTINGS_SECTIONS.map((s) => {
              const active = section === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={active ? 'settings-nav-btn active' : 'settings-nav-btn'}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSectionChange(s.id)}
                >
                  <SectionIcon section={s.id} />
                  {s.label}
                </button>
              );
            })}
          </nav>
          <div className="settings-panel">
            {section === 'theme' && (
              <ThemePanel
                appearance={appearance}
                resolvedTheme={resolvedTheme}
                onSetThemeMode={onSetThemeMode}
              />
            )}
            {section === 'color' && (
              <ColorPanel
                appearance={appearance}
                onSetAccent={onSetAccent}
                onOpenNodeGroups={onOpenNodeGroups}
              />
            )}
            {section === 'sync' &&
              (syncPanel ?? (
                <PlaceholderPanel
                  title="配置同步"
                  message="配置同步面板将在后续版本接入（GitHub Gist 双向同步节点、分组、场景与界面偏好）。"
                />
              ))}
            {section === 'update' &&
              (updatePanel ?? (
                <PlaceholderPanel
                  title="更新管理"
                  message="更新管理面板将在后续版本接入（检查更新、自动检查偏好与下载安装）。"
                />
              ))}
            {section === 'about' && <AboutPanel onOpenExternal={onOpenExternal} />}
          </div>
        </div>
      </aside>
    </>
  );
}
