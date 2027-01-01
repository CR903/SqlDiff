# Schema Snapshot & Source Contract (P1-2)

## 1. Scope / Trigger

- Trigger: new persisted snapshot schema, `snapshots.*` IPC, compare-source extension (`aSource`/`bSource`), snapshot/no-secret and data-scope/Preflight gating rules.
- Owners: `src-core/snapshot.ts`, `src-core/metadata-types.ts`, `src-main/snapshots.ts`, `src-main/compare-run.ts`, `src-main/main.ts`/`preload.ts`, `src-renderer/snapshot-modal.tsx`, `store.ts`, `App.tsx`, `topbar.tsx`.
- P1-2 scope: structure-only snapshots (no row data); snapshot↔snapshot / snapshot↔live / live↔snapshot / live↔live structure compare. Data-scope compare with any snapshot is rejected. Preflight only for live↔live.

## 2. Signatures

```ts
// src-core/snapshot.ts
export const SNAPSHOT_KIND = 'sqldiff-schema-snapshot';
export const SNAPSHOT_VERSION = 1;
export interface SnapshotSourceInfo { nodeAlias?: string; database: string; host?: string; port?: number }
export interface SchemaSnapshot {
  kind: typeof SNAPSHOT_KIND; version: 1; id: string; name: string; createdAt: string;
  engine: Engine; source: SnapshotSourceInfo; metadata: DatabaseMetadata;
  visibility?: VisibilityAssessment; skipped?: CoverageSkip[]; serverVersion?: string;
}
export interface SnapshotMeta { id: string; name: string; createdAt: string; engine: Engine; source: SnapshotSourceInfo; sizeBytes?: number; objectCounts?: Record<string, number>; /* light meta for lists */ }
export type CompareSource = { kind: 'node'; nodeId: string } | { kind: 'snapshot'; snapshotId: string };
export function parseSnapshot(raw: unknown): SchemaSnapshot;       // strict: kind/version/engine/source/metadata; rejects sensitive keys
export function serializeSnapshot(s: SchemaSnapshot): string;
export function normalizeSnapshotName(raw: unknown): string;       // trim, non-empty, <=80, no control chars
export function snapshotLabel(s: { name: string }): string;        // 快照：<name>
export function snapshotSourceOf(s: SchemaSnapshot): CompareSource;

// src-core/types.ts
interface CompareRequest { ...existing aId/bId...; aSource?: CompareSource; bSource?: CompareSource }
```

```ts
// api.snapshots (preload -> main)
list(): Promise<{ items: SnapshotMeta[]; corruptCount: number }>;
get(id: string): Promise<SchemaSnapshot>;
capture(input: { nodeId: string; name: string; tableFilter?: string }): Promise<SchemaSnapshot>;
rename(id: string, name: string): Promise<SchemaSnapshot>;
remove(id: string): Promise<boolean>;
import(doc: unknown): Promise<SchemaSnapshot>;   // validates; id conflict -> new id (never overwrite)
```

- Storage: `userData/snapshots/<id>.json` (id restricted to safe chars; rejects path traversal), atomic write (tmp + rename); list reads light meta + skips corrupt/higher-version files with `corruptCount` (never overwrites existing files). `rename` changes only the embedded `name` (filename stays `<id>.json`). Export uses `file.save` with filename `sqldiff_snapshot_<id>.json`.
- Capture: resolves node engine via `resolveEngine` → `getEngineAdapter` → `fetchMetadata` + `assessVisibility` (read-only); `source` stores only `nodeAlias/database/host/port` (no user/password/privateKey/passphrase/connection string); errors are readable and produce no partial file.

## 3. Contracts

