# 技术设计：主题系统、顶部栏/设置中心、配置同步与更新管理

本文是父任务的总体设计；每个子任务另有各自的 `design.md`（细化到实现步骤）。所有文件路径相对 `apps/desktop/`。

## 1. 总体结构

```text
src-core/                       # 纯逻辑（main + renderer 共享，可 Vitest 直测）
  appearance.ts                 # 主题/强调色解析、归一化、对比色计算（子任务 1）
  release.ts                    # 版本比较、Release 资产选择、更新日志归一（子任务 4）
  sync.ts                       # 同步文档 schema、校验、合并算法（子任务 3）
  types.ts                      # 既有共享领域类型（尽量不改；同步/更新类型优先放各自模块）
src-main/
  main.ts                       # 仅注册 IPC：新增 app.openExternal / sync.* / update.*
  preload.ts                    # SqlDiffApi 扩展（类型化 contract）
  secure-store.ts               # 通用本地加密 JSON 存取（复用 vault 的 safeStorage/主密钥）
  sync-*.ts                     # Gist 同步引擎、GitHub 客户端、秘密加解密（子任务 3）
  update-manager.ts             # 更新检测/下载/安装/偏好/定时器（子任务 4）
src-renderer/
  styles.css                    # 全部颜色改为 CSS 变量；:root[data-theme="light"] 覆盖
  appearance.ts                 # 浏览器侧应用主题/强调色到 <html> 的纯 helper（可选合并进 store）
  topbar.tsx                    # 顶部栏（子任务 2）
  settings-drawer.tsx           # 设置右侧滑出层（子任务 2）
  sync-settings-panel.tsx       # 配置同步面板（子任务 3）
  update-settings-panel.tsx     # 更新管理面板 + 更新提示弹窗（子任务 4）
  store.ts / App.tsx            # 组合根；新增设置抽屉/更新弹窗的本地 UI state 与动作
  index.html                    # 首帧前内联脚本应用主题，避免闪烁
tests/                          # tests/core、tests/main、tests/renderer
```

既有先例：`preflight-history.tsx` 已是独立的 renderer 组件文件，新文件沿用 kebab-case，不动既有目录约定。

## 2. 主题与配色（子任务 1）

### 2.1 CSS 变量体系

`styles.css` 顶部定义 `ThemeTokens`，`:root` 为深色（值与原硬编码一致，保证深色视觉零回归），`:root[data-theme="light"]` 覆盖浅色值；`color-scheme` 随主题设置（`dark`/`light`），让原生控件/滚动条/输入框跟随。

