import {
  loadToken, saveToken, deleteToken, getValidToken, expiresAtFromSeconds,
  refreshAccessToken,
  getAdPlatformSetupStatus,
  type OAuthConfig, type AdConnectionStatus,
} from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'

const PLATFORM = 'google_ads'
// v18/v19 are gone (404) and v20 is hard-blocked. v21 is already intermittently rejecting
// requests as deprecated. v25 is the newest version the API accepts as of 2026-08-06.
// Verified against the live API, not the docs. To re-verify at the next deprecation: probe
// each candidate base (curl a cheap GET like customers:listAccessibleCustomers against
// /vNN) — dead versions 404, blocked ones return a deprecation error naming the floor.
const API_BASE = 'https://googleads.googleapis.com/v25'

// Reuse existing Google OAuth credentials — same client ID/secret as Google Apps
function getConfig(): OAuthConfig & { developerToken: string } {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? process.env.NXFLO_GOOGLE_CLIENT_ID ?? ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? process.env.NXFLO_GOOGLE_CLIENT_SECRET ?? ''
  const developerToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN ?? process.env.NXFLO_GOOGLE_ADS_DEVELOPER_TOKEN ?? ''
  if (!clientId || !clientSecret) throw new Error('Google Ads is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.')
  if (!developerToken) throw new Error('Google Ads developer token is not configured. Set GOOGLE_ADS_DEVELOPER_TOKEN.')
  return {
    platform: 'Google Ads',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    clientId,
    clientSecret,
    scopes: ['https://www.googleapis.com/auth/adwords'],
    scopeSeparator: ' ',
    extraAuthParams: { access_type: 'offline', prompt: 'consent' },
    developerToken,
  }
}

export function getGoogleAdsOAuthRedirectUri(publicUrl: string): string {
  return process.env.GOOGLE_ADS_OAUTH_REDIRECT_URI?.trim() ?? `${publicUrl.replace(/\/+$/, '')}/api/integrations/google-ads/callback`
}

export function getGoogleAdsAuthUrl(state: string, redirectUri: string): string {
  const cfg = getConfig()
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    state,
    scope: cfg.scopes.join(' '),
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
  })
  return `${cfg.authUrl}?${params.toString()}`
}

export async function exchangeGoogleAdsCode(client: string, code: string, redirectUri: string): Promise<AdConnectionStatus> {
  const cfg = getConfig()

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  })

  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  })

  const raw = await res.json() as Record<string, unknown>
  if (!res.ok) {
    throw new Error(`Google Ads token exchange failed: ${raw.error_description ?? raw.error ?? `HTTP ${res.status}`}`)
  }

  const accessToken = raw.access_token as string
  const refreshToken = raw.refresh_token as string | undefined
  if (!accessToken) throw new Error('Google Ads did not return an access token.')
  if (!refreshToken) throw new Error('Google Ads did not return a refresh token. Try disconnecting and reconnecting.')

  // Get user email
  let email: string | undefined
  try {
    const meRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (meRes.ok) {
      const me = await meRes.json() as { email?: string }
      email = me.email
    }
  } catch { /* optional */ }

  const now = new Date().toISOString()
  await saveToken(client, PLATFORM, {
    accessToken,
    refreshToken,
    email,
    expiresAt: expiresAtFromSeconds(raw.expires_in as number),
    connectedAt: now,
    updatedAt: now,
  })
  invalidateManifestCache(client)

  return { connected: true, platform: PLATFORM, email, connectedAt: now, updatedAt: now }
}

interface GoogleAdsRequestOptions {
  /** Defaults to 15s. GAQL report calls pass 60s — searchStream on a wide window is slow. */
  timeoutMs?: number
  /** Caller abort (e.g. the tool context signal); combined with the timeout. */
  signal?: AbortSignal
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const GAQL_REQUEST_TIMEOUT_MS = 60_000

/**
 * Caller abort + per-request timeout. AbortSignal.any owns the listener lifecycle, so a
 * long-lived caller signal (the tool context) never accumulates one listener per request.
 */
function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
}

/**
 * Google Ads error bodies come in two shapes. Unary calls return `{error:{...}}`;
 * searchStream failures return a JSON ARRAY of `{error:{...}}`. The old parser read
 * `data.error` only, so every GAQL failure collapsed to a bare 'HTTP 400' and the
 * field-name errors buried in `details[0].errors[].message` never surfaced.
 */
export function formatGoogleAdsApiError(raw: unknown, status: number): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  const err = (first && typeof first === 'object' ? (first as Record<string, unknown>).error : undefined) as
    | { message?: string; status?: string; details?: Array<{ errors?: Array<{ message?: string }>; requestId?: string }> }
    | undefined
  const message = err?.message ?? `HTTP ${status}`
  const detail = err?.details?.[0]
  const fieldErrors = (detail?.errors ?? []).map(e => e?.message).filter((m): m is string => typeof m === 'string' && m.length > 0)
  const parts = [message]
  if (fieldErrors.length > 0) parts.push(fieldErrors.join('; '))
  if (detail?.requestId) parts.push(`(request ${detail.requestId})`)
  return parts.join(' — ')
}

