import { z } from 'zod'
import {
  GAQL_DATE_PRESETS,
  type GaqlDatePreset,
  assertReadOnlyGaql,
  cleanCustomerId,
  getCustomerTimeZone,
  microsToUsd,
  resolveGaqlDateRange,
  runGaql,
} from '../integrations/googleAds.js'
import { defineTool, toolError, toolOk } from './types.js'
import type { ToolContext, ToolResult } from './types.js'

// ── Read-diagnostics for Google Ads ─────────────────────────────────
//
// Every tool here is read-only and concurrency-safe: GAQL searchStream against the
// WORKSPACE's own OAuth token (per-workspace auth, exactly as the existing
// google_ads_* wrappers). No mutate, no shared credentials, no env-sourced tokens.
// Output contract: toolOk(markdownSummary, data) with compact JSON
// { customerId, window?: { start, end, timeZone? }, rows, totals?, flags?, truncated }
// and every *Micros mirrored as *Usd. Window dates are account-local (resolved in
// customer.time_zone). Impression-share fields arrive as 0–1 fractions and are
// reported as percentages in the summary.

type Row = Record<string, unknown>

/** The one connect CTA every tool here emits. /integrations is a real route; never point at UX that does not exist. */
const NOT_CONNECTED_MESSAGE = 'Google Ads is not connected for this workspace. Connect it under Integrations, then retry.'

const CustomerIdSchema = z.string().describe('Google Ads customer id, digits or 123-456-7890')
const LoginCustomerIdSchema = z.string().optional().describe('Manager (MCC) account id when the customer is accessed through a manager')
const DateRangeSchema = z.enum(GAQL_DATE_PRESETS).optional().describe(
  'Date window preset. LAST_N_DAYS = the N days ending yesterday (Google convention). Ignored when startDate/endDate are given.',
)
const StartDateSchema = z.string().optional().describe('Explicit window start, YYYY-MM-DD (overrides dateRange)')
const EndDateSchema = z.string().optional().describe('Explicit window end, YYYY-MM-DD (defaults to today when startDate is given)')
const CampaignIdSchema = z.string().optional().describe('Restrict to one campaign id (digits)')

// ── Small pure helpers ──────────────────────────────────────────────

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

type Prepared<T> = { ok: true; value: T } | { ok: false; error: string }
/** Input validation + window resolution, with every failure returned as a message instead of a throw. */
async function prepare<T>(fn: () => T | Promise<T>): Promise<Prepared<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

function cleanCampaignId(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const id = raw.trim()
  if (!/^\d+$/.test(id)) throw new Error('campaignId must contain only digits.')
  return id
}

/** Collapse template whitespace so the emitted GAQL is one readable line. Only our own literals pass through here. */
function gaql(parts: string): string {
  return parts.replace(/\s+/g, ' ').trim()
}

function get(row: Row, path: string): unknown {
  let cur: unknown = row
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = (cur as Row)[key]
  }
  return cur
}

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback
  return typeof v === 'string' ? v : String(v)
}

