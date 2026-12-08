/**
 * Shared config types for the intel surface. Used by both the daemon
 * (Overpass/Census fetchers) and the React SPA (map rendering).
 *
 * Pure data — never import server-only modules from here.
 */

export interface MarketConfig {
  /** URL slug. Stable; do not rename without a redirect. */
  id: string
  /** Display name (e.g. "Sioux Falls Metro"). */
  label: string
  /** Region code (e.g. "SD-USA"). Cosmetic only. */
  region: string
  /** Map center [lat, lng]. */
  center: [number, number]
  /** Default zoom level. */
  zoom: number
  /** Bounding box [south, west, north, east]. Used by Overpass + map fitBounds. */
  bbox: [number, number, number, number]
  /** ZIP codes (ZCTAs) covered by this market. Drives Census + ZIP boundary fetch. */
  zips: string[]
  /** Where the static GeoJSON files for this market live, served by the daemon. */
  assets: {
    zipsGeoJson: string
    aadtGeoJson: string
  }
  /** SD-tuned vehicles-per-capita-per-year for catchment buyer estimates. National default ~0.17. */
  buyerRatePerCapita: number
  /** Where the rate came from. Surfaces in UI tooltip / DataLabel for trust. */
  buyerRateSource?: {
    label: string
    url?: string
    asOf?: string
  }
}

export interface VerticalConfig {
  /** URL slug. Stable. */
  id: string
  /** Display name (e.g. "Auto Dealers"). */
  label: string
  /** Overpass tag query. The fetcher renders `tag=value` against the bbox. */
  overpass: { tag: string; value: string }
  /** Default catchment radius for the drill-in 5mi buffer, in miles. */
  defaultCatchmentMiles: number
  /** Default isochrone ranges in seconds (e.g. [600, 1200] = 10/20-min drive). */
  isochroneRanges: number[]
  /** Whether to render a Voronoi territory layer for this vertical. */
  voronoiEnabled: boolean
  /** Optional list of brand keywords used to weight pin styling. Order matters (first match wins). */
  brandTints?: Array<{ matches: RegExp; tint: string }>
  /** UI noun for a single pin (e.g. "dealer" / "facility" / "branch"). Used in tooltips + drill copy. */
  pinNoun?: string
  /** Plural form of pinNoun (e.g. "dealers" / "facilities"). Used in toggles + sidebar copy. */
  pinNounPlural?: string
}
