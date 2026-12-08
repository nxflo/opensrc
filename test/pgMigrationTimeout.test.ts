import { describe, expect, test } from 'bun:test'
import { applyPostgresSchemaMigrations } from '../src/core/storage/postgres/connection.js'

// The pool sets a 15s statement_timeout to kill runaway app queries. Schema DDL
// can legitimately exceed that, so the migration runner must exempt itself via
// SET LOCAL statement_timeout = '0' while staying bounded on lock acquisition.
// This pins that the exemption is the FIRST statement in the migration txn
// (before any DDL) so no migration query ever runs under the 15s cap.
describe('applyPostgresSchemaMigrations — statement_timeout exemption', () => {
  test('issues SET LOCAL statement_timeout=0 + lock_timeout before any DDL', async () => {
    const queries: string[] = []
    const fakeClient = {
      query: async (text: string) => {
        queries.push(text)
        return { rows: [], rowCount: 0 }
      },
    }

    await applyPostgresSchemaMigrations(fakeClient as never, { dryRun: true })

    expect(queries.length).toBeGreaterThan(0)
    expect(queries[0]).toContain('SET LOCAL')
    expect(queries[0]).toContain("statement_timeout = '0'")
    expect(queries[0]).toContain("lock_timeout = '3s'")
    // The CREATE TABLE for the migrations ledger must come AFTER the exemption.
    const createIdx = queries.findIndex((q) => q.includes('nxflo_schema_migrations') && q.includes('CREATE TABLE'))
    expect(createIdx).toBeGreaterThan(0)
  })
})