function num(v: unknown): number {
  let n = Number.NaN
  if (typeof v === 'number') n = v
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function bool(v: unknown): boolean {
  return v === true || v === 'true'
}

function usd(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Impression-share fractions. Google masks the tails: 0.0999 literally means "< 10%"
 * and 0.9001 means "> 90%"; null means the API had too little data to report.
 */
function sharePct(fraction: number | null): string {
  if (fraction === null) return 'n/a'
  if (Math.abs(fraction - 0.0999) < 1e-6) return '< 10%'
  if (Math.abs(fraction - 0.9001) < 1e-6) return '> 90%'
  return `${(fraction * 100).toFixed(1)}%`
}

function pct(n: number): string {
  return `${n.toFixed(0)}%`
}

function clip(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text
}

function mdTable(headers: string[], rows: string[][]): string {
  const cells = (cols: string[]) => `| ${cols.map(c => c.replace(/\|/g, '\\|')).join(' | ')} |`
  return [cells(headers), `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(cells)].join('\n')
}

function windowLabel(window: { start: string; end: string }): string {
  return window.start === window.end ? window.start : `${window.start} → ${window.end}`
}

function windowDays(window: { start: string; end: string }): number {
  const ms = Date.parse(`${window.end}T00:00:00Z`) - Date.parse(`${window.start}T00:00:00Z`)
  return Math.max(1, Math.round(ms / 86_400_000) + 1)
}

/** Flatten a searchStream row to dot paths, mirroring every *Micros as *Usd. Arrays are kept as JSON. */
function flattenRow(row: Row, prefix = '', out: Row = {}): Row {
  for (const [key, value] of Object.entries(row)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flattenRow(value as Row, path, out)
    } else {
      out[path] = Array.isArray(value) ? JSON.stringify(value) : value
      if (/Micros$/.test(path)) out[path.replace(/Micros$/, 'Usd')] = microsToUsd(value)
    }
  }
  return out
}

function resourceId(resourceName: unknown): string {
  const s = str(resourceName)
  const idx = s.lastIndexOf('/')
  return idx >= 0 ? s.slice(idx + 1) : s
}

// ── Shared execution wrapper ────────────────────────────────────────

/** getValidToken's not-connected failure — the token lookup runGaql performs anyway, so no separate pre-check. */
function isNotConnectedError(err: unknown): boolean {
  return /is not connected/i.test(errorMessage(err))
}

/**
 * Runs the GAQL work. A not-connected workspace comes back as a soft toolOk with the
 * single connect CTA (never a throw to the model); every other failure is a toolError
 * carrying the field-level message surfaced by formatGoogleAdsApiError instead of a
 * bare HTTP status.
 */
async function withGoogleAds(run: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await run()
  } catch (err) {
    if (isNotConnectedError(err)) return toolOk(NOT_CONNECTED_MESSAGE, { connected: false })
    return toolError(`Google Ads API error: ${errorMessage(err)}`)
  }
}

interface QueryTarget {
  cid: string
  loginCustomerId?: string
  campaignId?: string
}

function targetFrom(input: { customerId: string; loginCustomerId?: string; campaignId?: string }): QueryTarget {
  return {
    cid: cleanCustomerId(input.customerId),
    loginCustomerId: input.loginCustomerId ? cleanCustomerId(input.loginCustomerId) : undefined,
    campaignId: cleanCampaignId(input.campaignId),
  }
}

// Row caps. Each appears once here and is used for BOTH the query's LIMIT and the
// truncation flag, so the two can never drift.
/** Entity listings (campaigns, conversion actions) — no real account has more. */
const ENTITY_ROW_CAP = 500
/** Segmented rows (per day, per conversion action) — entity count × segment cardinality. */
const SEGMENTED_ROW_CAP = 10_000

/** Runs one GAQL query as the calling workspace. `truncated` has one definition: the query's LIMIT was hit. */
async function runFor(ctx: ToolContext, target: QueryTarget, query: string, limit: number): Promise<{ rows: Row[]; truncated: boolean }> {
  const rows = await runGaql(ctx.client, target.cid, query, { loginCustomerId: target.loginCustomerId, signal: ctx.signal })
  return { rows, truncated: rows.length >= limit }
}

// ── Date windows ────────────────────────────────────────────────────

interface WindowInput {
  dateRange?: GaqlDatePreset
  startDate?: string
  endDate?: string
}

interface WindowOptions {
  /** Preset used when the caller gives neither dateRange nor explicit dates. */
  defaultPreset?: GaqlDatePreset
  /** LAST_N_DAYS ends today instead of yesterday. */
  includeToday?: boolean
  /** Clamp the start to the API's retention horizon (anchored on today). */
  retentionDays?: number
}

/** Account-local calendar window as emitted in `data.window`. timeZone is present whenever the account's zone was consulted. */
interface ReportWindow {
  start: string
  end: string
  timeZone?: string
}

/**
 * segments.date / change_date_time are in the ACCOUNT's time zone, so presets are
 * resolved against the account's calendar day (customer.time_zone, cached per
 * workspace+customer), not UTC. The lookup is skipped when "today" is irrelevant —
 * both dates explicit and no retention clamp.
 */
async function resolveWindow(ctx: ToolContext, target: QueryTarget, input: WindowInput, opts: WindowOptions = {}): Promise<{ window: ReportWindow; clamped: boolean }> {
  const fullyExplicit = Boolean(input.startDate && input.endDate)
  const needsToday = !fullyExplicit || opts.retentionDays !== undefined
  const timeZone = needsToday ? await getCustomerTimeZone(ctx.client, target.cid, target.loginCustomerId) : undefined
  const { start, end, clamped } = resolveGaqlDateRange(
    { dateRange: input.dateRange ?? opts.defaultPreset, startDate: input.startDate, endDate: input.endDate },
    { timeZone, includeToday: opts.includeToday, retentionDays: opts.retentionDays },
  )
  return { window: timeZone ? { start, end, timeZone } : { start, end }, clamped }
}

function prepareWindowed(
  ctx: ToolContext,
  input: WindowInput & { customerId: string; loginCustomerId?: string; campaignId?: string },
  opts?: WindowOptions,
): Promise<Prepared<{ target: QueryTarget; window: ReportWindow; clamped: boolean }>> {
  return prepare(async () => {
    const target = targetFrom(input)
    const { window, clamped } = await resolveWindow(ctx, target, input, opts)
    return { target, window, clamped }
  })
}

// ── 1. Raw read-only GAQL ───────────────────────────────────────────

export const googleAdsGaqlQueryTool = defineTool({
  name: 'google_ads_gaql_query',
  description: [
    'Run a read-only GAQL query (SELECT ... FROM ...) against a Google Ads account via searchStream and return the rows.',
    'Use explicit segments.date BETWEEN dates (LAST_90_DAYS is not a valid literal). A LIMIT is added or clamped to maxRows.',
    'Rejected outright: statement chaining, change_event without a date bound + LIMIT, *_asset resources without their parent id.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    query: z.string().min(10).describe('GAQL SELECT statement'),
    maxRows: z.number().int().min(1).max(1000).default(200).describe('Row cap (default 200, max 1000)'),
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepare(() => ({
      target: targetFrom(input),
      query: assertReadOnlyGaql(input.query, input.maxRows),
    }))
    if (!prep.ok) return toolError(`GAQL rejected: ${prep.error}`)
    const { target, query } = prep.value
    return withGoogleAds(async () => {
      const { rows: raw, truncated } = await runFor(ctx, target, query, input.maxRows)
      const rows = raw.map(r => flattenRow(r))
      const data = { customerId: target.cid, query, rows, truncated }
      if (rows.length === 0) {
        return toolOk(`Query returned 0 rows.\n\n\`${query}\``, data)
      }
      const columns: string[] = []
      for (const row of rows.slice(0, 20)) {
        for (const key of Object.keys(row)) if (!columns.includes(key) && !/^resourceName$|\.resourceName$/.test(key)) columns.push(key)
      }
      const shown = columns.slice(0, 8)
      const table = mdTable(
        shown.map(c => clip(c, 28)),
        rows.slice(0, 20).map(r => shown.map(c => clip(str(r[c], ''), 24))),
      )
      const notes = [
        `${rows.length} row(s)${truncated ? ` — hit the ${input.maxRows} row cap, results are truncated` : ''}.`,
        columns.length > shown.length ? `Showing ${shown.length} of ${columns.length} columns (full rows in data).` : '',
        rows.length > 20 ? 'Showing the first 20 rows (full rows in data).' : '',
      ].filter(Boolean)
      return toolOk(`${notes.join(' ')}\n\n${table}`, data)
    })
  },
})

