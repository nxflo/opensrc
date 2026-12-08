import { listTiers } from '../../../shared/branding/tiers.js'
import { NXFLO_CONTACT_EMAILS } from '../../../shared/contacts.js'
import { TierCard } from '../components/TierCard.js'
import { TierPill } from '../components/TierPill.js'

const SALES_EMAIL = NXFLO_CONTACT_EMAILS.sales

export function PricingPage() {
  const tiers = listTiers()

  function openTierContact(tierName: string) {
    const subject = encodeURIComponent(`${tierName} inquiry`)
    window.location.href = `mailto:${SALES_EMAIL}?subject=${subject}`
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--background)',
        color: 'var(--text-primary)',
        padding: '80px 24px 120px',
      }}
    >
      <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
        {/* Wordmark */}
        <div
          style={{
            fontSize: '20px',
            color: 'var(--text-primary)',
            marginBottom: '8px',
            textAlign: 'center',
          }}
        >
          <span className="brand-wordmark">nxflo</span>
        </div>

        {/* Subtitle */}
        <div
          style={{
            fontFamily: 'var(--font-label)',
            fontSize: '11px',
            fontWeight: 600,
            letterSpacing: '0.3em',
            textTransform: 'uppercase',
            color: 'var(--text-dimmed)',
            marginBottom: '48px',
            textAlign: 'center',
          }}
        >
          Infrastructure for artificial intelligence
        </div>

        {/* Hero */}
        <div style={{ textAlign: 'center', marginBottom: '80px' }}>
          <h1
            style={{
              fontFamily: 'var(--font-body)',
              fontSize: '48px',
              fontWeight: 600,
              letterSpacing: 'var(--tracking-tight)',
              lineHeight: 1.1,
              marginBottom: '20px',
              color: 'var(--text-primary)',
            }}
          >
            Three deployments. One platform.
          </h1>
          <p
            style={{
              fontSize: '18px',
              lineHeight: 1.5,
              color: 'var(--text-secondary)',
              maxWidth: '620px',
              margin: '0 auto',
            }}
          >
            One agent, one dashboard, one data model. Choose the deployment
            that matches where your customer journey actually happens.
          </p>
        </div>

        {/* Tier cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '24px',
            marginBottom: '80px',
          }}
        >
          {tiers.map((tier) => (
            <TierCard
              key={tier.id}
              tier={tier}
              onCtaClick={() => openTierContact(tier.name)}
            />
          ))}
        </div>

        {/* Tier ladder summary */}
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            padding: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '24px',
            marginBottom: '64px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '16px',
              flexWrap: 'wrap',
            }}
          >
            <TierPill tierId="alpha" />
            <span style={{ color: 'var(--text-dimmed)', fontSize: '14px' }}>→</span>
            <TierPill tierId="delta" />
            <span style={{ color: 'var(--text-dimmed)', fontSize: '14px' }}>→</span>
            <TierPill tierId="charlie" />
          </div>
          <div
            style={{
              fontSize: '13px',
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-mono)',
              maxWidth: '480px',
              lineHeight: 1.5,
            }}
          >
            Same agent. Same dashboard. Same data model.
            <br />
            Different deployment. You upgrade when you outgrow.
          </div>
        </div>

        {/* Comparison table */}
        <div
          style={{
            fontFamily: 'var(--font-label)',
            fontSize: '11px',
            fontWeight: 600,
            letterSpacing: '0.3em',
            textTransform: 'uppercase',
            color: 'var(--text-dimmed)',
            marginBottom: '20px',
          }}
        >
          Comparison
        </div>

        <ComparisonTable />

        {/* Bottom CTA */}
        <div
          style={{
            marginTop: '80px',
            padding: '48px 32px',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              fontFamily: 'var(--font-body)',
              fontSize: '28px',
              fontWeight: 600,
              letterSpacing: 'var(--tracking-tight)',
              lineHeight: 1.2,
              marginBottom: '12px',
              color: 'var(--text-primary)',
            }}
          >
            Pricing is matched to deployment.
          </div>
          <p
            style={{
              fontSize: '15px',
              color: 'var(--text-secondary)',
              maxWidth: '540px',
              margin: '0 auto 32px',
              lineHeight: 1.5,
            }}
          >
            Every customer is different. Talk to us about your footprint and
            we&apos;ll scope a deployment that fits.
          </p>
          <button
            type="button"
            onClick={() => openTierContact('nxflo pricing')}
            style={{
              padding: '16px 32px',
              background: 'var(--accent-blue)',
              color: '#050507',
              border: '1px solid var(--accent-blue)',
              fontFamily: 'var(--font-label)',
              fontSize: '12px',
              fontWeight: 600,
              letterSpacing: '0.18em',
              textTransform: 'uppercase',
              cursor: 'pointer',
            }}
          >
            Talk to us
          </button>
        </div>
      </div>
    </div>
  )
}

