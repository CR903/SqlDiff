# Renderer Quality Guidelines

## Quality Gate and Test Layers

Run from `apps/desktop`:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

The project has Vitest but no React Testing Library, jsdom suite, snapshot framework, or accessibility automation. Renderer tests therefore focus on deterministic pure helpers:

- `tests/renderer/node-filter.test.ts` covers left-tab and keyword behavior;
- `tests/core/node-groups.test.ts` covers default-group fallback, color normalization, storage/import parsing, reconcile/merge/upsert/remove, and node export `groups` compatibility; `tests/renderer/store-node-groups.test.ts` covers localStorage persistence, rename/delete node sync via fake IPC, import failure rollback, and export attachment;
- `tests/renderer/sql.test.ts` covers highlighter span behavior and export ordering (the current suite has no raw HTML-metacharacter case);
- `tests/renderer/demo-source.test.ts` and `store-source-split.test.ts` cover the source marker, the "silent when nothing was skipped/limited" conditions, and the `visibility` state transitions;
- shared filter behavior is covered in `tests/core/verb-search.test.ts` and `tests/core/aspect-index.test.ts`;
- grant-shape parsing is covered in `tests/core/visibility.test.ts` and the narrowing plus the false-`DROP` regression in `tests/main/compare-run-visibility.test.ts`. Keep the "before narrowing" control case: it is what proves the regression test can still fail.

- `tests/core/appearance.test.ts` covers theme/accent normalization, storage parsing, theme resolution, and accent contrast color; `tests/renderer/appearance.test.ts` covers `sqldiff.appearance.v1` persistence, store actions, and DOM application. Theme changes require: dark baseline no-regression (token values equal previous hard-coded colors; allowed token normalizations documented in the task verification), light-theme screenshots of key surfaces (main, task card, fullscreen card, group modal, node modal, export/legacy import modals, Preflight history), computed-style assertions for `data-theme` / accent variables, simulated `prefers-color-scheme` in `system` mode, reload persistence, corrupted-storage fallback, and first-paint `data-theme` presence. Note: `--accent-contrast` may legitimately be `#0f172a` for the default blue; check contrast, not hard-coded white.
- Keep the `index.html` anti-flash inline script and `src-core/appearance.ts` in sync (normalization, `resolveTheme`, `pickAccentContrast`). A change to one without the other is a defect.
- Config sync tests: `tests/core/sync.test.ts` (schema/merge/tombstone/disabled collections), `tests/main/{secure-store,sync-crypto,sync-github,sync-manager}.test.ts` (encrypted config, passphrase-derived secret encryption, Gist error mapping/payloads, full sync manager flow with injected fake GitHub/Vault), `tests/renderer/store-sync.test.ts` (snapshot apply without auto-sync loop, stale-node reconcile guard, omitted preflight history on read failure, debounce/startup scheduling). Security audit to repeat when touching sync: grep that token/passphrase/plaintext secrets never enter localStorage, logs, IPC return values, or plaintext files; `sync.run` input contains no secrets; remote Gist is `public:false`; disabled sync items never delete remote collections.
- Update UI tests: `tests/core/release.test.ts` (version/release/asset/url allowlist, digest + mirror presets/config normalization/candidate gating), `tests/main/update-manager.test.ts` (mode resolution, check/ignore/fallback/timeout via AbortSignal, mirror-first + SHA-256 verification + fallback, download retry/single-flight/install/prefs/timers with injected fakes), `tests/renderer/update-ui.test.ts` + `store-update.test.ts` (status/button/mirror-description helpers, store actions with `window.sqldiff.update` stub, immediate dialog + optimistic checking before IPC resolves, dialog stays open on not-available/error, no localStorage writes). Update smoke must cover: auto-push available highlights topbar button (有更新 + badge, title version), clicking highlighted button opens dialog with no extra check, manual click opens dialog immediately with checking state, not-available/error shown in dialog (error offers 重新检查 + 打开发布页), settings update panel controls (including 下载镜像 picker auto/direct/preset/custom validation), dialog 下载源 picker, progress→downloaded→opened toast, and both dark/light themes. Unverified platform paths (Windows NSIS install/update, signed-mac updater, real GitHub release workflow) must be listed explicitly in `verification.md`; `electron-updater` must not appear in renderer bundles.
Add a focused renderer test for filter, formatting, storage parsing, or state-independent helper changes. Do not add a shallow snapshot that merely repeats JSX structure.

