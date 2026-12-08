import { getGoogleAppsAccessToken } from './googleCalendar.js'

const GSC_API = 'https://searchconsole.googleapis.com'

export interface SearchConsoleSite {
  siteUrl: string
  permissionLevel?: 'siteOwner' | 'siteFullUser' | 'siteRestrictedUser' | 'siteUnverifiedUser'
}

export interface SitemapEntry {
  path: string
  lastSubmitted?: string
  isPending?: boolean
  isSitemapsIndex?: boolean
  type?: string
  lastDownloaded?: string
  warnings?: string
  errors?: string
  contents?: Array<{ type?: string; submitted?: string; indexed?: string }>
}

export interface UrlInspectionResult {
  inspectionResultLink?: string
  indexStatusResult?: {
    verdict?: 'VERDICT_UNSPECIFIED' | 'PASS' | 'PARTIAL' | 'FAIL' | 'NEUTRAL'
    coverageState?: string
    robotsTxtState?: 'ROBOTS_TXT_STATE_UNSPECIFIED' | 'ALLOWED' | 'DISALLOWED'
    indexingState?: 'INDEXING_STATE_UNSPECIFIED' | 'INDEXING_ALLOWED' | 'BLOCKED_BY_META_TAG' | 'BLOCKED_BY_HTTP_HEADER' | 'BLOCKED_BY_ROBOTS_TXT'
    lastCrawlTime?: string
    pageFetchState?: string
    googleCanonical?: string
    userCanonical?: string
    sitemap?: string[]
    referringUrls?: string[]
    crawledAs?: string
  }
  ampResult?: unknown
  mobileUsabilityResult?: { verdict?: string; issues?: Array<{ issueType?: string; severity?: string; message?: string }> }
  richResultsResult?: { verdict?: string; detectedItems?: Array<{ richResultType?: string; items?: unknown[] }> }
}

export interface SearchAnalyticsRow {
  keys?: string[]
  clicks?: number
  impressions?: number
  ctr?: number
  position?: number
}

export interface SearchAnalyticsOptions {
  startDate: string
  endDate: string
  dimensions?: Array<'date' | 'query' | 'page' | 'country' | 'device' | 'searchAppearance'>
  rowLimit?: number
  startRow?: number
  searchType?: 'web' | 'image' | 'video' | 'news' | 'discover' | 'googleNews'
  dimensionFilterGroups?: unknown[]
}

async function gscFetch(
  client: string,
  path: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; query?: Record<string, string | undefined> } = {},
): Promise<unknown> {
  const token = await getGoogleAppsAccessToken(client)
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) params.set(k, v)
  }
  const url = params.toString() ? `${GSC_API}${path}?${params.toString()}` : `${GSC_API}${path}`
  const res = await fetch(url, {
    method: opts.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Search Console API ${res.status}: ${text || res.statusText}`)
  }
  if (res.status === 204) return null
  return res.json()
}

export async function listSearchConsoleSites(client: string): Promise<SearchConsoleSite[]> {
  const data = await gscFetch(client, '/webmasters/v3/sites') as { siteEntry?: SearchConsoleSite[] }
  return data.siteEntry ?? []
}

export async function inspectUrl(
  client: string,
  siteUrl: string,
  inspectionUrl: string,
  languageCode?: string,
): Promise<UrlInspectionResult> {
  const body = {
    inspectionUrl,
    siteUrl,
    ...(languageCode ? { languageCode } : {}),
  }
  const data = await gscFetch(client, '/v1/urlInspection/index:inspect', { method: 'POST', body }) as {
    inspectionResult?: UrlInspectionResult
  }
  return data.inspectionResult ?? {}
}

export async function listSitemaps(client: string, siteUrl: string): Promise<SitemapEntry[]> {
  const encoded = encodeURIComponent(siteUrl)
  const data = await gscFetch(client, `/webmasters/v3/sites/${encoded}/sitemaps`) as { sitemap?: SitemapEntry[] }
  return data.sitemap ?? []
}

export async function getSearchAnalytics(
  client: string,
  siteUrl: string,
  opts: SearchAnalyticsOptions,
): Promise<{ rows: SearchAnalyticsRow[]; responseAggregationType?: string }> {
  const encoded = encodeURIComponent(siteUrl)
  const body = {
    startDate: opts.startDate,
    endDate: opts.endDate,
    dimensions: opts.dimensions ?? ['query'],
    rowLimit: opts.rowLimit ?? 100,
    startRow: opts.startRow ?? 0,
    ...(opts.searchType ? { searchType: opts.searchType } : {}),
    ...(opts.dimensionFilterGroups ? { dimensionFilterGroups: opts.dimensionFilterGroups } : {}),
  }
  const data = await gscFetch(client, `/webmasters/v3/sites/${encoded}/searchAnalytics/query`, { method: 'POST', body }) as {
    rows?: SearchAnalyticsRow[]
    responseAggregationType?: string
  }
  return { rows: data.rows ?? [], responseAggregationType: data.responseAggregationType }
}

export interface IndexCoverageSummary {
  siteUrl: string
  totalChecked: number
  indexed: number
  notIndexed: number
  blocked: number
  results: Array<{
    url: string
    verdict?: string
    coverageState?: string
    indexingState?: string
    lastCrawlTime?: string
    googleCanonical?: string
    userCanonical?: string
  }>
}

export async function inspectUrls(
  client: string,
  siteUrl: string,
  urls: string[],
  concurrency = 3,
): Promise<IndexCoverageSummary> {
  const results: IndexCoverageSummary['results'] = []
  let idx = 0
  const workers: Promise<void>[] = []
  const run = async (): Promise<void> => {
    while (idx < urls.length) {
      const my = idx++
      const url = urls[my]
      try {
        const inspection = await inspectUrl(client, siteUrl, url)
        const status = inspection.indexStatusResult
        results.push({
          url,
          verdict: status?.verdict,
          coverageState: status?.coverageState,
          indexingState: status?.indexingState,
          lastCrawlTime: status?.lastCrawlTime,
          googleCanonical: status?.googleCanonical,
          userCanonical: status?.userCanonical,
        })
      } catch (err) {
        results.push({
          url,
          verdict: 'ERROR',
          coverageState: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }
  for (let i = 0; i < Math.min(concurrency, urls.length); i++) workers.push(run())
  await Promise.all(workers)
  const indexed = results.filter(r => r.verdict === 'PASS').length
  const blocked = results.filter(r => r.indexingState && r.indexingState !== 'INDEXING_ALLOWED').length
  return {
    siteUrl,
    totalChecked: results.length,
    indexed,
    notIndexed: results.length - indexed,
    blocked,
    results,
  }
}
