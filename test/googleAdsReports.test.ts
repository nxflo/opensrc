import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { ToolRegistry } from '../src/core/tools/registry.js'

// Capture the real module first so the pure helpers can be tested un-mocked; the mock
// below spreads it and overrides only the two network-touching functions.
const actual = await import('../src/core/integrations/googleAds.js')
const { assertReadOnlyGaql, resolveGaqlDateRange, microsToUsd, formatGoogleAdsApiError, readGoogleAdsResponse, calendarDateIn } = actual

type Row = Record<string, unknown>
const gaqlCalls: Array<{ client: string; customerId: string; query: string; opts: Record<string, unknown> | undefined }> = []
const tzCalls: Array<{ client: string; customerId: string; loginCustomerId?: string }> = []
let apiError: string | null = null
let fixture: Row[] | ((query: string) => Row[]) = []
let timeZone = 'America/Chicago'

// The exact message getValidToken throws for a workspace with no google_ads token.
const NOT_CONNECTED_ERROR = 'google_ads is not connected for this workspace. Use + → Connect google_ads.'

mock.module('../src/core/integrations/googleAds.js', () => ({
  ...actual,
  runGaql: async (client: string, customerId: string, query: string, opts?: Record<string, unknown>) => {
    gaqlCalls.push({ client, customerId, query, opts })
    if (apiError) throw new Error(apiError)
    return typeof fixture === 'function' ? fixture(query) : fixture
  },
  getCustomerTimeZone: async (client: string, customerId: string, loginCustomerId?: string) => {
    tzCalls.push({ client, customerId, loginCustomerId })
    return timeZone
  },
}))

const {
  GOOGLE_ADS_REPORT_TOOLS,
  GOOGLE_ADS_REPORT_TOOL_NAMES,
  GOOGLE_ADS_READ_TOOL_NAMES,
  googleAdsBiddingStatusTool,
  googleAdsBudgetPacingTool,
  googleAdsChangeHistoryTool,
  googleAdsConversionActionsTool,
  googleAdsGaqlQueryTool,
  googleAdsImpressionShareTool,
  googleAdsSearchTermsReportTool,
} = await import('../src/core/tools/googleAdsReports.js')

function registry(): ToolRegistry {
  const reg = new ToolRegistry()
  for (const tool of GOOGLE_ADS_REPORT_TOOLS) reg.register(tool)
  return reg
}

const CTX = { client: 'Client-A' }
const BASE = { customerId: '123-456-7890' }

const VALID_INPUTS: Record<string, Record<string, unknown>> = {
  google_ads_gaql_query: { ...BASE, query: 'SELECT campaign.id FROM campaign' },
  google_ads_search_terms_report: { ...BASE },
  google_ads_impression_share: { ...BASE },
  google_ads_bidding_status: { ...BASE },
  google_ads_budget_pacing: { ...BASE },
  google_ads_conversion_actions: { ...BASE },
  google_ads_change_history: { ...BASE },
}

const LEGACY_READ_TOOL_NAMES = [
  'google_ads_status',
  'google_ads_list_accounts',
  'google_ads_list_campaigns',
  'google_ads_campaign_insights',
  'google_ads_account_insights',
  'google_ads_keyword_insights',
]

const searchTermRows: Row[] = [
  { searchTermView: { searchTerm: 'drain cleaning springfield' }, segments: { keyword: { info: { text: 'drain cleaning', matchType: 'PHRASE' } } }, campaign: { name: 'Springfield' }, adGroup: { name: 'Drains' }, metrics: { impressions: '120', clicks: '9', costMicros: '45000000', conversions: 2 } },
  { searchTermView: { searchTerm: 'how to clean a drain yourself' }, segments: { keyword: { info: { text: 'drain cleaning', matchType: 'BROAD' } } }, campaign: { name: 'Springfield' }, adGroup: { name: 'Drains' }, metrics: { impressions: '80', clicks: '6', costMicros: '30000000', conversions: 0 } },
  { searchTermView: { searchTerm: 'drain cleaning jobs hiring' }, segments: { keyword: { info: { text: 'drain cleaning', matchType: 'BROAD' } } }, campaign: { name: 'Springfield' }, adGroup: { name: 'Drains' }, metrics: { impressions: '40', clicks: '2', costMicros: '5000000', conversions: 0 } },
]