async function googleAdsRequest(
  client: string,
  method: string,
  path: string,
  body?: unknown,
  loginCustomerId?: string,
  options: GoogleAdsRequestOptions = {},
): Promise<Record<string, unknown>> {
  const cfg = getConfig()
  const token = await getValidToken(client, PLATFORM, async (record) => {
    if (!record.refreshToken) throw new Error('Google Ads refresh token missing. Reconnect.')
    const refreshed = await refreshAccessToken(cfg, record.refreshToken)
    return { accessToken: refreshed.accessToken, expiresAt: expiresAtFromSeconds(refreshed.expiresIn), refreshToken: refreshed.refreshToken }
  })

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${token}`,
    'developer-token': cfg.developerToken,
    'Content-Type': 'application/json',
  }
  if (loginCustomerId) {
    headers['login-customer-id'] = cleanCustomerId(loginCustomerId)
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: requestSignal(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, options.signal),
  })

  return readGoogleAdsResponse(res)
}

/**
 * Body handling for every Google Ads call. Non-2xx: the body is best-effort JSON fed to
 * formatGoogleAdsApiError (an HTML or empty error page still yields a clean "HTTP 5xx").
 * 2xx: the body MUST be a JSON object or array. An empty/HTML 200 used to parse as
 * `undefined` and flow through as success — which made the validate-only mutate preflight
 * report ok:true and surfaced as "Cannot read properties of undefined" in the readers.
 * 204 (no content) is the one legitimate empty success and yields {}.
 */
export async function readGoogleAdsResponse(res: Response): Promise<Record<string, unknown>> {
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => undefined)
    throw new Error(`Google Ads API error: ${formatGoogleAdsApiError(data, res.status)}`)
  }
  if (res.status === 204) return {}
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new Error(`Google Ads API returned a non-JSON body (HTTP ${res.status})`)
  }
  if (data === null || typeof data !== 'object') {
    throw new Error(`Google Ads API returned a non-JSON body (HTTP ${res.status}): expected an object, got ${data === null ? 'null' : typeof data}`)
  }
  // searchStream returns an array of batches; callers that need that shape check Array.isArray.
  return data as Record<string, unknown>
}

// ── GAQL query helper ───────────────────────────────────────────────

export interface GaqlRunOptions {
  /** Manager (MCC) account id when the customer is accessed through a manager. */
  loginCustomerId?: string
  /** Defaults to 60s for report queries. */
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Run a GAQL query via searchStream using the WORKSPACE's own OAuth token (per-workspace
 * auth, same as every other wrapper here). Returns the flattened result rows.
 * Callers that accept model-authored GAQL must run it through assertReadOnlyGaql first.
 */
export async function runGaql(
  client: string,
  customerId: string,
  query: string,
  opts: GaqlRunOptions = {},
): Promise<Array<Record<string, unknown>>> {
  const cid = cleanCustomerId(customerId)
  const data = await googleAdsRequest(
    client,
    'POST',
    `/customers/${cid}/googleAds:searchStream`,
    { query },
    opts.loginCustomerId,
    { timeoutMs: opts.timeoutMs ?? GAQL_REQUEST_TIMEOUT_MS, signal: opts.signal },
  )
  // searchStream returns array of batches, each with results
  const batches = Array.isArray(data) ? data : [data]
  const results: Array<Record<string, unknown>> = []
  for (const batch of batches) {
    if (!batch || typeof batch !== 'object') continue
    const rows = (batch as Record<string, unknown>).results as Array<Record<string, unknown>> | undefined
    if (rows) results.push(...rows)
  }
  return results
}

async function gaqlQuery(client: string, customerId: string, query: string, loginCustomerId?: string): Promise<Array<Record<string, unknown>>> {
  return runGaql(client, customerId, query, { loginCustomerId })
}

// Per-process cache keyed by workspace + customer. Account time zones effectively never
// change, so there is no TTL; only successful lookups are cached (a transient failure
// must not pin UTC for the life of the process).
const customerTimeZoneCache = new Map<string, string>()

/**
 * The IANA zone a Google Ads account reports in (customer.time_zone). Every date the API
 * accepts or returns is in this zone, so preset windows must be anchored on it. Returns
 * 'UTC' when the lookup fails for any reason (not connected, no access, odd value) —
 * callers get a usable window rather than an error on the way to their real query.
 */
export async function getCustomerTimeZone(client: string, customerId: string, loginCustomerId?: string): Promise<string> {
  try {
    const cid = cleanCustomerId(customerId)
    const key = `${client}:${cid}`
    const cached = customerTimeZoneCache.get(key)
    if (cached) return cached
    const rows = await runGaql(client, cid, 'SELECT customer.time_zone FROM customer LIMIT 1', { loginCustomerId })
    const customer = rows[0]?.customer as Record<string, unknown> | undefined
    const timeZone = typeof customer?.timeZone === 'string' ? customer.timeZone.trim() : ''
    if (!timeZone || !isValidTimeZone(timeZone)) return 'UTC'
    customerTimeZoneCache.set(key, timeZone)
    return timeZone
  } catch {
    return 'UTC'
  }
}

export function assertGaqlDate(raw: string, label: string): string {
  const value = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must be in YYYY-MM-DD format.`)
  }
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} must be a valid calendar date.`)
  }
  return value
}

function normalizeGaqlDateRange(dateRange: { start: string; end: string }): { start: string; end: string } {
  const start = assertGaqlDate(dateRange.start, 'startDate')
  const end = assertGaqlDate(dateRange.end, 'endDate')
  if (start > end) throw new Error('startDate must be on or before endDate.')
  return { start, end }
}

// ── GAQL date presets → explicit ranges ─────────────────────────────

export const GAQL_DATE_PRESETS = [
  'TODAY', 'YESTERDAY', 'LAST_7_DAYS', 'LAST_14_DAYS', 'LAST_30_DAYS', 'LAST_90_DAYS', 'THIS_MONTH', 'LAST_MONTH',
] as const
export type GaqlDatePreset = (typeof GAQL_DATE_PRESETS)[number]

export interface GaqlDateRangeOptions {
  /** Reference instant (defaults to now). Tests pin it; production passes nothing. */
  today?: Date
  /**
   * IANA zone the account reports in (customer.time_zone). segments.date and
   * change_event.change_date_time are account-local, so "today" must be resolved in that
   * zone or a preset computed near midnight lands on the wrong day. Defaults to UTC.
   */
  timeZone?: string
  /** LAST_N_DAYS = the N days ending TODAY instead of yesterday (change history wants today's edits). */
  includeToday?: boolean
  /** Clamp start to today-(retentionDays-1); `clamped` reports whether it moved. */
  retentionDays?: number
}

export interface GaqlDateRange {
  start: string
  end: string
  /** True when retentionDays pulled the start forward. */
  clamped: boolean
}

/** True when Intl accepts `timeZone` as an IANA zone. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat('en-CA', { timeZone }).resolvedOptions().timeZone)
  } catch {
    return false
  }
}

/** Calendar date (YYYY-MM-DD) of `instant` as seen in `timeZone` (IANA); unknown/absent zones fall back to UTC. */
export function calendarDateIn(instant: Date, timeZone?: string): string {
  const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC'
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

// Calendar arithmetic on YYYY-MM-DD strings — done at UTC midnight so DST never shifts a day.
function dayFromIso(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`)
}
function shiftDays(d: Date, days: number): Date {
  const next = new Date(d)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}
