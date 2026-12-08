import { beforeEach, describe, expect, mock, test } from 'bun:test'

type QueryLog = { text: string; values?: unknown[] }

const queryLog: QueryLog[] = []

const verificationRows = [
  {
    page_path: '/40k',
    source_id_prefix: 'nxflo_site',
    views: 3,
    unique_visitors: 2,
    last_seen: '2026-05-18T22:05:35.000Z',
  },
  {
    page_path: '/bleeding',
    source_id_prefix: 'nxflo_site',
    views: 1,
    unique_visitors: 1,
    last_seen: '2026-05-18T22:05:37.000Z',
  },
]

function fakeQuery<Row = Record<string, unknown>>(
  text: string,
  values?: unknown[],
): Promise<{ rows: Row[]; rowCount: number | null }> {
  queryLog.push({ text, values })
  const client = values?.[0]
  const sourceIdPrefix = values?.[1]
  const paths = values?.[3]
  if (client !== 'nxflo' || sourceIdPrefix !== 'nxflo_site' || !Array.isArray(paths)) {
    return Promise.resolve({ rows: [], rowCount: 0 })
  }

  const rows = verificationRows.filter(row => paths.includes(row.page_path))
  return Promise.resolve({ rows: rows as Row[], rowCount: rows.length })
}

mock.module('../src/core/storage/postgres/connection.js', () => ({
  normalizeClientKey: (client: string) => client.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
  withDbClient: async <T>(fn: (db: { query: typeof fakeQuery }) => Promise<T>) => fn({ query: fakeQuery }),
}))

const {
  normalizeLandingPageVerificationPaths,
  verifyLandingPageCrmMetrics,
} = await import('../src/core/storage/postgres/landingPageVerification.js')

describe('landing page CRM verification', () => {
  beforeEach(() => {
    queryLog.length = 0
  })

  test('normalizes path and URL inputs for verification', () => {
    expect(normalizeLandingPageVerificationPaths([
      'https://nxflo.io/40k?utm_source=meta',
      '/40k',
      '/bleeding#hero',
    ])).toEqual(['/40k', '/bleeding'])
  })

  test('verifies scoped pageview rows and reports missing pages', async () => {
    const result = await verifyLandingPageCrmMetrics({
      client: ' NXFLO ',
      sourceIdPrefix: 'nxflo_site',
      pagePaths: ['/40k', '/bleeding', '/sales-machine'],
      since: '2026-05-18T00:00:00.000Z',
      minViews: 1,
    })

    expect(result.ok).toBe(false)
    expect(result.client).toBe('nxflo')
    expect(result.rows.map(row => row.pagePath)).toEqual(['/40k', '/bleeding'])
    expect(result.missing).toEqual(['/sales-machine'])
    expect(result.belowMinimum).toEqual([])
    expect(queryLog[0]?.values).toEqual([
      'nxflo',
      'nxflo_site',
      '2026-05-18T00:00:00.000Z',
      ['/40k', '/bleeding', '/sales-machine'],
    ])
  })

  test('flags pages below the minimum view threshold', async () => {
    const result = await verifyLandingPageCrmMetrics({
      client: 'nxflo',
      sourceIdPrefix: 'nxflo_site',
      pagePaths: ['/40k', '/bleeding'],
      since: '2026-05-18T00:00:00.000Z',
      minViews: 2,
    })

    expect(result.ok).toBe(false)
    expect(result.missing).toEqual([])
    expect(result.belowMinimum).toEqual(['/bleeding'])
  })
})