const isoUtc = (d: Date) => d.toISOString().slice(0, 10)
const daysAgoUtc = (n: number) => isoUtc(new Date(Date.now() - n * 86_400_000))
const spanDays = (start: string, end: string) => (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1

describe('Google Ads read-diagnostics tools', () => {
  beforeEach(() => {
    gaqlCalls.length = 0
    tzCalls.length = 0
    apiError = null
    fixture = []
    timeZone = 'America/Chicago'
  })

  test('registers exactly the seven documented tool names', () => {
    expect(GOOGLE_ADS_REPORT_TOOLS.map(t => t.name).sort()).toEqual(Object.keys(VALID_INPUTS).sort())
  })

  test('exports the derived name lists the registry and agent allowlists spread', () => {
    expect([...GOOGLE_ADS_REPORT_TOOL_NAMES]).toEqual(GOOGLE_ADS_REPORT_TOOLS.map(t => t.name))
    expect([...GOOGLE_ADS_READ_TOOL_NAMES].sort()).toEqual([...GOOGLE_ADS_REPORT_TOOL_NAMES, ...LEGACY_READ_TOOL_NAMES].sort())
    expect(new Set(GOOGLE_ADS_READ_TOOL_NAMES).size).toBe(13)
  })

  test('every tool is read-only and concurrency-safe', () => {
    const tools = registry()
    for (const [name, input] of Object.entries(VALID_INPUTS)) {
      expect(tools.isReadOnly(name, input)).toBe(true)
      expect(tools.isConcurrencySafe(name, input)).toBe(true)
    }
  })

  test('search terms report runs as the calling workspace with an explicit BETWEEN window in the account time zone', async () => {
    fixture = searchTermRows
    const result = await registry().dispatch('google_ads_search_terms_report', { ...BASE, dateRange: 'LAST_7_DAYS', campaignId: '42' }, CTX)

    expect(result.ok).toBe(true)
    expect(gaqlCalls).toHaveLength(1)
    const call = gaqlCalls[0]
    expect(call.client).toBe('Client-A')
    expect(call.customerId).toBe('1234567890')
    expect(call.query).toContain('FROM search_term_view')
    expect(call.query).toMatch(/segments\.date BETWEEN '\d{4}-\d{2}-\d{2}' AND '\d{4}-\d{2}-\d{2}'/)
    expect(call.query).not.toMatch(/DURING/i)
    expect(call.query).toContain('campaign.id = 42')
    expect(call.query).toMatch(/LIMIT 100$/)

    // The preset was resolved in the account's zone, and the zone is echoed on the window.
    expect(tzCalls).toEqual([{ client: 'Client-A', customerId: '1234567890', loginCustomerId: undefined }])
    const data = result.data as { window: { start: string; end: string; timeZone?: string }; totals: Record<string, number>; flags: { zeroConversionTerms: Array<{ searchTerm: string }> }; rows: Array<{ costUsd: number }> }
    expect(data.window.timeZone).toBe('America/Chicago')
    expect(spanDays(data.window.start, data.window.end)).toBe(7)

    expect(result.content).toContain('drain cleaning springfield')
    expect(result.content).toContain('Zero-conversion spend: $35.00 across 2 terms')
    expect(data.totals.spendUsd).toBe(80)
    expect(data.totals.zeroConversionSpendUsd).toBe(35)
    expect(data.flags.zeroConversionTerms.map(t => t.searchTerm)).toEqual(['how to clean a drain yourself', 'drain cleaning jobs hiring'])
    expect(data.rows[0].costUsd).toBe(45)
  })

  test('fully explicit dates skip the time zone lookup and carry no timeZone on the window', async () => {
    const result = await registry().dispatch('google_ads_impression_share', { ...BASE, startDate: '2026-08-01', endDate: '2026-08-07' }, CTX)
    expect(result.ok).toBe(true)
    expect(tzCalls).toHaveLength(0)
    expect((result.data as { window: Record<string, unknown> }).window).toEqual({ start: '2026-08-01', end: '2026-08-07' })
  })

  test('passes loginCustomerId (cleaned) and the abort signal through to runGaql', async () => {
    const controller = new AbortController()
    await registry().dispatch('google_ads_bidding_status', { ...BASE, loginCustomerId: '999-888-7777' }, { client: 'Client-A', signal: controller.signal })
    expect(gaqlCalls[0].opts).toMatchObject({ loginCustomerId: '9998887777' })
    expect(gaqlCalls[0].opts?.signal).toBe(controller.signal)
  })

  test('not-connected workspace gets a soft toolOk with the connect CTA, never a throw', async () => {
    apiError = NOT_CONNECTED_ERROR
    for (const [name, input] of Object.entries(VALID_INPUTS)) {
      const result = await registry().dispatch(name, input, CTX)
      expect(result.ok, name).toBe(true)
      expect(result.content).toBe('Google Ads is not connected for this workspace. Connect it under Integrations, then retry.')
      expect(result.data).toEqual({ connected: false })
    }
    // No separate status pre-check: the token lookup inside runGaql is the check.
    expect(gaqlCalls.length).toBeGreaterThanOrEqual(Object.keys(VALID_INPUTS).length)
  })

  test('API failures come back as toolError with the surfaced message', async () => {
    apiError = 'Google Ads API error: Request contains an invalid argument. — Unrecognized field in the query: \'campaign.foo\'.'
    const result = await registry().dispatch('google_ads_impression_share', BASE, CTX)
    expect(result.ok).toBe(false)
    expect(result.content).toStartWith('Google Ads API error:')
    expect(result.content).toContain('campaign.foo')
  })

  test('invalid customer id is rejected before any network call', async () => {
    const result = await registry().dispatch('google_ads_budget_pacing', { customerId: 'not-an-id' }, CTX)
    expect(result.ok).toBe(false)
    expect(result.content).toContain('customer ID')
    expect(gaqlCalls).toHaveLength(0)
    expect(tzCalls).toHaveLength(0)
  })

  test('gaql_query guards the statement, appends the row cap and returns flattened rows with Usd mirrors', async () => {
    fixture = [{ campaign: { resourceName: 'customers/1/campaigns/2', id: '2', name: 'Springfield' }, metrics: { costMicros: '1230000', clicks: '4' } }]
    const result = await registry().dispatch('google_ads_gaql_query', { ...BASE, query: 'SELECT campaign.id, campaign.name, metrics.cost_micros, metrics.clicks FROM campaign' }, CTX)
    expect(result.ok).toBe(true)
    expect(gaqlCalls[0].query).toBe('SELECT campaign.id, campaign.name, metrics.cost_micros, metrics.clicks FROM campaign LIMIT 200')
    expect(result.content).toContain('1 row(s)')
    expect(result.content).toContain('Springfield')
    const data = result.data as { rows: Row[]; truncated: boolean }
    expect(data.rows[0]).toMatchObject({ 'campaign.id': '2', 'metrics.costMicros': '1230000', 'metrics.costUsd': 1.23 })
    expect(data.truncated).toBe(false)
  })

  test('gaql_query reports truncated when the row cap is hit', async () => {
    fixture = [{ campaign: { id: '1' } }, { campaign: { id: '2' } }]
    const result = await registry().dispatch('google_ads_gaql_query', { ...BASE, query: 'SELECT campaign.id FROM campaign', maxRows: 2 }, CTX)
    expect(result.ok).toBe(true)
    expect((result.data as { truncated: boolean }).truncated).toBe(true)
    expect(result.content).toContain('hit the 2 row cap')
  })

  test('gaql_query rejects statement chaining without touching the API', async () => {
    const result = await registry().dispatch('google_ads_gaql_query', { ...BASE, query: 'SELECT campaign.id FROM campaign WHERE campaign.name = \'x\'; mutate' }, CTX)
    expect(result.ok).toBe(false)
    expect(result.content).toStartWith('GAQL rejected:')
    expect(gaqlCalls).toHaveLength(0)
  })

  test('impression share diagnoses budget-lost vs rank-lost per campaign', async () => {
    fixture = [
      { campaign: { id: '1', name: 'Budget capped', status: 'ENABLED' }, metrics: { impressions: '1000', clicks: '50', costMicros: '100000000', searchImpressionShare: 0.4, searchBudgetLostImpressionShare: 0.45, searchRankLostImpressionShare: 0.15, searchTopImpressionShare: 0.3 } },
      { campaign: { id: '2', name: 'Rank capped', status: 'ENABLED' }, metrics: { impressions: '500', clicks: '20', costMicros: '50000000', searchImpressionShare: 0.2, searchBudgetLostImpressionShare: 0.05, searchRankLostImpressionShare: 0.75, searchTopImpressionShare: 0.0999 } },
      { campaign: { id: '3', name: 'Thin', status: 'ENABLED' }, metrics: { impressions: '3', clicks: '0', costMicros: '0' } },
    ]
    const result = await registry().dispatch('google_ads_impression_share', BASE, CTX)
    expect(result.ok).toBe(true)
    expect(gaqlCalls[0].query).toContain('metrics.search_budget_lost_impression_share')
    expect(gaqlCalls[0].query).toContain("campaign.status != 'REMOVED'")
    expect(gaqlCalls[0].query).toMatch(/LIMIT 500$/)
    const data = result.data as { rows: Array<{ campaignName: string; diagnosis: string; costUsd: number }>; flags: Record<string, string[]>; truncated: boolean }
    expect(data.rows.map(r => r.diagnosis)).toEqual(['budget_lost_dominant', 'rank_lost_dominant', 'insufficient_data'])
    expect(data.flags.budgetConstrained).toEqual(['Budget capped'])
    expect(data.flags.rankConstrained).toEqual(['Rank capped'])
    expect(data.flags.insufficientData).toEqual(['Thin'])
    expect(data.rows[0].costUsd).toBe(100)
    expect(data.truncated).toBe(false)
    expect(result.content).toContain('45.0%')
    expect(result.content).toContain('< 10%')
    expect(result.content).toContain('raising bids will not recover')
    expect(result.content).toContain('more budget will not recover')
  })

  test('bidding status flags search partners ON and limited campaigns', async () => {
    fixture = [
      { campaign: { id: '1', name: 'Springfield', status: 'ENABLED', primaryStatus: 'LIMITED', primaryStatusReasons: ['BIDDING_STRATEGY_LIMITED_BY_BUDGET'], biddingStrategyType: 'MAXIMIZE_CLICKS', advertisingChannelType: 'SEARCH', networkSettings: { targetSearchNetwork: true, targetContentNetwork: false } }, campaignBudget: { amountMicros: '10000000' } },
      { campaign: { id: '2', name: 'B2B', status: 'PAUSED', primaryStatus: 'PAUSED', primaryStatusReasons: ['CAMPAIGN_PAUSED'], biddingStrategyType: 'MANUAL_CPC', advertisingChannelType: 'SEARCH', networkSettings: { targetSearchNetwork: true, targetContentNetwork: true } }, campaignBudget: { amountMicros: '25000000' } },
    ]
    const result = await registry().dispatch('google_ads_bidding_status', BASE, CTX)
    expect(result.ok).toBe(true)
    expect(gaqlCalls[0].query).toContain('campaign.network_settings.target_search_network')
    expect(gaqlCalls[0].query).not.toMatch(/segments\.date/)
    expect(tzCalls).toHaveLength(0)
    const data = result.data as { rows: Array<{ budgetAmountUsd: number }>; flags: { searchPartnersOn: string[]; displayNetworkOnSearch: string[]; limitedOrNotEligible: Array<{ campaignName: string; reasons: string[] }>; biddingMix: Record<string, number> } }
    // Paused campaigns are excluded from the flags — only live delivery matters.
    expect(data.flags.searchPartnersOn).toEqual(['Springfield'])
    expect(data.flags.displayNetworkOnSearch).toEqual([])
    expect(data.flags.limitedOrNotEligible).toEqual([{ campaignName: 'Springfield', primaryStatus: 'LIMITED', reasons: ['BIDDING_STRATEGY_LIMITED_BY_BUDGET'] }])
    expect(data.flags.biddingMix).toEqual({ MAXIMIZE_CLICKS: 1, MANUAL_CPC: 1 })
    expect(data.rows[0].budgetAmountUsd).toBe(10)
    expect(result.content).toContain('Search partners ON')
  })

  test('budget pacing aggregates daily rows per campaign and flags over/under pacing', async () => {
    const days = ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07']
    fixture = days.flatMap(date => [
      { campaign: { id: '1', name: 'Hot', status: 'ENABLED' }, campaignBudget: { amountMicros: '10000000' }, segments: { date }, metrics: { costMicros: '15000000', clicks: '5', conversions: 1 } },
      { campaign: { id: '2', name: 'Cold', status: 'ENABLED' }, campaignBudget: { amountMicros: '100000000' }, segments: { date }, metrics: { costMicros: '10000000', clicks: '2', conversions: 0 } },
    ])
    const result = await registry().dispatch('google_ads_budget_pacing', { ...BASE, startDate: '2026-08-01', endDate: '2026-08-07' }, CTX)
    expect(result.ok).toBe(true)
    expect(gaqlCalls[0].query).toContain('segments.date')
    expect(gaqlCalls[0].query).toContain("BETWEEN '2026-08-01' AND '2026-08-07'")
    expect(gaqlCalls[0].query).toMatch(/LIMIT 10000$/)
    const data = result.data as { rows: Array<Record<string, unknown>>; flags: { overPacing: string[]; underDelivering: string[] }; totals: Record<string, number> }
    const hot = data.rows.find(r => r.campaignName === 'Hot')
    expect(hot).toMatchObject({ budgetAmountUsd: 10, totalSpendUsd: 105, avgDailySpendUsd: 15, pacingPct: 150, daysAtOrOverBudget: 7, windowDays: 7, conversions: 7, pacing: 'over_pacing' })
    const cold = data.rows.find(r => r.campaignName === 'Cold')
    expect(cold).toMatchObject({ budgetAmountUsd: 100, totalSpendUsd: 70, avgDailySpendUsd: 10, pacingPct: 10, daysAtOrOverBudget: 0, pacing: 'under_delivering' })
    expect(data.flags.overPacing).toEqual(['Hot'])
    expect(data.flags.underDelivering).toEqual(['Cold'])
    expect(data.totals.spendUsd).toBe(175)
  })

  test('budget pacing defaults to a 14-day window ending yesterday in the account zone', async () => {
    timeZone = 'UTC'
    await registry().dispatch('google_ads_budget_pacing', BASE, CTX)
    const m = /BETWEEN '(\d{4}-\d{2}-\d{2})' AND '(\d{4}-\d{2}-\d{2})'/.exec(gaqlCalls[0].query)
    expect(m).not.toBeNull()
    expect(spanDays(m![1], m![2])).toBe(14)
    expect(m![2]).toBe(daysAgoUtc(1))
  })

  test('conversion actions joins inventory with windowed counts and flags bidding-invisible actions', async () => {
    fixture = (query: string) => {
      if (query.includes('FROM conversion_action')) {
        return [
          { conversionAction: { resourceName: 'customers/1234567890/conversionActions/11', id: '11', name: 'Form submit', type: 'WEBPAGE', category: 'SUBMIT_LEAD_FORM', status: 'ENABLED', primaryForGoal: true, includeInConversionsMetric: true, countingType: 'ONE_PER_CLICK', clickThroughLookbackWindowDays: '30' } },
          { conversionAction: { resourceName: 'customers/1234567890/conversionActions/12', id: '12', name: 'Calls from ads', type: 'AD_CALL', category: 'PHONE_CALL_LEAD', status: 'ENABLED', primaryForGoal: false, includeInConversionsMetric: false, countingType: 'ONE_PER_CLICK', clickThroughLookbackWindowDays: '30' } },
          { conversionAction: { resourceName: 'customers/1234567890/conversionActions/13', id: '13', name: 'Booked estimate', type: 'UPLOAD_CLICKS', category: 'BOOK_APPOINTMENT', status: 'ENABLED', primaryForGoal: true, includeInConversionsMetric: true, countingType: 'ONE_PER_CLICK', clickThroughLookbackWindowDays: '90' } },
          { conversionAction: { resourceName: 'customers/1234567890/conversionActions/14', id: '14', name: 'Form submit (old)', type: 'WEBPAGE', category: 'SUBMIT_LEAD_FORM', status: 'ENABLED', primaryForGoal: false, includeInConversionsMetric: false, countingType: 'MANY_PER_CLICK', clickThroughLookbackWindowDays: '30' } },
        ]
      }
      expect(query).toContain('FROM campaign')
      expect(query).toContain('segments.conversion_action_name')
      return [
        { segments: { conversionAction: 'customers/1234567890/conversionActions/11', conversionActionName: 'Form submit' }, metrics: { allConversions: 6, conversions: 6 } },
        { segments: { conversionAction: 'customers/1234567890/conversionActions/11', conversionActionName: 'Form submit' }, metrics: { allConversions: 4, conversions: 4 } },
        { segments: { conversionAction: 'customers/1234567890/conversionActions/12', conversionActionName: 'Calls from ads' }, metrics: { allConversions: 5, conversions: 0 } },
      ]
    }
    const result = await registry().dispatch('google_ads_conversion_actions', BASE, CTX)
    expect(result.ok).toBe(true)
    expect(gaqlCalls).toHaveLength(2)
    const data = result.data as { rows: Array<Record<string, unknown>>; flags: { hiddenFromBidding: Array<{ name: string; allConversions: number }>; zeroCountPrimaries: string[]; duplicateCategories: Array<{ category: string; actions: string[] }> }; totals: Record<string, number>; window: { timeZone?: string } }
    expect(data.window.timeZone).toBe('America/Chicago')
    expect(data.rows.find(r => r.name === 'Form submit')).toMatchObject({ allConversions: 10, conversions: 10 })
    expect(data.flags.hiddenFromBidding).toEqual([{ name: 'Calls from ads', allConversions: 5 }])
    expect(data.flags.zeroCountPrimaries).toEqual(['Booked estimate'])
    expect(data.flags.duplicateCategories).toEqual([{ category: 'SUBMIT_LEAD_FORM', actions: ['Form submit', 'Form submit (old)'] }])
    expect(data.totals.allConversions).toBe(15)
    expect(result.content).toContain('Smart Bidding cannot optimize')
  })

  test('change history bounds change_date_time, includes a LIMIT, and flags auto-applied edits', async () => {
    fixture = [
      { changeEvent: { changeDateTime: '2026-09-02 10:15:00', userEmail: 'owner@example.com', clientType: 'GOOGLE_ADS_WEB_CLIENT', changeResourceType: 'CAMPAIGN_BUDGET', changedFields: 'amount_micros', campaign: 'customers/1234567890/campaigns/77' } },
      { changeEvent: { changeDateTime: '2026-09-01 03:00:00', userEmail: '', clientType: 'GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION', changeResourceType: 'AD_GROUP_CRITERION', changedFields: { paths: ['status', 'keyword.match_type'] }, campaign: 'customers/1234567890/campaigns/77', adGroup: 'customers/1234567890/adGroups/5' } },
    ]
    const result = await registry().dispatch('google_ads_change_history', { ...BASE, limit: 50 }, CTX)
    expect(result.ok).toBe(true)
    const query = gaqlCalls[0].query
    expect(query).toContain('FROM change_event')
    expect(query).toMatch(/change_event\.change_date_time >= '\d{4}-\d{2}-\d{2} 00:00:00'/)
    expect(query).toMatch(/change_event\.change_date_time <= '\d{4}-\d{2}-\d{2} 23:59:59'/)
    expect(query).toMatch(/LIMIT 50$/)
    // The guard the raw tool applies must also accept the query we generate ourselves.
    expect(() => assertReadOnlyGaql(query, 500)).not.toThrow()
    const data = result.data as { rows: Array<Record<string, unknown>>; groups: Record<string, Record<string, number>>; flags: { autoApplied: unknown[]; windowClampedToRetention: boolean }; window: { timeZone?: string } }
    expect(data.window.timeZone).toBe('America/Chicago')
    expect(data.flags.windowClampedToRetention).toBe(false)
    expect(data.rows[1]).toMatchObject({ changedFields: ['status', 'keyword.match_type'], campaignId: '77', adGroupId: '5', autoApplied: true })
    expect(data.rows[0]).toMatchObject({ changedFields: ['amount_micros'], autoApplied: false })
    expect(data.groups.byClientType).toEqual({ GOOGLE_ADS_WEB_CLIENT: 1, GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION: 1 })
    expect(data.groups.byUser['(none)']).toBe(1)
    expect(data.flags.autoApplied).toHaveLength(1)
    expect(result.content).toContain('Auto-applied changes: 1')
    expect(result.content).not.toContain('clamped')
  })

  test('change history defaults to exactly 14 days ending today', async () => {
    timeZone = 'UTC'
    await registry().dispatch('google_ads_change_history', BASE, CTX)
    const m = />= '(\d{4}-\d{2}-\d{2}) 00:00:00' AND change_event\.change_date_time <= '(\d{4}-\d{2}-\d{2}) 23:59:59'/.exec(gaqlCalls[0].query)
    expect(m).not.toBeNull()
    expect(m![2]).toBe(daysAgoUtc(0))
    expect(spanDays(m![1], m![2])).toBe(14)
  })

  test('change history clamps an over-long window to the ~30-day retention anchored on today and says so', async () => {
    timeZone = 'UTC'
    const result = await registry().dispatch('google_ads_change_history', { ...BASE, startDate: daysAgoUtc(60), endDate: daysAgoUtc(0) }, CTX)
    expect(result.ok).toBe(true)
    // Explicit dates still consult the account zone here because the retention clamp needs "today".
    expect(tzCalls).toHaveLength(1)
    const m = />= '(\d{4}-\d{2}-\d{2}) 00:00:00' AND change_event\.change_date_time <= '(\d{4}-\d{2}-\d{2}) 23:59:59'/.exec(gaqlCalls[0].query)
    expect(m).not.toBeNull()
    expect(m![1]).toBe(daysAgoUtc(29))
    expect(m![2]).toBe(daysAgoUtc(0))
    expect(spanDays(m![1], m![2])).toBe(30)
    expect((result.data as { flags: { windowClampedToRetention: boolean } }).flags.windowClampedToRetention).toBe(true)
    expect(result.content).toContain('clamped to the ~30-day change_event retention')
  })

  test('change history rejects a window that lies entirely outside retention instead of silently shrinking it', async () => {
    const result = await registry().dispatch('google_ads_change_history', { ...BASE, startDate: '2020-01-01', endDate: '2020-03-01' }, CTX)
    expect(result.ok).toBe(false)
    expect(result.content).toContain('entirely outside the 30-day retention')
    expect(gaqlCalls).toHaveLength(0)
  })

  test('the tool descriptions never point at UX that does not exist', () => {
    for (const tool of GOOGLE_ADS_REPORT_TOOLS) {
      expect(tool.description).not.toMatch(/slash command|approval card|click the/i)
    }
    expect(googleAdsGaqlQueryTool.name).toBe('google_ads_gaql_query')
    expect(googleAdsSearchTermsReportTool.name).toBe('google_ads_search_terms_report')
    expect(googleAdsImpressionShareTool.name).toBe('google_ads_impression_share')
    expect(googleAdsBiddingStatusTool.name).toBe('google_ads_bidding_status')
    expect(googleAdsBudgetPacingTool.name).toBe('google_ads_budget_pacing')
    expect(googleAdsConversionActionsTool.name).toBe('google_ads_conversion_actions')
    expect(googleAdsChangeHistoryTool.name).toBe('google_ads_change_history')
  })
})

describe('assertReadOnlyGaql', () => {
  test('accepts a plain SELECT and appends the row cap', () => {
    expect(assertReadOnlyGaql('  SELECT campaign.id FROM campaign  ', 200)).toBe('SELECT campaign.id FROM campaign LIMIT 200')
  })

  test('clamps an oversized LIMIT and leaves a smaller one alone', () => {
    expect(assertReadOnlyGaql('SELECT campaign.id FROM campaign LIMIT 5000', 200)).toBe('SELECT campaign.id FROM campaign LIMIT 200')
    expect(assertReadOnlyGaql('SELECT campaign.id FROM campaign LIMIT 5', 200)).toBe('SELECT campaign.id FROM campaign LIMIT 5')
  })

  test('rejects non-SELECT, missing FROM and statement chaining', () => {
    expect(() => assertReadOnlyGaql('mutate campaigns', 10)).toThrow(/SELECT/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id', 10)).toThrow(/FROM/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM campaign; SELECT 1', 10)).toThrow(/single statement/)
  })

  test('requires a resource name after FROM without whitelisting resources', () => {
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM 123', 10)).toThrow(/FROM clause must name a resource/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM campaign2', 10)).toThrow(/FROM clause must name a resource/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM', 10)).toThrow(/FROM clause must name a resource/)
    // Unknown-but-well-formed resources pass through; the API is the authority on which resources exist.
    expect(() => assertReadOnlyGaql('SELECT some_new_view.id FROM some_new_view', 10)).not.toThrow()
  })

  test('has no mutation-verb denylist: SQL-ish words inside literals and identifiers are legitimate GAQL', () => {
    expect(assertReadOnlyGaql("SELECT change_event.change_date_time FROM change_event WHERE change_event.resource_change_operation = 'UPDATE' AND change_event.change_date_time >= '2026-08-20 00:00:00' LIMIT 100", 500))
      .toContain("resource_change_operation = 'UPDATE'")
    expect(assertReadOnlyGaql("SELECT campaign.id FROM campaign WHERE campaign.name LIKE '%Spring Update%' LIMIT 10", 200))
      .toBe("SELECT campaign.id FROM campaign WHERE campaign.name LIKE '%Spring Update%' LIMIT 10")
    expect(() => assertReadOnlyGaql("SELECT search_term_view.search_term FROM search_term_view WHERE search_term_view.search_term LIKE '%remove%'", 10)).not.toThrow()
    expect(() => assertReadOnlyGaql("SELECT campaign.network_settings.target_search_network, campaign.status FROM campaign WHERE campaign.status != 'REMOVED'", 10)).not.toThrow()
    expect(() => assertReadOnlyGaql('SELECT asset.id, asset.name FROM asset', 10)).not.toThrow()
  })

  test('rejects LAST_90_DAYS / LAST_365_DAYS with the BETWEEN hint', () => {
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM campaign WHERE segments.date DURING LAST_90_DAYS', 10)).toThrow(/segments\.date BETWEEN/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM campaign WHERE segments.date DURING LAST_365_DAYS', 10)).toThrow(/segments\.date BETWEEN/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id FROM campaign WHERE segments.date DURING LAST_30_DAYS', 10)).not.toThrow()
  })

  test('change_event requires a change_date_time bound AND a LIMIT', () => {
    expect(() => assertReadOnlyGaql('SELECT change_event.user_email FROM change_event LIMIT 10', 10)).toThrow(/change_date_time/)
    expect(() => assertReadOnlyGaql("SELECT change_event.user_email FROM change_event WHERE change_event.change_date_time >= '2026-08-01 00:00:00'", 10)).toThrow(/LIMIT/)
    expect(assertReadOnlyGaql("SELECT change_event.user_email FROM change_event WHERE change_event.change_date_time >= '2026-08-01 00:00:00' LIMIT 10", 10)).toContain('LIMIT 10')
  })

  test('*_asset resources require their parent id in the SELECT list', () => {
    expect(() => assertReadOnlyGaql('SELECT asset.id FROM campaign_asset', 10)).toThrow(/campaign\.id/)
    expect(() => assertReadOnlyGaql('SELECT asset.id FROM ad_group_asset', 10)).toThrow(/ad_group\.id/)
    expect(() => assertReadOnlyGaql('SELECT asset.id FROM customer_asset', 10)).toThrow(/customer\.id/)
    expect(() => assertReadOnlyGaql('SELECT campaign.id, asset.id FROM campaign_asset', 10)).not.toThrow()
    // The parent id must be in SELECT, not merely in WHERE.
    expect(() => assertReadOnlyGaql('SELECT asset.id FROM campaign_asset WHERE campaign.id = 1', 10)).toThrow(/campaign\.id/)
  })
})

