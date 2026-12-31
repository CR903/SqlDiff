# State Management

## Store Boundary

`src-renderer/store.ts` creates one Zustand store, `useDesktopStore`, with a private `DesktopState` interface. It owns domain state shared across the two panes and the async actions that talk through `SqlDiffApi`.

| State category | Current location and examples |
|---|---|
| Durable main-process data | `nodes`, `history`, refreshed by `refreshNodes` and `refreshHistory` |
| Cross-component workflow | `slotA`, `slotB`, `nodeGroups`（节点分组定义：id/name/color，renderer 持久化）, `scenarios`, `selectedScenarioIds`, `comparedScenarioIds` / `comparedScenarios`（上次对比时的场景勾选与规则快照）, `tableFilter`, `dataPairs`, `dataStatus`, comparison options |
| Result and view state | `items`, `stats`, `comparing`, progress, toast |
| Renderer-only UI state | `nodeModal`, `groupModalOpen`, `fullscreenCardKey`（任务卡全屏目标 key）, `exportTarget`, `scenarioModalOpen`, `reviewPreview`, `riskCard`（风险说明弹窗）, `compareCollapsed`（对比配置区收起/展开）, `leftCollapsed`（左侧节点库收起/展开）, `settingsOpen` / `settingsSection`（设置右侧滑出层，分类 `theme | color | sync | update | about`）, `testingId`, per-card latency, `coverageOpen`, `visibilityOpen`, `preflightHistoryOpen`, `suggestedSqlOverrides` live in `App`; form strings live in `NodeModal` / `ScenarioModal`; add-row table drafts live in `DataSection` |
| Result-integrity state | `resultSource`, `coverage`, `visibility`, `resultError` describe the cross-pane result and live in the store |
| Preflight result state | `preflightResults` (`Record<cardKey, PreflightReport>`) and `preflightRunningKey` describe per-card derived artifacts of the current comparison and live in the store; see `Preflight Panel State` |
| Derived state | `visibleNodes(...)`, `needsData`, `effectiveItems` (`items` + `suggestedSqlOverrides`), `scenarioGroups` from `buildScenarioTaskCards`, and highlighted preview HTML |

Do not promote modal fields, input drafts, or memo results into Zustand. Promote a value only when multiple regions need the same workflow state or it must survive component replacement.

Node visibility is computed by `visibleNodes`, not stored twice. The `fav` tab includes a pinned node or any node with `useCount > 0`, then sorts by use count; do not reintroduce a minimum-frequency threshold that hides newly used nodes. The `all` tab must show a new node immediately. Non-history tabs then render buckets from `groupFilteredNodes(list, nodeGroups)` in group-definition order; empty groups are omitted.

## Node Groups

