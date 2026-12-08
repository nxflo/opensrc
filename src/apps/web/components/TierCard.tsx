
import type { Tier } from '../../../shared/branding/tiers.js'

interface TierCardProps {
  tier: Tier
  onCtaClick?: () => void
}

export function TierCard({ tier, onCtaClick }: TierCardProps) {
  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--surface)',
        border: tier.isFeatured
          ? `1px solid ${tier.accent}`
          : '1px solid var(--border)',
        padding: '32px 28px',
        minHeight: '520px',
        transition: 'border-color 0.15s ease',
      }}
    >
      {tier.isFeatured && (
        <div
          style={{
            position: 'absolute',
            top: '-1px',
            left: '-1px',
            background: tier.accent,
            color: '#050507',
            fontFamily: 'var(--font-label)',
            fontSize: '10px',
            fontWeight: 600,
            letterSpacing: '0.18em',
            textTransform: 'uppercase',
            padding: '6px 12px',
          }}
        >
          ◢ Featured
        </div>
      )}

      {/* Glyph */}
      <div
        style={{
          fontFamily: 'var(--font-label)',
          fontSize: '64px',
          fontWeight: 500,
          lineHeight: 1,
          color: tier.accent,
          marginBottom: '24px',
          marginTop: tier.isFeatured ? '24px' : '0',
        }}
      >
        {tier.glyph}
      </div>

      {/* Tier name */}
      <div
        style={{
          fontFamily: 'var(--font-label)',
          fontSize: '13px',
          fontWeight: 600,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          color: 'var(--text-primary)',
          marginBottom: '20px',
        }}
      >
        {tier.name}
      </div>

      {/* Tagline + one-liner */}
      <div
        style={{
          fontSize: '17px',
          lineHeight: 1.4,
          color: 'var(--text-primary)',
          marginBottom: '6px',
          fontWeight: 500,
        }}
      >
        {tier.tagline}
      </div>
      <div
        style={{
          fontSize: '15px',
          lineHeight: 1.5,
          color: 'var(--text-secondary)',
          marginBottom: '20px',
        }}
      >
        {tier.oneLiner}
      </div>

      {/* Positioning label */}
      <div
        style={{
          fontFamily: 'var(--font-label)',
          fontSize: '10px',
          fontWeight: 600,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          color: tier.accent,
          marginBottom: '24px',
        }}
      >
        {tier.positioning}
      </div>

      {/* Divider */}
      <div
        style={{
          height: '1px',
          background: 'var(--border)',
          marginBottom: '20px',
        }}
      />

      {/* Features list */}
      <ul
        style={{
          listStyle: 'none',
          padding: 0,
          margin: 0,
          marginBottom: '24px',
          flex: 1,
        }}
      >
        {tier.features.map((feature, i) => (
          <li
            key={i}
            style={{
              display: 'flex',
              gap: '10px',
              fontSize: '13px',
              lineHeight: 1.5,
              color: 'var(--text-secondary)',
              marginBottom: '10px',
            }}
          >
            <span style={{ color: tier.accent, flexShrink: 0 }}>→</span>
            <span>{feature}</span>
          </li>
        ))}
      </ul>

      {/* Target */}
      <div
        style={{
          fontFamily: 'var(--font-label)',
          fontSize: '10px',
          fontWeight: 600,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          color: 'var(--text-dimmed)',
          marginBottom: '6px',
        }}
      >
        For
      </div>
      <div
        style={{
          fontSize: '13px',
          color: 'var(--text-secondary)',
          lineHeight: 1.4,
          marginBottom: '24px',
        }}
      >
        {tier.target}
      </div>

      {/* CTA */}
      <button
        type="button"
        onClick={onCtaClick}
        style={{
          width: '100%',
          padding: '14px 20px',
          background: tier.isFeatured ? tier.accent : 'transparent',
          color: tier.isFeatured ? '#050507' : tier.accent,
          border: `1px solid ${tier.accent}`,
          fontFamily: 'var(--font-label)',
          fontSize: '12px',
          fontWeight: 600,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          cursor: 'pointer',
          transition: 'background 0.15s ease, color 0.15s ease',
        }}
        onMouseEnter={(e) => {
          if (!tier.isFeatured) {
            e.currentTarget.style.background = tier.accentBg
          }
        }}
        onMouseLeave={(e) => {
          if (!tier.isFeatured) {
            e.currentTarget.style.background = 'transparent'
          }
        }}
      >
        {tier.ctaLabel}
      </button>
    </div>
  )
}
