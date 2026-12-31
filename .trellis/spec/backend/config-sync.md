# Config Sync Contract (GitHub Gist, v1)

## 1. Scope / Trigger

- Trigger: cross-layer IPC (`sync.*`), secrets/sync passphrase handling, Gist document schema and merge rules, renderer auto-sync scheduling.
- Owner modules: `src-core/sync.ts` (pure schema/merge), `src-main/secure-store.ts` (encrypted local JSON), `src-main/sync-crypto.ts` (passphrase-derived secret encryption), `src-main/sync-github.ts` (Gist HTTP client), `src-main/sync-manager.ts` (orchestration/state/logs), `src-main/preload.ts` + `main.ts` (IPC), `src-renderer/sync-settings-panel.tsx` + `store.ts` (UI/state/auto-sync).
- This task provides **GitHub Gist only**; WebDAV/S3 are roadmap (`docs/roadmap.md` P1-11) and must reuse this document schema/merge/fingerprint engine.

## 2. Signatures

### IPC (`window.sqldiff.sync`, channels `sync.*`)

```ts
interface SyncStatus {
  configured: boolean; hasToken: boolean; login?: string; gistId?: string;
  autoSync: boolean; items: SyncItemFlags; hasPassphrase: boolean;
  syncing: boolean; lastSyncAt?: string; lastError?: string;
}
interface SyncItemFlags { nodes: boolean; nodeGroups: boolean; scenarios: boolean; appearance: boolean; preflightHistory: boolean; secrets: boolean }
interface SyncTestInput { token?: string; gistId?: string }
interface SyncTestResult { ok: boolean; login?: string; gistId?: string; message: string }
interface SyncConfigureInput { token?: string; gistId?: string; autoSync?: boolean; items?: SyncItemFlags; passphrase?: string | null }
interface SyncRunInput { mode: 'bidirectional' | 'push' | 'pull'; local: LocalSyncInput }
interface LocalSyncInput { nodeGroups: NodeGroup[]; scenarios: Scenario[]; selectedScenarioIds: string[]; appearance: Appearance; preflightHistory?: PreflightHistoryEntry[] }
interface LocalSyncSnapshot { nodeGroups: NodeGroup[]; scenarios: Scenario[]; selectedScenarioIds: string[]; appearance: Appearance; preflightHistory: PreflightHistoryEntry[] }
interface SyncRunResult { status: SyncStatus; snapshot: LocalSyncSnapshot; nodesChanged: boolean; summary: { pushed: number; pulled: number; conflicts: number }; message: string }
interface SyncLogEntry { at: string; action: 'connect' | 'disconnect' | 'merge' | 'push' | 'pull' | 'error'; summary: string; error?: string }

api.sync = {
  status(): Promise<SyncStatus>;
  testConnection(input?: SyncTestInput): Promise<SyncTestResult>;
  configure(input: SyncConfigureInput): Promise<SyncStatus>;
  disconnect(): Promise<void>;
  run(input: SyncRunInput): Promise<SyncRunResult>;
  logs(): Promise<SyncLogEntry[]>;
  clearLogs(): Promise<void>;
  onStatus(cb: (s: SyncStatus) => void): () => void; // main -> renderer 'sync.status'
};
```

- `token` omitted → keep existing; `token: ''` → clear (same effect as disconnect for credentials, no remote deletion). `passphrase` null → clear; must be ≥ 8 chars whenever `items.secrets` is enabled.
- `sync.run` never accepts secrets; secrets are read/written by main from/to Vault only.

### Sync document (`sqldiff-sync.json` inside a private Gist)

```ts
interface SyncEntry<T = unknown> { updatedAt: string; value?: T; deleted?: true }
interface SyncDocument { schema: 'sqldiff-sync'; version: 1; deviceId: string; generatedAt: string; collections: Partial<Record<SyncCollection, Record<string, SyncEntry>>> }
// collections: nodes, nodeGroups, scenarios, selectedScenarios ('current'), appearance ('current'), preflightHistory, secrets ('current')
```

- `secrets` value when enabled: `{ enc:'aes-256-gcm', kdf:'pbkdf2-sha256', iterations: 310000, salt: base64(16B), iv: base64(12B), data: base64(ciphertext||tag) }` (encrypts `Record<nodeId, SecretBundle>` JSON with passphrase-derived key via PBKDF2-SHA256).
- Remote Gist is created with `public:false`, description `SqlDiff sync config`, single file `sqldiff-sync.json`; PATCH sends only this file so other Gist files are preserved.

### On-disk files (main, under `userDataDir`)

- `sync-config.secure.json` — safeStorage (preferred) or AES-256-GCM master-key fallback encrypted JSON: `{version:1, token, gistId?, login?, autoSync, items, passphrase?}`; no plaintext token/passphrase/login.
- `sync-state.json` — `{version:1, deviceId, fingerprints: Record<collection, Record<id,{hash, updatedAt}>>, logs: SyncLogEntry[]}` (max 100 logs, newest first; no secrets/tokens).

### Renderer scheduling

- `scheduleAutoSync()` debounces 2s; startup sync runs 2s after mount via `runStartupSync()`; single-flight (`syncInFlight`/main lock); min interval 10s between successful syncs; error backoff 30s; pending flag reruns once after in-flight finish; applying a merged snapshot writes state/localStorage directly (via `applySyncSnapshotToStore`) and must not schedule another sync.
- Trigger points: node CRUD/import/star/use-count/move, node-group save/remove/import, scenario save/enable/duplicate/remove/reset/selection, appearance changes, preflight history append (via runPreflight success).