| Token | 用途 | 深色（现状基线） | 浅色 |
|---|---|---|---|
| `--bg` | 应用底色 | `#0b0f14` | `#f3f5f8` |
| `--bg-panel` | 卡片/面板 | `#131a23` | `#ffffff` |
| `--bg-elevated` | 次级面、按钮、浮层菜单 | `#1e293b` | `#eef2f7` |
| `--bg-hover` | 悬停行/按钮 | `#1b2534` | `#eaf2fb` |
| `--bg-selected` | 选中行 | `#1d2c46` | `#dbeafe` |
| `--bg-input` | 输入框、搜索框 | `#0b0f14` | `#ffffff` |
| `--bg-code` | SQL/代码块 | `#0f172a` | `#f6f8fa` |
| `--bg-popover` | Popover/菜单/弹窗 | `#131a23` | `#ffffff` |
| `--bg-mask` | 模态遮罩 | `rgb(0 0 0 / 60%)` | `rgb(15 23 42 / 35%)` |
| `--border` | 默认边框/分隔线 | `#232d3a` | `#dbe2ec` |
| `--border-subtle` | 行分隔线 | `#1e293b` | `#e8edf4` |
| `--border-strong` | 输入框/控件边框 | `#2a3648` | `#c7d2e0` |
| `--border-control` | 按钮/次级控件边框 | `#334155` | `#cbd5e1` |
| `--text` | 正文 | `#e6edf3` | `#1e293b` |
| `--text-strong` | 强调文字、选中文字 | `#ffffff` | `#0f172a` |
| `--text-muted` | 次要文字 | `#94a3b8` | `#516173` |
| `--text-dim` | 弱文字/占位 | `#64748b` | `#66758a` |
| `--text-faint` | 最弱文字/图标 | `#475569` | `#8b97a8` |
| `--accent-base` | 用户强调色（JS 写入行内 CSS 变量） | 默认 `#3b82f6` | 同左 |
| `--accent` | 强调色 | `var(--accent-base)` | 同左 |
| `--accent-hover` | 强调色悬停 | `color-mix(in srgb, var(--accent-base) 82%, #ffffff)` | `color-mix(in srgb, var(--accent-base) 82%, #000000)` |
| `--accent-strong` | 强调文字（链接等） | `color-mix(in srgb, var(--accent-base) 72%, #ffffff)` | `color-mix(in srgb, var(--accent-base) 82%, #000000)` |
| `--accent-contrast` | 强调色上的文字（JS 按亮度写入 `#fff`/`#0f172a`） | `#ffffff` | 动态 |
| `--accent-soft` | 选中背景/柔和填充 | `color-mix(in srgb, var(--accent-base) 22%, transparent)` | `color-mix(in srgb, var(--accent-base) 14%, transparent)` |
| `--accent-ring` | 焦点环 | `color-mix(in srgb, var(--accent-base) 65%, transparent)` | 同左 |
| `--success` / `--success-bg` / `--success-text` | 成功语义 | `#34d399` / `#14532d33` / `#86efac` | `#16a34a` / `#dcfce7` / `#166534` |
| `--warning` / `--warning-bg` / `--warning-text` | 警告语义 | `#fbbf24` / `#713f1233` / `#fcd34d` | `#b45309` / `#fef3c7` / `#92400e` |
| `--danger` / `--danger-bg` / `--danger-text` | 危险语义 | `#f87171` / `#7f1d1d33` / `#fca5a5` | `#dc2626` / `#fee2e2` / `#b91c1c` |
| `--badge-create-bg/-text` | 新增徽标 | `#14532d` / `#86efac` | `#dcfce7` / `#166534` |
| `--badge-drop-bg/-text` | 删除徽标 | `#7f1d1d` / `#fca5a5` | `#fee2e2` / `#b91c1c` |
| `--badge-change-bg/-text` | 修改徽标 | `#78350f` / `#fcd34d` | `#fef3c7` / `#92400e` |
| `--badge-object-bg/-text/-border` | 对象徽标 | `#1e293b` / `#93c5fd` / `#334155` | `#e8eef7` / `#1e40af` / `#cbd5e1` |
| `--tok-kw/-str/-num/-cmt` | SQL 高亮 | `#c792ea` / `#9ece6a` / `#ff9e64` / `#5b6b7f` | `#7c3aed` / `#15803d` / `#c2410c` / `#6b7280` |
| `--scrollbar-track` / `--scrollbar-thumb` / `--scrollbar-thumb-hover` | 滚动条 | `#0b0f14` / `#2a3648` / `var(--accent)` | `#f3f5f8` / `#c7d2e0` / `var(--accent)` |
| `--shadow-sm` / `--shadow-md` / `--shadow-lg` | 弹窗/Popover 阴影 | `rgb(0 0 0 / 30% / 45% / 55%)` | `rgb(15 23 42 / 10% / 14% / 18%)` |
| `--gradient-toggle` | 折叠/展开圆弧按钮渐变 | `linear-gradient(180deg, #1e293b, #131a23)` 等 | 对应浅色 `#eef2f7 → #ffffff` |
| `--verdict-pass/warn/block/unknown-*` | Preflight verdict | 现状浅底四色（保留） | 保留（必要时降低饱和度/加深边框，保持对比度 ≥ 4.5） |

规则：
- 迁移只做「字面量 → token」替换，不重排选择器、不改布局数值；深色基线做一次截图对比确认无视觉回归。
- 分组色（`--group-color` 等）为动态色保持不变；其圆环/描边基底使用 `--border-control`。
- 品牌 logo 渐变保留（不随强调色变化）；`品牌` 之外的 `#3b82f6/#2563eb/#60a5fa/#93c5fd` 等主色全部改走 `--accent*`。
- 预检 verdict 浅底徽标在浅色主题下若对比不足，用 `--verdict-*` token 微调（不改 DOM）。
- 过渡：切换主题时 `<html>` 临时加 `.theme-transition` 0.25s 颜色过渡，切换结束移除；`prefers-reduced-motion: reduce` 下禁用。

### 2.2 外观核心与渲染层

`src-core/appearance.ts`（纯逻辑）：

```ts
export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';
export interface Appearance { themeMode: ThemeMode; accent: string } // accent: #rrggbb 小写
export const DEFAULT_APPEARANCE: Appearance = { themeMode: 'system', accent: '#3b82f6' };
export const ACCENT_PRESETS: ReadonlyArray<{ id: string; label: string; color: string }>;
export function normalizeThemeMode(raw: unknown): ThemeMode;
export function normalizeAccentColor(raw: unknown): string; // 非法回退默认蓝
export function parseAppearance(raw: string | null): Appearance; // 损坏/缺席回退默认
export function serializeAppearance(a: Appearance): string;
export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme;
export function pickAccentContrast(accent: string): '#ffffff' | '#0f172a'; // WCAG 相对亮度
```

