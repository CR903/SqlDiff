# Component Guidelines

## Current Component Pattern

Components are local function components in `src-renderer/App.tsx`; there is no `React.FC`, component class, or imported component library. `monaco-editor` is installed but intentionally not imported: SQL is shown as a highlighted `<pre>`. `App` is the composition root. Most child components are presentation components that receive values and callbacks through props. `NodeModal`, `ExportModal`, `ScenarioModal`, and `PreflightHistoryModal` are workflow-owning exceptions.

The two primary regions are stable product concepts:

- `NodeLibrary` / `NodeCard` / `HistoryRow` own the left node/history browser;
- the main pane owns `CompareSlots` (A/B slots + multi-select scenario chips + table filter + compare), conditional `DataSection`, the coverage/visibility detail cards, and `ScenarioTaskBoard` (scenario groups → one horizontal task card per rule).

Supporting modals: `ScenarioModal` manages scenario/rule CRUD; `ReviewPreviewModal` previews a per-card review manifest and exports JSON + Markdown; `RiskModal` shows a task card's risk explanations and rollback notes (opened from the risk button in the card action row, not rendered inline in the card); `PreflightHistoryModal` shows historical preflight reports; `ExportModal` / `LegacyImportModal` keep existing node import/export flows. `ScenarioModal` / `ReviewPreviewModal` / `RiskModal` share the `.modal-head` + top-right `.modal-close` header pattern, and `.modal-actions .btn` is `white-space: nowrap` so action labels never wrap.

## Props and Data Flow

- Type component props inline next to the component, as in `NodeLibrary`, `CompareSlots`, and `TaskCard`. Use explicit callback prop names (`onPick`, `onRun`, `onToggleScenario`, `onReview`, `onRunPreflight`) and domain types from `src-core/types.ts` / `src-core/scenario.ts`.
- `App` derives `scenarioGroups` via `buildScenarioTaskCards(effectiveItems, scenarios, selectedScenarioIds)` and passes those groups to `ScenarioTaskBoard`; child components do not re-run scenario matching.
- `TaskCard` owns its copy / export `.sql` handlers (full card items, `buildExportText`, DROP confirmation, `saveTextFile`) and renders paginated highlighted previews (`TASK_SQL_PAGE_SIZE = 30`, loading the next page when the SQL pane scrolls near bottom); review/risk buttons open `App`-owned modals and preflight calls store actions. Cards stretch to the content area height with the SQL preview filling remaining space and scrolling vertically inside the card; `.task-board-track` is the single horizontal scroll container for all scenario groups, so scenarios append cards sideways rather than stacking vertically.
- Keep preflight suggestions keyed by `DiffItem.id`. Applying a suggestion writes `suggestedSqlOverrides` in `App`; task cards display effective items, while `runPreflight` receives the original rule items.
- `NodeCard` demonstrates nested-action handling: star/test/edit/delete buttons call `stopPropagation()` so the card's own pick handler does not also fire. Preserve that separation when adding card actions.
- For drag/drop, `Slot` calls `preventDefault()` on dragover and carries the node id as `text/plain`, matching `NodeCard.onDragStart`.

## State and Derived Rendering

- Keep transient input state local: `NodeModal` owns its form strings and test/save flags; `ExportModal` owns selected ids plus exporting/error state; `DataSection` owns the add-row A/B draft selects while saved pair selections remain in the store; `DataOptionsInputs` owns string drafts and syncs normalized numeric values from props; `ScenarioModal` owns its scenario draft/error state.
- Use `useMemo` for expensive or identity-sensitive derivations. `App` computes `needsData` and `effectiveItems`; `TaskCard` memoizes its capped preview text and highlighted HTML.
- `ScenarioTaskBoard` groups cards by the compare-time scenario snapshot; scenario groups and their cards are appended horizontally inside `.task-board-track` (single horizontal scroller), each card has a fixed flex basis and full content-area height, and the board notice shows when live scenario selection/config differs from the snapshot.
- `CompareSlots` renders only enabled scenarios (`scenario.enabled !== false`) as chips; hovering or focusing a chip opens `ScenarioRulesPopover` via `createPortal(..., document.body)`, fixed-positioned from the chip's `getBoundingClientRect()` and clamped to the viewport (below, flipping above when needed, `pointer-events: none`). `.scenario-pick-head .hint` uses selected/enabled counts only.
- Do not store derived `scenarioGroups`, SQL preview HTML, or preflight reports fetched on demand outside the store boundary defined in [State Management](./state-management.md).

## Rendering and Styling

- Production styles live in `src-renderer/styles.css`; JSX uses semantic classes and follows the dark two-column layout (`280px minmax(0, 1fr)`). Preserve fixed desktop proportions unless a task explicitly redesigns the app. Global scrollbars use the dark palette (`.styles.css` `scrollbar-color` + `::-webkit-scrollbar*`), so every scroll container matches the existing surfaces without per-component overrides.
- The SQL view is a highlighted `<pre>`, not Monaco. `highlightSql` escapes `&`, `<`, and `>` before adding markup; `TaskCard` is the production `dangerouslySetInnerHTML` user (its input always comes from `highlightSql`). `ReviewPreviewModal` renders Markdown as text content, never raw HTML.
- `formatSqlSafe` falls back to the original text when formatting fails. Preserve non-blocking formatting and highlighting behavior.
- Left-pane overflow: `.pane-left` / `.node-list` / `.node-card` use `min-width: 0` and the list hides horizontal overflow; long host strings wrap (`overflow-wrap: anywhere`) so a long host cannot create a horizontal scrollbar. The left node pane is collapsible via a vertical arc toggle (`.left-panel-toggle`) attached to the layout edge; collapsing animates grid columns/opacity/transform and the chevron with the shared `--bounce` cubic-bezier, and hides the pane from interaction (`visibility: hidden`).
- Task-board separation: `.task-group` uses `width: max-content`, `.task-cards` also `width: max-content`, cards have fixed `width`/`flex-basis`, and scenario groups are separated by gap + left border (`task-group + task-group`) so adjacent scenarios/cards cannot visually overlap.
- Empty/loading/error states are explicit in the relevant component: `NodeLibrary` empty list, `ScenarioTaskBoard` no-scenario/no-rule empty states, `TaskCard` no-match state, `ScenarioModal` no-scenario/no-rule states, `DataSection` mapping state.

## Accessibility Baseline

The current code uses native `<button>`, `<input>`, `<select>`, `<textarea>`, and `<label>` elements, disables actions while busy, and gives the progress bar, task cards, verdict badges, and modals basic ARIA metadata (`role="progressbar"`, `role="article"`, `role="status"` + `aria-live="polite"`, `role="dialog"`). Preserve these semantics and visible labels when changing markup.

Accessibility is not fully solved: clickable `NodeCard`/`Slot` containers are not keyboard-operable, scenario chips are labels with checkboxes but lack pressed-state styling beyond `active`, and modals are not focus-trapped. There is no accessibility lint or automated a11y suite. Treat these as known gaps rather than claiming WCAG conformance; changes that touch an interactive element should not make keyboard or label behavior worse and should include a manual/CDP check.

## Avoid

- adding a second scenario-matching or filtering path in a child component;
- using `el.click()`-style synthetic behavior as proof that download/clipboard/confirm flows work;
- storing modal field state globally;
- introducing a new editor/component dependency, a CSS framework, or a component directory without a product requirement (the existing Monaco dependency is intentionally unused);
- copying structure from `apps/desktop-mock/index.html` into production while ignoring current business rules.
