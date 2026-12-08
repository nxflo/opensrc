import { getGoogleAppsAccessToken, getGoogleCalendarConnectionStatus } from './googleCalendar.js'

const ANALYTICS_ADMIN_API = 'https://analyticsadmin.googleapis.com'
const ANALYTICS_DATA_API = 'https://analyticsdata.googleapis.com'

const ANALYTICS_DATE_RE = /^(\d{4}-\d{2}-\d{2}|today|yesterday|\d{1,4}daysAgo)$/
const ANALYTICS_FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*(?::[A-Za-z][A-Za-z0-9_]*)?$/

export interface GoogleAnalyticsConnectionStatus {
  connected: boolean
  email?: string
  hasAnalyticsScope: boolean
  connectedAt?: string
  updatedAt?: string
}

export interface GoogleAnalyticsPropertySummary {
  account: string
  accountDisplayName: string
  property: string
  propertyId: string
  propertyDisplayName: string
  propertyType?: string
  parent?: string
}

export interface GoogleAnalyticsReportInput {
  propertyId: string
  startDate: string
  endDate: string
  metrics: string[]
  dimensions?: string[]
  limit?: number
}

export interface GoogleAnalyticsReportRow {
  dimensions: Record<string, string>
  metrics: Record<string, string>
}

export interface GoogleAnalyticsReport {
  propertyId: string
  dimensionHeaders: string[]
  metricHeaders: string[]
  rows: GoogleAnalyticsReportRow[]
  totals: Record<string, string>
  rowCount: number
}