应用层：
- localStorage key：`sqldiff.appearance.v1`，内容 `{version:1, themeMode, accent}`。
- Zustand `store.ts` 新增 `appearance: Appearance`、`setThemeMode(mode)`、`setAccent(accent)`、`setAppearance(next)`（同步合并/外部应用用）；`saveAppearance(next)` = set store + localStorage + `applyAppearanceToDom(next)`。
- `applyAppearanceToDom`：`document.documentElement.dataset.theme = resolved`；`style.setProperty('--accent-base', accent)`；`style.setProperty('--accent-contrast', pickAccentContrast(accent))`；`style.colorScheme = resolved`。
- `App` 的 effect 监听 `window.matchMedia('(prefers-color-scheme: dark)')` change，在 `themeMode === 'system'` 时重新应用 DOM（store 的 resolved 值也随之更新，用于设置页展示）。
- 首帧防闪：`index.html` 的 `<head>` 内联脚本按同样规则读取 `sqldiff.appearance.v1` 并写 `document.documentElement.dataset.theme`；脚本必须 try/catch，与 `resolveTheme` 规则保持一致（仅用 `matchMedia('(prefers-color-scheme: dark)').matches`）。
- 设置页/顶部菜单只调用 store action，不直接写 localStorage。
- 配置同步应用外观时调用 `setAppearance`（不触发额外自动同步回环：同步引擎应用合并结果时置 suppress 标记或对比后无变化不触发）。

### 2.3 浅色适配范围

所有含颜色字面量的选择器（styles.css 全部 ~80 处）：布局/卡片/按钮/输入/徽标/危险/警告/成功/Preflight verdict/弹窗/遮罩/toast/Popover/节点库/任务卡/全屏/分组/设置抽屉/更新弹窗。验收用「两主题 × 关键页面清单」截图 + 计算样式抽查（背景/前景/边框 token 命中、无残留硬编码深色）。

## 3. 顶部栏与设置抽屉（子任务 2）

### 3.1 顶部栏组件

`src-renderer/topbar.tsx` 导出 `Topbar`：

```ts
interface TopbarProps {
  nodes: NodeMeta[];
  nodesLoading: boolean;
  onOpenGroups: () => void;
  onNewNode: () => void;
  onImportFile: (file: File) => void;      // 现 NodeLibrary 内部 file input 上提
  onImportLegacy: () => void;
  onExportJSON: () => void;                // 原 handleExport
  onExportDbeaver: () => void;             // setExportTarget('dbeaver')
  onExportDatagrip: () => void;            // setExportTarget('datagrip')
  onOpenPreflightHistory: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  onCheckUpdate: () => void;
  updateBusy: boolean;                     // 检查中/有可用更新提示点
  updateBadge: boolean;
  themeMode: ThemeMode;
  onSetThemeMode: (mode: ThemeMode) => void;
  onOpenGithub: () => void;
}
```

- 布局：`<header class="topbar"><div class="topbar-left">brand + title + 操作组</div><div class="topbar-right">系统组</div></header>`；两个按钮组用 `.topbar-group` + 组间分隔线，模仿参考图「左操作 / 右系统」的层级，取消原「深色智能化」文案；`⌘/Ctrl+Enter 对比` 提示放对比按钮 `title`（或保留为右侧弱提示，若挤压则删除）。
- 下拉菜单：通用本地组件 `MenuButton`（放 `topbar.tsx` 或 `src-renderer/menu.tsx`）：`aria-haspopup="menu"`、`aria-expanded`、菜单 `role="menu"`/`role="menuitem"`、外点/Esc 关闭、键盘上下选择可选。导入/导出/主题三个菜单共用。
- 导入菜单项：导入节点 JSON（触发隐藏 `<input type=file accept="application/json,.json">` → `onImportFile`）、导入连接串（`onImportLegacy`）。
- 导出菜单项：导出节点 JSON、导出到 DBeaver（`nodesLoading || nodes.length===0` 时 disabled）、导出到 DataGrip（同 disabled 条件）。
- 主题菜单：深色 / 浅色 / 跟随系统，当前项 `role="menuitemradio" aria-checked`。
- 右侧：检查更新（`RefreshCw` 图标，busy 时旋转；有更新时显示小圆点）、主题（`Sun`/`Moon`/`Monitor` 随解析主题切换）、GitHub（`Github` 图标 → `api.app.openExternal('https://github.com/CR903/SqlDiff')`）、Preflight 历史（`History` 图标 + 文字）、设置（`Settings` 图标）。全部 icon+文字样式参考图；最小窗口宽度不足时隐藏文字只留图标（CSS 容器/媒体查询由窗口宽度决定）。
- 节点库移除 `.pane-head-actions`（分组/新增）与 `.lib-tools`（导出/DBeaver/DataGrip/导入/连串 + 隐藏 input）；`NodeLibrary` props 中对应回调可删除（同步更新 App 调用与测试）。节点 httpx hover 操作、搜索、Tab、折叠不变。