function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * Resolve a preset or explicit dates to an explicit `segments.date BETWEEN` range in the
 * account's calendar. Never emits DURING: LAST_90_DAYS is not a valid DURING literal in
 * the API (the accepted set stops at LAST_30_DAYS), so every preset is turned into
 * concrete dates. LAST_N_DAYS follows Google's convention — the N days ending YESTERDAY —
 * unless includeToday. Explicit startDate/endDate win over the preset (endDate defaults
 * to today). Default preset: LAST_30_DAYS. retentionDays clamps the start (anchored on
 * today, not on the requested end) and rejects a window that lies entirely outside it.
 */
export function resolveGaqlDateRange(
  input: { dateRange?: GaqlDatePreset; startDate?: string; endDate?: string },
  opts: GaqlDateRangeOptions = {},
): GaqlDateRange {
  const today = dayFromIso(calendarDateIn(opts.today ?? new Date(), opts.timeZone))
  const range = resolveRequestedRange(input, today, Boolean(opts.includeToday))
  if (opts.retentionDays === undefined) return { ...range, clamped: false }
  if (!Number.isInteger(opts.retentionDays) || opts.retentionDays < 1) throw new Error('retentionDays must be a positive integer.')
  const earliest = isoDay(shiftDays(today, -(opts.retentionDays - 1)))
  if (range.start >= earliest) return { ...range, clamped: false }
  if (range.end < earliest) {
    throw new Error(`The window ${range.start} → ${range.end} lies entirely outside the ${opts.retentionDays}-day retention (earliest available date is ${earliest}).`)
  }
  return { start: earliest, end: range.end, clamped: true }
}

function resolveRequestedRange(
  input: { dateRange?: GaqlDatePreset; startDate?: string; endDate?: string },
  today: Date,
  includeToday: boolean,
): { start: string; end: string } {
  if (input.startDate || input.endDate) {
    if (!input.startDate) throw new Error('startDate is required when endDate is given.')
    return normalizeGaqlDateRange({ start: input.startDate, end: input.endDate ?? isoDay(today) })
  }
  const preset = input.dateRange ?? 'LAST_30_DAYS'
  const yesterday = shiftDays(today, -1)
  const anchor = includeToday ? today : yesterday
  const lastN = (n: number) => ({ start: isoDay(shiftDays(anchor, -(n - 1))), end: isoDay(anchor) })
  switch (preset) {
    case 'TODAY': return { start: isoDay(today), end: isoDay(today) }
    case 'YESTERDAY': return { start: isoDay(yesterday), end: isoDay(yesterday) }
    case 'LAST_7_DAYS': return lastN(7)
    case 'LAST_14_DAYS': return lastN(14)
    case 'LAST_30_DAYS': return lastN(30)
    case 'LAST_90_DAYS': return lastN(90)
    case 'THIS_MONTH': {
      const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
      return { start: isoDay(first), end: isoDay(today) }
    }
    case 'LAST_MONTH': {
      const firstOfThis = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
      const lastOfPrev = shiftDays(firstOfThis, -1)
      const firstOfPrev = new Date(Date.UTC(lastOfPrev.getUTCFullYear(), lastOfPrev.getUTCMonth(), 1))
      return { start: isoDay(firstOfPrev), end: isoDay(lastOfPrev) }
    }
    default:
      throw new Error(`Unknown dateRange preset ${JSON.stringify(preset)}. Use one of ${GAQL_DATE_PRESETS.join(', ')}.`)
  }
}

