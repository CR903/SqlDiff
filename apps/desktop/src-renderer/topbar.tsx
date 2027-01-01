// 顶部栏：左侧常用操作组（分组 / 新增 / 导入▾ / 导出▾）+ 右侧系统组
// （检查更新 / 主题▾ / GitHub / Preflight 历史 / 设置）。
// - 节点库中的重复入口（分组/新增/导入/导出/连串）已收敛到这里；
// - 导入文件用的隐藏 <input type="file"> 放在 Topbar 内，选中后重置 value 并回调 onImportFile；
// - 下拉菜单统一用 MenuButton：role=menu / menuitem / menuitemradio、aria-expanded、外点/Esc 关闭；
// - 窄窗口（CSS 断点）隐藏按钮文字，图标保留 aria-label / title。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Cable,
  Camera,
  Check,
  ChevronDown,
  Database,
  Download,
  FileCode2,
  FileJson,
  FolderCog,
  GitCompareArrows,
  GitFork,
  History,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sun,
  Upload,
} from 'lucide-react';
import type { NodeMeta } from '../src-core/types';
import type { ResolvedTheme, ThemeMode } from '../src-core/appearance';
import { updateButtonLabel, updateButtonTitle } from './update-text';
import type { SettingsSection } from './settings-drawer';

type MenuEntry =
  | { kind: 'separator' }
  | {
      kind: 'item';
      key: string;
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      disabled?: boolean;
      title?: string;
    }
  | {
      kind: 'radio';
      key: string;
      label: string;
      icon?: ReactNode;
      checked: boolean;
      onSelect: () => void;
      title?: string;
    };