// ── 2. Search terms report ──────────────────────────────────────────

export const googleAdsSearchTermsReportTool = defineTool({
  name: 'google_ads_search_terms_report',
  description: [
    'Search terms report for a Google Ads account: what people actually typed, the keyword that matched, cost, clicks and conversions per term, ordered by cost.',
    'Flags zero-conversion spend (negative-keyword candidates). Read-only.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    dateRange: DateRangeSchema,
    startDate: StartDateSchema,
    endDate: EndDateSchema,
    campaignId: CampaignIdSchema,
    limit: z.number().int().min(1).max(500).default(100).describe('Max terms (default 100, max 500)'),
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepareWindowed(ctx, input)
    if (!prep.ok) return toolError(prep.error)
    const { target, window } = prep.value
    return withGoogleAds(async () => {
      const query = gaql(`
        SELECT search_term_view.search_term, segments.keyword.info.text, segments.keyword.info.match_type,
               campaign.name, ad_group.name,
               metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
        FROM search_term_view
        WHERE segments.date BETWEEN '${window.start}' AND '${window.end}'
        ${target.campaignId ? `AND campaign.id = ${target.campaignId}` : ''}
        ORDER BY metrics.cost_micros DESC
        LIMIT ${input.limit}
      `)
      const { rows: raw, truncated } = await runFor(ctx, target, query, input.limit)
      const rows = raw.map(r => {
        const costMicros = num(get(r, 'metrics.costMicros'))
        return {
          searchTerm: str(get(r, 'searchTermView.searchTerm')),
          keywordText: str(get(r, 'segments.keyword.info.text')),
          matchType: str(get(r, 'segments.keyword.info.matchType')),
          campaignName: str(get(r, 'campaign.name')),
          adGroupName: str(get(r, 'adGroup.name')),
          impressions: num(get(r, 'metrics.impressions')),
          clicks: num(get(r, 'metrics.clicks')),
          costMicros,
          costUsd: microsToUsd(costMicros),
          conversions: round2(num(get(r, 'metrics.conversions'))),
        }
      })
      const totalCost = round2(rows.reduce((s, r) => s + r.costUsd, 0))
      const wasted = rows.filter(r => r.costUsd > 0 && r.conversions === 0)
      const wastedCost = round2(wasted.reduce((s, r) => s + r.costUsd, 0))
      const totals = {
        terms: rows.length,
        spendUsd: totalCost,
        clicks: rows.reduce((s, r) => s + r.clicks, 0),
        conversions: round2(rows.reduce((s, r) => s + r.conversions, 0)),
        zeroConversionTerms: wasted.length,
        zeroConversionSpendUsd: wastedCost,
        zeroConversionSpendShare: totalCost > 0 ? round2(wastedCost / totalCost) : 0,
      }
      const flags = {
        zeroConversionTerms: wasted.slice(0, 25).map(r => ({
          searchTerm: r.searchTerm, costUsd: r.costUsd, clicks: r.clicks, campaignName: r.campaignName, adGroupName: r.adGroupName,
        })),
      }
      const data = { customerId: target.cid, window, rows, totals, flags, truncated }
      if (rows.length === 0) {
        return toolOk(`No search terms with traffic for ${windowLabel(window)}.`, data)
      }
      const table = mdTable(
        ['Search term', 'Keyword (match)', 'Campaign', 'Clicks', 'Cost', 'Conv'],
        rows.slice(0, 15).map(r => [
          clip(r.searchTerm, 40), clip(`${r.keywordText} (${r.matchType})`, 32), clip(r.campaignName, 28),
          String(r.clicks), usd(r.costUsd), String(r.conversions),
        ]),
      )
      const summary = [
        `Search terms ${windowLabel(window)}: ${rows.length} terms, ${usd(totalCost)} spend, ${totals.clicks} clicks, ${totals.conversions} conversions${truncated ? ` (hit the ${input.limit}-term cap; ordered by cost so the tail is small)` : ''}.`,
        `Zero-conversion spend: ${usd(wastedCost)} across ${wasted.length} terms (${pct(totals.zeroConversionSpendShare * 100)} of spend).`,
        wasted.length > 0 ? `Top negative candidates: ${wasted.slice(0, 8).map(r => `"${r.searchTerm}" ${usd(r.costUsd)}`).join(', ')}.` : '',
        '',
        table,
      ].filter(line => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

// ── 3. Impression share ─────────────────────────────────────────────

type ShareDiagnosis = 'budget_lost_dominant' | 'rank_lost_dominant' | 'balanced' | 'insufficient_data'

function diagnoseShare(budgetLost: number | null, rankLost: number | null): ShareDiagnosis {
  if (budgetLost === null && rankLost === null) return 'insufficient_data'
  const b = budgetLost ?? 0
  const r = rankLost ?? 0
  if (b === 0 && r === 0) return 'balanced'
  if (b >= r * 1.5) return 'budget_lost_dominant'
  if (r >= b * 1.5) return 'rank_lost_dominant'
  return 'balanced'
}

const SHARE_DOCTRINE: Record<ShareDiagnosis, string> = {
  budget_lost_dominant: 'budget is the constraint — raising bids will not recover this share; raise budget or narrow targeting',
  rank_lost_dominant: 'rank is the constraint — more budget will not recover this share; work bid × quality (bids, ad relevance, landing page)',
  balanced: 'lost share is split roughly evenly between budget and rank',
  insufficient_data: 'not enough auction data for Google to report share (thin volume)',
}

export const googleAdsImpressionShareTool = defineTool({
  name: 'google_ads_impression_share',
  description: [
    'Per-campaign search impression share for a window: share won, share lost to BUDGET, share lost to RANK, and top-of-page share.',
    'Diagnoses each campaign as budget-constrained (do not raise bids) or rank-constrained (do not raise budget). Read-only.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    dateRange: DateRangeSchema,
    startDate: StartDateSchema,
    endDate: EndDateSchema,
    campaignId: CampaignIdSchema,
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepareWindowed(ctx, input)
    if (!prep.ok) return toolError(prep.error)
    const { target, window } = prep.value
    return withGoogleAds(async () => {
      const query = gaql(`
        SELECT campaign.id, campaign.name, campaign.status,
               metrics.impressions, metrics.clicks, metrics.cost_micros,
               metrics.search_impression_share, metrics.search_budget_lost_impression_share,
               metrics.search_rank_lost_impression_share, metrics.search_top_impression_share
        FROM campaign
        WHERE segments.date BETWEEN '${window.start}' AND '${window.end}'
          AND campaign.status != 'REMOVED'
        ${target.campaignId ? `AND campaign.id = ${target.campaignId}` : ''}
        ORDER BY metrics.cost_micros DESC
        LIMIT ${ENTITY_ROW_CAP}
      `)
      const { rows: raw, truncated } = await runFor(ctx, target, query, ENTITY_ROW_CAP)
      const rows = raw.map(r => {
        const costMicros = num(get(r, 'metrics.costMicros'))
        const budgetLost = numOrNull(get(r, 'metrics.searchBudgetLostImpressionShare'))
        const rankLost = numOrNull(get(r, 'metrics.searchRankLostImpressionShare'))
        return {
          campaignId: str(get(r, 'campaign.id')),
          campaignName: str(get(r, 'campaign.name')),
          status: str(get(r, 'campaign.status')),
          impressions: num(get(r, 'metrics.impressions')),
          clicks: num(get(r, 'metrics.clicks')),
          costMicros,
          costUsd: microsToUsd(costMicros),
          searchImpressionShare: numOrNull(get(r, 'metrics.searchImpressionShare')),
          searchBudgetLostImpressionShare: budgetLost,
          searchRankLostImpressionShare: rankLost,
          searchTopImpressionShare: numOrNull(get(r, 'metrics.searchTopImpressionShare')),
          diagnosis: diagnoseShare(budgetLost, rankLost),
        }
      })
      const flags = {
        budgetConstrained: rows.filter(r => r.diagnosis === 'budget_lost_dominant').map(r => r.campaignName),
        rankConstrained: rows.filter(r => r.diagnosis === 'rank_lost_dominant').map(r => r.campaignName),
        insufficientData: rows.filter(r => r.diagnosis === 'insufficient_data').map(r => r.campaignName),
      }
      const data = { customerId: target.cid, window, rows, flags, truncated }
      if (rows.length === 0) {
        return toolOk(`No campaigns with data for ${windowLabel(window)}.`, data)
      }
      const table = mdTable(
        ['Campaign', 'Status', 'Cost', 'IS', 'Lost (budget)', 'Lost (rank)', 'Top IS', 'Diagnosis'],
        rows.map(r => [
          clip(r.campaignName, 32), r.status, usd(r.costUsd), sharePct(r.searchImpressionShare),
          sharePct(r.searchBudgetLostImpressionShare), sharePct(r.searchRankLostImpressionShare), sharePct(r.searchTopImpressionShare),
          r.diagnosis.replace(/_/g, ' '),
        ]),
      )
      const doctrineLines = rows
        .filter(r => r.diagnosis !== 'balanced')
        .map(r => `- **${r.campaignName}**: ${SHARE_DOCTRINE[r.diagnosis]}.`)
      const summary = [
        `Impression share ${windowLabel(window)} — ${rows.length} campaign(s). Shares are of eligible search auctions; "< 10%" / "> 90%" are Google's masked tails, n/a = not enough data.`,
        '',
        table,
        doctrineLines.length > 0 ? '' : null,
        ...doctrineLines,
      ].filter((line): line is string => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

// ── 4. Bidding + delivery status ────────────────────────────────────

export const googleAdsBiddingStatusTool = defineTool({
  name: 'google_ads_bidding_status',
  description: [
    'Campaign configuration snapshot: bidding strategy type, primary status + reasons (LIMITED / NOT_ELIGIBLE), network settings and daily budget.',
    'Flags search partners ON (the "looks off, is on" trap), Display network on Search campaigns, and limited/ineligible campaigns. Read-only, no date window.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    campaignId: CampaignIdSchema,
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepare(() => targetFrom(input))
    if (!prep.ok) return toolError(prep.error)
    const target = prep.value
    return withGoogleAds(async () => {
      const query = gaql(`
        SELECT campaign.id, campaign.name, campaign.status, campaign.primary_status, campaign.primary_status_reasons,
               campaign.bidding_strategy_type, campaign.advertising_channel_type,
               campaign.network_settings.target_search_network, campaign.network_settings.target_content_network,
               campaign_budget.amount_micros
        FROM campaign
        WHERE campaign.status != 'REMOVED'
        ${target.campaignId ? `AND campaign.id = ${target.campaignId}` : ''}
        ORDER BY campaign.name
        LIMIT ${ENTITY_ROW_CAP}
      `)
      const { rows: raw, truncated } = await runFor(ctx, target, query, ENTITY_ROW_CAP)
      const rows = raw.map(r => {
        const budgetMicros = num(get(r, 'campaignBudget.amountMicros'))
        const reasons = get(r, 'campaign.primaryStatusReasons')
        return {
          campaignId: str(get(r, 'campaign.id')),
          campaignName: str(get(r, 'campaign.name')),
          status: str(get(r, 'campaign.status')),
          primaryStatus: str(get(r, 'campaign.primaryStatus')),
          primaryStatusReasons: Array.isArray(reasons) ? reasons.map(x => str(x)) : [],
          biddingStrategyType: str(get(r, 'campaign.biddingStrategyType')),
          advertisingChannelType: str(get(r, 'campaign.advertisingChannelType')),
          searchPartners: bool(get(r, 'campaign.networkSettings.targetSearchNetwork')),
          displayNetwork: bool(get(r, 'campaign.networkSettings.targetContentNetwork')),
          budgetAmountMicros: budgetMicros,
          budgetAmountUsd: microsToUsd(budgetMicros),
        }
      })
      const enabled = rows.filter(r => r.status === 'ENABLED')
      const biddingMix: Record<string, number> = {}
      for (const r of rows) biddingMix[r.biddingStrategyType || 'UNKNOWN'] = (biddingMix[r.biddingStrategyType || 'UNKNOWN'] ?? 0) + 1
      const flags = {
        searchPartnersOn: enabled.filter(r => r.searchPartners).map(r => r.campaignName),
        displayNetworkOnSearch: enabled.filter(r => r.displayNetwork && r.advertisingChannelType === 'SEARCH').map(r => r.campaignName),
        limitedOrNotEligible: enabled
          .filter(r => /LIMITED|NOT_ELIGIBLE|MISCONFIGURED/.test(r.primaryStatus))
          .map(r => ({ campaignName: r.campaignName, primaryStatus: r.primaryStatus, reasons: r.primaryStatusReasons })),
        biddingMix,
      }
      const data = { customerId: target.cid, rows, flags, truncated }
      if (rows.length === 0) {
        return toolOk('No non-removed campaigns in this account.', data)
      }
      const table = mdTable(
        ['Campaign', 'Status', 'Primary status', 'Bidding', 'Channel', 'Budget/day', 'Partners', 'Display'],
        rows.map(r => [
          clip(r.campaignName, 32), r.status, r.primaryStatus || '-', r.biddingStrategyType || '-', r.advertisingChannelType || '-',
          usd(r.budgetAmountUsd), r.searchPartners ? 'ON' : 'off', r.displayNetwork ? 'ON' : 'off',
        ]),
      )
      const flagLines: string[] = []
      if (flags.searchPartnersOn.length > 0) flagLines.push(`- Search partners ON for ${flags.searchPartnersOn.length} enabled campaign(s): ${flags.searchPartnersOn.join(', ')}. The UI shows this as unchecked-looking; verify before assuming it is off.`)
      if (flags.displayNetworkOnSearch.length > 0) flagLines.push(`- Display network ON for Search campaign(s): ${flags.displayNetworkOnSearch.join(', ')} — Search budget is leaking to Display placements.`)
      for (const l of flags.limitedOrNotEligible) flagLines.push(`- **${l.campaignName}** is ${l.primaryStatus}${l.reasons.length ? ` (${l.reasons.join(', ')})` : ''}.`)
      const summary = [
        `${rows.length} campaign(s), ${enabled.length} enabled. Bidding mix: ${Object.entries(biddingMix).map(([k, v]) => `${k} ×${v}`).join(', ')}.`,
        '',
        table,
        flagLines.length > 0 ? '' : null,
        ...flagLines,
      ].filter((line): line is string => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

// ── 5. Budget pacing ────────────────────────────────────────────────

type PacingClass = 'over_pacing' | 'under_delivering' | 'on_pace' | 'no_budget'

function classifyPacing(pacingPct: number | null): PacingClass {
  if (pacingPct === null) return 'no_budget'
  if (pacingPct > 110) return 'over_pacing'
  if (pacingPct < 50) return 'under_delivering'
  return 'on_pace'
}

export const googleAdsBudgetPacingTool = defineTool({
  name: 'google_ads_budget_pacing',
  description: [
    'Daily spend vs daily budget per campaign over a window (default LAST_14_DAYS): total spend, average daily spend, pacing %, and days at or over budget.',
    'Flags over-pacing (>110%) and under-delivery (<50%). Read-only.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    dateRange: DateRangeSchema,
    startDate: StartDateSchema,
    endDate: EndDateSchema,
    campaignId: CampaignIdSchema,
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepareWindowed(ctx, input, { defaultPreset: 'LAST_14_DAYS' })
    if (!prep.ok) return toolError(prep.error)
    const { target, window } = prep.value
    return withGoogleAds(async () => {
      const query = gaql(`
        SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, segments.date,
               metrics.cost_micros, metrics.clicks, metrics.conversions
        FROM campaign
        WHERE segments.date BETWEEN '${window.start}' AND '${window.end}'
          AND campaign.status != 'REMOVED'
        ${target.campaignId ? `AND campaign.id = ${target.campaignId}` : ''}
        ORDER BY segments.date
        LIMIT ${SEGMENTED_ROW_CAP}
      `)
      const { rows: raw, truncated } = await runFor(ctx, target, query, SEGMENTED_ROW_CAP)
      const days = windowDays(window)
      interface Agg {
        campaignId: string; campaignName: string; status: string; budgetMicros: number
        spendMicros: number; clicks: number; conversions: number; activeDays: number; daysAtOrOverBudget: number; peakDayMicros: number
      }
      const byCampaign = new Map<string, Agg>()
      for (const r of raw) {
        const id = str(get(r, 'campaign.id'))
        const agg = byCampaign.get(id) ?? {
          campaignId: id, campaignName: str(get(r, 'campaign.name')), status: str(get(r, 'campaign.status')),
          budgetMicros: num(get(r, 'campaignBudget.amountMicros')),
          spendMicros: 0, clicks: 0, conversions: 0, activeDays: 0, daysAtOrOverBudget: 0, peakDayMicros: 0,
        }
        const dayMicros = num(get(r, 'metrics.costMicros'))
        agg.spendMicros += dayMicros
        agg.clicks += num(get(r, 'metrics.clicks'))
        agg.conversions += num(get(r, 'metrics.conversions'))
        if (dayMicros > 0) agg.activeDays += 1
        if (agg.budgetMicros > 0 && dayMicros >= agg.budgetMicros) agg.daysAtOrOverBudget += 1
        if (dayMicros > agg.peakDayMicros) agg.peakDayMicros = dayMicros
        byCampaign.set(id, agg)
      }
      const rows = Array.from(byCampaign.values()).map(a => {
        const budgetUsd = microsToUsd(a.budgetMicros)
        const totalUsd = microsToUsd(a.spendMicros)
        const avgDailyUsd = round2(totalUsd / days)
        const pacingPct = budgetUsd > 0 ? round2((avgDailyUsd / budgetUsd) * 100) : null
        const pacing = classifyPacing(pacingPct)
        return {
          campaignId: a.campaignId,
          campaignName: a.campaignName,
          status: a.status,
          budgetAmountMicros: a.budgetMicros,
          budgetAmountUsd: budgetUsd,
          totalSpendMicros: a.spendMicros,
          totalSpendUsd: totalUsd,
          avgDailySpendUsd: avgDailyUsd,
          peakDaySpendUsd: microsToUsd(a.peakDayMicros),
          pacingPct,
          pacing,
          windowDays: days,
          activeDays: a.activeDays,
          daysAtOrOverBudget: a.daysAtOrOverBudget,
          clicks: a.clicks,
          conversions: round2(a.conversions),
        }
      }).sort((x, y) => y.totalSpendUsd - x.totalSpendUsd)
      const totals = {
        campaigns: rows.length,
        spendUsd: round2(rows.reduce((s, r) => s + r.totalSpendUsd, 0)),
        budgetPerDayUsd: round2(rows.filter(r => r.status === 'ENABLED').reduce((s, r) => s + r.budgetAmountUsd, 0)),
        windowDays: days,
      }
      const flags = {
        overPacing: rows.filter(r => r.pacing === 'over_pacing').map(r => r.campaignName),
        underDelivering: rows.filter(r => r.pacing === 'under_delivering' && r.status === 'ENABLED').map(r => r.campaignName),
      }
      const data = { customerId: target.cid, window, rows, totals, flags, truncated }
      if (rows.length === 0) {
        return toolOk(`No campaign spend rows for ${windowLabel(window)}.`, data)
      }
      const table = mdTable(
        ['Campaign', 'Status', 'Budget/day', 'Avg/day', 'Pacing', 'Total', 'Days ≥ budget', 'Conv'],
        rows.map(r => [
          clip(r.campaignName, 32), r.status, usd(r.budgetAmountUsd), usd(r.avgDailySpendUsd),
          r.pacingPct === null ? 'n/a' : pct(r.pacingPct), usd(r.totalSpendUsd), `${r.daysAtOrOverBudget}/${days}`, String(r.conversions),
        ]),
      )
      const flagLines: string[] = []
      if (flags.overPacing.length > 0) flagLines.push(`- Over-pacing (>110% of daily budget on average): ${flags.overPacing.join(', ')}. Google may spend up to 2× the daily budget on any day; the monthly cap is 30.4× daily.`)
      if (flags.underDelivering.length > 0) flagLines.push(`- Under-delivering (<50% of daily budget): ${flags.underDelivering.join(', ')} — budget is not the constraint; check impression share (rank), status reasons, and targeting.`)
      const summary = [
        `Budget pacing ${windowLabel(window)} (${days} days): ${usd(totals.spendUsd)} spent across ${rows.length} campaign(s); enabled daily budgets total ${usd(totals.budgetPerDayUsd)}/day.`,
        '',
        table,
        flagLines.length > 0 ? '' : null,
        ...flagLines,
      ].filter((line): line is string => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

// ── 6. Conversion actions ───────────────────────────────────────────

export const googleAdsConversionActionsTool = defineTool({
  name: 'google_ads_conversion_actions',
  description: [
    'Conversion action inventory with per-action counts for a window (default LAST_30_DAYS): type, category, primary-for-goal, included-in-"Conversions", counting type, lookback.',
    'Flags actions Smart Bidding cannot see (excluded from the Conversions metric but recording), duplicate categories, and primaries with zero counts. Read-only.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    dateRange: DateRangeSchema,
    startDate: StartDateSchema,
    endDate: EndDateSchema,
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    const prep = await prepareWindowed(ctx, input)
    if (!prep.ok) return toolError(prep.error)
    const { target, window } = prep.value
    return withGoogleAds(async () => {
      const inventoryQuery = gaql(`
        SELECT conversion_action.id, conversion_action.name, conversion_action.type, conversion_action.category,
               conversion_action.status, conversion_action.primary_for_goal, conversion_action.include_in_conversions_metric,
               conversion_action.counting_type, conversion_action.click_through_lookback_window_days
        FROM conversion_action
        WHERE conversion_action.status != 'REMOVED'
        ORDER BY conversion_action.name
        LIMIT ${ENTITY_ROW_CAP}
      `)
      const countsQuery = gaql(`
        SELECT segments.conversion_action, segments.conversion_action_name, metrics.all_conversions, metrics.conversions
        FROM campaign
        WHERE segments.date BETWEEN '${window.start}' AND '${window.end}'
        LIMIT ${SEGMENTED_ROW_CAP}
      `)
      const [inventory, counts] = await Promise.all([
        runFor(ctx, target, inventoryQuery, ENTITY_ROW_CAP),
        runFor(ctx, target, countsQuery, SEGMENTED_ROW_CAP),
      ])

      const allByResource = new Map<string, number>()
      const convByResource = new Map<string, number>()
      const allByName = new Map<string, number>()
      for (const r of counts.rows) {
        const resource = str(get(r, 'segments.conversionAction'))
        const name = str(get(r, 'segments.conversionActionName'))
        const all = num(get(r, 'metrics.allConversions'))
        const conv = num(get(r, 'metrics.conversions'))
        if (resource) {
          allByResource.set(resource, (allByResource.get(resource) ?? 0) + all)
          convByResource.set(resource, (convByResource.get(resource) ?? 0) + conv)
        }
        if (name) allByName.set(name, (allByName.get(name) ?? 0) + all)
      }

      const rows = inventory.rows.map(r => {
        const resource = str(get(r, 'conversionAction.resourceName'))
        const name = str(get(r, 'conversionAction.name'))
        const allConversions = allByResource.has(resource) ? allByResource.get(resource)! : allByName.get(name) ?? 0
        return {
          conversionActionId: str(get(r, 'conversionAction.id')) || resourceId(resource),
          name,
          type: str(get(r, 'conversionAction.type')),
          category: str(get(r, 'conversionAction.category')),
          status: str(get(r, 'conversionAction.status')),
          primaryForGoal: bool(get(r, 'conversionAction.primaryForGoal')),
          includeInConversionsMetric: bool(get(r, 'conversionAction.includeInConversionsMetric')),
          countingType: str(get(r, 'conversionAction.countingType')),
          clickThroughLookbackWindowDays: num(get(r, 'conversionAction.clickThroughLookbackWindowDays')),
          allConversions: round2(allConversions),
          conversions: round2(convByResource.get(resource) ?? 0),
        }
      })

      const categoryGroups = new Map<string, string[]>()
      for (const r of rows.filter(r => r.status === 'ENABLED')) {
        const list = categoryGroups.get(r.category) ?? []
        list.push(r.name)
        categoryGroups.set(r.category, list)
      }
      const flags = {
        hiddenFromBidding: rows.filter(r => !r.includeInConversionsMetric && r.allConversions > 0).map(r => ({ name: r.name, allConversions: r.allConversions })),
        zeroCountPrimaries: rows.filter(r => r.primaryForGoal && r.status === 'ENABLED' && r.allConversions === 0).map(r => r.name),
        duplicateCategories: Array.from(categoryGroups.entries()).filter(([, names]) => names.length > 1).map(([category, names]) => ({ category, actions: names })),
      }
      const totals = {
        actions: rows.length,
        primaries: rows.filter(r => r.primaryForGoal).length,
        allConversions: round2(rows.reduce((s, r) => s + r.allConversions, 0)),
        conversions: round2(rows.reduce((s, r) => s + r.conversions, 0)),
      }
      // Truncation is judged on the inventory query (unchanged behavior); the segmented counts query has its own 20× larger cap.
      const data = { customerId: target.cid, window, rows, totals, flags, truncated: inventory.truncated }
      if (rows.length === 0) {
        return toolOk('No conversion actions configured in this account.', data)
      }
      const table = mdTable(
        ['Action', 'Type', 'Category', 'Status', 'Primary', 'In "Conversions"', 'Counting', 'Lookback', `All conv (${windowLabel(window)})`],
        rows.map(r => [
          clip(r.name, 36), r.type || '-', r.category || '-', r.status, r.primaryForGoal ? 'yes' : 'no',
          r.includeInConversionsMetric ? 'yes' : 'NO', r.countingType || '-', `${r.clickThroughLookbackWindowDays}d`, String(r.allConversions),
        ]),
      )
      const flagLines: string[] = []
      for (const h of flags.hiddenFromBidding) flagLines.push(`- **${h.name}** recorded ${h.allConversions} conversions but is excluded from the "Conversions" metric — Smart Bidding cannot optimize toward it.`)
      if (flags.zeroCountPrimaries.length > 0) flagLines.push(`- Primary actions with zero conversions in the window: ${flags.zeroCountPrimaries.join(', ')} — either the tag is broken or the goal is mis-set.`)
      for (const d of flags.duplicateCategories) flagLines.push(`- Category ${d.category} has ${d.actions.length} enabled actions (${d.actions.join(', ')}) — check for double counting.`)
      const summary = [
        `${rows.length} conversion action(s), ${totals.primaries} primary. Window ${windowLabel(window)}: ${totals.conversions} in "Conversions", ${totals.allConversions} all conversions.`,
        '',
        table,
        flagLines.length > 0 ? '' : null,
        ...flagLines,
      ].filter((line): line is string => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

// ── 7. Change history ───────────────────────────────────────────────

const CHANGE_EVENT_RETENTION_DAYS = 30
const AUTO_CLIENT_TYPES = new Set(['GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION', 'GOOGLE_ADS_AUTOMATED_RULE'])

function changedFieldList(v: unknown): string[] {
  if (typeof v === 'string') return v.split(',').map(s => s.trim()).filter(Boolean)
  if (v && typeof v === 'object' && Array.isArray((v as Row).paths)) return ((v as Row).paths as unknown[]).map(x => str(x))
  if (Array.isArray(v)) return v.map(x => str(x))
  return []
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const item of items) {
    const k = key(item) || '(none)'
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}

export const googleAdsChangeHistoryTool = defineTool({
  name: 'google_ads_change_history',
  description: [
    'Account change history (change_event) for a window (default LAST_14_DAYS; presets end TODAY here, not yesterday; max 30 days — the API keeps ~30): when, who, from which client, which resource and fields.',
    'Grouped by day, user and client type; flags auto-applied recommendation / automated-rule changes. Read-only.',
  ].join(' '),
  inputSchema: z.object({
    customerId: CustomerIdSchema,
    loginCustomerId: LoginCustomerIdSchema,
    dateRange: DateRangeSchema,
    startDate: StartDateSchema,
    endDate: EndDateSchema,
    campaignId: CampaignIdSchema,
    limit: z.number().int().min(1).max(500).default(100).describe('Max events (default 100, max 500)'),
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    // Presets end yesterday by Google convention; for change history today's edits matter
    // most, so LAST_N_DAYS ends today. The retention clamp is anchored on today as well —
    // a window entirely before the horizon is rejected by the resolver, never silently shrunk.
    const prep = await prepareWindowed(ctx, input, { defaultPreset: 'LAST_14_DAYS', includeToday: true, retentionDays: CHANGE_EVENT_RETENTION_DAYS })
    if (!prep.ok) return toolError(prep.error)
    const { target, window, clamped } = prep.value
    return withGoogleAds(async () => {
      const query = gaql(`
        SELECT change_event.change_date_time, change_event.user_email, change_event.client_type,
               change_event.change_resource_type, change_event.changed_fields, change_event.campaign, change_event.ad_group
        FROM change_event
        WHERE change_event.change_date_time >= '${window.start} 00:00:00'
          AND change_event.change_date_time <= '${window.end} 23:59:59'
        ${target.campaignId ? `AND change_event.campaign = 'customers/${target.cid}/campaigns/${target.campaignId}'` : ''}
        ORDER BY change_event.change_date_time DESC
        LIMIT ${input.limit}
      `)
      const { rows: raw, truncated } = await runFor(ctx, target, query, input.limit)
      const rows = raw.map(r => {
        const clientType = str(get(r, 'changeEvent.clientType'))
        return {
          changeDateTime: str(get(r, 'changeEvent.changeDateTime')),
          userEmail: str(get(r, 'changeEvent.userEmail')),
          clientType,
          changeResourceType: str(get(r, 'changeEvent.changeResourceType')),
          changedFields: changedFieldList(get(r, 'changeEvent.changedFields')),
          campaignId: resourceId(get(r, 'changeEvent.campaign')) || undefined,
          adGroupId: resourceId(get(r, 'changeEvent.adGroup')) || undefined,
          autoApplied: AUTO_CLIENT_TYPES.has(clientType),
        }
      })
      const groups = {
        byDay: countBy(rows, r => r.changeDateTime.slice(0, 10)),
        byUser: countBy(rows, r => r.userEmail),
        byClientType: countBy(rows, r => r.clientType),
        byResourceType: countBy(rows, r => r.changeResourceType),
      }
      const auto = rows.filter(r => r.autoApplied)
      const flags = {
        autoApplied: auto.map(r => ({ changeDateTime: r.changeDateTime, clientType: r.clientType, changeResourceType: r.changeResourceType, changedFields: r.changedFields, campaignId: r.campaignId })),
        windowClampedToRetention: clamped,
      }
      const data = { customerId: target.cid, window, rows, groups, flags, truncated }
      if (rows.length === 0) {
        return toolOk(`No changes recorded ${windowLabel(window)}.${clamped ? ' (Window clamped to the ~30-day change_event retention.)' : ''}`, data)
      }
      const fmt = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join(', ')
      const table = mdTable(
        ['When', 'User', 'Client', 'Resource', 'Fields', 'Campaign'],
        rows.slice(0, 25).map(r => [
          r.changeDateTime, clip(r.userEmail || '-', 28), r.clientType.replace(/^GOOGLE_ADS_/, ''), r.changeResourceType,
          clip(r.changedFields.join(', ') || '-', 40), r.campaignId ?? '-',
        ]),
      )
      const summary = [
        `${rows.length} change(s) ${windowLabel(window)}${truncated ? ` (hit the ${input.limit}-event cap; newest first)` : ''}${clamped ? ' — window clamped to the ~30-day change_event retention' : ''}.`,
        `By day: ${fmt(groups.byDay)}.`,
        `By user: ${fmt(groups.byUser)}.`,
        `By client: ${fmt(groups.byClientType)}.`,
        auto.length > 0 ? `Auto-applied changes: ${auto.length} via ${fmt(countBy(auto, r => r.clientType))} — auto-apply recommendations / automated rules are editing this account without a human in the loop.` : '',
        '',
        table,
        rows.length > 25 ? `Showing 25 of ${rows.length} events (full list in data).` : '',
      ].filter(line => line !== null).join('\n')
      return toolOk(summary, data)
    })
  },
})

export const GOOGLE_ADS_REPORT_TOOLS = [
  googleAdsGaqlQueryTool,
  googleAdsSearchTermsReportTool,
  googleAdsImpressionShareTool,
  googleAdsBiddingStatusTool,
  googleAdsBudgetPacingTool,
  googleAdsConversionActionsTool,
  googleAdsChangeHistoryTool,
] as const

/** Names of the seven report tools above — derived, never hand-listed. */
export const GOOGLE_ADS_REPORT_TOOL_NAMES: readonly string[] = GOOGLE_ADS_REPORT_TOOLS.map(t => t.name)

/** The legacy read wrappers defined in tools/index.ts (status + list/insight shims). */
const GOOGLE_ADS_LEGACY_READ_TOOL_NAMES = [
  'google_ads_status',
  'google_ads_list_accounts',
  'google_ads_list_campaigns',
  'google_ads_campaign_insights',
  'google_ads_account_insights',
  'google_ads_keyword_insights',
] as const

/**
 * Every read-only Google Ads tool name — the single source for tools/index.ts and the
 * agent allowlists (mediaBuyer / analyst / researcher). Spread this; never hand-copy.
 */
export const GOOGLE_ADS_READ_TOOL_NAMES: readonly string[] = [...GOOGLE_ADS_REPORT_TOOL_NAMES, ...GOOGLE_ADS_LEGACY_READ_TOOL_NAMES]
