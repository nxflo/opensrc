import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

// bun's mock.module is process-global. Capture the real modules so the mocks
// below can spread them (keeping the full export surface for OTHER test files
// that import these modules) and so afterAll can restore the registry.
const actualConnection = { ...(await import('../src/core/storage/postgres/connection.js')) }
const actualLeadDispositions = { ...(await import('../src/core/storage/postgres/leadDispositions.js')) }

afterAll(() => {
  mock.module('../src/core/storage/postgres/connection.js', () => actualConnection)
  mock.module('../src/core/storage/postgres/leadDispositions.js', () => actualLeadDispositions)
})

type QueryLog = { text: string; values?: unknown[] }

const now = '2026-05-13T00:00:00.000Z'
const queryLog: QueryLog[] = []
let leadRows: unknown[] = []
let lastBackfillClient = ''

function json(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function fakeQuery<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }> {
  queryLog.push({ text, values })

  if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
    return Promise.resolve({ rows: [], rowCount: 0 })
  }

  if (text.includes('nxflo_crm_contacts') && text.includes('FOR UPDATE')) {
    const id = String(values?.[1] ?? '')
    return Promise.resolve({
      rows: [{
        id,
        client: values?.[0],
        email: id === 'contact-target' ? null : 'source@example.com',
        phone: id === 'contact-target' ? '4805550100' : null,
        first_name: null,
        last_name: null,
        display_name: id === 'contact-target' ? 'Target Contact' : 'Source Contact',
        company_id: id === 'contact-target' ? null : 'company-source',
        owner_user_id: id === 'contact-target' ? null : 'seat-source',
        owner_display_name: id === 'contact-target' ? null : 'Source Owner',
        owner_email: id === 'contact-target' ? null : 'source.owner@example.com',
        title: id === 'contact-target' ? null : 'Estimator',
        address: null,
        city: null,
        state: null,
        zip: null,
        country: null,
        source: 'nxflo',
        custom_fields: id === 'contact-target' ? { region: 'west' } : { priority: 'high' },
        raw: {},
        metadata: id === 'contact-target' ? { mergedContactIds: ['old-source'] } : {},
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_workspace_users')) {
    return Promise.resolve({
      rows: [{
        id: 'seat-owner',
        email: 'owner@example.com',
        display_name: 'Owner User',
        role: 'owner',
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('UPDATE nxflo_crm_contacts') && text.includes('SET email = NULL')) {
    return Promise.resolve({ rows: [], rowCount: 1 })
  }

  if (text.includes('UPDATE nxflo_crm_contacts') && text.includes('RETURNING *')) {
    return Promise.resolve({
      rows: [{
        id: values?.[1],
        client: values?.[0],
        email: values?.[2],
        phone: '4805550100',
        first_name: null,
        last_name: null,
        display_name: 'Target Contact',
        company_id: values?.[7],
        owner_user_id: values?.[13],
        owner_display_name: null,
        owner_email: null,
        title: values?.[8],
        address: values?.[9],
        city: values?.[10],
        state: values?.[11],
        zip: values?.[12],
        country: null,
        source: 'nxflo',
        custom_fields: jsonValue(values?.[14]),
        raw: {},
        metadata: jsonValue(values?.[15]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('UPDATE nxflo_crm_activities')) {
    return Promise.resolve({ rows: [], rowCount: 2 })
  }

  if (text.includes('nxflo_crm_pipelines')) {
    return Promise.resolve({
      rows: [{
        id: values?.[0],
        client: values?.[1],
        name: values?.[2],
        is_default: true,
        position: 0,
        metadata: jsonValue(values?.[3]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_stages')) {
    return Promise.resolve({
      rows: [{
        id: values?.[0],
        client: values?.[1],
        pipeline_id: values?.[2],
        key: values?.[3],
        name: values?.[4],
        disposition: values?.[5],
        position: values?.[6],
        probability: values?.[7],
        terminal_status: values?.[8],
        metadata: jsonValue(values?.[9]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_companies')) {
    return Promise.resolve({
      rows: [{
        id: values?.[0],
        client: values?.[1],
        name: values?.[2],
        domain: null,
        website: null,
        phone: values?.[3],
        address: values?.[4],
        city: values?.[5],
        state: values?.[6],
        zip: values?.[7],
        country: null,
        raw: jsonValue(values?.[8]),
        metadata: jsonValue(values?.[9]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_contacts')) {
    return Promise.resolve({
      rows: [{
        id: values?.[0],
        client: values?.[1],
        email: values?.[2],
        phone: values?.[3],
        first_name: values?.[4],
        last_name: values?.[5],
        display_name: values?.[6],
        company_id: values?.[7],
        owner_user_id: null,
        owner_display_name: null,
        owner_email: null,
        title: null,
        address: values?.[8],
        city: values?.[9],
        state: values?.[10],
        zip: values?.[11],
        country: null,
        source: values?.[12],
        custom_fields: {},
        raw: jsonValue(values?.[13]),
        metadata: jsonValue(values?.[14]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  if (text.includes('nxflo_crm_deals')) {
    return Promise.resolve({
      rows: [{
        id: values?.[0],
        client: values?.[1],
        title: values?.[2],
        contact_id: values?.[3],
        company_id: values?.[4],
        owner_user_id: null,
        owner_display_name: null,
        owner_email: null,
        pipeline_id: values?.[5],
        stage_id: values?.[6],
        status: values?.[7],
        value: values?.[8],
        currency: values?.[9],
        source: values?.[10],
        source_id: values?.[11],
        submitted_at: values?.[12],
        expected_close_at: null,
        notes: values?.[13],
        custom_fields: {},
        raw: jsonValue(values?.[14]),
        metadata: jsonValue(values?.[15]),
        created_at: now,
        updated_at: now,
      } as Row],
      rowCount: 1,
    })
  }

  return Promise.resolve({ rows: [], rowCount: 0 })
}

function jsonValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return json(value)
  try {
    return json(JSON.parse(value))
  } catch {
    return {}
  }
}

mock.module('../src/core/storage/postgres/connection.js', () => ({
  ...actualConnection,
  normalizeClientKey: (client: string) => client.trim().toLowerCase(),
  withDbClient: async <T>(fn: (db: { query: typeof fakeQuery }) => Promise<T>) => fn({ query: fakeQuery }),
  withDbSession: async <T>(fn: (db: { query: typeof fakeQuery }) => Promise<T>) => fn({ query: fakeQuery }),
}))

mock.module('../src/core/storage/postgres/leadDispositions.js', () => ({
  ...actualLeadDispositions,
  listLeadDispositions: async (client: string) => {
    lastBackfillClient = client
    return leadRows
  },
}))

const {
  backfillCrmFromLeadDispositions,
  listCrmOwners,
  mergeCrmContacts,
  upsertCrmFromLeadDisposition,
} = await import('../src/core/storage/postgres/crm.js')

function leadRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    client: 'Client-A',
    source: 'pipedrive',
    sourceId: 'deal:42',
    submittedAt: '2026-05-13T00:00:00.000Z',
    contactName: 'Ada Lovelace',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ADA@EXAMPLE.COM',
    phone: '(480) 555-0100',
    company: 'Analytical Engines LLC',
    service: 'Drain cleaning',
    projectType: null,
    address: null,
    city: 'Springfield',
    state: 'IL',
    zip: '62701',
    message: null,
    landingPage: null,
    referer: null,
    utm: null,
    disposition: 'won',
    stageId: null,
    stageName: null,
    pipelineId: null,
    dealValue: 4200,
    currency: 'USD',
    raw: {},
    metadata: {},
    notes: 'Ready to schedule',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('CRM postgres storage', () => {
  beforeEach(() => {
    queryLog.length = 0
    leadRows = []
    lastBackfillClient = ''
  })

  test('mirrors a lead disposition into normalized CRM records', async () => {
    const result = await upsertCrmFromLeadDisposition(leadRow())

    expect(result.company?.name).toBe('Analytical Engines LLC')
    expect(result.contact?.email).toBe('ada@example.com')
    expect(result.deal.status).toBe('won')
    expect(result.deal.value).toBe(4200)
    expect(queryLog.some(query => query.text.includes('nxflo_crm_external_links'))).toBe(true)
    expect(queryLog.some(query => query.text.includes('nxflo_crm_timeline_events'))).toBe(true)
    const timelineQuery = queryLog.find(query => query.text.includes('nxflo_crm_timeline_events'))
    expect(timelineQuery?.text).toContain('WHERE source IS NOT NULL AND source_id IS NOT NULL')
  })

  test('ignores malformed email strings when creating CRM contacts', async () => {
    const result = await upsertCrmFromLeadDisposition(leadRow({
      email: 'not-an-email',
      phone: '(480) 555-0100',
    }))
    const contactQuery = queryLog.find(query => query.text.includes('nxflo_crm_contacts'))

    expect(result.contact?.email).toBeNull()
    expect(result.contact?.phone).toBe('4805550100')
    expect(contactQuery?.values?.[2]).toBeNull()
    expect(contactQuery?.values?.[3]).toBe('4805550100')
  })

  test('backfills CRM from the compatibility lead table with normalized client scope', async () => {
    leadRows = [leadRow({ id: 1 }), leadRow({ id: 2, sourceId: 'deal:43', disposition: 'open' })]

    const result = await backfillCrmFromLeadDispositions(' Client-A ')

    expect(result).toEqual({ client: 'client-a', scanned: 2, imported: 2 })
    expect(lastBackfillClient).toBe('client-a')
  })

  test('lists active workspace users as CRM owners', async () => {
    const owners = await listCrmOwners(' Client-A ')

    expect(owners).toEqual([{
      id: 'seat-owner',
      email: 'owner@example.com',
      displayName: 'Owner User',
      role: 'owner',
    }])
    expect(queryLog.at(-1)?.values).toEqual(['client-a'])
  })

  test('merges duplicate contacts in one transaction and moves related rows', async () => {
    const result = await mergeCrmContacts(' Client-A ', 'contact-target', 'contact-source')

    expect(result?.target.id).toBe('contact-target')
    expect(result?.target.email).toBe('source@example.com')
    expect(result?.target.title).toBe('Estimator')
    expect(result?.target.ownerUserId).toBe('seat-source')
    expect(result?.target.customFields).toEqual({ priority: 'high' })
    expect(result?.merged.id).toBe('contact-source')
    expect(result?.movedDeals).toBe(1)
    expect(result?.movedActivities).toBe(2)
    expect(queryLog[0].text).toBe('BEGIN')
    expect(queryLog.some(query => query.text.includes('FOR UPDATE'))).toBe(true)
    expect(queryLog.some(query => query.text.includes('DELETE FROM nxflo_crm_contacts'))).toBe(true)
    expect(queryLog.at(-1)?.text).toBe('COMMIT')
  })
})
