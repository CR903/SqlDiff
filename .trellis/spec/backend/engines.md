# Multi-Engine Contract (MySQL / MariaDB / PostgreSQL)

## 1. Scope / Trigger

- Trigger: cross-layer `NodeMeta.engine` contract, engine adapter dispatch in main, dialect-specific DDL/data SQL generation, multi-engine import/export and Preflight gating.
- Owner modules: `src-core/engine.ts` (pure engine registry), `src-core/dialects/{sql,postgres-table,postgres-routine}.ts`, `src-core/{compare,classify,scenario,data-diff,data-pk}.ts`, `src-main/engines/{types,mysql-adapter,pg-adapter,index}.ts`, `src-main/{connection,metadata,grants,data-fetch,data-run,compare-run,preflight-run,main,preload}.ts`, `src-main/converters/{dbeaver,datagrip}.ts`, `src-renderer/{store,App,sql}.ts` + `styles.css`.
- P1-1 scope: MySQL (existing, zero regression), MariaDB (mysql2 path), PostgreSQL 12+ (schema `public` only). PG Preflight intentionally unsupported until P1-7.

## 2. Signatures

```ts
// src-core/engine.ts
export type Engine = 'mysql' | 'mariadb' | 'postgres';
export const DEFAULT_ENGINE: 'mysql';
export const ENGINES: ReadonlyArray<{ id: Engine; label: string; defaultPort: number; supportsPreflight: boolean }>;
export function normalizeEngine(raw: unknown): Engine;      // invalid/missing -> 'mysql' (legacy compat)
export function resolveEngine(node: { engine?: unknown } | null | undefined): Engine;
export function engineDefaultPort(engine: Engine): number;   // mysql/mariadb 3306, postgres 5432
export function engineLabel(engine: Engine): string;         // MySQL / MariaDB / PostgreSQL
export function isSameEngine(a: unknown, b: unknown): boolean;
export function crossEngineMessage(a: Engine, b: Engine): string; // 不支持跨引擎对比：MySQL ↔ PostgreSQL
export function defaultPortForEngineChange(prev: Engine, next: Engine, currentPort: number): number;
export function sqlFormatterLanguage(engine: Engine): 'mysql' | 'postgresql';
```

```ts
// src-core/types.ts
interface NodeMeta { ...; engine?: Engine } // absent -> mysql

// src-main/engines/types.ts
interface DbPoolLike { query(sql: string, params?: unknown[]): Promise<unknown>; end(): Promise<void> }
interface EngineAdapter {
  engine: Engine;
  defaultPort: number;
  supportsPreflight: boolean;
  createPool(node: NodeMeta, secret: SecretBundle): Promise<DbPoolLike>;
  testConnection(node: NodeMeta, secret: SecretBundle): Promise<ConnTestResult>;
  fetchMetadata(db, node, opts?): Promise<MetadataSnapshot>;
  assessVisibility(db, node): Promise<VisibilityAssessment>;
}
export function getEngineAdapter(engine: Engine): EngineAdapter; // mysql/mariadb -> mysql2 path; postgres -> pg
```

- `NodeMeta.engine` accepted by `buildNodeMeta` on create/update/import; invalid value rejected (`nodes: engine 仅支持 mysql/mariadb/postgres`); legacy `nodes.json`/export JSON/Gist sync without `engine` resolves as `mysql`. Exports use `isNodeMeta` which accepts optional engine.
- `ensureTunnel(node)` default DB port uses `engineDefaultPort(resolveEngine(node))` (PG→5432); `buildPgPoolConfig` uses `pg` (`Pool`) with SSH local port rewrite like MySQL.
- `compare.run`/`data.tables`/`data-run`: both sides must have the same engine; mismatch rejected before opening any DB connection with `crossEngineMessage`; renderer store also blocks before IPC and shows the same text.
- DBeaver/DataGrip exports: mysql/mariadb → MySQL provider or mariadb JDBC as implemented; postgres → `postgresql` provider / `jdbc:postgresql://host:port/db` with PG driver; still topology-only/no secrets; invalid engine rejected.
- `preflight.run`: PG rejected with `Preflight/加速建议当前仅支持 MySQL 与 MariaDB` (main + renderer store guard); MySQL/MariaDB unchanged.
- `sql.format` accepts optional `engine` (`postgres` → `postgresql`, else `mysql`); falls back to original text on failure.