### 3.2 设置抽屉

`src-renderer/settings-drawer.tsx`：

```ts
export type SettingsSection = 'theme' | 'color' | 'sync' | 'update' | 'about';
interface SettingsDrawerProps {
  open: boolean;
  section: SettingsSection;
  onSectionChange: (s: SettingsSection) => void;
  onClose: () => void;
  appearance: Appearance;
  resolvedTheme: ResolvedTheme;
  onSetThemeMode: (m: ThemeMode) => void;
  onSetAccent: (hex: string) => void;
  onOpenNodeGroups: () => void;
  version: string | null;
  syncPanel: ReactNode;   // 子任务 3 注入 <SyncSettingsPanel/>
  updatePanel: ReactNode; // 子任务 4 注入 <UpdateSettingsPanel/>
  onOpenExternal: (url: string) => void;
}
```

- App 本地状态：`settingsOpen: boolean`、`settingsSection: SettingsSection`；`onOpenSettings(section='theme')`。打开时 `history`? 不涉及路由。
- 结构：遮罩 `.settings-mask`（点击关闭）+ 右侧 `<aside class="settings-drawer" role="dialog" aria-modal="true" aria-label="设置">`；头部标题 + 关闭按钮；主体 `.settings-body` = 左侧 `.settings-nav`（5 个按钮，`aria-current`/`aria-selected`）+ 右侧 `.settings-panel`（独立滚动）。宽约 `min(760px, 96vw)`，滑入动画 0.28s 缓动，遮罩淡入。Esc 监听（打开时挂 window keydown，卸载清理）。
- 主题页：三选单选（`name="theme-mode"` radio）+ 当前生效说明（`跟随系统（当前：浅色）`）。配色页：6 预设色块按钮（`aria-label` + `aria-pressed`）+ `<input type="color">` + hex 文本输入（校验 `^#[0-9a-fA-F]{6}$`，非法提示并保持原值）+ 恢复默认（蓝）+ 「节点分组颜色」按钮 → `onOpenNodeGroups()`（保持设置抽屉打开或先关闭：关闭抽屉再开分组弹窗，避免层叠；实现为调用方 `setGroupModalOpen(true)` 并保持抽屉在底层，z-index 低于分组弹窗 + 关闭抽屉可选；二选一，默认：打开分组管理时先关闭设置抽屉）。
- 关于我们页：logo（`GitCompareArrows`）、`SqlDiff 桌面版`、版本 `v{version}`、简介、GitHub 仓库按钮、问题反馈按钮（`.../issues`）、许可说明（Electron / React / Zustand / lucide-react / mysql2 / ssh2 / sql-formatter，注明各开源许可）、`© 2026 SqlDiff`。外链点击走 `onOpenExternal`。
- 主进程新增 IPC：`app.openExternal(url)`：仅允许 `https` 且 `hostname === 'github.com'` 且 pathname 以 `/CR903/SqlDiff` 开头（含 releases/issues）；不合法抛错/返回 false；用 `shell.openExternal`。preload `app.openExternal: (url: string) => Promise<boolean>`。

## 4. 配置同步（子任务 3）

### 4.1 同步文档与合并

`src-core/sync.ts`（纯逻辑）：

```ts
export const SYNC_SCHEMA = 'sqldiff-sync';
export const SYNC_VERSION = 1;
export type SyncCollection = 'nodes' | 'nodeGroups' | 'scenarios' | 'selectedScenarios' | 'appearance' | 'preflightHistory' | 'secrets';
export interface SyncEntry<T = unknown> { updatedAt: string; value?: T; deleted?: true }
export type SyncCollections = { [K in SyncCollection]?: Record<string, SyncEntry> };
export interface SyncDocument { schema: typeof SYNC_SCHEMA; version: number; deviceId: string; generatedAt: string; collections: SyncCollections }
export function parseSyncDocument(raw: unknown): SyncDocument; // 严格校验，坏数据抛可读错误
export function serializeSyncDocument(doc: SyncDocument): string;
export function mergeSyncDocuments(local: SyncDocument, remote: SyncDocument, enabled: SyncItemFlags): SyncDocument;
export function pruneTombstones(doc: SyncDocument, nowMs: number, maxAgeDays = 30): SyncDocument;
export function countChanges(local: SyncDocument, merged: SyncDocument): { pushed: number; pulled: number; conflicts: number };
```