/** Google Ads reports money in micros (1e6 per unit). Non-numeric → 0. Rounded to cents. */
export function microsToUsd(micros: unknown): number {
  let n = Number.NaN
  if (typeof micros === 'number') n = micros
  else if (typeof micros === 'string' && micros.trim() !== '') n = Number(micros)
  if (!Number.isFinite(n)) return 0
  return Math.round(n / 10_000) / 100
}

// ── Read-only GAQL guard ────────────────────────────────────────────

/**
 * Pure guard for model- or user-authored GAQL. Enforces SELECT ... FROM <resource> shape,
 * no statement chaining, explicit dates instead of the unsupported LAST_90/365_DAYS
 * literals, the documented change_event constraints (bounded change_date_time AND a
 * LIMIT — the API rejects both omissions), the *_asset parent-id trap (campaign_asset /
 * ad_group_asset / customer_asset must SELECT their parent id or the API returns an
 * opaque error), and a LIMIT capped at maxRows. Returns the normalized query; throws
 * with a fixable message otherwise.
 *
 * There is deliberately NO mutation-verb denylist: googleAds:searchStream is query-only
 * (GAQL has no mutation grammar), so a denylist did no security work and rejected
 * legitimate literals such as resource_change_operation = 'UPDATE' or LIKE '%remove%'.
 */
export function assertReadOnlyGaql(query: string, maxRows: number): string {
  if (!Number.isInteger(maxRows) || maxRows < 1) throw new Error('maxRows must be a positive integer.')
  let q = query.trim()
  if (!/^SELECT\s/i.test(q)) throw new Error('GAQL must start with SELECT.')
  if (!/\bFROM\b/i.test(q)) throw new Error('GAQL must include a FROM clause.')
  if (q.includes(';')) throw new Error('GAQL must be a single statement — remove the ";".')
  if (/\b(LAST_90_DAYS|LAST_365_DAYS)\b/i.test(q)) {
    throw new Error('LAST_90_DAYS / LAST_365_DAYS are not valid GAQL date literals — use segments.date BETWEEN \'YYYY-MM-DD\' AND \'YYYY-MM-DD\'.')
  }

  // Resource names are lower_snake_case words; anything else after FROM is garbage the API
  // would reject with an opaque error. No whitelist — new resources must keep working.
  const fromMatch = /\bFROM\s+([a-z_]+)(?=\s|$)/i.exec(q)
  if (!fromMatch) throw new Error('GAQL FROM clause must name a resource (e.g. FROM campaign).')
  const resource = fromMatch[1].toLowerCase()
  const selectClause = q.slice(0, fromMatch.index)
  const limitMatch = /\bLIMIT\s+(\d+)\b/i.exec(q)

  if (resource === 'change_event') {
    if (!/\bchange_event\.change_date_time\s*(>=|<=|>|<|=|\bBETWEEN\b|\bDURING\b)/i.test(q)) {
      throw new Error('change_event queries must bound change_event.change_date_time (e.g. >= \'YYYY-MM-DD 00:00:00\' AND <= \'YYYY-MM-DD 23:59:59\'; the API keeps ~30 days).')
    }
    if (!limitMatch) throw new Error('change_event queries must include a LIMIT.')
  }
  const parentIdByAssetResource: Record<string, string> = {
    campaign_asset: 'campaign.id',
    ad_group_asset: 'ad_group.id',
    customer_asset: 'customer.id',
  }
  const requiredParentId = parentIdByAssetResource[resource]
  if (requiredParentId) {
    const pattern = new RegExp(`\\b${requiredParentId.replace('.', '\\.')}\\b`, 'i')
    if (!pattern.test(selectClause)) {
      throw new Error(`FROM ${resource} requires ${requiredParentId} in the SELECT list — the API rejects the query without it.`)
    }
  }

  if (!limitMatch) {
    q = `${q} LIMIT ${maxRows}`
  } else if (Number(limitMatch[1]) > maxRows) {
    q = q.replace(limitMatch[0], `LIMIT ${maxRows}`)
  }
  return q
}

// ── Public API ──────────────────────────────────────────────────────

export async function getGoogleAdsConnectionStatus(client: string): Promise<AdConnectionStatus> {
  const setup = getAdPlatformSetupStatus(getConfig)
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return { connected: false, platform: PLATFORM, ...setup }
  return { connected: true, platform: PLATFORM, ...setup, email: record.email, connectedAt: record.connectedAt, updatedAt: record.updatedAt }
}

