import { createHash } from 'crypto'
import { normalizeClientKey, withDbClient } from './connection.js'

type JsonRecord = Record<string, unknown>

export interface LandingPageViewInput {
  client: string
  pageUrl?: string | null
  pageTitle?: string | null
  sourceIdPrefix?: string | null
  visitorId?: string | null
  sessionId?: string | null
  ip?: string | null
  userAgent?: string | null
  referer?: string | null
  utm?: Record<string, string> | null
  metadata?: JsonRecord | null
  occurredAt?: string | null
}

export interface LandingPageMetric {
  key: string
  pageUrl: string | null
  pagePath: string
  pageTitle: string | null
  views: number
  uniqueVisitors: number
  leads: number
  wonLeads: number
  openLeads: number
  lostLeads: number
  pipelineValue: number
  conversionRate: number | null
  capiEvents: number
  capiSuccesses: number
  lastViewAt: string | null
  lastLeadAt: string | null
}

export interface LandingPageMetricsResult {
  client: string
  since: string
  rows: LandingPageMetric[]
  totals: {
    views: number
    uniqueVisitors: number
    leads: number
    wonLeads: number
    openLeads: number
    lostLeads: number
    pipelineValue: number
    conversionRate: number | null
    capiEvents: number
    capiSuccesses: number
  }
}

interface DbLandingPageViewMetricRow {
  page_path: string
  page_url: string | null
  page_title: string | null
  views: string | number
  unique_visitors: string | number
  last_view_at: string | null
}

interface DbLeadMetricRow {
  landing_page: string | null
  referer: string | null
  source_id: string
  source: string
  disposition: string
  deal_value: string | number | null
  submitted_at: string | null
  created_at: string
}

interface DbCapiMetricRow {
  page_path: string | null
  event_count: string | number
  success_count: string | number
}

const OPEN_DISPOSITIONS = new Set(['new', 'open', 'contacted', 'estimate_scheduled', 'estimate_sent'])
const LOST_DISPOSITIONS = new Set(['lost', 'spam'])

function text(value: unknown, max = 1000): string | null {
  if (value == null) return null
  const trimmed = String(value).trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function hashValue(value: string | null | undefined): string | null {
  const cleaned = text(value, 2000)
  if (!cleaned) return null
  return createHash('sha256').update(cleaned).digest('hex')
}

function stableVisitorHash(input: LandingPageViewInput, client: string): string | null {
  const explicit = text(input.visitorId, 200) ?? text(input.sessionId, 200)
  if (explicit) return hashValue(`${client}:${explicit}`)
  const ip = text(input.ip, 120)
  const ua = text(input.userAgent, 500)
  if (!ip && !ua) return null
  const day = (text(input.occurredAt, 80) ?? new Date().toISOString()).slice(0, 10)
  return hashValue(`${client}:${day}:${ip ?? ''}:${ua ?? ''}`)
}

function sanitizeJsonRecord(value: unknown, maxKeys = 50): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: JsonRecord = {}
  for (const [key, raw] of Object.entries(value).slice(0, maxKeys)) {
    const safeKey = key.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 80)
    if (!safeKey) continue
    if (typeof raw === 'string') out[safeKey] = raw.slice(0, 500)
    if (typeof raw === 'number' && Number.isFinite(raw)) out[safeKey] = raw
    if (typeof raw === 'boolean' || raw === null) out[safeKey] = raw
  }
  return out
}

export function normalizeLandingPageIdentity(raw: unknown): { key: string; pageUrl: string | null; pagePath: string } | null {
  const value = text(raw, 1000)
  if (!value) return null

  try {
    const parsed = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
      ? new URL(value)
      : new URL(value, 'https://landing.local')
    const pagePath = parsed.pathname || '/'
    const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    return {
      key: pagePath,
      pageUrl: isAbsolute ? `${parsed.origin}${pagePath}` : pagePath,
      pagePath,
    }
  } catch {
    const fallback = value
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      || value
    return { key: fallback, pageUrl: null, pagePath: fallback }
  }
}

function emptyMetric(identity: { key: string; pageUrl: string | null; pagePath: string }): LandingPageMetric {
  return {
    key: identity.key,
    pageUrl: identity.pageUrl,
    pagePath: identity.pagePath,
    pageTitle: null,
    views: 0,
    uniqueVisitors: 0,
    leads: 0,
    wonLeads: 0,
    openLeads: 0,
    lostLeads: 0,
    pipelineValue: 0,
    conversionRate: null,
    capiEvents: 0,
    capiSuccesses: 0,
    lastViewAt: null,
    lastLeadAt: null,
  }
}

