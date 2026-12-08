/**
 * Single source of truth for nxflo product tiers.
 * Imported by web SPA, agent layer (brandGuardian), proposal generator, and pricing materials.
 *
 * Pricing is intentionally NOT public. All public-facing materials should
 * route prospects to contact / demo flows. Internal pricing lives in sales
 * collateral and proposal templates, not in this file.
 */

export type TierId = 'alpha' | 'delta' | 'charlie'

export interface Tier {
  id: TierId
  name: string
  glyph: string
  tagline: string
  oneLiner: string
  positioning: string
  target: string
  features: string[]
  ctaLabel: string
  accent: string
  accentBg: string
  isFeatured?: boolean
}

export const TIERS: Record<TierId, Tier> = {
  alpha: {
    id: 'alpha',
    name: 'nxflo Alpha',
    glyph: 'α',
    tagline: 'Closed-loop attribution.',
    oneLiner: 'Marketing infrastructure for digital funnels.',
    positioning: 'Software-only deployment',
    target: 'Service businesses, digital lead generation, multi-channel marketing',
    features: [
      'Closed-loop attribution across paid channels',
      'Automated audience activation',
      'Server-side conversion tracking',
      'Agent-driven creative + copy generation',
      'Brand voice enforcement across channels',
    ],
    ctaLabel: 'Request access',
    accent: '#e8e8ed',
    accentBg: 'rgba(232, 232, 237, 0.10)',
  },
  delta: {
    id: 'delta',
    name: 'nxflo Delta',
    glyph: 'Δ',
    tagline: 'Edge sensors deployed.',
    oneLiner: 'Physical-world signal into the loop.',
    positioning: 'Software + on-premise edge inference',
    target: 'Single-location retail, automotive, medical, hospitality',
    features: [
      'Everything in Alpha',
      'On-premise inference appliance',
      'Anonymous customer behavior signal',
      'Geospatial intelligence layer',
      'Vertical-specific decisioning recipes',
    ],
    ctaLabel: 'Schedule demo',
    accent: '#4f6ef7',
    accentBg: 'rgba(79, 110, 247, 0.14)',
    isFeatured: true,
  },
  charlie: {
    id: 'charlie',
    name: 'nxflo Charlie',
    glyph: 'C',
    tagline: 'Multi-site coordination.',
    oneLiner: 'Intelligence at footprint scale.',
    positioning: 'Multi-site enterprise + custom integrations',
    target: 'Multi-location operators, REITs, regional groups, enterprise chains',
    features: [
      'Everything in Delta',
      'Overhead intelligence layer',
      'Cross-footprint agent reasoning',
      'Custom enterprise integrations',
      'Dedicated CSM + 24/7 SLA',
    ],
    ctaLabel: 'Contact sales',
    accent: '#d4a44f',
    accentBg: 'rgba(212, 164, 79, 0.12)',
  },
}

export const TIER_ORDER: TierId[] = ['alpha', 'delta', 'charlie']

export function getTier(id: TierId): Tier {
  return TIERS[id]
}

export function listTiers(): Tier[] {
  return TIER_ORDER.map((id) => TIERS[id])
}
