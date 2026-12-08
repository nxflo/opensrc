import { getOrFetch, type IntelPayload } from './cache.js'
import type { MarketConfig, VerticalConfig } from './config/types.js'
import { getIntelUserAgent } from '../../shared/config/deployment.js'

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter'
const TTL_SECONDS = 60 * 60 * 24 // 24h
const ATTRIBUTION = 'OpenStreetMap contributors via Overpass API'

export interface OverpassDealer {
  id: number
  name: string
  brand: string | null
  named: boolean
  lat: number
  lng: number
  addr: string
  city: string
  phone: string | null
  website: string | null
  shopType: string | null
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation'
  id: number
  lat?: number
  lon?: number
  center?: { lat: number; lon: number }
  tags?: Record<string, string>
}

interface OverpassResponse {
  elements: OverpassElement[]
}

function buildQuery(market: MarketConfig, vertical: VerticalConfig): string {
  const [s, w, n, e] = market.bbox
  const tag = vertical.overpass.tag
  const value = vertical.overpass.value
  return `
    [out:json][timeout:25];
    (
      node["${tag}"="${value}"](${s},${w},${n},${e});
      way["${tag}"="${value}"](${s},${w},${n},${e});
    );
    out center tags;`
}

function normalize(elements: OverpassElement[]): OverpassDealer[] {
  return elements
    .map((el): OverpassDealer | null => {
      const lat = el.lat ?? el.center?.lat
      const lng = el.lon ?? el.center?.lon
      if (lat == null || lng == null) return null
      const tags = el.tags ?? {}
      const name = tags.name ?? tags.brand ?? `Lot #${String(el.id).slice(-4)}`
      const addrParts = [tags['addr:housenumber'], tags['addr:street']].filter((p): p is string => Boolean(p))
      return {
        id: el.id,
        name,
        brand: tags.brand ?? null,
        named: Boolean(tags.name),
        lat,
        lng,
        addr: addrParts.join(' '),
        city: tags['addr:city'] ?? '',
        phone: tags.phone ?? null,
        website: tags.website ?? null,
        shopType: tags.shop ?? null,
      }
    })
    .filter((d): d is OverpassDealer => d !== null)
}

export async function fetchDealers(
  market: MarketConfig,
  vertical: VerticalConfig,
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<OverpassDealer[]>> {
  return getOrFetch<OverpassDealer[]>(
    {
      scope: 'global',
      source: 'overpass',
      key: `${market.id}:${vertical.id}`,
      ttlSeconds: TTL_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      const query = buildQuery(market, vertical)
      const res = await fetch(OVERPASS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          'User-Agent': getIntelUserAgent(),
        },
        body: 'data=' + encodeURIComponent(query),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Overpass HTTP ${res.status}: ${text.slice(0, 200)}`)
      }
      const data = (await res.json()) as OverpassResponse
      return normalize(data.elements)
    },
  )
}
