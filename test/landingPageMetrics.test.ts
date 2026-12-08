import { beforeEach, describe, expect, mock, test } from 'bun:test'

type QueryLog = { text: string; values?: unknown[] }

const queryLog: QueryLog[] = []

const viewRows = [{
  page_path: '/launch',
  page_url: 'https://nxflo.io/launch',
  page_title: 'Launch',
  views: 10,
  unique_visitors: 8,
  last_view_at: '2026-05-18T12:00:00.000Z',
}]

const leadRows = [
  {
    landing_page: 'https://nxflo.io/launch?utm_source=meta',
    referer: null,
    source_id: 'nxflo_site:lead-1',
    source: 'website_form',
    disposition: 'won',
    deal_value: 3000,
    submitted_at: '2026-05-18T12:10:00.000Z',
    created_at: '2026-05-18T12:10:00.000Z',
  },
  {
    landing_page: '/launch',
    referer: null,
    source_id: 'nxflo_site:lead-2',
    source: 'website_form',
    disposition: 'new',
    deal_value: 2000,
    submitted_at: '2026-05-18T12:20:00.000Z',
    created_at: '2026-05-18T12:20:00.000Z',
  },
]

const capiRows = [{
  page_path: '/launch',
  event_count: 2,
  success_count: 1,
}]

function fakeQuery<Row = Record<string, unknown>>(
  text: string,
  values?: unknown[],
): Promise<{ rows: Row[]; rowCount: number | null }> {
  queryLog.push({ text, values })
  if (text.includes('INSERT INTO nxflo_landing_page_views')) {
    return Promise.resolve({ rows: [], rowCount: 1 })
  }
  if (text.includes('FROM nxflo_landing_page_views')) {
    return Promise.resolve({ rows: viewRows as Row[], rowCount: viewRows.length })
  }
  if (text.includes('FROM nxflo_lead_dispositions')) {
    return Promise.resolve({ rows: leadRows as Row[], rowCount: leadRows.length })
  }
  if (text.includes('FROM nxflo_capi_events')) {
    return Promise.resolve({ rows: capiRows as Row[], rowCount: capiRows.length })
  }
  throw new Error(`Unexpected query: ${text}`)
}

mock.module('../src/core/storage/postgres/connection.js', () => ({
  normalizeClientKey: (client: string) => client.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
  withDbClient: async <T>(fn: (db: { query: typeof fakeQuery }) => Promise<T>) => fn({ query: fakeQuery }),
}))

const {
  listLandingPageMetrics,
  logLandingPageView,
  normalizeLandingPageIdentity,
} = await import('../src/core/storage/postgres/landingPages.js')

describe('landing page analytics storage', () => {
  beforeEach(() => {
    queryLog.length = 0
  })

  test('normalizes landing pages by path without query strings', () => {
    expect(normalizeLandingPageIdentity('https://nxflo.io/launch?utm_source=meta#hero')).toEqual({
      key: '/launch',
      pageUrl: 'https://nxflo.io/launch',
      pagePath: '/launch',
    })
    expect(normalizeLandingPageIdentity('/pricing?plan=pro')).toEqual({
      key: '/pricing',
      pageUrl: '/pricing',
      pagePath: '/pricing',
    })
  })

  test('logs pageviews with hashed visitor and request fields', async () => {
    await logLandingPageView({
      client: ' Client-A ',
      pageUrl: 'https://nxflo.io/launch?utm_source=meta',
      pageTitle: 'Launch',
      sourceIdPrefix: 'client_a_site',
      visitorId: 'visitor-1',
      sessionId: 'session-1',
      ip: '203.0.113.10',
      userAgent: 'test-agent',
      referer: 'https://nxflo.io/',
      utm: { utm_source: 'meta' },
      occurredAt: '2026-05-18T12:00:00.000Z',
    })

    const insert = queryLog[0]
    expect(insert?.text).toContain('INSERT INTO nxflo_landing_page_views')
    expect(insert?.values?.slice(0, 5)).toEqual([
      'client-a',
      'https://nxflo.io/launch',
      '/launch',
      'Launch',
      'client_a_site',
    ])
    expect(typeof insert?.values?.[5]).toBe('string')
    expect(typeof insert?.values?.[6]).toBe('string')
    expect(typeof insert?.values?.[7]).toBe('string')
    expect(typeof insert?.values?.[8]).toBe('string')
  })

  test('joins pageviews, CRM leads, and CAPI events by landing page', async () => {
    const result = await listLandingPageMetrics(' Client-A ', {
      since: '2026-05-18T00:00:00.000Z',
      limit: 10,
    })

    expect(result.client).toBe('client-a')
    expect(result.rows).toEqual([
      {
        key: '/launch',
        pageUrl: 'https://nxflo.io/launch',
        pagePath: '/launch',
        pageTitle: 'Launch',
        views: 10,
        uniqueVisitors: 8,
        leads: 2,
        wonLeads: 1,
        openLeads: 1,
        lostLeads: 0,
        pipelineValue: 5000,
        conversionRate: 0.2,
        capiEvents: 2,
        capiSuccesses: 1,
        lastViewAt: '2026-05-18T12:00:00.000Z',
        lastLeadAt: '2026-05-18T12:20:00.000Z',
      },
    ])
    expect(result.totals).toEqual({
      views: 10,
      uniqueVisitors: 8,
      leads: 2,
      wonLeads: 1,
      openLeads: 1,
      lostLeads: 0,
      pipelineValue: 5000,
      conversionRate: 0.2,
      capiEvents: 2,
      capiSuccesses: 1,
    })
  })
})