## 3. Contracts

- **Engine resolution**: every engine consumer must call `resolveEngine` rather than reading `node.engine` raw; new nodes write normalized engine; UI NodeModal engine select defaults mysql and changes port only when the current port equals the previous engine's default (`defaultPortForEngineChange`).
- **MySQL/MariaDB**: MariaDB reuses the entire mysql2 path (SQL, SHOW CREATE, grants, data pagination, Preflight, MySQL diff output). MySQL existing DDL/diff/SQL output must remain byte-compatible; `src-core/diff.ts` MySQL generation is untouched.
- **PostgreSQL metadata** (`pg-adapter.ts`, read-only `SELECT`/`pg_catalog` queries parameterized with `$1`; schema fixed `public`):
  - tables/views/routines/functions from `pg_class`/`pg_namespace`/`pg_proc` (`prokind` filters; aggregates/window functions excluded; materialized views excluded in P1);
  - generated canonical DDL: `CREATE TABLE` (columns ordered by `attnum`, `format_type`, NOT NULL, defaults, identity/generated, PK/UNIQUE/CHECK constraints), `CREATE [UNIQUE] INDEX` (`pg_get_indexdef`), `CREATE OR REPLACE VIEW` (`pg_get_viewdef`), `CREATE OR REPLACE FUNCTION/PROCEDURE` (`pg_get_functiondef`);
  - per-object/query failures degrade to `CoverageSkip` entries (coverable `skipped`) and never turn into fake DROP; connection errors map to readable codes (`PG_AUTH`/`PG_DATABASE_NOT_FOUND`/`PG_TIMEOUT`/`PG_CONNECT`, etc.) without leaking passwords;
  - visibility uses conservative `has_table_privilege`/`has_function_privilege` probes: any denied → `partial` (A/B intersection narrowing); probe failure → `reliable:false`.
- **PostgreSQL structure diff**: `compareRun` gets `dialect: 'mysql' | 'postgres'` (default mysql); PG table diff parses canonical DDL into a model and emits PG `ALTER TABLE` statements (ADD/DROP COLUMN, ALTER COLUMN TYPE with `USING` + `[需人工确认]` comment, SET/DROP NOT NULL/DEFAULT, constraints, indexes, identity); routines/views emit PG create/drop/replace semantics; unparseable or generated-column changes emit `[需人工确认]` comments only — never dangerous guessed ALTER. `classify`/`scenario` action derivation supports PG statements so task cards classify them correctly (table/column/index/view/function/procedure add/modify/drop).
- **PostgreSQL data compare**: dialect SQL uses double-quoted identifiers, `$n` params, `LIMIT ... OFFSET ...`, `COUNT(*)::bigint`, tuple PK comparison; DML literals/escaping are PG-specific (single-quote doubling, TRUE/FALSE, bytea etc.). MySQL default path keeps exact existing SQL/output.
- **No execution**: all generated SQL/DDL is only exported/displayed; read-only queries only (`SELECT`, catalog reads, `SHOW` for MySQL family).

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| `node.engine` missing (legacy) | treated as `mysql` |
| `node.engine` invalid on create/update/import | readable error `nodes: engine 仅支持 mysql/mariadb/postgres` |
| cross-engine A/B (UI or main) | same message `不支持跨引擎对比：<A> ↔ <B>`; no connection opened, no capture |
| PostgreSQL Preflight request (UI or main) | readable error `Preflight/加速建议当前仅支持 MySQL 与 MariaDB`; no fake report |
| PG connection/auth/database/timeout | readable Chinese error, password redacted |
| PG metadata object/query failure | recorded in `skipped`; other objects still compared; no fake DROP |
| PG DDL cannot be parsed / generated column expression changed | `[需人工确认]` comment, no dangerous ALTER |
| PG overloaded functions / schemas other than `public` / mviews / aggregates | known P1 limitation documented; skipped/conflict conservative |
| DBeaver/DataGrip export invalid engine | validated/rejected; no secrets in output |
| `sql.format` fails | falls back to original SQL text |