describe('resolveGaqlDateRange', () => {
  const today = new Date('2026-09-03T15:00:00Z')

  test('LAST_7_DAYS is the seven days ending yesterday, or today with includeToday', () => {
    expect(resolveGaqlDateRange({ dateRange: 'LAST_7_DAYS' }, { today })).toEqual({ start: '2026-08-27', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_7_DAYS' }, { today, includeToday: true })).toEqual({ start: '2026-08-28', end: '2026-09-03', clamped: false })
  })

  test('other presets resolve to explicit dates, never DURING', () => {
    expect(resolveGaqlDateRange({ dateRange: 'TODAY' }, { today })).toEqual({ start: '2026-09-03', end: '2026-09-03', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'YESTERDAY' }, { today })).toEqual({ start: '2026-09-02', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_14_DAYS' }, { today })).toEqual({ start: '2026-08-20', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_30_DAYS' }, { today })).toEqual({ start: '2026-08-04', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_90_DAYS' }, { today })).toEqual({ start: '2026-06-05', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'THIS_MONTH' }, { today })).toEqual({ start: '2026-09-01', end: '2026-09-03', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_MONTH' }, { today })).toEqual({ start: '2026-08-01', end: '2026-08-31', clamped: false })
  })

  test('defaults to LAST_30_DAYS in UTC when no zone is given', () => {
    expect(resolveGaqlDateRange({}, { today })).toEqual({ start: '2026-08-04', end: '2026-09-02', clamped: false })
  })

  test('resolves "today" in the account time zone, not UTC', () => {
    // 01:30Z on the 4th is still the evening of the 3rd in Phoenix (UTC-7, no DST).
    const lateEvening = new Date('2026-09-04T01:30:00Z')
    expect(resolveGaqlDateRange({ dateRange: 'TODAY' }, { today: lateEvening, timeZone: 'America/Phoenix' })).toEqual({ start: '2026-09-03', end: '2026-09-03', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'TODAY' }, { today: lateEvening })).toEqual({ start: '2026-09-04', end: '2026-09-04', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'TODAY' }, { today: lateEvening, timeZone: 'Australia/Sydney' })).toEqual({ start: '2026-09-04', end: '2026-09-04', clamped: false })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_7_DAYS' }, { today: lateEvening, timeZone: 'America/Phoenix' })).toEqual({ start: '2026-08-27', end: '2026-09-02', clamped: false })
    expect(resolveGaqlDateRange({ startDate: '2026-09-01' }, { today: lateEvening, timeZone: 'America/Phoenix' })).toEqual({ start: '2026-09-01', end: '2026-09-03', clamped: false })
  })

  test('falls back to UTC for an unknown zone', () => {
    expect(calendarDateIn(new Date('2026-09-04T01:30:00Z'), 'America/Phoenix')).toBe('2026-09-03')
    expect(calendarDateIn(new Date('2026-09-04T01:30:00Z'), 'Not/AZone')).toBe('2026-09-04')
    expect(calendarDateIn(new Date('2026-09-04T01:30:00Z'))).toBe('2026-09-04')
  })

  test('retentionDays clamps the start anchored on today and reports it', () => {
    expect(resolveGaqlDateRange({ dateRange: 'LAST_90_DAYS' }, { today, retentionDays: 30 })).toEqual({ start: '2026-08-05', end: '2026-09-02', clamped: true })
    expect(resolveGaqlDateRange({ dateRange: 'LAST_14_DAYS' }, { today, includeToday: true, retentionDays: 30 })).toEqual({ start: '2026-08-21', end: '2026-09-03', clamped: false })
    // Anchored on today, not on the requested end: an old end date does not slide the horizon back.
    expect(resolveGaqlDateRange({ startDate: '2026-07-01', endDate: '2026-08-20' }, { today, retentionDays: 30 })).toEqual({ start: '2026-08-05', end: '2026-08-20', clamped: true })
    expect(resolveGaqlDateRange({ startDate: '2026-08-05', endDate: '2026-09-03' }, { today, retentionDays: 30 })).toEqual({ start: '2026-08-05', end: '2026-09-03', clamped: false })
    expect(() => resolveGaqlDateRange({ startDate: '2020-01-01', endDate: '2020-03-01' }, { today, retentionDays: 30 })).toThrow(/entirely outside the 30-day retention.*2026-08-05/)
    expect(() => resolveGaqlDateRange({ dateRange: 'TODAY' }, { today, retentionDays: 0 })).toThrow(/retentionDays/)
  })

  test('explicit dates pass through and win over the preset', () => {
    expect(resolveGaqlDateRange({ dateRange: 'LAST_7_DAYS', startDate: '2026-01-01', endDate: '2026-01-31' }, { today })).toEqual({ start: '2026-01-01', end: '2026-01-31', clamped: false })
    expect(resolveGaqlDateRange({ startDate: '2026-09-01' }, { today })).toEqual({ start: '2026-09-01', end: '2026-09-03', clamped: false })
  })

  test('rejects malformed or inverted dates', () => {
    expect(() => resolveGaqlDateRange({ startDate: '2026-13-01', endDate: '2026-09-01' }, { today })).toThrow(/calendar date|YYYY-MM-DD/)
    expect(() => resolveGaqlDateRange({ startDate: '20260901', endDate: '2026-09-02' }, { today })).toThrow(/YYYY-MM-DD/)
    expect(() => resolveGaqlDateRange({ startDate: '2026-09-05', endDate: '2026-09-01' }, { today })).toThrow(/on or before/)
    expect(() => resolveGaqlDateRange({ endDate: '2026-09-01' }, { today })).toThrow(/startDate is required/)
  })
})

