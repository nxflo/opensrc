import { getOrFetch, type IntelPayload } from './cache.js'
import type { MarketConfig } from './config/types.js'

const CENSUS_BASE = 'https://api.census.gov/data/2022/acs/acs5'
const TTL_SECONDS = 60 * 60 * 24 * 30 // 30 days
const ATTRIBUTION = 'U.S. Census Bureau ACS 5-Year Estimates (2022)'

export interface CensusZipRow {
  zip: string
  income: number
  population: number
  medianHomeValue: number
}

export type CensusByZip = Record<string, CensusZipRow>

export async function fetchCensus(
  market: MarketConfig,
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<CensusByZip>> {
  return getOrFetch<CensusByZip>(
    {
      scope: 'global',
      source: 'census',
      key: market.id,
      ttlSeconds: TTL_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      const params = new URLSearchParams()
      params.set('get', 'NAME,B19013_001E,B01003_001E,B25077_001E')
      params.set('for', `zip code tabulation area:${market.zips.join(',')}`)
      const apiKey = process.env.CENSUS_API_KEY?.trim()
      if (apiKey) params.set('key', apiKey)
      const res = await fetch(`${CENSUS_BASE}?${params.toString()}`)
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Census HTTP ${res.status}: ${text.slice(0, 200)}`)
      }
      const rows = (await res.json()) as string[][]
      const out: CensusByZip = {}
      // Header row: ['NAME','B19013_001E','B01003_001E','B25077_001E','zip code tabulation area']
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i]
        if (!r || r.length < 5) continue
        const zip = r[4]
        out[zip] = {
          zip,
          income: parseIntSafe(r[1]),
          population: parseIntSafe(r[2]),
          medianHomeValue: parseIntSafe(r[3]),
        }
      }
      return out
    },
  )
}

function parseIntSafe(value: string | undefined): number {
  if (!value) return 0
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}
