import type { MarketConfig } from './types.js'

export const SIOUX_FALLS: MarketConfig = {
  id: 'sioux-falls',
  label: 'Sioux Falls Metro',
  region: 'SD-USA',
  center: [43.5446, -96.7311],
  zoom: 12,
  bbox: [43.45, -96.85, 43.65, -96.65],
  zips: ['57013', '57103', '57104', '57105', '57106', '57107', '57108', '57110'],
  assets: {
    zipsGeoJson: '/intel/data/sioux-falls/zips.geojson',
    aadtGeoJson: '/intel/data/sioux-falls/aadt.geojson',
  },
  // Sourced: FHWA Highway Statistics 2024 Table MV-1 → SD passenger
  // registrations (autos 282,489 + trucks 954,076) = 1,236,565. With ~6yr
  // average US holding period and SD pop ~919K (2024 Census), annual
  // replacement rate = 1,236,565 / 6 / 919,000 ≈ 0.224 buyers/capita/yr.
  // Cross-check: SD DOR FY2024 Annual Report shows 419,447 statewide title
  // applications (all vehicle classes); passenger-only fraction lands in the
  // same band. Refresh annually when the FHWA MV-1 publishes (Jan/Feb).
  buyerRatePerCapita: 0.224,
  buyerRateSource: {
    label: 'FHWA MV-1 2024 + US BEA holding period + Census pop',
    url: 'https://www.fhwa.dot.gov/policyinformation/statistics/2024/mv1.cfm',
    asOf: '2024',
  },
}

export const MARKETS: Record<string, MarketConfig> = {
  [SIOUX_FALLS.id]: SIOUX_FALLS,
}

export function getMarket(id: string): MarketConfig | null {
  return MARKETS[id] ?? null
}

export function listMarkets(): MarketConfig[] {
  return Object.values(MARKETS)
}