## 3. Contracts

- Merge (`mergeSyncDocuments(local, remote, flags)`): only enabled collections are merged; per id keep the entry with the later `updatedAt` (ISO time; invalid = epoch 0), tie → remote entry; `deleted: true` tombstones win/lose by time only and are pruned after 30 days **only for enabled collections** (`pruneTombstones(doc, now, flags)`). Disabled collections stay exactly as on the remote document and are never pruned/PATCH-deleted.
- Fingerprints: main computes `sha256(stable JSON value)` per collection/id; hash changed or new id → `updatedAt = now`; unchanged → keep previous `updatedAt`; id missing locally after previously existing → tombstone (`deleted:true`, `updatedAt = now`).
- Modes: `bidirectional` = merge + push if changed; `push` = local overrides enabled collections (remote disabled collections preserved); `pull` = remote overrides enabled collections (missing cloud document must error, not write an empty doc). If remote document is missing on first bind, a new Gist is created from the local document.
- Apply: main writes merged `nodes.json` only when changed, Vault secrets only when `items.secrets` and decryption succeeds, preflight history only when provided/merged; returns `snapshot` for renderer localStorage/store. `nodesChanged` triggers `refreshNodes`; store must not reconcile snapshots with stale pre-change nodes.
- `LocalSyncInput.preflightHistory` may be omitted when the renderer cannot read history (failed IPC/list): main falls back to its own history file instead of treating the list as cleared.
- Document size guard: serialized document > 900,000 chars → readable error suggesting disabling Preflight history sync; no truncation.
- Renderer localStorage never stores sync token/passphrase/gistId/status/logs; only existing business keys (including `sqldiff.appearance.v1`) are written.

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Unknown schema / malformed document | readable sync error; local data unchanged |
| Document `version > 1` | 「同步数据来自更新版本的 SqlDiff，请先升级」 |
| GitHub 401 | 「GitHub Token 无效或已过期」 |
| GitHub 403 | 「GitHub 权限不足或请求被限流（请确认 Token 含 gist 权限）」 |
| GitHub 404 (Gist) | 「Gist 不存在或无权访问」 |
| Network failure | 「网络错误，无法连接 GitHub」 |
| `items.secrets=true` without passphrase (or < 8 chars) | configure/save rejected with readable message; secrets not uploaded |
| Wrong passphrase / tampered secret block | secrets application skipped with readable warning; other collections still merge; local secrets and remote ciphertext unchanged |
| `pull` when bound Gist has no sync file | error 「云端同步文件不存在，无法下载」; no write |
| Token/passphrase in error text | sanitized (`***`) before logs/IPC; never logged in plaintext |
| Preview mode (no `window.sqldiff`) | panel shows unavailable notice; no crash; sync actions return null/no-op with optional toast |

## 5. Good / Base / Bad Cases

- Good: two devices share nodes/groups/scenarios/appearance; edit scenario on A → debounce sync → B changes merged by newer `updatedAt`; secrets encrypted with shared passphrase and restored on B.
- Base: fresh install, no config → `configured:false`, panel empty form, no network requests; first `configure` tests token, first `run` creates private Gist.
- Bad: A deletes a node → tombstone pushed (updatedAt newer); B's old entry loses the merge and the node is not resurrected. Disabling `preflightHistory` then syncing must not prune or delete the remote history collection.

## 6. Tests Required

- `tests/core/sync.test.ts`: parse/serialize round-trip, invalid schema/version/entry, merge newer-wins, tie→remote, tombstone, disabled-collection preservation, prune only enabled, countChanges, local snapshot validation.
- `tests/main/secure-store.test.ts`: safeStorage path, AES fallback path, corruption handling, delete, 0600.
- `tests/main/sync-crypto.test.ts`: derive/encrypt/decrypt round-trip, random salt/IV, wrong passphrase fails, tampered ciphertext fails, missing fields fail.
- `tests/main/sync-github.test.ts`: auth headers, getUser, getGist/create/update payloads (`public:false`, filename/content, single-file PATCH), 401/403/404/422/network mapping, token never in error text.
- `tests/main/sync-manager.test.ts`: configure/testConnection (token keep/replace/clear, gistId binding), first bind creates Gist, bidirectional merge/conflicts, push/pull semantics (incl. missing file pull error), tombstones, disabled collections, secrets enable/passphrase/wrong-passphrase/no-overwrite, 900KB guard, single-flight, logs/limit/sanitize, disconnect, startup status.
- `tests/renderer/store-sync.test.ts`: apply snapshot writes localStorage/store without scheduling loop, `nodesChanged` no stale reconcile, preflight history read failure omits field, auto-sync debounce/startup/backoff basics, no localStorage for sync config/logs.

## 7. Wrong vs Correct

#### Wrong
```ts
// Renderer sends local secrets or main stores token in plaintext / prunes all collections
const local = { ...snapshot, secrets: currentSecrets };
await api.sync.run({ mode: 'bidirectional', local });
pruneTombstones(doc, now); // also strips disabled collection tombstones on remote PATCH
```

#### Correct
```ts
// Renderer passes only non-secret local business config; main reads/writes secrets from Vault
const local: LocalSyncInput = { nodeGroups, scenarios, selectedScenarioIds, appearance };
const result = await api.sync.run({ mode: 'bidirectional', local });
applySyncSnapshotToStore(result.snapshot, result.nodesChanged); // no scheduleAutoSync() here
// Main: safeStorage/AES encrypted sync-config.secure.json; prune tombstones only for enabled collections
pruneTombstones(doc, now, flags);
```