## UI Correctness

- The task board is derived from `effectiveItems` + `scenarios` + `selectedScenarioIds` via `buildScenarioTaskCards` in `src-core/scenario.ts`; each rule is one card, preview loads 30-statement pages on scroll while copy/export use the full card list (copy above the clipboard limit is intercepted toward export). Old `DiffTable`/`SqlPreview` filter chains are removed; do not reintroduce them.
- Preserve shared scenario semantics in `src-core/scenario.ts`: object/action derivation (column→字段, index/primary→索引, statement-real action for columns/indexes, `changeType` fallback), unique rule matching, and `requiredScopesForScenarios` scope union plus `includeData`. Keep `postFilterResult` in `compare-filter.ts` for core consumers, but the renderer filters only through scenarios + table keyword search.
- Scenario config is localStorage-only (`sqldiff.scenarios.v1`, `sqldiff.selectedScenarios.v1`), validated by `normalizeScenarios` with fallback to defaults; left node cards must never create horizontal scrolling for long host strings.
- Node group config is localStorage-only (`sqldiff.nodeGroups.v1`) validated by `parseStoredNodeGroups`; initial load persists normalized groups so ids stay stable across reloads; group collapse state persists under `sqldiff.collapsedNodeGroups.v1` (`parseCollapsedGroupIds`/`serializeCollapsedGroupIds`) and collapsing must keep the group header/color/count visible; default group (`id:'default'`, `默认分组`) is always present, undeletable/unrenamable, and receives unset/unknown/deleted group nodes. Rename/delete must persist node `group` updates through `nodes.update` before changing config; invalid group imports must show an error and leave config untouched. Node JSON export must attach `groups` without secrets and remain `version:1`; old exports without `groups` must import cleanly.
- Icon library: `lucide-react` is the single icon source; keep icon-only buttons labeled (`aria-label`/`title`), keep decorative icons `aria-hidden`, and verify the primary entry points (node library/group modal/node modal/compare/task card/fullscreen) still render icons after UI changes.
- Group colors must pass `normalizeGroupColor` before entering CSS variables; apply to node rows/folder icons, A/B slots, and task-card A→B hints. Node library layout invariants: folder/chevron icons on every group header, `visible/total` count, compact rows, hover/focus actions (star/test/edit/delete) with `stopPropagation`, a persistent group-colored left border plus an SVG border stroke that animates clockwise from `stroke-dashoffset:100` to `0` on hover/focus (top → right → bottom → left, visually closing against the persistent left border) and resets on leave, and a portaled `NodeInfoPopover` showing connection details with no password/private-key/secret fields; clicking/dragging rows into A/B must keep working. `TaskCardFullscreenModal` must reuse `TaskCard` (same copy/export/review/risk/preflight and 30-row paging behavior), fit near-full viewport, and close via button/Esc/mask without changing the task board layout.
- Keep real and demo results distinguishable: `runCompare` only falls back to demo results in the `no-ipc` development state, and marks them `source: 'demo'` so the status bar carries a permanent `本地示例 ·` prefix. A real comparison failure clears `items` and renders the sanitized reason in an explicit error card instead of an example diff. Structural coverage gaps are permanent footer text too: a `N 个对象未检查` counter plus an expandable object/type/reason table, both absent when nothing was skipped.
- Keep the comparison scope equally explicit. Grant blindness produces a `visibility` report, and the footer must show either `N 个对象因授权未参与比较` (with an expandable object/type/side table) or, when `reliable === false`, the stronger 「授权范围无法确认，已按最保守范围比较」. Both are permanent footer text, both reuse the coverage card's `coverage-card` / `st-skipped` row styles rather than a new panel, and both are fully absent when `excluded` is empty and the assessment is reliable. A silently narrowed comparison is a defect: users must never be unable to tell that an object was excluded from the diff.
- Verify the interactive parts of that surface with CDP rather than snapshots: a real-failure error card, the coverage counter appearing only when `skipped` is non-empty, the scope notice appearing only when `excluded` is non-empty or the assessment is unreliable, the `reliable === false` wording override, and expanding and collapsing both detail tables. As of 2026-09-30 the error card, both counters, and both expandable detail tables are covered by the headless CDP run recorded in `09-29-grant-blindness-false-drop/cdp-report.md` (real connection failure, coverage of `permission-denied` views, and a `grant-invisible` excluded object all verified through real UI interaction). The `reliable === false` wording override remains unverified because it requires forcing `SHOW GRANTS` to fail; exercise it before changing that path.
- Keep real secrets transient. `NodeModal` may hold form values while editing and send them to `conn.test` / node save, but they must not enter Zustand persistence, localStorage, logs, or task artifacts.
- `highlightSql` must continue to escape text before adding markup. When changing it, test `<`, SQL keywords inside quotes, and comments; the current `sql.test.ts` covers the quote/comment cases and still needs a raw `<` regression if that boundary changes.