- Source of truth for node group semantics is `src-core/node-groups.ts` (pure, shared): `NodeGroup { id, name, color }`, default group (`id: 'default'`, name fixed `默认分组`), 8-color palette, color normalization, stored/export parsing, reconcile/merge/upsert/remove helpers. `NodeMeta.group` continues to store the group **name** for compatibility with old `nodes.json`, old export JSON, and DBeaver/DataGrip exports; an empty, unknown, or deleted group resolves to the default group via `resolveNodeGroup`.
- Persistence uses renderer localStorage only: `sqldiff.nodeGroups.v1` (`{version:1, groups}`), try/catch; corrupted/absent config falls back to default group plus groups reconciled from current nodes' non-empty `group` names. Initial module load persists the normalized group list immediately so group ids stay stable across reloads (needed for collapse state). `refreshNodes` reconciles newly discovered node group names and persists. Never store nodes or secrets in this key.
- Group collapse is renderer-only UI state in `NodeLibrary` (`Set<string>` of group ids, persisted to `sqldiff.collapsedNodeGroups.v1` as `{version:1, ids}` via `parseCollapsedGroupIds` / `serializeCollapsedGroupIds`). Collapsing hides only the group's node cards; the header (color, name, count, chevron) remains visible and keyboard/`aria-expanded` toggles work.
- `saveNodeGroup` validates unique names/colors; renaming patches every affected node's `group` through `nodes.update` before persisting the group config (preview mode updates local nodes only), and returns an error without state change on failure. `removeNodeGroup` refuses the default group, clears affected nodes' `group` through `nodes.update`, then removes the definition so reconcile cannot resurrect it. `importNodeGroups` merges by name (same name updates color, new names append, id conflicts regenerate).
- Node JSON export (`exportDoc`) attaches the current `nodeGroups` to `ExportJSON.groups` while keeping `version: 1`; `importDoc` validates `doc.groups` before calling main IPC, merges groups on success, and tolerates old files without `groups`. Group-only import/export uses `{ kind:'sqldiff-node-groups', version:1, exportedAt, groups }` with strict parsing in the modal; invalid files must not mutate current config.
- Group colors are validated through `normalizeGroupColor` before being written to CSS variables (`--group-color`, `--a-group-color`, `--b-group-color`); they appear on node rows/group folders, A/B slots, and task-card A→B direction hints.
- Node library layout mirrors the reference screenshot: group header has rotating chevron + open/closed folder icon + name + `visible/total` count; node rows are compact with database icon, alias, and status dot (green tested-ok / amber slow / gray untested). Hover/focus reveals action buttons (star/test/edit/delete), keeps the left border in the group color at rest and draws the remaining border progressively via an SVG rounded-rect stroke (`pathLength=100`, dashoffset 100→0, clockwise: top → right → bottom → left, visually closing at the bottom-left where it joins the persistent colored left border), and opens a portaled `NodeInfoPopover` with connection details (name, URL, host, port, user, database, MySQL, group, SSH, latency, tags, use count; never secrets). Collapse still persists under `sqldiff.collapsedNodeGroups.v1`.

## Appearance and Theme

- Source of truth for theme semantics is `src-core/appearance.ts` (pure, browser-safe): `ThemeMode = 'dark' | 'light' | 'system'`, `Appearance { themeMode; accent }`, `DEFAULT_APPEARANCE = { themeMode: 'system', accent: '#3b82f6' }`, `ACCENT_PRESETS` (6 colors), `normalizeThemeMode`, `normalizeAccentColor` (`#rgb`/`#rrggbb` → lowercase `#rrggbb`, invalid falls back to default blue), `isValidAccentColor`, `parseAppearance`, `serializeAppearance`, `resolveTheme(mode, prefersDark)`, `relativeLuminance`, `pickAccentContrast` (returns `#ffffff` or `#0f172a` by WCAG contrast).
- Persistence key is `sqldiff.appearance.v1` (`{version:1, themeMode, accent}`), validated by `parseAppearance`, try/catch; corrupted/absent falls back to default. Renderer helper `src-renderer/appearance.ts` owns `APPEARANCE_KEY`, `loadAppearance`, `persistAppearance`, `systemPrefersDark`, and `applyAppearanceToDom`.
- Zustand owns `appearance: Appearance` and `systemPrefersDark: boolean` plus actions `setThemeMode`, `setAccent`, `setAppearance(next)` (for config sync / external apply; no-op and no write when unchanged), `setSystemPrefersDark`. Actions persist and call `applyAppearanceToDom`; components never touch `localStorage` or `<html>` directly.
- `applyAppearanceToDom` is the only DOM write point: sets `document.documentElement.dataset.theme = resolveTheme(...)`, `--accent-base`, `--accent-contrast` (`pickAccentContrast`), and `style.colorScheme`; user-initiated changes may add `.theme-transition` briefly (disabled under `prefers-reduced-motion`). `index.html` has an inline `<head>` script with the same resolution rules to set `data-theme` / accent vars before first paint (anti-flash); it must stay in sync with `src-core/appearance.ts`.
- `App` registers the `prefers-color-scheme: dark` `matchMedia` listener (with cleanup) and calls `applyAppearanceToDom` on startup; `system` mode reacts live to OS theme changes.

## Config Sync UI State