export async function disconnectGoogleAds(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function listGoogleAdsAccounts(client: string): Promise<Array<{ id: string; name: string; currency?: string; status?: string }>> {
  const data = await googleAdsRequest(client, 'GET', '/customers:listAccessibleCustomers')
  const resourceNames = (data.resourceNames as string[]) ?? []

  const accounts: Array<{ id: string; name: string; currency?: string; status?: string }> = []
  for (const rn of resourceNames) {
    const cid = rn.replace('customers/', '')
    try {
      const rows = await gaqlQuery(client, cid, `
        SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.status
        FROM customer
        LIMIT 1
      `)
      if (rows.length > 0) {
        const c = (rows[0].customer ?? {}) as Record<string, unknown>
        accounts.push({
          id: String(c.id ?? cid),
          name: String(c.descriptiveName ?? cid),
          currency: c.currencyCode as string | undefined,
          status: c.status as string | undefined,
        })
      }
    } catch {
      // Account might not be accessible — skip
      accounts.push({ id: cid, name: cid })
    }
  }
  return accounts
}

export async function listGoogleAdsCampaigns(client: string, customerId: string): Promise<Array<Record<string, unknown>>> {
  return gaqlQuery(client, customerId, `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.advertising_channel_type,
      campaign_budget.amount_micros,
      campaign.start_date_time,
      campaign.end_date_time
    FROM campaign
    WHERE campaign.status != 'REMOVED'
    ORDER BY campaign.name
    LIMIT 50
  `)
}

export async function getGoogleAdsCampaignInsights(
  client: string,
  customerId: string,
  dateRange: { start: string; end: string },
): Promise<Array<Record<string, unknown>>> {
  const dates = normalizeGaqlDateRange(dateRange)
  return gaqlQuery(client, customerId, `
    SELECT
      campaign.id,
      campaign.name,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.ctr,
      metrics.average_cpc,
      metrics.average_cpm,
      metrics.conversions_value
    FROM campaign
    WHERE segments.date BETWEEN '${dates.start}' AND '${dates.end}'
      AND campaign.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
    LIMIT 50
  `)
}

export async function getGoogleAdsAccountInsights(
  client: string,
  customerId: string,
  dateRange: { start: string; end: string },
): Promise<Array<Record<string, unknown>>> {
  const dates = normalizeGaqlDateRange(dateRange)
  return gaqlQuery(client, customerId, `
    SELECT
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.ctr,
      metrics.average_cpc,
      metrics.average_cpm,
      metrics.conversions_value,
      metrics.interactions
    FROM customer
    WHERE segments.date BETWEEN '${dates.start}' AND '${dates.end}'
  `)
}

export async function getGoogleAdsKeywordInsights(
  client: string,
  customerId: string,
  dateRange: { start: string; end: string },
): Promise<Array<Record<string, unknown>>> {
  const dates = normalizeGaqlDateRange(dateRange)
  return gaqlQuery(client, customerId, `
    SELECT
      ad_group_criterion.keyword.text,
      ad_group_criterion.keyword.match_type,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.ctr,
      metrics.average_cpc
    FROM keyword_view
    WHERE segments.date BETWEEN '${dates.start}' AND '${dates.end}'
    ORDER BY metrics.cost_micros DESC
    LIMIT 50
  `)
}

// ── Write / Mutate operations ────────────────────────────────────────
//
// All mutate wrappers return the created resource's resourceName
// (e.g. "customers/1234567890/campaigns/9876543210"). New campaigns
// default to status=PAUSED — callers must explicitly enable them after
// review to prevent unintended spend.

function dollarsToMicros(amount: number): number {
  // Briefs are raw JSON — a missing or non-numeric amount reaches here as undefined/NaN,
  // and String(NaN) would otherwise travel all the way to the API as a live mutate.
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error(`Expected a finite dollar amount, got ${JSON.stringify(amount)}.`)
  }
  return Math.round(amount * 1_000_000)
}

export function cleanCustomerId(customerId: string): string {
  const normalized = customerId.replace(/-/g, '').trim()
  if (!/^\d{3,20}$/.test(normalized)) throw new Error('Google Ads customer ID must contain only digits and dashes.')
  return normalized
}

async function mutate(
  client: string,
  customerId: string,
  resource: string,
  operations: Array<Record<string, unknown>>,
  loginCustomerId?: string,
): Promise<Array<{ resourceName: string }>> {
  const cid = cleanCustomerId(customerId)
  const data = await googleAdsRequest(
    client,
    'POST',
    `/customers/${cid}/${resource}:mutate`,
    { operations, partialFailure: false, validateOnly: false },
    loginCustomerId,
  )
  const results = (data.results as Array<{ resourceName: string }>) ?? []
  return results
}

export interface CampaignBudgetSpec {
  name: string
  amountUsd: number
  deliveryMethod?: 'STANDARD' | 'ACCELERATED'
  explicitlyShared?: boolean
}

/**
 * Single source of the budget create payload — shared by the live mutate and the
 * orchestrator's dry-run validateOperations so the two can never drift.
 */
export function buildCampaignBudgetCreatePayload(spec: CampaignBudgetSpec): Record<string, unknown> {
  return {
    create: {
      name: spec.name,
      amountMicros: String(dollarsToMicros(spec.amountUsd)),
      deliveryMethod: spec.deliveryMethod ?? 'STANDARD',
      explicitlyShared: spec.explicitlyShared ?? false,
    },
  }
}

export async function createCampaignBudget(
  client: string,
  customerId: string,
  spec: CampaignBudgetSpec,
  loginCustomerId?: string,
): Promise<{ resourceName: string }> {
  const results = await mutate(client, customerId, 'campaignBudgets', [buildCampaignBudgetCreatePayload(spec)], loginCustomerId)
  if (results.length === 0) throw new Error('Campaign budget creation returned no results.')
  return { resourceName: results[0].resourceName }
}

