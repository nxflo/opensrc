import { afterAll, describe, expect, mock, test } from 'bun:test'

// Regression for the D3 bug: pg's global type parser (connection.ts) returns
// TIMESTAMP/TIMESTAMPTZ as ISO *strings*, but loadConnectionStatusesFromDb used
// to call .toISOString() on them -> TypeError on every PG-enabled inbox load,
// silently swallowed, leaving the Briefing degraded-integrations panel empty.
//
// Fake the pg layer so withDbClient invokes the callback with a stub db whose
// query() returns rows we control. mock.module must register before tokens.ts
// is imported, hence the dynamic import below + mock.restore() teardown.
let nextRows: Record<string, unknown>[] = []
mock.module('../src/core/storage/postgres/connection.js', () => ({
  withDbClient: async <T>(fn: (db: { query: () => Promise<{ rows: unknown[] }> }) => Promise<T>) =>
    fn({ query: async () => ({ rows: nextRows }) }),
  normalizeClientKey: (c: string) => c,
}))

const { loadConnectionStatusesFromDb } = await import('../src/core/storage/postgres/tokens.js')

afterAll(() => {
  mock.restore()
})

describe('loadConnectionStatusesFromDb — D3 timestamp regression', () => {
  test('string timestamps pass through without throwing', async () => {
    nextRows = [
      {
        platform: 'meta_ads',
        connection_status: 'needs_reauth',
        last_checked_at: '2026-06-19 08:00:00+00',
        last_error: 'token expired',
        updated_at: '2026-06-19 08:05:00+00',
      },
    ]
    const out = await loadConnectionStatusesFromDb('nxflo')
    expect(out).toEqual([
      {
        platform: 'meta_ads',
        status: 'needs_reauth',
        lastCheckedAt: '2026-06-19 08:00:00+00',
        lastError: 'token expired',
        updatedAt: '2026-06-19 08:05:00+00',
      },
    ])
  })

  test('null last_checked_at yields null; a Date still normalizes to ISO', async () => {
    nextRows = [
      {
        platform: 'google_ads',
        connection_status: 'healthy',
        last_checked_at: null,
        last_error: null,
        updated_at: new Date('2026-06-19T08:05:00.000Z'),
      },
    ]
    const [row] = await loadConnectionStatusesFromDb('nxflo')
    expect(row.lastCheckedAt).toBeNull()
    expect(row.updatedAt).toBe('2026-06-19T08:05:00.000Z')
  })
})
