
import { getTier, type TierId } from '../../../shared/branding/tiers.js'

interface TierPillProps {
  tierId: TierId
  size?: 'sm' | 'md'
}

export function TierPill({ tierId, size = 'md' }: TierPillProps) {
  const tier = getTier(tierId)
  const isSm = size === 'sm'

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: isSm ? '6px' : '8px',
        padding: isSm ? '4px 10px' : '6px 12px',
        background: tier.accentBg,
        border: `1px solid ${tier.accent}`,
        color: tier.accent,
        fontFamily: 'var(--font-label)',
        fontSize: isSm ? '10px' : '11px',
        fontWeight: 600,
        letterSpacing: '0.18em',
        textTransform: 'uppercase',
      }}
    >
      <span style={{ fontSize: isSm ? '12px' : '14px', fontWeight: 500 }}>
        {tier.glyph}
      </span>
      <span>{tier.id}</span>
    </span>
  )
}