合并规则：
- 对每个启用集合的每个 id，取 `updatedAt` 更晚的 entry（ISO 时间比较；相同则取远端/`remote` 的 entry，保证多端收敛）；`deleted: true` 是 tombstone（保留 30 天，之后 `pruneTombstones` 清理）。
- 未启用的集合不参与合并、推送时保留远端已有内容（读取远端文档 → 只替换启用集合 → 整体 PATCH），避免关闭某同步项导致远端数据被删。
- `nodes` 条目 value = `NodeMeta`（不含秘密）；`nodeGroups` = `NodeGroup`；`scenarios` = `Scenario`；`selectedScenarios` 单条目 id `'current'` value = `string[]`；`appearance` 单条目 id `'current'` value = `Appearance`；`preflightHistory` = `PreflightHistoryEntry`；`secrets` 单条目 id `'current'` value = 口令加密块 `{ enc:'aes-256-gcm', kdf:'pbkdf2-sha256', iterations:310000, salt, iv, data }`。

### 4.2 时间戳与指纹（主进程 `sync-state.json`）

- 主进程持有 `sync-state.json`：`{version:1, deviceId, fingerprints: Record<collection, Record<id, {hash, updatedAt}>>, logs: SyncLogEntry[]}`；`deviceId` 首次生成 uuid。
- 每次同步前，主进程根据「本地快照」（主进程侧 nodes / preflightHistory / secrets + 渲染层传入的 nodeGroups/scenarios/selectedScenarioIds/appearance，经 IPC `sync.run({local})`）为每个条目算指纹（`sha256(canonicalJson(value))`）；指纹变化 → `updatedAt = now`；无变化沿用已记录 `updatedAt`；本地消失的 id 基于旧指纹生成 tombstone（`deleted:true, updatedAt: now`）；新 id → `updatedAt = now`。
- 远端文档缺失或无该条目时，本地条目即为新增（push）。
- 首次绑定已有远端：以「本地空则取远端、双方都有则按指纹/时间合并」；本地条目无历史时间时视为 `updatedAt = now`（会覆盖远端同名条目——首次配置前提示用户先选择方向？简化：首次绑定执行一次双向合并，合并前把远端拉回合并；本地有冲突的条目以 `updatedAt` 新者为准并在日志中记录 conflicts）。
- 应用合并结果：主进程写回 `nodes.json`、秘密（若启用且解密成功）、`preflight-history`，并更新指纹；返回 `snapshot`（nodeGroups/scenarios/selectedScenarioIds/appearance/preflightHistory）给渲染层，渲染层 `setAppearance` / 写 localStorage / 刷新 nodes 与 preflightHistory。
- 日志 `SyncLogEntry { at, action: 'push'|'pull'|'merge'|'connect'|'disconnect'|'error', summary, error? }`，最多 100 条；任何日志不写 token、口令、秘密明文。
- 自动同步：渲染层在配置变更后调用 store 内的 `scheduleSync()`（防抖 2s，单飞锁，失败退避 30s，最小间隔 10s）；应用启动后延迟 2s 执行一次；依赖 `SyncStatus.autoSync && configured`。节点变更、分组、场景、外观、Preflight 历史追加均触发。手动同步（双向/上传/下载）立即执行并显示结果。

### 4.3 主进程模块与安全存储