## 5. Good / Base / Bad Cases

- Good: MySQL↔MySQL existing outputs identical; MariaDB pairs behave exactly like MySQL with label/port/export differences; PostgreSQL↔PostgreSQL compares canonical PG DDL + data and generates PG ALTERs/task cards; cross-engine is stopped in UI with no IPC and again in main before connecting.
- Base: old `nodes.json` / export JSON without `engine` loads as MySQL; PG Preflight attempt shows clear unsupported message.
- Bad: comparing MySQL vs PostgreSQL must never attempt metadata collection or emit MySQL `CHANGE COLUMN` for PG; PG canonical DDL parse failure must not emit guessed destructive ALTER; PG query failure must not mark objects as dropped.

## 6. Tests Required

- `tests/core/engine.test.ts`: normalization/default port/label/same-engine/cross-engine message/port-change rule/formatter language.
- `tests/core/postgres-diff.test.ts`: canonical DDL parse + table diff (columns/type/null/default/constraints/indexes/identity/generated manual warning) + view/function/procedure diff + classify/scenario action derivation; golden strings.
- `tests/core/data-dialect.test.ts`: MySQL outputs unchanged + PG identifier quoting/pagination/count/PK predicates/DML literal escaping golden.
- `tests/main/pg-adapter.test.ts`: fake query rows for tables/columns/constraints/indexes/views/routines; SQL calls parameterized/read-only; skipped degradation; error mapping/redaction; visibility conservative.
- `tests/main/engines.test.ts`: adapter dispatch, MariaDB path, tunnel default port per engine, cross-engine rejection, legacy `isNodeMeta`.
- `tests/main/data-dialect-fetch.test.ts`: data fetch/count/PK SQL per engine with fake pools.
- `tests/converters/multi-engine.test.ts`: DBeaver/DataGrip exports for mysql/mariadb/postgres, deterministic, no secrets, invalid engine rejection.
- `tests/renderer/engine.test.ts` + `sql-engine.test.ts`: renderer engine helpers, store cross-engine rejection/Preflight PG guard, SQL formatter language.
- Existing MySQL suites (diff/compare/metadata/data/preflight/converters) must stay green with unchanged expectations.
- Real MariaDB/PostgreSQL integration is unverified in environments without DB/Docker; task `verification.md` must list this explicitly.

## 7. Wrong vs Correct

#### Wrong
```ts
// raw engine read, connect before checking engines, or MySQL-only SQL for PG
const a = await createMysqlPool(nodeA, secretA);
if (hasDataScope) await fetchPageByPK(pool, table, '`id` > ? LIMIT ?, ?');
// PG preflight falls through into MySQL SHOW GRANTS queries
```

#### Correct
```ts
const ea = resolveEngine(nodeA), eb = resolveEngine(nodeB);
if (!isSameEngine(ea, eb)) throw new Error(crossEngineMessage(ea, eb)); // before any connection
const adapter = getEngineAdapter(ea); // mysql2 for mysql/mariadb; pg for postgres
if (ea === 'postgres' && wantsPreflight) throw new Error('Preflight/加速建议当前仅支持 MySQL 与 MariaDB');
// PG metadata comes from parameterized pg_catalog SELECTs producing canonical DDL; diff uses dialect: 'postgres'
```