function normalizePropertyId(raw: string): string {
  const value = raw.trim().replace(/^properties\//, '')
  if (!/^\d+$/.test(value)) throw new Error('Google Analytics propertyId must be a numeric GA4 property id.')
  return value
}

function normalizeDate(raw: string, label: string): string {
  const value = raw.trim()
  if (!ANALYTICS_DATE_RE.test(value)) {
    throw new Error(`${label} must be YYYY-MM-DD, today, yesterday, or NdaysAgo.`)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`)
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new Error(`${label} must be a valid calendar date.`)
    }
  }
  return value
}

function normalizeFieldList(values: string[], label: string, max: number): string[] {
  const fields = values
    .map(value => value.trim())
    .filter(Boolean)
  if (fields.length === 0) throw new Error(`${label} must include at least one field.`)
  if (fields.length > max) throw new Error(`${label} is limited to ${max} fields.`)
  for (const field of fields) {
    if (!ANALYTICS_FIELD_RE.test(field)) {
      throw new Error(`Invalid Google Analytics ${label} field "${field}".`)
    }
  }
  return Array.from(new Set(fields))
}

async function analyticsRequest(
  client: string,
  baseUrl: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Record<string, unknown>> {
  let token: string
  try {
    token = await getGoogleAppsAccessToken(client)
  } catch (err) {
    throw new Error(`Google Analytics is not connected for this workspace. ${err instanceof Error ? err.message : ''}`.trim())
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) {
    const error = data.error as { message?: string; status?: string } | undefined
    throw new Error(`Google Analytics API error: ${error?.message ?? `HTTP ${res.status}`}`)
  }
  return data
}

export async function getGoogleAnalyticsConnectionStatus(client: string): Promise<GoogleAnalyticsConnectionStatus> {
  const status = await getGoogleCalendarConnectionStatus(client)
  const hasAnalyticsScope = status.appAccess?.analytics === true
  return {
    connected: status.connected && hasAnalyticsScope,
    email: status.email,
    hasAnalyticsScope,
    connectedAt: status.connectedAt,
    updatedAt: status.updatedAt,
  }
}

export async function listGoogleAnalyticsProperties(client: string): Promise<GoogleAnalyticsPropertySummary[]> {
  const data = await analyticsRequest(client, ANALYTICS_ADMIN_API, '/v1beta/accountSummaries')
  const summaries = Array.isArray(data.accountSummaries) ? data.accountSummaries as Array<Record<string, unknown>> : []
  const properties: GoogleAnalyticsPropertySummary[] = []
  for (const account of summaries) {
    const accountName = String(account.account ?? '')
    const accountDisplayName = String(account.displayName ?? accountName)
    const propertySummaries = Array.isArray(account.propertySummaries)
      ? account.propertySummaries as Array<Record<string, unknown>>
      : []
    for (const property of propertySummaries) {
      const resource = String(property.property ?? '')
      const propertyId = resource.replace(/^properties\//, '')
      if (!propertyId) continue
      properties.push({
        account: accountName,
        accountDisplayName,
        property: resource,
        propertyId,
        propertyDisplayName: String(property.displayName ?? propertyId),
        propertyType: typeof property.propertyType === 'string' ? property.propertyType : undefined,
        parent: typeof property.parent === 'string' ? property.parent : undefined,
      })
    }
  }
  return properties
}

export async function runGoogleAnalyticsReport(client: string, input: GoogleAnalyticsReportInput): Promise<GoogleAnalyticsReport> {
  const propertyId = normalizePropertyId(input.propertyId)
  const startDate = normalizeDate(input.startDate, 'startDate')
  const endDate = normalizeDate(input.endDate, 'endDate')
  const metrics = normalizeFieldList(input.metrics, 'metrics', 10)
  const dimensions = input.dimensions?.length ? normalizeFieldList(input.dimensions, 'dimensions', 9) : []
  const limit = Math.max(1, Math.min(1_000, Math.floor(input.limit ?? 100)))

  const data = await analyticsRequest(client, ANALYTICS_DATA_API, `/v1beta/properties/${propertyId}:runReport`, {
    method: 'POST',
    body: {
      dateRanges: [{ startDate, endDate }],
      dimensions: dimensions.map(name => ({ name })),
      metrics: metrics.map(name => ({ name })),
      limit,
      keepEmptyRows: false,
      metricAggregations: ['TOTAL'],
    },
  })

  const dimensionHeaders = Array.isArray(data.dimensionHeaders)
    ? data.dimensionHeaders.map(header => String((header as Record<string, unknown>).name ?? ''))
    : []
  const metricHeaders = Array.isArray(data.metricHeaders)
    ? data.metricHeaders.map(header => String((header as Record<string, unknown>).name ?? ''))
    : []
  const rawRows = Array.isArray(data.rows) ? data.rows as Array<Record<string, unknown>> : []
  const rows = rawRows.map(row => {
    const dimensionValues = Array.isArray(row.dimensionValues) ? row.dimensionValues as Array<Record<string, unknown>> : []
    const metricValues = Array.isArray(row.metricValues) ? row.metricValues as Array<Record<string, unknown>> : []
    const out: GoogleAnalyticsReportRow = { dimensions: {}, metrics: {} }
    dimensionHeaders.forEach((name, index) => {
      out.dimensions[name] = String(dimensionValues[index]?.value ?? '')
    })
    metricHeaders.forEach((name, index) => {
      out.metrics[name] = String(metricValues[index]?.value ?? '')
    })
    return out
  })
  const totals: Record<string, string> = {}
  const rawTotals = Array.isArray(data.totals) ? data.totals as Array<Record<string, unknown>> : []
  const firstTotal = rawTotals[0]
  const totalValues = firstTotal && Array.isArray(firstTotal.metricValues)
    ? firstTotal.metricValues as Array<Record<string, unknown>>
    : []
  metricHeaders.forEach((name, index) => {
    totals[name] = String(totalValues[index]?.value ?? '')
  })

  return {
    propertyId,
    dimensionHeaders,
    metricHeaders,
    rows,
    totals,
    rowCount: typeof data.rowCount === 'number' ? data.rowCount : rows.length,
  }
}

export async function getGoogleAnalyticsTrafficSummary(
  client: string,
  input: { propertyId: string; startDate: string; endDate: string; limit?: number },
): Promise<GoogleAnalyticsReport> {
  return runGoogleAnalyticsReport(client, {
    propertyId: input.propertyId,
    startDate: input.startDate,
    endDate: input.endDate,
    dimensions: ['sessionDefaultChannelGroup'],
    metrics: ['sessions', 'activeUsers', 'screenPageViews', 'conversions', 'totalRevenue'],
    limit: input.limit ?? 25,
  })
}
