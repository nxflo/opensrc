# PostgreSQL Setup and Migration

nxflo runs without a database: by default it stores everything under `~/.nxflo` (override with `NXFLO_HOME`). This document covers turning on PostgreSQL (any PostgreSQL with `pgvector`, including Cloud SQL), applying the schema, and backfilling existing filesystem data while keeping the filesystem fallback.

## What Postgres adds

Postgres is enabled when `NXFLO_PG_DSN`, `DATABASE_URL`, or both `PGHOST` and `PGDATABASE` are set (`isPostgresStorageEnabled()` in `src/core/storage/postgres/connection.ts`). Storage is then DB-first with filesystem fallback for the data both backends support (memory files, sessions, integration tokens, workspaces, auth sessions).

Some features exist only with Postgres: the first-party CRM, the landing-page tracker, durable workflows and scheduler claims, audit logs, retention cleanup, and semantic memory search. Without Postgres, workflows and workspace seats are kept in memory only and are lost on restart.

Schema changes are tracked as versioned migrations in `nxflo_schema_migrations`. App boot runs pending migrations behind an advisory lock as a safety net; production deploys should run the migration command before routing traffic.

## Database setup

1. Create a PostgreSQL database (for example `nxflo`) and an app user.
2. Enable the `vector` extension in that database (the app's schema setup also runs this statement, which needs sufficient privileges):

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

## Runtime wiring

Either of these is supported:

- DSN style
  - `NXFLO_PG_DSN=postgresql://USER:PASSWORD@HOST:5432/DB` (or `DATABASE_URL`)

- Component env style
  - `PGHOST` (a hostname, or a Unix socket directory such as `/cloudsql/<PROJECT>:<REGION>:<INSTANCE>` with the Cloud SQL connector)
  - `PGPORT` (default `5432`)
  - `PGDATABASE`
  - `PGUSER`
  - `PGPASSWORD`

Optional:

- `NXFLO_PG_SSL=1` forces TLS, `NXFLO_PG_SSL=0` disables it. `sslmode=require` in the DSN also enables TLS. In production, connections to a non-local, non-socket host must use TLS unless `NXFLO_ALLOW_INSECURE_PG=1`.
- `PGMAX` sets the pool size per process (default 6).

## Schema migrations

Check schema migration status:

```bash
bun run migrate:postgres-schema -- --status
```

Preview pending migrations without persisting changes:

```bash
bun run migrate:postgres-schema -- --dry-run
```

Apply pending schema migrations:

```bash
bun run migrate:postgres-schema
```

The migration runner:

- creates and tracks `nxflo_schema_migrations`
- records migration id, name, checksum, applied timestamp, and execution time
- rejects edited migration SQL after it has been applied
- uses the same `pg_advisory_xact_lock(hashtext('nxflo-schema'))` lock as app boot
- keeps existing startup schema initialization as a compatibility fallback

The migrations are defined inline in `src/core/storage/postgres/connection.ts`: 25 today, `0001 baseline_schema_20260513` through `0025 workspace_files_20260908`. Examples:

- `0001 baseline_schema_20260513`: additive baseline schema.
- `0002 query_performance_indexes_20260513`: targeted indexes for session history, session lookup, workflow run history, workflow webhook lookup, CAPI ZIP streaming, and lead disposition listing.
- `0003` through `0009`: audit indexes, workflow policy/idempotency/cost/RBAC, and workspace seat identity.
- `0010 crm_foundation_20260514`: first-party CRM companies, contacts, pipelines, stages, deals, activities, timeline events, external links, and sync cursors.
- `0011 crm_owner_custom_fields_20260514`: local CRM owner assignment and bounded custom fields.
- `0012 meta_ads_write_idempotency_20260514`: Meta Ads campaign-create idempotency ledger for approved manual writes.
- `0017 stateful_coordination_20260602`: session leases for cross-instance coordination (D-033 in [DECISIONS.md](DECISIONS.md)).

## Backfilling existing filesystem data

Because runtime is DB-first with filesystem fallback:

1. Apply schema migrations with the Postgres env set.
2. Start the app with the same Postgres env.
3. Let normal traffic repopulate the database as users interact.
4. For existing clients, run the one-time storage migration tool. It reads each `$NXFLO_HOME/clients/*/{memory,sessions,integrations}` path, seeds the database through the normal memory/session/token APIs, and leaves the files in place as a fallback.

```bash
bun run migrate:postgres-storage -- --verify --dry-run
bun run migrate:postgres-storage -- --verify
bun run migrate:postgres-storage
```

Checks and behavior:

- `--verify`: scans the filesystem, validates memory taxonomy, and compares counts with PostgreSQL.
- `--dry-run`: validates parsing and emits a migration preview without DB writes.
- The default run writes memory files, sessions, and integration token payloads to PostgreSQL.

The consistency check is token-aware for:

- ad-platform tokens as `*_ads.json`
- the Google shared token as `google_apps.json`
- the legacy Google token fallback `google_calendar.json` (mapped to `google_apps`)

Fallback remains enabled, so a partially written migration does not break chats.

With Postgres enabled, the daemon also copies a client's filesystem data into an empty database the first time that client's memory directory is opened (`src/core/memory/clientMemory.ts`); set `NXFLO_DISABLE_AUTOMIGRATE_FS=1` to skip that.

## Deploy order

1. Point the deploy environment at the target Postgres database.
2. Run `bun run migrate:postgres-schema -- --dry-run`.
3. Run `bun run migrate:postgres-schema`.
4. Deploy app code.
5. Verify `GET /health` shows `postgres.ok: true` and an empty `postgres.migrations.pending` list.
6. Run `bun run migrate:postgres-storage -- --verify`.
7. Run `bun run migrate:postgres-storage` when ready to backfill historical filesystem data.

## Sizing

The default pool of 6 connections per process is sized for small shared-core instances (about 25 connections in total, shared across up to a few instances). Raise `PGMAX` on a larger instance.

## Rollback behavior

Unset all Postgres env vars and restart to return to filesystem-only mode. Data written only to Postgres (CRM, workflows, audit log) is not visible in that mode.

Schema migration rollback is manual by design. Migration `0001 baseline_schema_20260513` is additive and idempotent; roll back app code first, keep the schema in place, and drop newly introduced objects only after confirming no production data is needed.

Migration `0002 query_performance_indexes_20260513` can be rolled back by dropping only its indexes:

- `idx_nxflo_session_entries_client_session_event_id`
- `idx_nxflo_sessions_session_id`
- `idx_nxflo_workflow_runs_client_workflow_started`
- `idx_nxflo_workflows_nodes_gin`
- `idx_nxflo_capi_events_client_zip_id`
- `idx_nxflo_lead_dispositions_client_submitted_id`