function ComparisonTable() {
  const rows: Array<{ label: string; alpha: string | boolean; delta: string | boolean; charlie: string | boolean }> = [
    { label: 'Closed-loop attribution', alpha: true, delta: true, charlie: true },
    { label: 'Server-side conversion tracking', alpha: true, delta: true, charlie: true },
    { label: 'Automated audience activation', alpha: true, delta: true, charlie: true },
    { label: 'Brand voice + copy generation', alpha: true, delta: true, charlie: true },
    { label: 'On-premise inference', alpha: false, delta: true, charlie: true },
    { label: 'Anonymous customer behavior signal', alpha: false, delta: true, charlie: true },
    { label: 'Geospatial intelligence layer', alpha: false, delta: true, charlie: true },
    { label: 'Vertical decisioning recipes', alpha: false, delta: true, charlie: true },
    { label: 'Overhead intelligence layer', alpha: false, delta: false, charlie: true },
    { label: 'Cross-footprint reasoning', alpha: false, delta: false, charlie: true },
    { label: 'Custom enterprise integrations', alpha: false, delta: false, charlie: true },
    { label: 'Dedicated CSM + 24/7 SLA', alpha: false, delta: false, charlie: true },
  ]

  return (
    <div
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
      }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '2fr 1fr 1fr 1fr',
          padding: '14px 24px',
          background: 'var(--raised-surface)',
          borderBottom: '1px solid var(--border)',
          fontFamily: 'var(--font-label)',
          fontSize: '10px',
          fontWeight: 600,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          color: 'var(--text-dimmed)',
        }}
      >
        <div>Capability</div>
        <div style={{ textAlign: 'center' }}>α  Alpha</div>
        <div style={{ textAlign: 'center' }}>Δ  Delta</div>
        <div style={{ textAlign: 'center' }}>C  Charlie</div>
      </div>
      {rows.map((row, i) => (
        <div
          key={i}
          style={{
            display: 'grid',
            gridTemplateColumns: '2fr 1fr 1fr 1fr',
            padding: '14px 24px',
            borderBottom: i === rows.length - 1 ? 'none' : '1px solid var(--border)',
            fontSize: '13px',
            color: 'var(--text-primary)',
            alignItems: 'center',
          }}
        >
          <div style={{ color: 'var(--text-secondary)' }}>{row.label}</div>
          <Cell value={row.alpha} accent="#e8e8ed" />
          <Cell value={row.delta} accent="#b8b8b8" />
          <Cell value={row.charlie} accent="#d4a44f" />
        </div>
      ))}
    </div>
  )
}

function Cell({ value, accent }: { value: string | boolean; accent: string }) {
  if (value === true) {
    return (
      <div style={{ textAlign: 'center', color: accent, fontSize: '16px', fontWeight: 600 }}>
        ✓
      </div>
    )
  }
  if (value === false) {
    return (
      <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>—</div>
    )
  }
  return (
    <div style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: '13px' }}>
      {value}
    </div>
  )
}