- Zustand owns `syncStatus: SyncStatus | null`, `syncLogs: SyncLogEntry[]`, `syncBusy` plus actions `refreshSyncStatus`, `setSyncStatus`, `testSyncConnection`, `configureSync`, `disconnectSync`, `runSync(mode, {silent})`, `clearSyncLogs`, `runStartupSync`. The panel (`sync-settings-panel.tsx`) keeps only transient form drafts; it never reads/writes localStorage and never contacts GitHub directly.
- `applySyncSnapshotToStore(snapshot, nodesChanged)` writes `nodeGroups`/`scenarios`/`selectedScenarioIds`/`appearance` (and localStorage keys) directly via `setState`/write helpers instead of public mutation actions, so applying merged results never schedules another auto-sync. When `nodesChanged` is true it must not reconcile groups with the stale `current.nodes` (the follow-up `refreshNodes()` reconciles against the merged nodes); otherwise remotely deleted groups could be resurrected.
- Auto-sync scheduling lives in module-level timers: `scheduleAutoSync` (2s debounce, 10s min interval between syncs, 30s retry backoff after error, single-flight with pending rerun). Mutating actions call `scheduleAutoSync()` after successful state changes (nodes CRUD/import/star/useCount/move, node-group save/remove/import, scenario save/enable/duplicate/remove/reset/selection, appearance changes, preflight history append). `runStartupSync()` (called 2s after mount from `App`) refreshes status and runs one silent bidirectional sync only when `configured && autoSync && !syncing`.
- `runSync` reads preflight history via IPC; if that read fails it omits `local.preflightHistory` rather than passing `[]` (an empty list would be treated as “history cleared” and could delete remote entries). The main process then falls back to its own history file.
- Sync token, passphrase, gistId, logs, and sync status are never stored in renderer localStorage; only the existing business keys (`sqldiff.appearance.v1`, node groups, scenarios, node order, etc.) are written. `App` subscribes to `api.sync.onStatus` and disposes the subscription on unmount.

- Update UI state lives in Zustand: `updateSnapshot: UpdateSnapshot | null`, `updateDialogOpen: boolean` and actions `setUpdateDialogOpen`, `setUpdateSnapshot`, `refreshUpdateState`, `checkUpdate({manual})`, `downloadUpdate`, `installUpdate`, `setUpdatePrefs`, `openReleasePage`. `App` subscribes to `window.sqldiff.update.onState` (cleanup on unmount) and calls `refreshUpdateState` on mount. Manual checks open `UpdateDialog` on `available`, toast on `not-available`/`error`; download mode auto-calls install (opens dmg) after download; ignored version only affects automatic checks. Device-level update prefs (`update-settings.json`) stay in main and are never stored in renderer localStorage or config sync.

## Scenario Configuration and Comparison Scope

