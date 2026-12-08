import { describe, expect, test } from 'bun:test'
import {
  applyPostgresSchemaMigrations,
  POSTGRES_SCHEMA_MIGRATIONS,
  type DbSessionClient,
} from '../src/core/storage/postgres/connection.js'

interface StoredMigration {
  id: string
  name: string
  checksum: string
}

class FakeDbSessionClient implements DbSessionClient {
  migrations = new Map<string, StoredMigration>()
  schemaQueries = 0

  async query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }> {
    const normalized = text.trim()

    if (normalized.startsWith('CREATE TABLE IF NOT EXISTS nxflo_schema_migrations')) {
      return { rows: [], rowCount: null }
    }

    if (normalized.startsWith('SELECT id, name, checksum FROM nxflo_schema_migrations')) {
      return {
        rows: [...this.migrations.values()] as Row[],
        rowCount: this.migrations.size,
      }
    }

    if (normalized.startsWith('INSERT INTO nxflo_schema_migrations')) {
      const [id, name, checksum] = values as [string, string, string, number]
      this.migrations.set(id, { id, name, checksum })
      return { rows: [], rowCount: 1 }
    }

    // Session pragmas (e.g. the `SET LOCAL statement_timeout = '0'` that exempts
    // schema DDL from the pool-wide timeout) run on every apply call — including
    // dry-run and when nothing is pending — and are NOT migration DDL. Don't count
    // them, so `schemaQueries` stays a true count of applied migration statements.
    if (normalized.startsWith('SET LOCAL') || normalized.startsWith('SET ') || normalized.startsWith('RESET')) {
      return { rows: [], rowCount: null }
    }

    this.schemaQueries += 1
    return { rows: [], rowCount: null }
  }

  release(): void {
    // Test double has no resources to release.
  }
}

describe('postgres schema migrations', () => {
  test('applies pending migrations and records checksums', async () => {
    const client = new FakeDbSessionClient()
    const result = await applyPostgresSchemaMigrations(client)

    expect(result.applied.map(row => row.id)).toEqual(POSTGRES_SCHEMA_MIGRATIONS.map(row => row.id))
    expect(result.pending).toHaveLength(0)
    expect(client.schemaQueries).toBe(POSTGRES_SCHEMA_MIGRATIONS.length)
    expect(client.migrations.size).toBe(POSTGRES_SCHEMA_MIGRATIONS.length)
  })

  test('skips already applied migrations', async () => {
    const client = new FakeDbSessionClient()
    await applyPostgresSchemaMigrations(client)
    client.schemaQueries = 0

    const result = await applyPostgresSchemaMigrations(client)

    expect(result.applied).toHaveLength(0)
    expect(result.skipped.map(row => row.id)).toEqual(POSTGRES_SCHEMA_MIGRATIONS.map(row => row.id))
    expect(result.pending).toHaveLength(0)
    expect(client.schemaQueries).toBe(0)
  })

  test('dry run reports pending migrations without applying schema SQL', async () => {
    const client = new FakeDbSessionClient()
    const result = await applyPostgresSchemaMigrations(client, { dryRun: true })

    expect(result.applied).toHaveLength(0)
    expect(result.pending.map(row => row.id)).toEqual(POSTGRES_SCHEMA_MIGRATIONS.map(row => row.id))
    expect(client.schemaQueries).toBe(0)
    expect(client.migrations.size).toBe(0)
  })

  test('rejects edited migrations after they have been applied', async () => {
    const client = new FakeDbSessionClient()
    client.migrations.set(POSTGRES_SCHEMA_MIGRATIONS[0].id, {
      id: POSTGRES_SCHEMA_MIGRATIONS[0].id,
      name: POSTGRES_SCHEMA_MIGRATIONS[0].name,
      checksum: 'wrong-checksum',
    })

    await expect(applyPostgresSchemaMigrations(client)).rejects.toThrow('checksum mismatch')
  })

  test('accepts a database that recorded an earlier wording of the baseline migration', async () => {
    const [baseline] = POSTGRES_SCHEMA_MIGRATIONS
    const earlierChecksum = baseline.priorChecksums?.[0]
    expect(earlierChecksum).toBeDefined()
    const client = new FakeDbSessionClient()
    client.migrations.set(baseline.id, {
      id: baseline.id,
      name: baseline.name,
      checksum: earlierChecksum as string,
    })

    const result = await applyPostgresSchemaMigrations(client, { dryRun: true })

    expect(result.skipped.map(row => row.id)).toEqual([baseline.id])
    expect(client.schemaQueries).toBe(0)
  })
})
