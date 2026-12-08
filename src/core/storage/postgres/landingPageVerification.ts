import { normalizeClientKey, withDbClient } from './connection.js'
import { normalizeLandingPageIdentity } from './landingPages.js'

export interface LandingPageCrmVerificationRow {
  pagePath: string
  sourceIdPrefix: string | null
  views: number
  uniqueVisitors: number
  lastSeen: string | null
}

export interface LandingPageCrmVerificationOptions {
  client: string
  pagePaths: string[]
  sourceIdPrefix?: string | null
  since: string
  minViews?: number
}

export interface LandingPageCrmVerificationResult {
  ok: boolean
  client: string
  sourceIdPrefix: string | null
  since: string
  minViews: number
  checkedPaths: string[]
  rows: LandingPageCrmVerificationRow[]
  missing: string[]
  belowMinimum: string[]
}

interface DbLandingPageVerificationRow {
  page_path: string
  source_id_prefix: string | null
  views: string | number
  unique_visitors: string | number
  last_seen: string | null
}

function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return 0
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function cleanText(value: string | null | undefined, max = 500): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export function normalizeLandingPageVerificationPaths(paths: string[]): string[] {
  const normalized = paths
    .map(path => normalizeLandingPageIdentity(path)?.pagePath ?? null)
    .filter((path): path is string => Boolean(path))
  return [...new Set(normalized)]
}

export async function verifyLandingPageCrmMetrics(
  options: LandingPageCrmVerificationOptions,
): Promise<LandingPageCrmVerificationResult> {
  const client = normalizeClientKey(options.client)
  const checkedPaths = normalizeLandingPageVerificationPaths(options.pagePaths)
  const sourceIdPrefix = cleanText(options.sourceIdPrefix, 120)
  const minViews = Math.max(1, Math.floor(options.minViews ?? 1))

  if (!client) throw new Error('Workspace client is required.')
  if (checkedPaths.length === 0) throw new Error('At least one landing page path is required.')

  const rows = await withDbClient(async db => {
    const result = await db.query<DbLandingPageVerificationRow>(
      `SELECT page_path,
              source_id_prefix,
              COUNT(*)::int AS views,
              COUNT(DISTINCT visitor_hash)::int AS unique_visitors,
              MAX(occurred_at)::text AS last_seen
       FROM nxflo_landing_page_views
       WHERE client = $1
         AND ($2::text IS NULL OR source_id_prefix = $2)
         AND occurred_at >= $3
         AND page_path = ANY($4::text[])
       GROUP BY page_path, source_id_prefix
       ORDER BY page_path`,
      [client, sourceIdPrefix, options.since, checkedPaths],
    )

    return result.rows.map(row => ({
      pagePath: row.page_path,
      sourceIdPrefix: row.source_id_prefix,
      views: numberValue(row.views),
      uniqueVisitors: numberValue(row.unique_visitors),
      lastSeen: row.last_seen,
    }))
  })

  const rowByPath = new Map(rows.map(row => [row.pagePath, row]))
  const missing = checkedPaths.filter(path => !rowByPath.has(path))
  const belowMinimum = checkedPaths.filter(path => {
    const row = rowByPath.get(path)
    return Boolean(row && row.views < minViews)
  })

  return {
    ok: missing.length === 0 && belowMinimum.length === 0,
    client,
    sourceIdPrefix,
    since: options.since,
    minViews,
    checkedPaths,
    rows,
    missing,
    belowMinimum,
  }
}
