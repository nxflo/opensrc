import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFile } from 'fs/promises'

type QueryLog = { text: string; values?: unknown[] }

const now = '2026-05-15T18:00:00.000Z'
const queryLog: QueryLog[] = []
let lastSessionOpts: unknown = null

function fakeQuery<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }> {
  queryLog.push({ text, values })
  const client = values?.[0]
  const sourceId = values?.[1]
  if (client !== 'client-a' || sourceId !== 'nxflo_site:abc123') {
    return Promise.resolve({ rows: [], rowCount: 0 })
  }

  if (text.includes('nxflo_lead_dispositions')) {
    return Promise.resolve({
      rows: [{
        id: 7,
        client,
        source: 'website_form',
        source_id: sourceId,
        contact_name: 'Ada Lead',
        email: 'ada@example.com',
        phone: '5550100',
        company: 'Analytical Engines',
        disposition: 'new',
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_deals')) {
    return Promise.resolve({
      rows: [{
        deal_id: 'deal-1',
        client,
        source: 'website_form',
        source_id: sourceId,
        title: 'Analytical Engines',
        status: 'open',
        contact_id: 'contact-1',
        display_name: 'Ada Lead',
        email: 'ada@example.com',
        phone: '5550100',
        company_name: 'Analytical Engines',
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_external_links')) {
    return Promise.resolve({
      rows: [{
        entity_type: 'deal',
        entity_id: 'deal-1',
        provider: 'website_form',
        external_id: sourceId,
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  return Promise.resolve({ rows: [], rowCount: 0 })
}

mock.module('../src/core/storage/postgres/connection.js', () => ({
  normalizeClientKey: (client: string) => client.trim().toLowerCase(),
  withDbSession: async <T>(
    fn: (db: { query: typeof fakeQuery }) => Promise<T>,
    opts?: unknown,
  ) => {
    lastSessionOpts = opts
    return fn({ query: fakeQuery })
  },
}))

const {
  resolveLeadCrmSourceId,
  verifyLeadCrmMirror,
} = await import('../src/core/storage/postgres/crmVerification.js')

describe('Lead CRM verification', () => {
  beforeEach(() => {
    queryLog.length = 0
    lastSessionOpts = null
  })

  test('resolves exact and prefixed source ids', () => {
    expect(resolveLeadCrmSourceId({ sourceId: 'custom:42', submissionId: 'ignored' })).toBe('custom:42')
    expect(resolveLeadCrmSourceId({ submissionId: 'abc123', sourceIdPrefix: 'nxflo_site' })).toBe('nxflo_site:abc123')
    expect(resolveLeadCrmSourceId({ submissionId: 'abc123' })).toBe('website_form:abc123')
  })

  test('verifies lead and CRM rows inside one workspace scope', async () => {
    const result = await verifyLeadCrmMirror({
      client: ' Client-A ',
      submissionId: 'abc123',
      sourceIdPrefix: 'nxflo_site',
    })

    expect(result.ok).toBe(true)
    expect(result.client).toBe('client-a')
    expect(result.sourceId).toBe('nxflo_site:abc123')
    expect(result.lead?.id).toBe('7')
    expect(result.deal?.id).toBe('deal-1')
    expect(result.externalLinks).toHaveLength(1)
    expect(lastSessionOpts).toEqual({ skipSchema: true })
    expect(queryLog).toHaveLength(3)
    expect(queryLog.every(query => query.values?.[0] === 'client-a')).toBe(true)
    expect(queryLog.every(query => query.values?.[1] === 'nxflo_site:abc123')).toBe(true)
  })

  test('does not fall back to another workspace when rows are missing', async () => {
    const result = await verifyLeadCrmMirror({
      client: 'other-client',
      sourceId: 'nxflo_site:abc123',
    })

    expect(result.ok).toBe(false)
    expect(result.found).toEqual({ lead: false, deal: false, externalLink: false })
    expect(queryLog).toHaveLength(3)
    expect(queryLog.every(query => query.values?.[0] === 'other-client')).toBe(true)
  })

  test('package exposes the workspace-scoped verifier command', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf-8')) as { scripts?: Record<string, string> }

    expect(pkg.scripts?.['ops:verify:lead-crm']).toBe('bun run scripts/verify-lead-crm.ts')
  })
})