function MenuButton({
  label,
  icon,
  items,
  ariaLabel,
  title,
  align = 'left',
}: {
  label: string;
  icon: ReactNode;
  items: MenuEntry[];
  ariaLabel: string;
  title?: string;
  align?: 'left' | 'right';
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    first?.focus();
  }, [open]);

  const moveFocus = (dir: 1 | -1): void => {
    const menu = menuRef.current;
    if (!menu) return;
    const btns = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    if (btns.length === 0) return;
    const active = document.activeElement as HTMLButtonElement | null;
    const idx = active ? btns.indexOf(active) : -1;
    const next =
      idx === -1 ? (dir === 1 ? 0 : btns.length - 1) : (idx + dir + btns.length) % btns.length;
    btns[next].focus();
  };

  const select = (fn: () => void): void => {
    setOpen(false);
    fn();
    triggerRef.current?.focus();
  };

  return (
    <div className="menu-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="topbar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title ?? label}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            pendingFocusRef.current = true;
            setOpen(true);
          }
        }}
      >
        {icon}
        <span className="topbar-btn-label">{label}</span>
        <ChevronDown size={12} className="topbar-btn-caret" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          className={align === 'right' ? 'menu menu-right' : 'menu'}
          role="menu"
          aria-label={ariaLabel}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              moveFocus(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              moveFocus(-1);
            } else if (e.key === 'Tab') {
              setOpen(false);
            }
          }}
        >
          {items.map((item, i) => {
            if (item.kind === 'separator') {
              return <div className="menu-sep" role="separator" key={`sep-${i}`} />;
            }
            if (item.kind === 'radio') {
              return (
                <button
                  key={item.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={item.checked}
                  className="menu-item"
                  title={item.title}
                  onClick={() => select(item.onSelect)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.checked && (
                    <Check size={14} className="menu-item-check" aria-hidden="true" />
                  )}
                </button>
              );
            }
            return (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={item.disabled}
                title={item.title}
                onClick={() => select(item.onSelect)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface TopbarProps {
  nodes: NodeMeta[];
  nodesLoading: boolean;
  onOpenGroups: () => void;
  onOpenSnapshots: () => void;
  onNewNode: () => void;
  onImportFile: (file: File) => void;
  onImportLegacy: () => void;
  onExportJSON: () => void;
  onExportDbeaver: () => void;
  onExportDatagrip: () => void;
  onOpenPreflightHistory: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  onCheckUpdate: () => void;
  updateBusy: boolean;
  updateBadge: boolean;
  updateVersion?: string | null;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onSetThemeMode: (mode: ThemeMode) => void;
  onOpenGithub: () => void;
}

export function Topbar({
  nodes,
  nodesLoading,
  onOpenGroups,
  onOpenSnapshots,
  onNewNode,
  onImportFile,
  onImportLegacy,
  onExportJSON,
  onExportDbeaver,
  onExportDatagrip,
  onOpenPreflightHistory,
  onOpenSettings,
  onCheckUpdate,
  updateBusy,
  updateBadge,
  updateVersion,
  themeMode,
  resolvedTheme,
  onSetThemeMode,
  onOpenGithub,
}: TopbarProps): JSX.Element {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const exportDisabled = nodesLoading || nodes.length === 0;
  const themeIcon =
    themeMode === 'system' ? (
      <Monitor size={14} className="topbar-btn-icon" aria-hidden="true" />
    ) : resolvedTheme === 'dark' ? (
      <Moon size={14} className="topbar-btn-icon" aria-hidden="true" />
    ) : (
      <Sun size={14} className="topbar-btn-icon" aria-hidden="true" />
    );

  const importItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'import-json',
      label: '导入节点 JSON',
      icon: <FileJson size={14} aria-hidden="true" />,
      title: '从导出的 JSON 导入恢复（免重输密码）',
      onSelect: () => fileRef.current?.click(),
    },
    {
      kind: 'item',
      key: 'import-legacy',
      label: '导入连接串',
      icon: <Cable size={14} aria-hidden="true" />,
      title: '从老 CLI 连接串导入节点（格式：用户名:密码@主机~库名#端口，可选 +SSH段）',
      onSelect: onImportLegacy,
    },
  ];

  const exportItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'export-json',
      label: '导出节点 JSON',
      icon: <Download size={14} aria-hidden="true" />,
      title: '一键导出全部节点 JSON（密码加密，无明文）',
      onSelect: onExportJSON,
    },
    { kind: 'separator' },
    {
      kind: 'item',
      key: 'export-dbeaver',
      label: '导出到 DBeaver',
      icon: <Database size={14} aria-hidden="true" />,
      title: '选择节点并导出为 DBeaver data-sources JSON（不迁移秘密）',
      disabled: exportDisabled,
      onSelect: onExportDbeaver,
    },
    {
      kind: 'item',
      key: 'export-datagrip',
      label: '导出到 DataGrip',
      icon: <FileCode2 size={14} aria-hidden="true" />,
      title: '选择节点并导出为 DataGrip 三件套 XML（不迁移秘密）',
      disabled: exportDisabled,
      onSelect: onExportDatagrip,
    },
  ];

  const themeItems: MenuEntry[] = [
    {
      kind: 'radio',
      key: 'theme-dark',
      label: '深色',
      icon: <Moon size={14} aria-hidden="true" />,
      checked: themeMode === 'dark',
      onSelect: () => onSetThemeMode('dark'),
    },
    {
      kind: 'radio',
      key: 'theme-light',
      label: '浅色',
      icon: <Sun size={14} aria-hidden="true" />,
      checked: themeMode === 'light',
      onSelect: () => onSetThemeMode('light'),
    },
    {
      kind: 'radio',
      key: 'theme-system',
      label: '跟随系统',
      icon: <Monitor size={14} aria-hidden="true" />,
      checked: themeMode === 'system',
      onSelect: () => onSetThemeMode('system'),
    },
  ];

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <GitCompareArrows size={18} aria-hidden="true" />
        </div>
        <div className="title">SqlDiff 桌面版</div>
        <div className="topbar-group" role="group" aria-label="常用操作">
          <button
            type="button"
            className="topbar-btn"
            onClick={onOpenGroups}
            aria-label="分组"
            title="管理节点分组与颜色"
          >
            <FolderCog size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">分组</span>
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={onOpenSnapshots}
            aria-label="快照"
            title="管理离线 Schema 快照（从节点采集结构快照，供离线/快照对比）"
          >
            <Camera size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">快照</span>
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={onNewNode}
            aria-label="新增"
            title="新增连接节点"
          >
            <Plus size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">新增</span>
          </button>
          <MenuButton
            label="导入"
            icon={<Upload size={14} className="topbar-btn-icon" aria-hidden="true" />}
            ariaLabel="导入"
            title="导入节点 JSON 或连接串"
            items={importItems}
          />
          <MenuButton
            label="导出"
            icon={<Download size={14} className="topbar-btn-icon" aria-hidden="true" />}
            ariaLabel="导出"
            title="导出节点 JSON，或导出到 DBeaver / DataGrip"
            items={exportItems}
          />
        </div>
      </div>

      <div className="topbar-right">
        <div className="topbar-group" role="group" aria-label="系统入口">
          <button
            type="button"
            className={
              updateBadge
                ? 'topbar-btn topbar-btn-update topbar-btn-update-available'
                : 'topbar-btn topbar-btn-update'
            }
            onClick={onCheckUpdate}
            disabled={updateBusy}
            aria-label="检查更新"
            title={updateButtonTitle({ busy: updateBusy, hasUpdate: updateBadge, version: updateVersion })}
          >
            <RefreshCw
              size={14}
              className={updateBusy ? 'topbar-btn-icon topbar-btn-spin' : 'topbar-btn-icon'}
              aria-hidden="true"
            />
            <span className="topbar-btn-label">{updateButtonLabel(updateBusy, updateBadge)}</span>
            {updateBadge && (
              <span className="topbar-btn-badge topbar-btn-badge-pulse" aria-hidden="true" />
            )}
          </button>
          <MenuButton
            label="主题"
            icon={themeIcon}
            ariaLabel="主题"
            title={`主题（当前：${
              themeMode === 'system'
                ? `跟随系统 · ${resolvedTheme === 'dark' ? '深色' : '浅色'}`
                : themeMode === 'dark'
                  ? '深色'
                  : '浅色'
            }）`}
            align="right"
            items={themeItems}
          />
          <button
            type="button"
            className="topbar-btn"
            onClick={onOpenGithub}
            aria-label="GitHub"
            title="打开 GitHub 仓库"
          >
            <GitFork size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">GitHub</span>
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={onOpenPreflightHistory}
            aria-label="Preflight 历史"
            title="查看历次 Preflight 报告，对比 verdict 变化 + issues 新增 / 消失 / 等级变化（同库任意两次）"
          >
            <History size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">Preflight 历史</span>
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={() => onOpenSettings()}
            aria-label="设置"
            title="设置（主题 / 配色 / 配置同步 / 更新管理 / 关于我们）"
          >
            <Settings size={14} className="topbar-btn-icon" aria-hidden="true" />
            <span className="topbar-btn-label">设置</span>
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onImportFile(f);
        }}
      />
    </header>
  );
}