- `src-main/secure-store.ts`：`loadSecureJson<T>(dir, name, safeStorage)` / `saveSecureJson(dir, name, value, safeStorage)`：优先 safeStorage 加密整段 JSON 存 `<name>.enc`，否则 AES-256-GCM 主密钥（复用 `vault.ts` 的 `loadOrCreateMasterKey` / `aesGcmEncrypt` / `aesGcmDecrypt`）存 `<name>.json`（0600）；提供 `deleteSecureJson`。不引入新加密实现。
- `sync-config.json`（加密存储）：`{version:1, token, gistId?, login?, autoSync, items: SyncItemFlags, passphrase?}`；`passphrase` 仅在用户勾选秘密同步时保存（可选「记住口令」开关，默认记住；也可选择不记住每次同步提示输入——实现为记住并在设置页可清除）。
- `sync-github.ts`（注入 `fetchFn` 便于测试）：`getUser(token)`、`getGist(token, gistId)`、`createGist(token, doc)`（`public:false`, description `SqlDiff sync config`, files `{ 'sqldiff-sync.json': { content } }`）、`updateGist(token, gistId, doc)`、错误映射（401 token 无效/过期、403 权限不足或限流、404 Gist 不存在、网络错误）。
- `sync-crypto.ts`：`deriveKey(passphrase, salt, iterations)`（`crypto.pbkdf2Sync(passphrase, salt, iterations, 32, 'sha256')`）、`encryptSecrets(payload, passphrase)`、`decryptSecrets(block, passphrase)`（AES-256-GCM，新随机 salt 16B + iv 12B，tag 附尾；解密失败抛「同步口令错误或加密数据损坏」）。仅 Node 侧，Vitest 直测。
- `sync-manager.ts`：组合状态、配置、同步执行（读远端→合并→写远端（如需要）→应用本地）、日志、`sync.status` 事件推送给 renderer。
- IPC（`preload.ts` 新增 `api.sync`）：

```ts
interface SyncLocalSnapshot { nodeGroups: NodeGroup[]; scenarios: Scenario[]; selectedScenarioIds: string[]; appearance: Appearance; preflightHistory: PreflightHistoryEntry[]; }
interface SyncItemFlags { nodes: boolean; nodeGroups: boolean; scenarios: boolean; appearance: boolean; preflightHistory: boolean; secrets: boolean; }
interface SyncStatus { configured: boolean; hasToken: boolean; login?: string; gistId?: string; autoSync: boolean; items: SyncItemFlags; hasPassphrase: boolean; syncing: boolean; lastSyncAt?: string; lastError?: string; }
interface SyncConfigureInput { token?: string; gistId?: string; autoSync?: boolean; items?: SyncItemFlags; passphrase?: string | null; } // token 缺省=保留原值；''=清除
interface SyncRunInput { mode: 'bidirectional' | 'push' | 'pull'; local: SyncLocalSnapshot }
interface SyncRunResult { status: SyncStatus; snapshot: SyncLocalSnapshot; nodesChanged: boolean; summary: { pushed: number; pulled: number; conflicts: number }; message: string }
api.sync = {
  status(): Promise<SyncStatus>;
  testConnection(input?: { token?: string; gistId?: string }): Promise<{ ok: boolean; login?: string; gistId?: string; message: string }>;
  configure(input: SyncConfigureInput): Promise<SyncStatus>;
  disconnect(): Promise<void>;
  run(input: SyncRunInput): Promise<SyncRunResult>;
  logs(): Promise<SyncLogEntry[]>;
  clearLogs(): Promise<void>;
  onStatus(cb: (s: SyncStatus) => void): () => void; // 主进程 'sync.status' 推送 syncing/lastSyncAt/lastError
};
```

- 同步配置页（`sync-settings-panel.tsx`）：PAT 输入（password 类型，已保存时占位显示 `已保存（••••）`，不显示明文；可替换/清除）、Gist ID 输入（可选，留空自动创建/使用已绑定）、「测试连接」、登录名显示、同步项复选框（节点与分组默认开；场景默认开；界面偏好默认开；Preflight 历史默认关；节点秘密默认关，勾选后展开同步口令输入）、自动同步开关、状态区（上次同步/进行中/错误）、按钮：立即同步（双向）、上传到云端（二次确认「将用本地覆盖云端」）、从云端下载（二次确认「将用云端覆盖本地」）、断开连接（二次确认，只清除本地配置与绑定）、日志列表（最近 20 条）+ 清空日志。
- 安全边界：token 只在 renderer 输入一次经 IPC 传主进程，回传状态只给 `hasToken/login`；日志/错误文本经 `sanitizeIpcError` 且不含 token；Gist 内容永不放秘密明文；`sync.run` 的 `local` snapshot 不含任何秘密（秘密由主进程直接从 Vault 读写并按口令加密）。
- 版本兼容：`parseSyncDocument` 拒绝未知 schema；`version > 1` 提示「请升级 SqlDiff 后再同步」，`version < 1` 尝试迁移或报错（本次仅 v1）。

## 5. 检查更新与更新管理（子任务 4）

### 5.1 纯逻辑与更新源

