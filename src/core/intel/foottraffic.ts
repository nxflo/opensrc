// Foot-traffic-density proxy for any US market.
//
// Real historical foot traffic (SafeGraph, Placer.ai) is paid + per-customer.
// For a free, US-wide solution we use OpenStreetMap POI density (amenity,
// shop, tourism nodes) which is strongly correlated with foot traffic in
// retail / hospitality / entertainment districts.
//
// Output is a list of "hotspots" — points (lat/lng) with an aggregated POI
// count, ready for the map's bubble layer. Grid binning at ~500m cells so
// dense downtown blocks merge into one bubble.

import type { MarketConfig } from './config/types.js'
import { getOrFetch } from './cache.js'
import type { IntelPayload } from './cache.js'
import { getIntelUserAgent } from '../../shared/config/deployment.js'

const OVERPASS_URL = process.env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter'
const TTL_SECONDS = 30 * 24 * 60 * 60 // 30 days — POIs barely move
const ATTRIBUTION = '© OpenStreetMap contributors (POI density)'

// ~0.005° ≈ 500m at mid-US latitudes. Cells smaller than this fragment
// shopping districts; larger merges distinct neighborhoods.
const GRID_DEG = 0.005

interface OverpassNode {
  type: 'node'
  id: number
  lat: number
  lon: number
  tags?: Record<string, string>
}

interface OverpassResp {
  elements?: OverpassNode[]
}

export interface FootTrafficCell {
  /** Grid cell center [lat, lng]. */
  lat: number
  lng: number
  /** Number of POI nodes that fell into this cell. */
  count: number
  /** 0..1 normalized intensity, scaled by sqrt against the brightest cell. */
  intensity: number
  /** Sample tag breakdown for the tooltip. */
  topTags: Array<{ tag: string; count: number }>
}

// Tags we treat as foot-traffic indicators. Order doesn't matter — we OR them.
// Excluded: bench, waste_basket, parking — they exist everywhere and dilute.
const QUERY_BLOCK = `
(
  node["amenity"~"^(restaurant|cafe|bar|pub|fast_food|food_court|nightclub|cinema|theatre|library|university|college|school|hospital|clinic|marketplace|community_centre|townhall|place_of_worship)$"](BBOX);
  node["shop"](BBOX);
  node["tourism"~"^(attraction|museum|hotel|gallery|theme_park|zoo|aquarium|viewpoint)$"](BBOX);
  node["leisure"~"^(park|stadium|sports_centre|fitness_centre|playground|swimming_pool)$"](BBOX);
)
`.trim()

function buildQuery(bbox: [number, number, number, number]): string {
  const [s, w, n, e] = bbox
  // Overpass bbox order is (s,w,n,e) inside the query — matches MarketConfig.
  const expanded = QUERY_BLOCK.replace(/BBOX/g, `${s},${w},${n},${e}`)
  return `[out:json][timeout:35];${expanded};out tags center;`
}

function classify(tags: Record<string, string>): string {
  if (tags.shop) return `shop:${tags.shop}`
  if (tags.amenity) return `amenity:${tags.amenity}`
  if (tags.tourism) return `tourism:${tags.tourism}`
  if (tags.leisure) return `leisure:${tags.leisure}`
  return 'other'
}

export async function fetchFootTraffic(
  market: MarketConfig,
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<{ cells: FootTrafficCell[]; sampledNodes: number }>> {
  return getOrFetch<{ cells: FootTrafficCell[]; sampledNodes: number }>(
    {
      scope: 'global',
      source: 'overpass-foottraffic',
      key: `${market.id}:${market.bbox.join(',')}`,
      ttlSeconds: TTL_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      const query = buildQuery(market.bbox)
      const res = await fetch(OVERPASS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': getIntelUserAgent(),
        },
        body: 'data=' + encodeURIComponent(query),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Overpass HTTP ${res.status}: ${text.slice(0, 200)}`)
      }
      const data = await res.json() as OverpassResp
      const nodes = data.elements ?? []

      // Bin into grid cells.
      const cells = new Map<string, { lat: number; lng: number; count: number; tags: Map<string, number> }>()
      for (const n of nodes) {
        if (typeof n.lat !== 'number' || typeof n.lon !== 'number') continue
        const cellLat = Math.round(n.lat / GRID_DEG) * GRID_DEG
        const cellLng = Math.round(n.lon / GRID_DEG) * GRID_DEG
        const key = `${cellLat.toFixed(4)}:${cellLng.toFixed(4)}`
        let entry = cells.get(key)
        if (!entry) {
          entry = { lat: cellLat, lng: cellLng, count: 0, tags: new Map() }
          cells.set(key, entry)
        }
        entry.count++
        const tag = classify(n.tags ?? {})
        entry.tags.set(tag, (entry.tags.get(tag) ?? 0) + 1)
      }

      // Cap at 120 hotspots — past that the bubble layer becomes visual noise
      // and the SSE/JSON payload starts to bloat. Sorted by count desc.
      const sorted = Array.from(cells.values()).sort((a, b) => b.count - a.count).slice(0, 120)
      const maxCount = sorted[0]?.count ?? 1

      const result: FootTrafficCell[] = sorted.map(c => ({
        lat: c.lat,
        lng: c.lng,
        count: c.count,
        intensity: maxCount > 0 ? Math.min(1, Math.sqrt(c.count / maxCount)) : 0,
        topTags: Array.from(c.tags.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([tag, count]) => ({ tag, count })),
      }))

      return { cells: result, sampledNodes: nodes.length }
    },
  )
}