- Source of truth for scene semantics is `src-core/scenario.ts` (pure, shared): scenario = name + `enabled` + rules; rule = `object` (table/column/index/view/procedure/function/data) × `action` (add/modify/drop). Disabled scenarios (`enabled: false`, missing in old storage normalizes to `true`) are hidden from the compare-scenario chip area, excluded from default selection and from `requiredScopesForScenarios`/`buildScenarioTaskCards`; `setScenarioEnabled(id, false)` also removes the id from `selectedScenarioIds` and clears per-card preflight results, while re-enabling does not auto-select. Scenario chips show a fixed-position portaled `ScenarioRulesPopover` on hover/focus (viewport-clamped, flips above when needed) listing each rule as object → action. Logical object derives from `objectType` + `aspects` (column→字段, index/primary→索引, rest→表); action derives from the statement's real action (`ADD COLUMN`→新增, `DROP COLUMN`→删除, `CHANGE/MODIFY COLUMN`→修改; index/primary ADD→新增 / DROP→删除; routines/data via `changeType`/`dml`), falling back to `changeType` when unrecognised.
- `runCompare` computes `{ scopes, includeData } = requiredScopesForScenarios(scenarios, selectedScenarioIds)`. table/column/index rules map to `table`; view/procedure/function map to themselves; data rules set `includeData = true`. It rejects when no scenario is selected or no selected scenario has rules. `DataSection` renders when `needsData` is true.
- **Task board uses the compare-time snapshot, not live selection.** At compare start `runCompare` freezes `selectedScenarioIds` and a deep copy of `scenarios` into `comparedScenarioIds` / `comparedScenarios` (success and demo paths store them; real failure clears both). After a comparison, `App` derives task cards with `buildScenarioTaskCards(effectiveItems, comparedScenarios, boardScenarioIds)` where `boardScenarioIds = selectedScenarioIds.filter(id => comparedScenarioIds.includes(id))`: deselecting a compared scenario hides it immediately, but a newly selected or newly edited scenario never shows SQL from the old compare until the user re-runs compare. When live selection/config differs from the snapshot, the board shows a notice (`task-board-notice`) telling the user to re-compare.
- Scenario persistence uses renderer localStorage only: `sqldiff.scenarios.v1` (`{version:1, scenarios}`) and `sqldiff.selectedScenarios.v1` (`{version:1, ids}`), try/catch; corrupted/absent config falls back to `defaultScenarios()`. On first run (no stored ids) `resolveSelectedScenarioIds(null, scenarios)` selects all non-data-only scenarios to preserve the old "structure-only by default" compare weight. Scenario JSON contains no secrets.
- `saveScenario` upserts by id and clears `preflightResults`/`preflightRunningKey`; newly added scenarios are appended to `selectedScenarioIds`. `removeScenario` removes the id from both lists; `duplicateScenarioById` clones with new scenario/rule ids and selects the copy; `resetScenarios` restores built-in defaults and selects all.

## Update Patterns

- Use granular selectors. `App` subscribes to individual fields/actions rather than destructuring the entire store, limiting unrelated renders.
- Use functional `set` updates when the next value depends on prior state: slot assignment, scenario toggles/persistence, pair edits, star state, and node maps in `store.ts`.
- Reset result-dependent state together. A successful/demo/failed comparison replaces `items`, `dataStatus`, `resultSource`, `coverage`, `visibility`, `resultError`, and clears `preflightResults = {}` + `preflightRunningKey = null`; successful compare also resets threshold confirmation and saves `lastCompareRequest`.
- Star and use-count updates are optimistic, then persisted best-effort through `nodes.update`. CRUD methods update the local list only after the IPC call succeeds.

## Server/Main-Process State

There is no cache library. Refresh behavior is explicit:

- `refreshNodes` is the startup/refresh action; it applies a non-empty IPC node list, while an empty result or IPC failure leaves the current/seed nodes visible;
- `refreshHistory` replaces history with the IPC list;
- `refreshDataTables` loads A/B names and creates same-name pairs;
- `runCompare` owns request state, progress subscription, result replacement, and history refresh;
- `cancelCompare` sends the main-process abort request.

Renderer localStorage holds only `sqldiff.lastCombo`, `sqldiff.scenarios.v1`, `sqldiff.selectedScenarios.v1`, `sqldiff.nodeGroups.v1`, `sqldiff.collapsedNodeGroups.v1`, and `sqldiff.appearance.v1`. Secrets, nodes, history, and diff results are never stored in localStorage.

## Task Card and Copy Invariant