- **Snapshot JSON safety**: parser rejects top-level/source keys named `password`, `secret(s)`, `privateKey`, `sshPassword`, `passphrase`, `token`, `connectionString`, etc.; serialized snapshots contain no credentials. Snapshots never enter localStorage or Gist sync (manual JSON import/export only).
- **Compare sources**: explicit `aSource`/`bSource` take precedence; when present they must be valid (invalid explicit source errors, no silent fallback). Legacy `aId`/`bId` (no `aSource`/`bSource`) behaves exactly as before. Missing side in legacy path still errors as before.
- **Source resolution** (`compare-run.ts`): node → load node + live adapter capture; snapshot → read file (no pool/network); live↔live both capture; snapshot side never opens a DB connection. Engine mismatch (from resolved sources) → `crossEngineMessage` before capture/connect. `aSource/bSource` may refer to snapshot ids even when `aId/bId` provided (explicit wins).
- **Data scope**: if `requiredScopesForScenarios`/request includes `data` (or `includeData`) and either side is a snapshot → readable error `快照对比暂不支持数据对比，请选择仅结构场景或改用实时节点` (same message in renderer pre-check and main); never silently treat as no diff.
- **Visibility/skipped**: snapshot `visibility` persisted from capture; if missing in an imported/legacy snapshot, treat as `reliable:false` so `narrowToSharedVisibility` conservatively intersects and reports excluded (no fake CREATE/DROP). Snapshot `skipped` entries merge into `CompareResult.coverage` with the same scope filtering as live sources.
- **Result/histories/labels**: snapshot compare `resultSource='real'`; A/B labels use node alias or `快照：name`; `history.append` stores labels and no node ids for snapshot sides (existing schema allows optional ids); `lastCombo` only receives node-source ids (snapshot slots write `null`), so snapshot usage never pollutes the node combo history; selecting a history entry without node ids shows a non-misleading notice.
- **Preflight gating**: Preflight runs only when both sides are live nodes; if either side is a snapshot, task-card Preflight action is disabled with tooltip reason and store `runPreflight` blocks before IPC (no DB access, no fake report). `lastCompareRequest` records sources so this gate persists across result updates.
- **UI**: Topbar snapshot entry opens `SnapshotModal` (list name/engine/source/time/object counts/size, create from node, rename, delete confirm, import/export, empty state, corrupt-count notice, duplicate-name hint). `CompareSlots` A/B each switch between Node / Snapshot with snapshot dropdown; cross-engine warning and snapshot+data-scope hints block compare; node↔node legacy path unchanged.

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Unknown `kind` / missing metadata / invalid engine / bad source | parse error, snapshot not loaded/applied |
| `version > 1` | 「快照版本过高（vN），请升级 SqlDiff」; skipped in list (`corruptCount`) |
| Corrupted JSON file | skipped in list (`corruptCount`), no overwrite |
| Sensitive field in top-level/source | rejected by parser (no secret stored/imported) |
| Invalid snapshot id (path chars) | rejected by main before filesystem access |
| Rename empty/too long/control chars | readable validation error (no write) |
| Import id conflict | new id assigned; existing file untouched |
| Cross-engine A/B | same as P1-1: `不支持跨引擎对比：<A> ↔ <B>`, blocked before connection |
| Snapshot + data scope/includeData | readable rejection, no compare run |
| Missing snapshot visibility | conservative unreliable narrowing; excluded objects shown; no fake DROP/CREATE |
| Snapshot compare + Preflight attempt | UI button disabled + store rejects before IPC |
| `capture`/`list`/`get`/`remove`/`import` failure | readable error/skip; no partial/overwritten files |

## 5. Good / Base / Bad Cases

- Good: two snapshots (same engine) compare offline to a structure diff with task cards and review export; live node vs MySQL snapshot also works; old node↔node compare is byte-identical.
- Base: first snapshot capture from a live node stores canonical metadata + visibility and no secrets; list shows lightweight meta; corrupt files are skipped with a warning.
- Bad: cross-engine snapshot + node never connects; selecting data scenario with snapshot must refuse rather than show empty diff; snapshot without visibility must not let single-side objects become fake CREATE/DROP; snapshot slots must not write node ids into `lastCombo`.

## 6. Tests Required

- `tests/core/snapshot.test.ts`: parse/serialize round-trip; strict kind/version/engine/metadata/source/id/name validation; high-version message; corrupt input; sensitive-key rejection; `snapshotLabel`/`snapshotSourceOf`/name normalization.
- `tests/main/snapshots.test.ts` (temp userData + fake adapter): capture/list/get/rename/remove/import; corrupt/high-version skip count; atomic write; id path-safety; id conflict import new id; no-secret assertion in file JSON; failure no partial file.
- `tests/main/compare-run-snapshot.test.ts` + `compare-run-snapshot-live.test.ts`: snapshot↔snapshot equals direct compareRun on same metadata; snapshot↔live with fake adapter; no DB access for snapshot side; cross-engine rejection before capture; data-scope rejection; missing visibility conservative narrowing (no fake CREATE/DROP); skipped/coverage merge; Preflight gate; labels/history behavior.
- `tests/renderer/store-snapshot.test.ts`: snapshot list/create/rename/remove actions; A/B source state & cross-engine/data-scope pre-check (no IPC); `lastCombo` not polluted by snapshot slots; existing node path regression.
- Existing 1329 tests remain green.
- UI smoke (stub IPC): snapshot modal CRUD/empty/import/export/corrupt/duplicate hints; A/B snapshot compare request assembly; cross-engine/data warnings and blocked IPC; legacy node path; localStorage excludes snapshot data; dark/light screenshots.
- Real MySQL/MariaDB/PostgreSQL capture and real Electron `snapshots.*` end-to-end remain unverified without DB/Docker/installer environment; `verification.md` must record this explicitly.

## 7. Wrong vs Correct

#### Wrong
```ts
// snapshot source opens a pool or data compare silently returns no diff; slots write snapshot id as node id
const pool = await createMysqlPool(snapshotAsNode);        // must not happen for snapshot
if (hasData && isSnapshot) return { items: [] };           // must reject with clear error
writeLastCombo(slotAId ?? null, slotBId ?? null);          // would write snapshot id into node combo
```

#### Correct
```ts
const source = resolveSource(req.aSource ?? { kind: 'node', nodeId: req.aId });
if (source.kind === 'snapshot') { meta = parseSnapshot(readSnapshotFile(id)); } // no DB
else { /* adapter fetchMetadata + assessVisibility */ }
if (!isSameEngine(a.engine, b.engine)) throw new Error(crossEngineMessage(a.engine, b.engine));
if (wantsData && (a.isSnapshot || b.isSnapshot)) throw new Error(SNAPSHOT_NO_DATA_MESSAGE);
// lastCombo: only write node-source ids; snapshot source -> null
```
