import { createHash } from 'crypto'
import {
  getOrFetch,
  checkRateLimit,
  type IntelPayload,
} from './cache.js'

const ORS_BASE = 'https://api.openrouteservice.org/v2'
const ATTRIBUTION = 'OpenRouteService (openrouteservice.org)'

const TTL_MATRIX_SECONDS = 60 * 5 // 5 min
const TTL_ISOCHRONE_SECONDS = 60 * 5 // 5 min
const TTL_DIRECTIONS_SECONDS = 60 * 60 // 1 hour

// ORS free tier: 40 req/min global. Local per-workspace ceiling kept higher
// because a single demo session (matrix + isochrones) bursts ~15 calls.
const RATE_CAPACITY = 60
const RATE_REFILL_PER_SEC = 1 // 60/min

export type LngLat = [number, number]

export interface OrsMatrixResult {
  durations: (number | null)[][] // [src][dst] seconds
  sources: { location: LngLat; snappedDistance: number | null }[]
  destinations: { location: LngLat; snappedDistance: number | null }[]
}

export interface OrsIsochroneResult {
  geojson: GeoJsonFeatureCollection
  ranges: number[]
}

export interface OrsRouteResult {
  geojson: GeoJsonFeatureCollection
  distanceMeters: number
  durationSeconds: number
}

interface GeoJsonFeatureCollection {
  type: 'FeatureCollection'
  features: GeoJsonFeature[]
}

interface GeoJsonFeature {
  type: 'Feature'
  geometry: { type: string; coordinates: unknown }
  properties: Record<string, unknown>
}

export class OrsConfigurationError extends Error {
  constructor(message = 'ORS_API_KEY env var not set') {
    super(message)
    this.name = 'OrsConfigurationError'
  }
}

function getOrsApiKey(): string {
  const key = process.env.ORS_API_KEY?.trim()
  if (!key) throw new OrsConfigurationError()
  return key
}

function bucketKey(client: string): string {
  return `ors:${client}`
}

function hashKey(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 32)
}

async function postOrs(path: string, body: unknown): Promise<unknown> {
  const apiKey = getOrsApiKey()
  const res = await fetch(`${ORS_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Authorization': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json, application/geo+json',
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`ORS HTTP ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.json()
}

interface OrsMatrixRaw {
  durations?: (number | null)[][]
  sources?: { location?: LngLat; snapped_distance?: number }[]
  destinations?: { location?: LngLat; snapped_distance?: number }[]
}

export async function driveTimeMatrix(
  client: string,
  sources: LngLat[],
  destinations: LngLat[],
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<OrsMatrixResult>> {
  if (sources.length === 0 || destinations.length === 0) {
    throw new Error('driveTimeMatrix requires at least one source and one destination')
  }
  const key = hashKey({ sources, destinations })
  return getOrFetch<OrsMatrixResult>(
    {
      scope: { kind: 'workspace', client },
      source: 'ors-matrix',
      key,
      ttlSeconds: TTL_MATRIX_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      checkRateLimit({ bucketKey: bucketKey(client), capacity: RATE_CAPACITY, refillPerSec: RATE_REFILL_PER_SEC })
      const allLocations = [...sources, ...destinations]
      const sourceIdx = sources.map((_, i) => i)
      const destIdx = destinations.map((_, i) => sources.length + i)
      const raw = (await postOrs('/matrix/driving-car', {
        locations: allLocations,
        sources: sourceIdx,
        destinations: destIdx,
        metrics: ['duration'],
      })) as OrsMatrixRaw
      return {
        durations: raw.durations ?? [],
        sources: (raw.sources ?? []).map(s => ({ location: s.location ?? [0, 0], snappedDistance: s.snapped_distance ?? null })),
        destinations: (raw.destinations ?? []).map(d => ({ location: d.location ?? [0, 0], snappedDistance: d.snapped_distance ?? null })),
      }
    },
  )
}

export async function isochrones(
  client: string,
  origin: LngLat,
  ranges: number[],
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<OrsIsochroneResult>> {
  if (ranges.length === 0) throw new Error('isochrones requires at least one range value')
  const key = hashKey({ origin, ranges })
  return getOrFetch<OrsIsochroneResult>(
    {
      scope: { kind: 'workspace', client },
      source: 'ors-iso',
      key,
      ttlSeconds: TTL_ISOCHRONE_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      checkRateLimit({ bucketKey: bucketKey(client), capacity: RATE_CAPACITY, refillPerSec: RATE_REFILL_PER_SEC })
      const raw = (await postOrs('/isochrones/driving-car', {
        locations: [origin],
        range: ranges,
        range_type: 'time',
      })) as GeoJsonFeatureCollection
      return { geojson: raw, ranges }
    },
  )
}

export async function directions(
  client: string,
  from: LngLat,
  to: LngLat,
  opts: { refresh?: boolean } = {},
): Promise<IntelPayload<OrsRouteResult>> {
  const key = hashKey({ from, to })
  return getOrFetch<OrsRouteResult>(
    {
      scope: { kind: 'workspace', client },
      source: 'ors-dir',
      key,
      ttlSeconds: TTL_DIRECTIONS_SECONDS,
      provenance: 'real',
      attribution: ATTRIBUTION,
      refresh: opts.refresh,
    },
    async () => {
      checkRateLimit({ bucketKey: bucketKey(client), capacity: RATE_CAPACITY, refillPerSec: RATE_REFILL_PER_SEC })
      const raw = (await postOrs('/directions/driving-car/geojson', {
        coordinates: [from, to],
      })) as GeoJsonFeatureCollection & {
        features: Array<GeoJsonFeature & { properties: { summary?: { distance?: number; duration?: number } } }>
      }
      const summary = raw.features?.[0]?.properties?.summary ?? {}
      return {
        geojson: raw,
        distanceMeters: summary.distance ?? 0,
        durationSeconds: summary.duration ?? 0,
      }
    },
  )
}

export function isOrsConfigured(): boolean {
  return Boolean(process.env.ORS_API_KEY?.trim())
}
