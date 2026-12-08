import { beforeEach, describe, expect, mock, test } from 'bun:test'

type QueryLog = { text: string; values?: unknown[] }

const now = '2026-05-16T02:45:00.000Z'
const queryLog: QueryLog[] = []
let fallbackMode: 'insert' | 'update' = 'insert'

function leadRow(values: unknown[], id: number) {
  return {
    id,
    client: values[0],
    source: values[1],
    source_id: values[2],
    submitted_at: values[3] ?? null,
    contact_name: values[4] ?? null,
    first_name: values[5] ?? null,
    last_name: values[6] ?? null,
    email: values[7] ?? null,
    phone: values[8] ?? null,
    company: values[9] ?? null,
    service: values[10] ?? null,
    project_type: values[11] ?? null,
    address: values[12] ?? null,
    city: values[13] ?? null,
    state: values[14] ?? null,
    zip: values[15] ?? null,
    message: values[16] ?? null,
    landing_page: values[17] ?? null,
    referer: values[18] ?? null,
    utm: values[19] ? JSON.parse(String(values[19])) : null,
    disposition: values[20] ?? 'new',
    stage_id: values[21] ?? null,
    stage_name: values[22] ?? null,
    pipeline_id: values[23] ?? null,
    deal_value: values[24] ?? null,
    currency: values[25] ?? null,
    raw: values[26] ? JSON.parse(String(values[26])) : {},
    metadata: values[27] ? JSON.parse(String(values[27])) : {},
    notes: values[28] ?? null,
    created_at: now,
    updated_at: now,
  }
}

function missingConflictConstraintError(): Error {
  return Object.assign(
    new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification'),
    { code: '42P10' },
  )
}

async function fakeSessionQuery<Row = Record<string, unknown>>(
  text: string,
  values?: unknown[],
): Promise<{ rows: Row[]; rowCount: number | null }> {
  queryLog.push({ text, values })
  if (text === 'BEGIN' || text === 'COMMIT' || text.startsWith('SELECT pg_advisory_xact_lock')) {
    return { rows: [], rowCount: 0 }
  }
  if (text.startsWith('UPDATE nxflo_lead_dispositions')) {
    const rows = fallbackMode === 'update' && values ? [leadRow(values, 9) as Row] : []
    return { rows, rowCount: rows.length }
  }
  if (text.startsWith('INSERT INTO nxflo_lead_dispositions')) {
    const rows = values ? [leadRow(values, 10) as Row] : []
    return { rows, rowCount: rows.length }
  }
  throw new Error(`Unexpected query: ${text}`)
}

mock.module('../src/core/storage/postgres/connection.js', () => ({
  normalizeClientKey: (client: string) => client.trim().toLowerCase(),
  withDbClient: async <T>(fn: (db: { query: () => Promise<never> }) => Promise<T>) => fn({
    query: () => Promise.reject(missingConflictConstraintError()),
  }),
  withDbSession: async <T>(fn: (db: { query: typeof fakeSessionQuery }) => Promise<T>) => fn({
    query: fakeSessionQuery,
  }),
}))

const { upsertLeadDisposition } = await import('../src/core/storage/postgres/leadDispositions.js')

describe('lead disposition upsert', () => {
  beforeEach(() => {
    queryLog.length = 0
    fallbackMode = 'insert'
  })

  test('falls back when production schema lacks the source uniqueness constraint', async () => {
    const row = await upsertLeadDisposition({
      client: 'nxflo',
      source: 'website_form',
      sourceId: 'nxflo_site:abc123',
      contactName: 'Ada Lead',
      email: 'ada@example.com',
      company: 'Analytical Engines',
    })

    expect(row?.id).toBe(10)
    expect(row?.sourceId).toBe('nxflo_site:abc123')
    expect(queryLog.map(query => query.text)).toEqual([
      'BEGIN',
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      expect.stringContaining('UPDATE nxflo_lead_dispositions'),
      expect.stringContaining('INSERT INTO nxflo_lead_dispositions'),
      'COMMIT',
    ])
    expect(queryLog[1]?.values).toEqual(['lead-disposition:nxflo:website_form:nxflo_site:abc123'])
  })

  test('updates an existing source row during the fallback path', async () => {
    fallbackMode = 'update'

    const row = await upsertLeadDisposition({
      client: 'nxflo',
      source: 'website_form',
      sourceId: 'nxflo_site:abc123',
      contactName: 'Ada Lead',
      disposition: 'contacted',
    })

    expect(row?.id).toBe(9)
    expect(row?.disposition).toBe('contacted')
    expect(queryLog.some(query => query.text.startsWith('INSERT INTO nxflo_lead_dispositions'))).toBe(false)
  })
})
