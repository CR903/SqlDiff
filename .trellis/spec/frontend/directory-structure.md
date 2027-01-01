# Renderer Directory Structure

## Current Layout

```text
apps/desktop/
├── index.html                         # Vite HTML entry
├── src-renderer/
│   ├── main.tsx                       # React root and StrictMode
│   ├── App.tsx                        # App composition plus local components
│   ├── store.ts                       # single Zustand store and async actions
│   ├── sql.ts                         # format/highlight/copy/download helpers
│   ├── node-filter.ts                 # pure left-panel filtering
│   ├── appearance.ts                  # theme/accent localStorage + DOM apply helpers
│   ├── topbar.tsx                     # Topbar (left action group / right system group) + MenuButton
│   ├── settings-drawer.tsx            # right-side settings drawer + theme/color/about panels
│   ├── snapshot-modal.tsx              # P1-2 snapshot management modal (list/create/rename/delete/import/export)
│   ├── sync-settings-panel.tsx        # Settings · config sync panel (GitHub Gist)
│   ├── update-text.ts                 # pure update status/mode/progress text helpers
│   ├── update-settings-panel.tsx      # Settings · update panel + UpdateDialog
│   ├── demo.ts                        # no-IPC comparison fixture
│   ├── styles.css                     # global desktop styles with theme tokens
│   └── vite-env.d.ts
├── tests/renderer/                    # *.test.ts for src-renderer
├── src-core/                          # domain logic/types shared with main（含 scenario.ts / node-groups.ts）
└── src-main/preload.ts                # typed contextBridge API and renderer-facing inputs
```

There is intentionally no `pages/`, `routes/`, `components/`, `hooks/`, or CSS-module tree. Most named components live together in `src-renderer/App.tsx`: `NodeLibrary`, `NodeCard`, `HistoryRow`, `NodeGroupModal`, `Slot`, `CompareSlots`, `ScenarioModal`, `ScenarioTaskBoard`, `TaskCard`, `TaskCardFullscreenModal`, `ReviewPreviewModal`, `PreflightSuggestions`, `DataOptionsInputs`, `DataSection`, `ExportModal`, `NodeModal`, `LegacyImportModal`, and `PreflightHistoryModal`. Independent large surfaces live in their own kebab-case files in `src-renderer/`: `preflight-history.tsx` (`PreflightHistoryModal`), `topbar.tsx` (`Topbar`, `MenuButton`), and `settings-drawer.tsx` (`SettingsDrawer`, `SettingsSection` panels). Scenario semantics live in `src-core/scenario.ts`, node group semantics live in `src-core/node-groups.ts`, and theme semantics live in `src-core/appearance.ts`; all are shared with core tests.

## Placement Rules

- `main.tsx` owns only mounting and global stylesheet import. Keep startup side effects in `App` or store actions, not the React root bootstrap.
- `App.tsx` is the current composition boundary. It selects shared state, derives the visible diff list, and passes data/callbacks to local components. A component that needs a large independent state machine may justify a new file, but no such split currently establishes a directory convention.
- `store.ts` owns shared domain state and IPC side effects. Do not call `window.sqldiff` independently from several presentational components for the same resource; route refresh/mutation through store actions as `refreshNodes`, `refreshDataTables`, and `runCompare` do.
- `src-core/appearance.ts` holds theme/accent pure logic (mode/accent normalization, storage parsing, theme resolution, WCAG contrast color) and `tests/core/appearance.test.ts` covers invalid values, short/case hex, contrast color, and corrupted storage. `src-renderer/appearance.ts` holds `APPEARANCE_KEY = 'sqldiff.appearance.v1'` and DOM apply helpers, covered by `tests/renderer/appearance.test.ts` (load/persist, store actions, DOM properties). Keep the `index.html` anti-flash inline script synchronized with `src-core/appearance.ts` when changing normalization or contrast rules.
- `node-filter.ts` and the pure highlighter/export helpers in `sql.ts` are renderer-local; `tests/renderer/sql.test.ts` directly tests `highlightSql` and `buildExportText`. Move logic to `src-core` when it must be shared by main and renderer, as with `compare-filter.ts`, `node-groups.ts`, and `appearance.ts`; `ipc-error.ts` is a pure renderer-facing helper kept browser-safe in `src-core`.
- `demo.ts` is preview/fallback data, not a mock server. It calls the real `compareRun` core with in-memory metadata.
- `styles.css` contains global class names used by JSX. There is no CSS Modules or utility CSS framework in the production renderer. Monaco is installed as a dependency but is not imported; the current SQL view is the `<pre>` in `App.tsx`.
- `apps/desktop-mock/index.html` is a layout/interaction reference only. Production behavior belongs in the TypeScript renderer; do not update the mock as a side effect of a product fix.

## Runtime Import Boundary

Renderer modules may import from `src-core` and may import bridge types from `src-main/preload.ts` with `import type`. `App.tsx`, `store.ts`, and `sql.ts` demonstrate the preload type import; `demo.ts` demonstrates the main-process `DatabaseMetadata` type import. A type-only import is erased at build time; a normal import from a Node/Electron module would pull that runtime into the browser bundle and is forbidden.

Do not import runtime code from `src-main/main.ts`, `connection.ts`, `metadata.ts`, `vault.ts`, or data-fetch execution modules in the renderer. When a shared type is declared in `src-main`, such as `DatabaseMetadata`, preserve the type-only import boundary.

## Naming

- React components and local component types use PascalCase.
- Hooks use React's `useX` form; there are currently no project-specific custom hook files.
- Helpers and store actions use camelCase. Constants and exported scenario collections use uppercase names such as `SCENARIO_OBJECTS`, `SCENARIO_ACTIONS`, and `DEFAULT_SCENARIOS`.
- Non-component modules are kebab-case (`node-filter.ts`); component files use PascalCase (`App.tsx`), and tests are `<module>.test.ts` under `tests/renderer/`, not colocated.
- CSS classes are semantic kebab-case (`diff-row`, `drop-alert`, `data-status-row`) and are defined in `styles.css`, not inline as ad hoc style objects except for a few dynamic widths/colors.
