/**
 * UI-side types for the intel surface. Backend response envelopes match
 * IntelPayload from src/core/intel/cache.ts but are typed loosely here so
 * the SPA can decode without a server-only import path.
 */

export type IntelProvenance = 'real' | 'estimated' | 'simulated'

export interface IntelEnvelope<T = unknown> {
  data: T
  provenance: IntelProvenance
  source: string
  attribution: string
  fetchedAt: string
  expiresAt: string
  cacheHit: boolean
  ttlSeconds: number
}

export interface DealerPoint {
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

export interface ZipCensus {
  zip: string
  income: number
  population: number
  medianHomeValue: number
}

export type CensusByZip = Record<string, ZipCensus>

export interface IntelHealth {
  cache: {
    totalEntries: number
    bySource: Record<string, number>
    byScope: Record<string, number>
    oldestFetchedAt: string | null
  }
  orsBucket: { tokens: number; capacity: number }
  orsConfigured: boolean
  censusKeyConfigured: boolean
}

export type LngLat = [number, number]

export interface GeoJsonFeature {
  type: 'Feature'
  geometry: { type: string; coordinates: unknown }
  properties: Record<string, unknown>
}

export interface GeoJsonFC {
  type: 'FeatureCollection'
  features: GeoJsonFeature[]
}

export interface MarketsManifest {
  markets: Array<{
    id: string
    label: string
    region: string
    center: [number, number]
    zoom: number
    bbox: [number, number, number, number]
    zips: string[]
    assets: { zipsGeoJson: string; aadtGeoJson: string }
    buyerRatePerCapita: number
    buyerRateSource?: { label: string; url?: string; asOf?: string }
  }>
  verticals: Array<{
    id: string
    label: string
    overpass: { tag: string; value: string }
    defaultCatchmentMiles: number
    isochroneRanges: number[]
    voronoiEnabled: boolean
    pinNoun?: string
    pinNounPlural?: string
  }>
  orsConfigured: boolean
}