- After a real/demo result, `App` derives `effectiveItems` by applying `suggestedSqlOverrides`, then `scenarioGroups = buildScenarioTaskCards(effectiveItems, scenarios, selectedScenarioIds)`. Scenarios/rules keep configured order; each rule produces one card even when it has zero matches.
- Each `TaskCard` renders `TASK_SQL_PAGE_SIZE = 30` SQL statements per page with `buildExportText` + `highlightSql`, loading the next page when `.task-sql-view` scrolls near the bottom (reset to page one when the card items change). Copy and export operate on the card's full item list (`buildExportText` sorted output), not the loaded preview. Copy is intercepted when the full text exceeds `CLIPBOARD_COPY_MAX_CHARS = 1_000_000` (via `exceedsClipboardLimit`): a confirm offers `.sql` export instead, and copy failure text points to export. DROP confirmation (via `window.confirm`) is required before copying when any item has `changeType === 'DROP'` (size interception happens first).
- Review export builds a manifest from the card's effective items with `recountStats(cardItems)`, using the last real `CompareRequest` and global `coverage`/`visibility`; it never alters the manifest schema. The preview modal shows `manifestToMarkdown`; export writes JSON + Markdown through `saveTextFiles`.
- Preflight runs on the original (non-overridden) items matched by the card rule; `PreflightSuggestions` applies overrides to `suggestedSqlOverrides` keyed by `DiffItem.id`.
- Task-card fullscreen is a renderer-only view state (`fullscreenCardKey`): `App` resolves the current card from `scenarioGroups` every render (auto-closes if the card disappears after result/scenario changes) and renders `TaskCardFullscreenModal`, which reuses the same `TaskCard` with `expanded` props and the same handlers. Do not duplicate copy/export/review/risk/preflight logic in the modal; SQL paging remains 30 statements per scroll page.

## Preview and Failure State

The seed nodes in `store.ts` and `runDemoCompare` in `demo.ts` support `npm run dev` without Electron.

`runCompare` splits its `catch` in two, and `isNoIpc` is the dividing line rather than a toast-wording branch:

- **Development / demo state** (`no-ipc`, no Electron backend): demo results are still filled in. `resultSource` becomes `'demo'` and the status bar is prefixed with `本地示例 ·`.
- **Real comparison failure** (bad credentials, connectivity, permissions, backend error): no demo fallback. `items` and `dataStatus` are cleared and `resultError` holds the `sanitizeIpcError` output; `App` renders an explicit error card instead of the task board and points the user back at the A / B node configuration.

`resultSource`, `coverage`, and `visibility` live in Zustand because they describe the cross-pane result; the coverage detail table's expanded/collapsed state is `App`-local, per the renderer-only split above. The source marker, the coverage counter, and the comparison-scope notice are permanent footer text — none depends on the 2.2s toast. When `coverage.skipped` is empty, no coverage affordance renders at all.

The comparison-scope notice follows the same permanent-footer rule, with one deliberate exception to "show nothing when the count is zero": `visibility` renders when `excluded.length > 0` **or** `reliable === false`. A `reliable: false` result must not stay silent even when nothing was excluded, because silence would imply the account's coverage was proven complete, which is exactly what could not be established. The wording changes with the flag — `reliable === false` uses the stronger 「授权范围无法确认，已按最保守范围比较」 — and the detail card leads with the number of objects actually compared. When `excluded` is empty and `reliable` is true, no affordance renders. The human intervention point is configuring the account once, not reviewing each diff; do not turn this into a per-item warning.

## Preflight Panel State

Preflight is a **per-card derived artifact of the current comparison**, not a second workflow: it answers "what would happen if we apply this card's table-level DDLs to B".

- **`preflightResults` / `preflightRunningKey` live in memory but never on disk.** Keys are task card keys (`${scenarioId}:${ruleId}`). They are cleared on every `runCompare` path (success, demo, real failure) and on scenario config mutations, so stale reports for an old compare or changed rule cannot render. Do not persist them to localStorage/nodes.json/history.json.
- **Per-card independence.** Each card has its own Preflight run, verdict (`role="status"` + `aria-live="polite"`), report export, and suggestions. `runPreflight(cardKey, cardItems)` filters to `objectType === 'table'`, refuses when none exist (toast `该任务卡无可检查的表级 DDL 项`), and stores the result under `[cardKey]`.
- **Button availability follows the real-only + table-DDL gates.** A card's Preflight button is disabled unless `resultSource === 'real'`, `lastCompareRequest` is set, not comparing, no Preflight is running, and the card contains at least one table-level DDL item. Disabled reasons are visible in the tooltip (`demo 结果不可运行 Preflight`, `Preflight 仅支持表级 DDL`, etc.). Do not hide the button; hiding would obscure a downstream capability.
- **Export is per card.** `handleExportPreflight(report)` receives the card's report and writes JSON + executive Markdown + detail Markdown via `saveTextFiles`, reporting the real directory in the toast.