export type BiddingStrategy =
  | { type: 'MAXIMIZE_CONVERSIONS' }
  | { type: 'MAXIMIZE_CONVERSION_VALUE'; targetRoas?: number }
  | { type: 'MAXIMIZE_CLICKS'; cpcBidCeilingMicros?: number }
  | { type: 'MANUAL_CPC' }
  | { type: 'TARGET_CPA'; targetCpaUsd: number }

const BIDDING_KEYS: Record<BiddingStrategy['type'], string[]> = {
  MAXIMIZE_CONVERSIONS: ['type'],
  MAXIMIZE_CONVERSION_VALUE: ['type', 'targetRoas'],
  MAXIMIZE_CLICKS: ['type', 'cpcBidCeilingMicros'],
  MANUAL_CPC: ['type'],
  TARGET_CPA: ['type', 'targetCpaUsd'],
}
// Derived, not hand-synced: a strategy added to BIDDING_KEYS (which the union key-type
// forces in sync with BiddingStrategy) is automatically a valid type here.
const BIDDING_TYPES = Object.keys(BIDDING_KEYS)

/**
 * Runtime gate for bidding strategies arriving as raw brief JSON, where the
 * BiddingStrategy type means nothing. Every rejection here would otherwise be a
 * silently-wrong live mutate: an unknown `type` falls through buildBiddingFields
 * (a campaign with NO bidding fields), an unknown key is silently discarded, and
 * a missing/mistyped number becomes the string "NaN" on the wire.
 * Returns an error message, or null when valid.
 */
export function validateBiddingStrategy(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'bidding_strategy must be an object like {"type":"MAXIMIZE_CONVERSIONS"}.'
  }
  const record = value as Record<string, unknown>
  const type = record.type
  if (typeof type !== 'string' || !(BIDDING_TYPES as readonly string[]).includes(type)) {
    return `bidding_strategy.type ${JSON.stringify(type)} is not one of ${BIDDING_TYPES.join(', ')} (case-sensitive).`
  }
  const allowed = BIDDING_KEYS[type as BiddingStrategy['type']]
  const unknown = Object.keys(record).filter(k => !allowed.includes(k))
  if (unknown.length > 0) {
    if (unknown.includes('enhancedCpcEnabled')) {
      return 'bidding_strategy.enhancedCpcEnabled is no longer supported — Enhanced CPC is sunset for Search; remove the key.'
    }
    if (unknown.includes('target_cpa_usd')) {
      return 'bidding_strategy.target_cpa_usd should be spelled targetCpaUsd.'
    }
    return `bidding_strategy has unsupported key(s) for ${type}: ${unknown.join(', ')} (allowed: ${allowed.join(', ')}).`
  }
  // Positive, not just finite: buildBiddingFields drops falsy values via truthiness, so a
  // 0 here would pass validation and then silently ship a campaign with NO ceiling/target
  // at all — the uncapped-spend outcome this validator exists to prevent.
  if (type === 'TARGET_CPA' && (typeof record.targetCpaUsd !== 'number' || !Number.isFinite(record.targetCpaUsd) || record.targetCpaUsd <= 0)) {
    return 'bidding_strategy.targetCpaUsd must be a positive finite number of dollars.'
  }
  if ('targetRoas' in record && record.targetRoas !== undefined && (typeof record.targetRoas !== 'number' || !Number.isFinite(record.targetRoas) || record.targetRoas <= 0)) {
    return 'bidding_strategy.targetRoas must be a positive finite number.'
  }
  if ('cpcBidCeilingMicros' in record && record.cpcBidCeilingMicros !== undefined && (typeof record.cpcBidCeilingMicros !== 'number' || !Number.isFinite(record.cpcBidCeilingMicros) || record.cpcBidCeilingMicros <= 0)) {
    return 'bidding_strategy.cpcBidCeilingMicros must be a positive finite number.'
  }
  return null
}

export interface SearchCampaignSpec {
  name: string
  budgetResourceName: string
  biddingStrategy: BiddingStrategy
  startDate?: string   // YYYY-MM-DD
  endDate?: string
  advertisingChannelType?: 'SEARCH' | 'DISPLAY' | 'PERFORMANCE_MAX'
  /** Defaults to PAUSED. Callers must explicitly pass ENABLED to go live. */
  status?: 'PAUSED' | 'ENABLED'
}

function buildBiddingFields(s: BiddingStrategy): Record<string, unknown> {
  switch (s.type) {
    case 'MAXIMIZE_CONVERSIONS':
      return { maximizeConversions: {} }
    case 'MAXIMIZE_CONVERSION_VALUE':
      return { maximizeConversionValue: s.targetRoas ? { targetRoas: s.targetRoas } : {} }
    case 'MAXIMIZE_CLICKS':
      return { targetSpend: s.cpcBidCeilingMicros ? { cpcBidCeilingMicros: String(s.cpcBidCeilingMicros) } : {} }
    case 'MANUAL_CPC':
      // Enhanced CPC is sunset for Search. Sending enhancedCpcEnabled:true is rejected with
      // OPERATION_NOT_PERMITTED_FOR_CONTEXT, so the flag is gone from the type entirely rather
      // than accepted and silently dropped.
      return { manualCpc: {} }
    case 'TARGET_CPA':
      // The standalone TargetCpa strategy is retired — a campaign-level `targetCpa` is rejected.
      // Target CPA now lives as a ceiling inside MaximizeConversions, which is the same behaviour.
      return { maximizeConversions: { targetCpaMicros: String(dollarsToMicros(s.targetCpaUsd)) } }
    default:
      // Raw-JSON briefs defeat the union's compile-time exhaustiveness — without this, an
      // unknown type returned undefined and the caller's spread silently built a campaign
      // with no bidding fields at all. validateBiddingStrategy catches this earlier with a
      // friendlier message; this is the backstop for non-brief callers.
      throw new Error(`Unknown bidding strategy type: ${JSON.stringify((s as { type?: unknown }).type)}.`)
  }
}