describe('readGoogleAdsResponse', () => {
  test('parses JSON objects and searchStream arrays on 2xx', async () => {
    expect(await readGoogleAdsResponse(new Response('{"results":[{"campaign":{"id":"1"}}]}', { status: 200 }))).toEqual({ results: [{ campaign: { id: '1' } }] })
    const batches = await readGoogleAdsResponse(new Response('[{"results":[]},{"results":[{"a":1}]}]', { status: 200 }))
    expect(Array.isArray(batches)).toBe(true)
  })

  test('a 204 is the one legitimate empty success', async () => {
    expect(await readGoogleAdsResponse(new Response(null, { status: 204 }))).toEqual({})
  })

  test('an empty or HTML 2xx body is an error, never a silent success', async () => {
    // This is what made the validate-only mutate preflight report ok:true — validateOperations
    // wraps this call in try/catch, so a throw here is exactly what flips it back to ok:false.
    await expect(readGoogleAdsResponse(new Response('', { status: 200 }))).rejects.toThrow(/non-JSON body \(HTTP 200\)/)
    await expect(readGoogleAdsResponse(new Response('<html>Service Unavailable</html>', { status: 200 }))).rejects.toThrow(/non-JSON body \(HTTP 200\)/)
    await expect(readGoogleAdsResponse(new Response('null', { status: 200 }))).rejects.toThrow(/non-JSON body \(HTTP 200\)/)
    await expect(readGoogleAdsResponse(new Response('"ok"', { status: 200 }))).rejects.toThrow(/non-JSON body \(HTTP 200\)/)
  })

  test('non-2xx bodies are fed to formatGoogleAdsApiError whether or not they are JSON', async () => {
    const body = JSON.stringify([{ error: { message: 'Request contains an invalid argument.', details: [{ errors: [{ message: "Unrecognized field in the query: 'campaign.foo'." }] }] } }])
    await expect(readGoogleAdsResponse(new Response(body, { status: 400 }))).rejects.toThrow("Google Ads API error: Request contains an invalid argument. — Unrecognized field in the query: 'campaign.foo'.")
    await expect(readGoogleAdsResponse(new Response('<html>Bad Gateway</html>', { status: 502 }))).rejects.toThrow('Google Ads API error: HTTP 502')
  })
})

describe('money + error helpers', () => {
  test('microsToUsd handles strings, numbers and garbage', () => {
    expect(microsToUsd('1234567')).toBe(1.23)
    expect(microsToUsd(45_000_000)).toBe(45)
    expect(microsToUsd(undefined)).toBe(0)
    expect(microsToUsd('nope')).toBe(0)
  })

  test('formatGoogleAdsApiError surfaces field errors from array-shaped searchStream failures', () => {
    const body = [{ error: { message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT', details: [{ errors: [{ message: "Unrecognized field in the query: 'campaign.foo'." }], requestId: 'req-1' }] } }]
    expect(formatGoogleAdsApiError(body, 400)).toBe("Request contains an invalid argument. — Unrecognized field in the query: 'campaign.foo'. — (request req-1)")
    expect(formatGoogleAdsApiError({ error: { message: 'Unary shape' } }, 403)).toBe('Unary shape')
    expect(formatGoogleAdsApiError(undefined, 502)).toBe('HTTP 502')
  })
})