`src-core/release.ts`：
```ts
export interface ReleaseAsset { name: string; browser_download_url: string; size?: number }
export interface ReleaseInfo { version: string; tagName: string; name?: string; notes: string; htmlUrl: string; publishedAt?: string; assets: ReleaseAsset[] }
export function parseVersion(raw: string): number[];         // 去 v 前缀，取 x.y.z（忽略预发布标签用于比较）
export function isNewerVersion(candidate: string, current: string): boolean;
export function parseGithubRelease(raw: unknown): ReleaseInfo; // 校验字段，提取 body/name/tag_name/assets
export function pickReleaseAsset(info: ReleaseInfo, platform: 'win'|'mac'|'other', arch: 'x64'|'arm64'|'other'): ReleaseAsset | null;
```
- 资产选择：win → 名称含 `.exe`；mac → 名称含 `.dmg` 且匹配 `arm64`/`x64`（按 `process.arch`，无匹配则取任一 dmg 并提示架构）；不区分大小写。
- 更新源：`https://api.github.com/repos/CR903/SqlDiff/releases/latest`（无 token；未认证限流 60 次/小时，足够 24h 自动检查 + 手动检查）；发布页 `https://github.com/CR903/SqlDiff/releases/latest`。

### 5.2 主进程 `update-manager.ts`

- 状态机：`UpdateState = { phase:'idle'|'checking'|'available'|'not-available'|'downloading'|'downloaded'|'error'; info?: ReleaseInfo; currentVersion: string; progress?: { percent: number; transferred: number; total: number }; error?: string; mode: 'updater'|'download'|'dev'; checkedAt?: string }`。
- 偏好 `update-settings.json`（明文 JSON，位于 userData；设备级）：`{version:1, autoCheck:true, ignoredVersion:null, lastCheckedAt:null}`。
- 模式判定：
  - `updater`：`app.isPackaged && (process.platform === 'win32' || (process.platform === 'darwin' && isMacSigned()))`。`isMacSigned()` 通过 `execFileSync('codesign', ['-dv', '--verbose=2', process.execPath])` 输出含 `Authority=Developer ID Application` 判定；注入 exec 便于测试；出错返回 false。
  - `download`：`process.platform === 'darwin'` 且非 updater（未签名/开发），检测走 GitHub API；点击下载 → 主进程下载 `.dmg` 到 `app.getPath('downloads')`（流式写文件 + 进度事件），完成后 `shell.openPath(file)` 并由 renderer 提示「已打开安装包，请拖入 Applications 覆盖」。
  - `dev`：`!app.isPackaged`（开发模式）也走 GitHub API 检测，但下载/安装禁用，只提供打开发布页。
- `updater` 模式：`autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = false`；`checkForUpdates()` → `update-available` 得 version/releaseNotes；`downloadUpdate()` → `download-progress`；`quitAndInstall()`。electron-updater 抛错或 feed 不可用（如未配置 publish / 401）时记录日志并降级到 GitHub API 检测（结果 mode='download' 或 'dev'）。
- 定时：启用 `autoCheck` 时启动后延迟 10s 检查一次，之后每 24h；手动检查不受 ignoredVersion 限制，自动检查若 `version === ignoredVersion` 则静默视为 not-available。
- 事件：`webContents.send('update.state', state)`（只发给主窗口；subscribe 通过 preload `update.onState`）；每次状态变更推送。
- IPC（`api.update`）：
```ts
interface UpdatePrefs { autoCheck: boolean; ignoredVersion: string | null }
interface UpdateSnapshot { state: UpdateState; prefs: UpdatePrefs; platform: NodeJS.Platform; mode: 'updater'|'download'|'dev' }
api.update = {
  getState(): Promise<UpdateSnapshot>;
  check(input: { manual: boolean }): Promise<UpdateSnapshot>;
  download(): Promise<UpdateSnapshot>;
  install(): Promise<boolean>;            // quitAndInstall（updater）或 openPath(downloadedFile)；dev 返回 false
  setPrefs(patch: Partial<UpdatePrefs>): Promise<UpdatePrefs>;
  openRelease(): Promise<boolean>;        // 打开发布页（shell.openExternal）
  onState(cb: (snap: UpdateSnapshot) => void): () => void;
};
```
- 下载实现：使用 Electron `net.fetch(url)` 或 Node `https` 跟随重定向（GitHub release 资产 302 到 objects.githubusercontent.com），写临时文件 `.download` 后重命名为 `SqlDiff-<version>-<arch>.dmg`/`.exe`；只允许 `https://github.com/`、`https://api.github.com/`、`https://objects.githubusercontent.com/`、`https://release-assets.githubusercontent.com/`；拒绝其他 host。`install()` 在下载模式调用 `shell.openPath(file)`；在 updater 模式调用 `autoUpdater.quitAndInstall()`。
- 更新提示弹窗（`update-settings-panel.tsx` 内或 `update-dialog.tsx`）：显示版本号、发布日期、更新日志（纯文本/简单排版，不渲染 HTML）、发布页链接、主按钮（下载并安装 / 打开当前安装包 / 开发环境：打开发布页）、次要「忽略此版本」、关闭。顶部栏「检查更新」按钮触发 `check({manual:true})`；检查中禁用并旋转图标；完成 not-available → toast「已是最新版本」；available → 打开弹窗；error → toast 可读原因。
- 更新管理面板：当前版本、平台/更新方式说明（自动更新 / 下载 dmg / 开发模式）、自动检查开关、检查更新按钮、上次检查时间、当前状态与进度、下载/安装按钮、忽略的版本（可取消忽略）、更新日志与发布页链接。
- 发布配套：
  - `electron-builder.yml` 增加 `publish: { provider: github, owner: CR903, repo: SqlDiff }`；`artifactName` 保持可被 `pickReleaseAsset` 识别（含 version 与 arch 的默认名即可，实现时实测确认）。
  - 新增 `.github/workflows/release.yml`：on push tag `v*`，两个 job（windows-latest、macos-latest）：setup-node 20 → `npm ci`（working-directory apps/desktop）→ `npm run build` → `npx electron-builder --publish always`（env `GH_TOKEN: secrets.GITHUB_TOKEN`，mac 设 `CSC_IDENTITY_AUTO_DISCOVERY=false`）；上传 `release/` 产物到 Draft Release。
  - 本地发布说明：`npm version patch` + tag + push（或手动 `npm run pack` 后上传）。