export async function createSearchCampaign(
  client: string,
  customerId: string,
  spec: SearchCampaignSpec,
  loginCustomerId?: string,
): Promise<{ resourceName: string }> {
  const create: Record<string, unknown> = {
    name: spec.name,
    status: spec.status ?? 'PAUSED',
    campaignBudget: spec.budgetResourceName,
    advertisingChannelType: spec.advertisingChannelType ?? 'SEARCH',
    // Required on every campaign create since the EU political-advertising rules landed.
    // Omitting it fails with a bare REQUIRED error that names no field in the top-level
    // message, so it reads like a malformed request rather than a missing declaration.
    // nxflo does not run political advertising; if that ever changes this must become a
    // per-campaign input rather than a constant.
    containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    ...buildBiddingFields(spec.biddingStrategy),
    networkSettings: {
      targetGoogleSearch: true,
      targetSearchNetwork: true,
      targetContentNetwork: false,
      targetPartnerSearchNetwork: false,
    },
    // Google's default is PRESENCE_OR_INTEREST, which also serves to people merely *interested*
    // in the area — someone in Florida reading about Denver. For a contractor who has to
    // physically drive to the job, that is pure waste. PRESENCE means physically there.
    geoTargetTypeSetting: {
      positiveGeoTargetType: 'PRESENCE',
      negativeGeoTargetType: 'PRESENCE',
    },
  }
  // Renamed from start_date/end_date. The old names are silently absent in v25, so a campaign
  // built with them would just ignore the schedule rather than error. Values are validated
  // dashed YYYY-MM-DD and sent dashed — the old dash-stripped 'YYYYMMDD' was the OLD field's
  // wire format and is exactly the malformed-value trap the rename comment warns about.
  if (spec.startDate) create.startDateTime = assertGaqlDate(spec.startDate, 'startDate')
  if (spec.endDate) create.endDateTime = assertGaqlDate(spec.endDate, 'endDate')

  const results = await mutate(client, customerId, 'campaigns', [{ create }], loginCustomerId)
  if (results.length === 0) throw new Error('Campaign creation returned no results.')
  return { resourceName: results[0].resourceName }
}

export interface AdGroupSpec {
  name: string
  campaignResourceName: string
  cpcBidUsd?: number
  type?: 'SEARCH_STANDARD' | 'SEARCH_DYNAMIC_ADS'
  status?: 'PAUSED' | 'ENABLED'
}

export async function createAdGroup(
  client: string,
  customerId: string,
  spec: AdGroupSpec,
  loginCustomerId?: string,
): Promise<{ resourceName: string }> {
  const create: Record<string, unknown> = {
    name: spec.name,
    campaign: spec.campaignResourceName,
    type: spec.type ?? 'SEARCH_STANDARD',
    status: spec.status ?? 'PAUSED',
  }
  if (typeof spec.cpcBidUsd === 'number') {
    create.cpcBidMicros = String(dollarsToMicros(spec.cpcBidUsd))
  }
  const results = await mutate(client, customerId, 'adGroups', [{ create }], loginCustomerId)
  if (results.length === 0) throw new Error('Ad group creation returned no results.')
  return { resourceName: results[0].resourceName }
}

export interface KeywordSpec {
  text: string
  matchType: 'EXACT' | 'PHRASE' | 'BROAD'
  cpcBidUsd?: number
  negative?: boolean
}

export async function createKeywords(
  client: string,
  customerId: string,
  adGroupResourceName: string,
  keywords: KeywordSpec[],
  loginCustomerId?: string,
): Promise<string[]> {
  if (keywords.length === 0) return []
  const operations = keywords.map(k => {
    const create: Record<string, unknown> = {
      adGroup: adGroupResourceName,
      status: 'ENABLED',
      keyword: {
        text: k.text,
        matchType: k.matchType,
      },
      negative: Boolean(k.negative),
    }
    if (typeof k.cpcBidUsd === 'number' && !k.negative) {
      create.cpcBidMicros = String(dollarsToMicros(k.cpcBidUsd))
    }
    return { create }
  })
  const results = await mutate(client, customerId, 'adGroupCriteria', operations, loginCustomerId)
  return results.map(r => r.resourceName)
}

export interface CampaignNegativeKeywordSpec {
  campaignResourceName: string
  keywords: Array<{ text: string; matchType: 'EXACT' | 'PHRASE' | 'BROAD' }>
}

export async function addCampaignNegativeKeywords(
  client: string,
  customerId: string,
  spec: CampaignNegativeKeywordSpec,
  loginCustomerId?: string,
): Promise<string[]> {
  if (spec.keywords.length === 0) return []
  const operations = spec.keywords.map(k => ({
    create: {
      campaign: spec.campaignResourceName,
      negative: true,
      keyword: { text: k.text, matchType: k.matchType },
    },
  }))
  const results = await mutate(client, customerId, 'campaignCriteria', operations, loginCustomerId)
  return results.map(r => r.resourceName)
}

