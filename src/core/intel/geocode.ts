// US-wide geocoder backed by Nominatim (OpenStreetMap). Free, no API key
// required, handles city names ("Phoenix, AZ"), addresses, and ZIPs.
//
// Previous implementation used the US Census Geocoder, which ONLY matches
// specific street addresses — it returned 0 hits for "Phoenix, AZ". Nominatim
// is the OSM geocoder and supports place name resolution.
//
// Nominatim TOS: identify yourself in the User-Agent and stay under ~1 req/s.
// We're an internal tool with super-user-only access, well within the limit.
// Docs: https://nominatim.org/release-docs/develop/api/Search/

import { getIntelUserAgent } from '../../shared/config/deployment.js'

export interface GeocodeResult {
  /** Stable id we use in synthesized market objects. */
  id: string
  label: string
  state?: string | null
  lat: number
  lng: number
  /** Bounding box: [south, west, north, east]. */
  bbox: [number, number, number, number]
  /** What kind of place this is. */
  source: 'place' | 'address' | 'zip' | 'region'
}

interface NominatimResult {
  place_id: number
  lat: string
  lon: string
  display_name: string
  // [s, n, w, e] as strings — note the unusual order.
  boundingbox: [string, string, string, string]
  type?: string
  class?: string
  address?: {
    city?: string
    town?: string
    village?: string
    county?: string
    state?: string
    postcode?: string
    country_code?: string
  }
}

const ENDPOINT = 'https://nominatim.openstreetmap.org/search'

// Pad we apply when boundingbox is missing or unrealistically tight.
const MIN_BBOX_DIAGONAL_DEG = 0.05

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
}

function classify(r: NominatimResult): GeocodeResult['source'] {
  const kind = (r.type || r.class || '').toLowerCase()
  if (kind === 'postcode' || /^\d{5}$/.test(r.address?.postcode ?? '')) return 'zip'
  if (kind === 'state' || kind === 'administrative') return 'region'
  if (kind === 'city' || kind === 'town' || kind === 'village' || kind === 'hamlet') return 'place'
  if (r.address?.city || r.address?.town || r.address?.village) return 'place'
  return 'address'
}

function shortLabel(r: NominatimResult): string {
  const addr = r.address ?? {}
  const city = addr.city || addr.town || addr.village
  const state = addr.state
  const zip = addr.postcode
  // Compact label — e.g. "Phoenix, AZ" or "85001 (Phoenix, AZ)".
  if (zip && /^\d{5}$/.test(zip) && city && state) return `${zip} (${city}, ${state})`
  if (city && state) return `${city}, ${state}`
  if (state && !city) return state
  // Fall back to the first 2 components of display_name, trimming the
  // trailing ", United States" noise.
  const parts = r.display_name.split(',').map(s => s.trim()).filter(Boolean)
  return parts.slice(0, 3).join(', ').replace(/,\s*United States$/, '')
}

export interface GeocodeOpts {
  query: string
  /** Cap on returned results (Nominatim allows up to 40). */
  limit?: number
}

export interface GeocodeResponse {
  results: GeocodeResult[]
  error?: string
}

export async function geocode(opts: GeocodeOpts): Promise<GeocodeResponse> {
  const q = opts.query.trim()
  if (q.length < 2) return { results: [] }

  const url = new URL(ENDPOINT)
  url.searchParams.set('q', q)
  url.searchParams.set('format', 'json')
  url.searchParams.set('countrycodes', 'us')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('limit', String(Math.min(Math.max(opts.limit ?? 8, 1), 20)))

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        // Nominatim ToS requires a UA that identifies the app + contact.
        'User-Agent': getIntelUserAgent(),
      },
    })
    if (!res.ok) {
      return { results: [], error: `Nominatim ${res.status}` }
    }
    const data = await res.json() as NominatimResult[]
    const results: GeocodeResult[] = []
    for (const r of data) {
      const lat = Number(r.lat)
      const lng = Number(r.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      // Nominatim bbox is [south, north, west, east] strings; normalize to
      // [south, west, north, east] numbers to match MarketConfig.bbox.
      const [sStr, nStr, wStr, eStr] = r.boundingbox
      let s = Number(sStr)
      let n = Number(nStr)
      let w = Number(wStr)
      let e = Number(eStr)
      if (![s, n, w, e].every(Number.isFinite)) {
        s = lat - 0.15; n = lat + 0.15; w = lng - 0.15; e = lng + 0.15
      }
      // Guard against pathologically tiny bboxes (single-building hits).
      if (Math.abs(n - s) < MIN_BBOX_DIAGONAL_DEG || Math.abs(e - w) < MIN_BBOX_DIAGONAL_DEG) {
        s = lat - 0.15; n = lat + 0.15; w = lng - 0.15; e = lng + 0.15
      }
      const label = shortLabel(r)
      results.push({
        id: `custom-${slugify(label)}`,
        label,
        state: r.address?.state ?? null,
        lat,
        lng,
        bbox: [s, w, n, e],
        source: classify(r),
      })
    }
    return { results }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { results: [], error: 'Geocoder request timed out.' }
    }
    return { results: [], error: err instanceof Error ? err.message : 'Geocoder request failed.' }
  } finally {
    clearTimeout(timeout)
  }
}