- 测试：`tests/core/release.test.ts`（semver、资产选择、解析、非法输入）；`tests/main/update-manager.test.ts`（注入 fake fetch/exec/autoUpdater/shell，覆盖检测、忽略版本、降级、预检错误）；renderer 面板纯 helper（如格式化进度）可加小测试；更新提示与设置面板交互用无头/Electron CDP 或 mock IPC 的浏览器 smoke 验证。

## 6. IPC 与 preload 汇总

| API | 通道 | 说明 |
|---|---|---|
| `app.openExternal(url)` | `app.open-external` | 白名单 `https://github.com/CR903/SqlDiff*`；`shell.openExternal` |
| `sync.status/testConnection/configure/disconnect/run/logs/clearLogs` | `sync.*` | 见 §4.3 |
| `sync.status` 推送 | `sync.status` | 主进程 → renderer |
| `update.getState/check/download/install/setPrefs/openRelease` | `update.*` | 见 §5.2 |
| `update.state` 推送 | `update.state` | 主进程 → renderer |

更新 `src-main/preload.ts` 的 `SqlDiffApi` 与 `window.sqldiff` 类型；`store.ts` 增加对应状态/动作（`syncStatus`、`updateSnapshot` 可放 store 或基于 `useState` + 订阅的本地 hook——跨顶部栏/设置/更新弹窗共享，放 store 更一致；IPC 订阅在 `App` 根 effect 中注册并清理）。

## 7. 兼容性与风险

- 既有 localStorage 数据（`sqldiff.scenarios.v1` 等）不受影响；新增 `sqldiff.appearance.v1`。旧版本读到新 key 会忽略。主题默认「跟随系统」可能让老用户首次升级时按系统变为浅色——属于需求方确认的行为。
- 深色主题视觉零回归是硬约束：迁移 token 时保留原值，并跑深色截图对比。
- 浅色主题中语义色/verdict/徽标对比度风险：通过 token 专门校验；不满足时加深前景色。
- 自动同步写冲突/无限循环：同步应用结果时渲染层需抑制一次自动同步（对比 hash 无变化即不触发）；`sync.run` 单飞 + 防抖；远端 `PATCH` 仅在合并结果与远端不同才执行。
- Gist 限流/断网：自动同步失败只记日志与状态，不弹阻塞错误、不丢本地数据。
- electron-updater 在未签名包上不可用：按平台降级到 GitHub Release API + 下载 dmg；Windows 无签名安装包首次运行 SmartScreen 提示无法避免，文档说明。
- `electron-updater` 为新增运行时依赖，仅 main 引用；renderer 不得 import。

## 8. 回滚与降级

- 4 个子任务彼此文件范围基本独立，可按子任务 revert。
- 主题：若浅色样式有遗漏，`data-theme` 缺省/移除即回到深色变量；`parseAppearance` 失败回退默认。
- 同步：`disconnect` 清本地配置不影响本地数据；关闭自动同步可完全停用；Gist 远端可手动备份（导出可见 JSON）。
- 更新：自动检查关闭后无任何网络请求；检查失败不阻塞启动；开发环境/未打包走只读检测 + 打开发布页。
