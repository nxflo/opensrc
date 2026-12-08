#!/usr/bin/env bun
import {
  getPostgresMigrationStatus,
  isPostgresStorageEnabled,
  runPostgresSchemaMigrations,
} from '../src/core/storage/postgres/connection.js'

const dryRun = process.argv.includes('--dry-run') || process.argv.includes('--check')
const statusOnly = process.argv.includes('--status') || process.argv.includes('-s')

function usage(): void {
  console.log(`Usage:
  bun run migrate:postgres-schema [--status] [--dry-run]

  --status   Print migration table state and pending migrations.
  --dry-run  Acquire the schema lock and report pending migrations without applying them.
`)
}

function printStatus(status: Awaited<ReturnType<typeof getPostgresMigrationStatus>>): void {
  console.log(`[status] migration table: ${status.tableReady ? 'ready' : 'missing'}`)
  console.log(`[status] latest migration: ${status.latestMigrationId ?? '<none>'}`)
  console.log(`[status] latest applied at: ${status.latestAppliedAt ?? '<none>'}`)
  console.log(`[status] applied: ${status.applied.length}`)
  for (const row of status.applied) {
    console.log(`  applied ${row.id} ${row.name} ${row.appliedAt} ${row.checksum.slice(0, 12)}`)
  }
  console.log(`[status] pending: ${status.pending.length}`)
  for (const row of status.pending) {
    console.log(`  pending ${row.id} ${row.name} ${row.checksum.slice(0, 12)}`)
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    usage()
    return
  }

  if (!isPostgresStorageEnabled()) {
    console.error('[error] Postgres storage is disabled. Set NXFLO_PG_DSN, DATABASE_URL, or PGHOST/PGDATABASE.')
    process.exitCode = 1
    return
  }

  if (statusOnly) {
    printStatus(await getPostgresMigrationStatus())
    return
  }

  const result = await runPostgresSchemaMigrations({ dryRun })
  const mode = dryRun ? 'dry-run' : 'apply'
  console.log(`[${mode}] applied: ${result.applied.length}`)
  for (const row of result.applied) {
    console.log(`  applied ${row.id} ${row.name} ${row.executionMs}ms ${row.checksum.slice(0, 12)}`)
  }
  console.log(`[${mode}] skipped: ${result.skipped.length}`)
  for (const row of result.skipped) {
    console.log(`  skipped ${row.id} ${row.name} ${row.checksum.slice(0, 12)}`)
  }
  console.log(`[${mode}] pending: ${result.pending.length}`)
  for (const row of result.pending) {
    console.log(`  pending ${row.id} ${row.name} ${row.checksum.slice(0, 12)}`)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
