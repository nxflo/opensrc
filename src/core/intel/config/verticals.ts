import type { VerticalConfig } from './types.js'

export const AUTO: VerticalConfig = {
  id: 'auto',
  label: 'Auto Dealers',
  overpass: { tag: 'shop', value: 'car' },
  defaultCatchmentMiles: 5,
  isochroneRanges: [600, 1200], // 10 min, 20 min
  voronoiEnabled: true,
  pinNoun: 'dealer',
  pinNounPlural: 'dealers',
  brandTints: [
    { matches: /audi|volvo|luxury|bmw|mercedes|lexus|porsche/i, tint: 'premium' },
  ],
}

// Healthcare facilities — hospitals and clinics.
// Overpass returns hospitals; we widen via a custom multi-tag query in the
// fetcher when needed. For now, hospitals only — the highest-signal facilities.
export const HEALTHCARE: VerticalConfig = {
  id: 'healthcare',
  label: 'Healthcare Facilities',
  overpass: { tag: 'amenity', value: 'hospital' },
  defaultCatchmentMiles: 8,
  isochroneRanges: [900, 1800], // 15 min, 30 min — rural
  voronoiEnabled: false, // care territories are payer/network-driven, not crow-flies
  pinNoun: 'facility',
  pinNounPlural: 'facilities',
}

export const VERTICALS: Record<string, VerticalConfig> = {
  [AUTO.id]: AUTO,
  [HEALTHCARE.id]: HEALTHCARE,
}

export function getVertical(id: string): VerticalConfig | null {
  return VERTICALS[id] ?? null
}

export function listVerticals(): VerticalConfig[] {
  return Object.values(VERTICALS)
}
