# SqlDiff Main-Process Guidelines

This directory covers the Electron main process and the process-neutral comparison core. SqlDiff has no HTTP server, ORM, or database migration layer. The product reads metadata and rows from **MySQL / MariaDB / PostgreSQL (P1-1; PostgreSQL schema `public`)**, then generates dialect-specific SQL; it never executes the generated SQL.

## Guidelines

| Guide | Use it for | Status |
|---|---|---|
| [Directory Structure](./directory-structure.md) | Main/preload/core ownership, Electron boundaries, reference code | Current |
| [Database Guidelines](./database-guidelines.md) | Read-only MySQL access, SQL construction, pooling, metadata snapshots | Current |
| [Error Handling](./error-handling.md) | IPC failures, structured results, partial failures, cleanup | Current |
| [Logging Guidelines](./logging-guidelines.md) | The project's actual diagnostic and logging boundaries | Current |
| [DBeaver Export Contract](./dbeaver-export.md) | SqlDiff → DBeaver topology export signatures, validation, secrets, and tests | Current |
| [DataGrip Export Contract](./datagrip-export.md) | SqlDiff → DataGrip three-file XML export signatures, UUID determinism, SSH collapse, validation, secrets, and tests | Current |
| [Manifest Export Contract](./manifest-export.md) | Review Manifest schema, CoverageStatus mapping, DML redaction, JSON/Markdown serialization, tests |
| [Multi-Engine Contract](./engines.md) | `Engine`/`NodeMeta.engine`, engine adapters, cross-engine rejection, PG dialect diff/data/exports, Preflight engine capability | Current |
| [Schema Snapshot & Source Contract](./snapshot.md) | Schema snapshot schema/storage/IPC, compare sources (node/snapshot), data-scope & Preflight gating, no-secret boundary | Current |
| [Config Sync Contract](./config-sync.md) | GitHub Gist config sync: document schema, merge/tombstone/fingerprint rules, secret encryption, `sync.*` IPC, scheduling | Current |
| [Update & Release Contract](./update-release.md) | Check-update/release parsing, mode resolution (updater/download/dev), `update.*` IPC, download/install, prefs, packaging publish + release workflow | Current |
| [Quality Guidelines](./quality-guidelines.md) | Type safety, security, tests, diff invariants, icons, packaging | Current |
| [E2E Harness](./e2e-harness.md) | Playwright CDP harness for export paths: Electron launch, save-dialog env hook, XML/JSON assertions, no-secrets, determinism | Current |

## Pre-Development Checklist

- Decide whether code belongs in `apps/desktop/src-main`, `src-core`, or `src-renderer`; do not put Node-only code in a renderer import path. The current boundary is visible in `src-main/main.ts`, `src-main/preload.ts`, and `src-core/compare-filter.ts`.
- If an IPC method or payload changes, update the shared contract in `src-core/types.ts`, the bridge in `src-main/preload.ts`, its handler in `src-main/main.ts`, and renderer callers together.
- External links go through `app.openExternal(url)` → `app.open-external` → `src-main/external-link.ts` (`isAllowedExternalUrl` / `openAllowedExternal`). Only `https://github.com/CR903/SqlDiff` or `/CR903/SqlDiff/...` is allowed (exact hostname, no port/userinfo, no whitespace/control chars); disallowed URLs return `false` and never reach `shell.openExternal`. The renderer must not use `window.open` / `target="_blank"` for these links. Tests: `tests/main/external-link.test.ts` (allow/deny matrix + injected opener).
- Engine boundaries follow the [Multi-Engine Contract](./engines.md): always derive engine via `resolveEngine` (legacy missing → mysql); reject cross-engine A/B in renderer and again in main before any connection; `pg`/`mysql2` stay main-only (renderer browser-safe); MariaDB reuses the mysql2 path; PostgreSQL metadata is read-only `pg_catalog`/`information_schema` SELECTs producing canonical DDL (`schema=public`); PostgreSQL Preflight is explicitly rejected until P1-7; never execute generated SQL.
- Snapshots/sources follow the [Schema Snapshot & Source Contract](./snapshot.md): `snapshots.*` IPC stores structure-only JSON under `userData/snapshots/<id>.json` with no credentials (parser rejects sensitive keys); `CompareRequest.aSource/bSource` extends legacy `aId/bId` without breaking it; snapshot sides never open DB connections; snapshot + data scope and snapshot + Preflight are rejected (renderer + main gate), missing visibility uses conservative unreliable narrowing. Snapshots never enter localStorage/Gist sync.
- Config sync (`api.sync`, channels `sync.*`) is specified in the [Config Sync Contract](./config-sync.md): pure schema/merge in `src-core/sync.ts`; secrets/token only in main (`sync-config.secure.json` encrypted, PBKDF2-AES-GCM secret block, `sync.run` input has no secrets); renderer schedules debounced auto-sync and applies returned snapshots without triggering another sync. Never log/store token, passphrase, or plaintext secrets.
- Update checking (`api.update`, channels `update.*`) is specified in the [Update & Release Contract](./update-release.md): pure version/release/asset logic in `src-core/release.ts`; network/download/install and device-level `update-settings.json` live only in main (`update-manager.ts`); `electron-updater` is lazily required in main (never imported by renderer); download URLs are allowlisted before fetch; renderer stores no update prefs/state in localStorage. Publish config (`electron-builder.yml` GitHub publish + version/arch `artifactName`) and `.github/workflows/release.yml` must stay aligned with `pickReleaseAsset`.
- Preserve the read-only contract: MySQL calls are limited to `SELECT`, `COUNT`, `information_schema`, and `SHOW CREATE`, as implemented by `src-main/metadata.ts` and `src-main/data-fetch.ts`.
- Choose a focused Vitest file under `apps/desktop/tests/`, in the directory that mirrors the layer you changed (`tests/core`, `tests/main`, `tests/converters`, `tests/renderer`). Tests do not sit beside the implementation; `tests/core/vault.test.ts` remains the cross-layer exception because it covers `src-main/vault.ts` and `src-main/store-json.ts`. Prefer pure functions and injected fakes, following `tests/main/metadata.test.ts` and `tests/main/connection.test.ts`.

## Quality Check

Run from `apps/desktop`:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

`npm run build` is required for Electron/preload/build changes because it type-checks, builds the renderer with Vite, and compiles the CommonJS main process. For release or icon work, also follow [Quality Guidelines](./quality-guidelines.md#icons-and-packaging).

Review that:

- renderer code has no direct `node:*`, `electron`, `mysql2`, or `ssh2` import;
- assigned pools, connections, listeners, and progress subscriptions are cleaned up; review the documented partial-construction gap separately;
- real secrets never enter `nodes.json`, test output, task artifacts, or plaintext export payloads;
- generated SQL remains unexecuted and A-to-B direction remains explicit;
- any new error or status path is covered by a unit test or documented CDP scenario.
