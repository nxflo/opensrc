import { getGoogleAppsAccessToken } from './googleCalendar.js'

const ADSENSE_API = 'https://adsense.googleapis.com/v2'

export interface AdSenseAccount {
  name: string
  displayName: string
  timeZone?: { id?: string }
  createTime?: string
  state?: string
}

export interface AdSenseReportRow {
  cells: Array<{ value?: string }>
}

export interface AdSenseReport {
  headers: Array<{ name: string; type?: string; currencyCode?: string }>
  rows: AdSenseReportRow[]
  totals?: AdSenseReportRow
  averages?: AdSenseReportRow
  warnings?: string[]
  totalMatchedRows?: string
  startDate?: { year: number; month: number; day: number }
  endDate?: { year: number; month: number; day: number }
}

type DateRange =
  | 'TODAY'
  | 'YESTERDAY'
  | 'MONTH_TO_DATE'
  | 'YEAR_TO_DATE'
  | 'LAST_7_DAYS'
  | 'LAST_30_DAYS'
  | 'CUSTOM'

export interface ReportOptions {
  dateRange?: DateRange
  metrics?: string[]
  dimensions?: string[]
  startDate?: { year: number; month: number; day: number }
  endDate?: { year: number; month: number; day: number }
  currencyCode?: string
  limit?: number
}

async function adsenseFetch(client: string, path: string, query: Record<string, string | string[] | undefined> = {}): Promise<unknown> {
  const token = await getGoogleAppsAccessToken(client)
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item)
    } else {
      params.set(key, value)
    }
  }
  const url = params.toString() ? `${ADSENSE_API}${path}?${params.toString()}` : `${ADSENSE_API}${path}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`AdSense API ${res.status}: ${text || res.statusText}`)
  }
  return res.json()
}

export async function listAdSenseAccounts(client: string): Promise<AdSenseAccount[]> {
  const data = await adsenseFetch(client, '/accounts') as { accounts?: AdSenseAccount[] }
  return data.accounts ?? []
}

export async function getAdSenseReport(
  client: string,
  accountId: string,
  opts: ReportOptions = {},
): Promise<AdSenseReport> {
  const normalizedAccount = accountId.startsWith('accounts/') ? accountId : `accounts/${accountId}`
  const metrics = opts.metrics ?? ['ESTIMATED_EARNINGS', 'CLICKS', 'IMPRESSIONS', 'PAGE_VIEWS', 'AD_REQUESTS']
  const dimensions = opts.dimensions ?? ['DATE']
  const query: Record<string, string | string[] | undefined> = {
    dateRange: opts.dateRange ?? 'LAST_7_DAYS',
    metrics,
    dimensions,
  }
  if (opts.currencyCode) query.currencyCode = opts.currencyCode
  if (opts.limit) query.limit = String(opts.limit)
  if (opts.dateRange === 'CUSTOM' && opts.startDate && opts.endDate) {
    query['startDate.year'] = String(opts.startDate.year)
    query['startDate.month'] = String(opts.startDate.month)
    query['startDate.day'] = String(opts.startDate.day)
    query['endDate.year'] = String(opts.endDate.year)
    query['endDate.month'] = String(opts.endDate.month)
    query['endDate.day'] = String(opts.endDate.day)
  }
  const data = await adsenseFetch(client, `/${normalizedAccount}/reports:generate`, query) as AdSenseReport
  return data
}

export async function getAdSenseEarningsSummary(
  client: string,
  accountId: string,
  dateRange: DateRange = 'LAST_30_DAYS',
): Promise<{ earnings: number; clicks: number; impressions: number; currency?: string; rows: AdSenseReportRow[] }> {
  const report = await getAdSenseReport(client, accountId, { dateRange })
  const total = report.totals?.cells ?? []
  const earningsHeader = report.headers.find(h => h.name === 'ESTIMATED_EARNINGS')
  const parseCell = (index: number): number => Number(total[index]?.value ?? 0)
  const earningsIdx = report.headers.findIndex(h => h.name === 'ESTIMATED_EARNINGS')
  const clicksIdx = report.headers.findIndex(h => h.name === 'CLICKS')
  const impressionsIdx = report.headers.findIndex(h => h.name === 'IMPRESSIONS')
  return {
    earnings: earningsIdx >= 0 ? parseCell(earningsIdx) : 0,
    clicks: clicksIdx >= 0 ? parseCell(clicksIdx) : 0,
    impressions: impressionsIdx >= 0 ? parseCell(impressionsIdx) : 0,
    currency: earningsHeader?.currencyCode,
    rows: report.rows,
  }
}