function mergeMetric(map: Map<string, LandingPageMetric>, identity: { key: string; pageUrl: string | null; pagePath: string }): LandingPageMetric {
  const existing = map.get(identity.key)
  if (existing) {
    existing.pageUrl ??= identity.pageUrl
    return existing
  }
  const metric = emptyMetric(identity)
  map.set(identity.key, metric)
  return metric
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

function finalizeMetric(metric: LandingPageMetric): LandingPageMetric {
  return {
    ...metric,
    conversionRate: metric.views > 0 ? metric.leads / metric.views : null,
  }
}

export async function logLandingPageView(input: LandingPageViewInput): Promise<void> {
  const client = normalizeClientKey(input.client)
  const identity = normalizeLandingPageIdentity(input.pageUrl ?? input.referer)
  if (!identity) return

  await withDbClient(async db => {
    await db.query(
      `INSERT INTO nxflo_landing_page_views (
         client, page_url, page_path, page_title, source_id_prefix,
         visitor_hash, session_hash, ip_hash, user_agent_hash, referer, utm, metadata, occurred_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($13::timestamptz, NOW()))`,
      [
        client,
        identity.pageUrl,
        identity.pagePath,
        text(input.pageTitle, 300),
        text(input.sourceIdPrefix, 120),
        stableVisitorHash(input, client),
        hashValue(input.sessionId),
        hashValue(input.ip),
        hashValue(input.userAgent),
        text(input.referer, 1000),
        JSON.stringify(sanitizeJsonRecord(input.utm, 20)),
        JSON.stringify(sanitizeJsonRecord(input.metadata, 50)),
        text(input.occurredAt, 80),
      ],
    )
  })
}

export async function listLandingPageMetrics(
  client: string,
  opts: { since?: string; limit?: number } = {},
): Promise<LandingPageMetricsResult> {
  const normalizedClient = normalizeClientKey(client)
  const since = opts.since ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const safeLimit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)))

  const [viewRows, leadRows, capiRows] = await withDbClient(async db => {
    const views = await db.query<DbLandingPageViewMetricRow>(
      `SELECT page_path,
              MIN(page_url) AS page_url,
              MAX(page_title) FILTER (WHERE page_title IS NOT NULL) AS page_title,
              COUNT(*)::int AS views,
              COUNT(DISTINCT visitor_hash)::int AS unique_visitors,
              MAX(occurred_at)::text AS last_view_at
       FROM nxflo_landing_page_views
       WHERE client = $1 AND occurred_at >= $2
       GROUP BY page_path`,
      [normalizedClient, since],
    )
    const leads = await db.query<DbLeadMetricRow>(
      `SELECT landing_page, referer, source_id, source, disposition, deal_value,
              submitted_at::text, created_at::text
       FROM nxflo_lead_dispositions
       WHERE client = $1 AND COALESCE(submitted_at, created_at) >= $2
       ORDER BY COALESCE(submitted_at, created_at) DESC
       LIMIT 5000`,
      [normalizedClient, since],
    )
    const capi = await db.query<DbCapiMetricRow>(
      `SELECT NULLIF(event_data->>'sourcePath', '') AS page_path,
              COUNT(*)::int AS event_count,
              SUM(CASE WHEN success THEN 1 ELSE 0 END)::int AS success_count
       FROM nxflo_capi_events
       WHERE client = $1 AND created_at >= $2 AND event_name = 'Lead'
       GROUP BY NULLIF(event_data->>'sourcePath', '')`,
      [normalizedClient, since],
    )
    return [views.rows, leads.rows, capi.rows]
  })

  const metrics = new Map<string, LandingPageMetric>()
  for (const row of viewRows) {
    const identity = normalizeLandingPageIdentity(row.page_url ?? row.page_path)
    if (!identity) continue
    const metric = mergeMetric(metrics, identity)
    metric.pageTitle = row.page_title ?? metric.pageTitle
    metric.views += numberValue(row.views)
    metric.uniqueVisitors += numberValue(row.unique_visitors)
    metric.lastViewAt = maxIso(metric.lastViewAt, row.last_view_at)
  }

  for (const row of leadRows) {
    const identity = normalizeLandingPageIdentity(row.landing_page ?? row.referer ?? row.source_id)
      ?? normalizeLandingPageIdentity(row.source)
    if (!identity) continue
    const metric = mergeMetric(metrics, identity)
    const disposition = row.disposition
    metric.leads += 1
    metric.wonLeads += disposition === 'won' ? 1 : 0
    metric.lostLeads += LOST_DISPOSITIONS.has(disposition) ? 1 : 0
    metric.openLeads += OPEN_DISPOSITIONS.has(disposition) ? 1 : 0
    metric.pipelineValue += numberValue(row.deal_value)
    metric.lastLeadAt = maxIso(metric.lastLeadAt, row.submitted_at ?? row.created_at)
  }

  for (const row of capiRows) {
    const identity = normalizeLandingPageIdentity(row.page_path)
    if (!identity) continue
    const metric = mergeMetric(metrics, identity)
    metric.capiEvents += numberValue(row.event_count)
    metric.capiSuccesses += numberValue(row.success_count)
  }

  const allRows = [...metrics.values()]
    .map(finalizeMetric)
    .sort((a, b) => {
      if (b.leads !== a.leads) return b.leads - a.leads
      if (b.views !== a.views) return b.views - a.views
      return (b.lastLeadAt ?? b.lastViewAt ?? '').localeCompare(a.lastLeadAt ?? a.lastViewAt ?? '')
    })

  const totals = allRows.reduce((acc, row) => ({
    views: acc.views + row.views,
    uniqueVisitors: acc.uniqueVisitors + row.uniqueVisitors,
    leads: acc.leads + row.leads,
    wonLeads: acc.wonLeads + row.wonLeads,
    openLeads: acc.openLeads + row.openLeads,
    lostLeads: acc.lostLeads + row.lostLeads,
    pipelineValue: acc.pipelineValue + row.pipelineValue,
    conversionRate: null,
    capiEvents: acc.capiEvents + row.capiEvents,
    capiSuccesses: acc.capiSuccesses + row.capiSuccesses,
  }), {
    views: 0,
    uniqueVisitors: 0,
    leads: 0,
    wonLeads: 0,
    openLeads: 0,
    lostLeads: 0,
    pipelineValue: 0,
    conversionRate: null as number | null,
    capiEvents: 0,
    capiSuccesses: 0,
  })

  totals.conversionRate = totals.views > 0 ? totals.leads / totals.views : null
  return { client: normalizedClient, since, rows: allRows.slice(0, safeLimit), totals }
}