## Styling and Desktop Constraints

- Production classes belong in `src-renderer/styles.css`; use semantic class names and only the theme CSS variables (`:root` dark baseline, `:root[data-theme="light"]` light overrides, `--accent*`, semantic/badge/token tokens). Avoid introducing a second styling system and avoid raw color literals in component selectors (allowed exceptions: `.brand` gradient, dynamic group-color fallbacks, color swatches/pickers). Verify changes in both dark and light themes; do not assume dark-only surfaces.
- The app targets a desktop window with a minimum size in `createWindow`; the two-column grid (`280px minmax(0, 1fr)`) with a single horizontally scrolling task-board track (scenario groups and cards appended sideways, cards filling the content-area height) is intentional. Mobile responsiveness is not a current release criterion.
- Preserve busy/disabled states for compare, node testing, saving, and table-list loading. Progress must remain visible during comparison.

## Accessibility Reality

Native controls, wrapping labels, disabled buttons, `role="progressbar"`, and the modal's `role="dialog"` are the current baseline. There is no automated a11y gate. Known gaps include clickable cards/slots/table rows without keyboard handlers, no `aria-pressed` state on tabs/chips, and no modal focus trap. Do not claim accessibility coverage that the code does not provide; when changing these areas, include keyboard/focus checks in the manual or CDP pass.

## CDP End-to-End Checks

Use CDP for behavior that jsdom or `el.click()` cannot validate:

1. Run `npm run build`, then start Electron with `npm start -- --remote-debugging-port=<port>`.
2. Connect to the renderer target over the DevTools WebSocket. Use `Runtime.evaluate` to inspect state and locate elements.
3. Use `Input.dispatchMouseEvent` / keyboard input for trusted gestures. Blob downloads, clipboard writes, and `window.confirm` do not provide reliable evidence when driven only by `el.click()`.
4. Use `Page.handleJavaScriptDialog` for confirmation, and verify clipboard text or the saved file outside the DOM.
5. Use `Page.captureScreenshot` for evidence and keep the harness in a temporary directory.

This is the proven method recorded in `.trellis/tasks/archive/2026-09/09-24-e2e-icon-release/design.md` and `e2e-report.md`. Keep the CDP harness in a temporary directory; persist only the report and intended evidence artifacts in the task directory.

Minimum scenarios for affected flows:

- node CRUD, validation, and secret cleanup;
- filters where the unselected bulk path uses the current visible count/list, while a selected row intentionally narrows copy/export to one item; tab/chip counts keep their upstream bases;
- DROP confirmation, clipboard, and zero-item behavior;
- Export save dialogs: accept the native save dialog with a trusted click, then verify the file exists at the path the success toast reported and that the toast carries that path; also verify cancel writes nothing and reports no error;
- real read-only compare with a Docker MySQL fixture when the target database is unavailable; keep credentials out of task files and pass `--default-character-set=utf8mb4` when seeding Chinese data through the MySQL CLI;
- Cmd/Ctrl+Enter, swap/clear, and search smoke checks;
- DBeaver export: node selection, all/none, warning visibility, JSON download, and no-secret inspection per the [DBeaver Export Contract](../backend/dbeaver-export.md).
- Review-manifest export: after a real comparison, each task card's `审查` button opens the preview modal (only `resultSource === 'real'` + `lastCompareRequest`); exporting picks one directory and writes both JSON and Markdown for that card's items; inspect the saved files for valid JSON, parseable schema version, redacted DML values, and absence of secret field names, per the [Review Manifest Export Contract](../backend/manifest-export.md). Demo results must disable the card review button. Preview modal renders Markdown as text, never raw HTML.
- Production preflight (see [Preflight Contract](../backend/preflight.md)):
  - **Real-only + table-DDL gating**: on demo results every card's `Preflight` button is `disabled` with tooltip `demo 结果不可运行 Preflight`; on real results a card enables it only when it contains at least one `table` objectType item (and no other Preflight is running). Cards containing only view/procedure/function/data items are disabled with tooltip `Preflight 仅支持表级 DDL`. CDP must assert the disabled attribute via `Runtime.evaluate`, not by clicking it.
  - **Verdict badge a11y**: after a successful per-card preflight, the verdict badge must expose `role="status"` and `aria-live="polite"`. CDP asserts both attributes on the card's badge element with `Runtime.evaluate`; a missing `role` or a non-`polite` `aria-live` is a defect.
  - **Export download assertion**: after clicking a card's `导出 Preflight 报告`, accept the native save dialog with a trusted click, then verify all three of `sqldiff-preflight-<timestamp>.json`, `sqldiff-preflight-<timestamp>.md` (executive) and `sqldiff-preflight-<timestamp>-detail.md` exist at the path the success toast reported; parse the JSON and assert `schemaVersion === 2`, `source === 'real'`, and that the string bodies contain neither `password` / `sshPassword` / `privateKey` / `passphrase` / `vaultCiphertext` / `userPassword` / `SecretBundle` nor any raw `SHOW GRANTS FOR CURRENT_USER()` grant line. Cancel must write nothing and report no error. This mirrors the review-manifest export assertion shape; keep both in the same CDP harness run.
  - **Panel state isolation**: after a successful preflight, a new `runCompare` (success, demo, or failure) or a scenario config edit must clear `preflightResults` / `preflightRunningKey` — verify through `Runtime.evaluate(window.sqldiff.__getState?.())` or the equivalent Zustand devtools handle that the maps are empty and no verdict badge renders. This is the anti-pollution check the store contract in [State Management](./state-management.md#preflight-panel-state) requires.
  - **No SQL execution side channel**: `grep -rn "pool\.query.*sql\|pool\.execute\|pt-online-schema-change\|gh-ost\|cut-over" apps/desktop/src-main/preflight*` must return empty; record the empty output in the CDP task report as an artifact-boundary assertion.
- Node groups + fullscreen task card (implemented 2026-12-31, headless Chrome Vite smoke in `12-31-node-groups-colors-taskcard-fullscreen/verification.md`): open group manager → add colored group → rename a group and assert node card group name syncs → export group JSON and import valid/invalid files → node modal group `<select>` contains configured groups → click nodes into A/B and assert slot badges/border color → run compare → assert task-card A/B direction hints → open fullscreen modal and assert near-full viewport, SQL/actions present, Esc and mask close, localStorage persisted.

Record executed assertions, screenshots, environment limits, and any waived checks in the active task report. Do not turn a Docker fixture result into a claim about an unavailable private database, and do not claim Windows native validation from a macOS cross-build.

## Review Checklist

- The diff stays inside `src-renderer`, shared `src-core`, or the required bridge; it introduces no Node import in the browser bundle.
- Components use typed props and existing CSS classes; no business behavior was copied from the mock.
- Shared state, local state, and derived state remain in their established locations.
- Pure logic has a Vitest regression; interactive behavior has trusted CDP evidence when applicable.
- The visible item set is the source for unselected bulk copy/export, selected-row copy/export is intentionally narrowed, errors are sanitized, and secrets remain out of persistent state.
- Full typecheck, lint, test, and build pass.