export interface CampaignLocationSpec {
  campaignResourceName: string
  /**
   * Google Ads geo target constant IDs. Look them up with geoTargetConstants:suggest —
   * do not guess, the IDs are opaque and a wrong one targets a real place silently.
   * e.g. 2840 = United States.
   */
  geoTargetIds: Array<string | number>
}

/**
 * A geo target ID is the bare numeric criterion ID. Google's own suggest endpoint returns
 * full resource names, so the copy-paste mistake is passing "geoTargetConstants/2840" —
 * which would build a doubled resource name that only fails at the live mutate, after the
 * campaign already exists. Reject anything non-numeric before any mutate runs.
 */
export function assertGeoTargetId(raw: string | number): string {
  const id = String(raw).trim()
  if (!/^\d+$/.test(id)) {
    throw new Error(`Invalid geo target ID ${JSON.stringify(raw)} — pass the bare numeric criterion ID (e.g. 2840), not a resource name.`)
  }
  return id
}

/**
 * Without this, a campaign serves NATIONALLY. There is no safe default — Google treats an
 * absent location criterion as "everywhere", so any local advertiser that skips this step
 * pays for clicks in states they cannot drive to.
 */
export async function addCampaignLocationTargets(
  client: string,
  customerId: string,
  spec: CampaignLocationSpec,
  loginCustomerId?: string,
): Promise<string[]> {
  if (spec.geoTargetIds.length === 0) return []
  const operations = spec.geoTargetIds.map(id => ({
    create: {
      campaign: spec.campaignResourceName,
      location: { geoTargetConstant: `geoTargetConstants/${assertGeoTargetId(id)}` },
    },
  }))
  const results = await mutate(client, customerId, 'campaignCriteria', operations, loginCustomerId)
  return results.map(r => r.resourceName)
}

/**
 * Flip a campaign's status. Exists so the orchestrator can create every campaign PAUSED,
 * attach geo/negatives/ad groups, and only then enable — the enable is the LAST step, so
 * any mid-brief failure leaves a PAUSED campaign instead of a live untargeted one.
 */
export async function updateCampaignStatus(
  client: string,
  customerId: string,
  campaignResourceName: string,
  status: 'PAUSED' | 'ENABLED',
  loginCustomerId?: string,
): Promise<void> {
  const results = await mutate(client, customerId, 'campaigns', [{
    updateMask: 'status',
    update: { resourceName: campaignResourceName, status },
  }], loginCustomerId)
  if (results.length === 0) throw new Error('Campaign status update returned no results.')
}

export interface ResponsiveSearchAdSpec {
  adGroupResourceName: string
  finalUrl: string
  headlines: Array<{ text: string; pinnedField?: 'HEADLINE_1' | 'HEADLINE_2' | 'HEADLINE_3' }>
  descriptions: Array<{ text: string; pinnedField?: 'DESCRIPTION_1' | 'DESCRIPTION_2' }>
  path1?: string
  path2?: string
  status?: 'PAUSED' | 'ENABLED'
}

export async function createResponsiveSearchAd(
  client: string,
  customerId: string,
  spec: ResponsiveSearchAdSpec,
  loginCustomerId?: string,
): Promise<{ resourceName: string }> {
  if (spec.headlines.length < 3) throw new Error('Responsive Search Ad requires at least 3 headlines.')
  if (spec.headlines.length > 15) throw new Error('Responsive Search Ad allows at most 15 headlines.')
  if (spec.descriptions.length < 2) throw new Error('Responsive Search Ad requires at least 2 descriptions.')
  if (spec.descriptions.length > 4) throw new Error('Responsive Search Ad allows at most 4 descriptions.')

  const ad: Record<string, unknown> = {
    finalUrls: [spec.finalUrl],
    responsiveSearchAd: {
      headlines: spec.headlines.map(h => ({
        text: h.text,
        ...(h.pinnedField ? { pinnedField: h.pinnedField } : {}),
      })),
      descriptions: spec.descriptions.map(d => ({
        text: d.text,
        ...(d.pinnedField ? { pinnedField: d.pinnedField } : {}),
      })),
      ...(spec.path1 ? { path1: spec.path1 } : {}),
      ...(spec.path2 ? { path2: spec.path2 } : {}),
    },
  }

  const results = await mutate(client, customerId, 'adGroupAds', [{
    create: {
      adGroup: spec.adGroupResourceName,
      status: spec.status ?? 'PAUSED',
      ad,
    },
  }], loginCustomerId)
  if (results.length === 0) throw new Error('Ad creation returned no results.')
  return { resourceName: results[0].resourceName }
}

/**
 * Dry-run validation: hits Google Ads API with validateOnly=true so
 * the payload is fully checked but nothing is created. Returns any
 * validation errors inline. Use this before committing a brief.
 */
export async function validateOperations(
  client: string,
  customerId: string,
  resource: string,
  operations: Array<Record<string, unknown>>,
  loginCustomerId?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await googleAdsRequest(
      client,
      'POST',
      `/customers/${cleanCustomerId(customerId)}/${resource}:mutate`,
      { operations, partialFailure: false, validateOnly: true },
      loginCustomerId,
    )
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
