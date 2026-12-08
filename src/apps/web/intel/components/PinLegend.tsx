import { useMemo } from 'react'
import {
  PIN_CATEGORY_COLORS,
  PIN_CATEGORY_LABELS,
  type IntelPin,
  type IntelPinCategory,
} from '../hooks/useIntelData.js'

interface PinLegendProps {
  pins: IntelPin[]
  /** Categories currently visible. Empty Set == show all. */
  visible: Set<IntelPinCategory>
  onToggle: (category: IntelPinCategory) => void
  onAddClick: () => void
  /** Whether "drop pin" mode is currently armed (next map click drops a pin). */
  addMode: boolean
}

const CATEGORIES: IntelPinCategory[] = ['sale', 'prospect', 'lost', 'target', 'note']

export function PinLegend({ pins, visible, onToggle, onAddClick, addMode }: PinLegendProps) {
  const counts = useMemo(() => {
    const base: Record<IntelPinCategory, number> = { sale: 0, prospect: 0, lost: 0, target: 0, note: 0 }
    for (const p of pins) base[p.category] = (base[p.category] ?? 0) + 1
    return base
  }, [pins])

  const totalValue = useMemo(() => {
    return pins
      .filter(p => p.category === 'sale' && typeof p.valueUsd === 'number')
      .reduce((sum, p) => sum + (p.valueUsd ?? 0), 0)
  }, [pins])

  return (
    <div style={{
      background: 'var(--aw-bg-container)',
      border: '1px solid var(--aw-line)',
      borderRadius: 4,
      padding: 0,
      display: 'flex',
      flexDirection: 'column',
      minWidth: 180,
      fontFamily: 'var(--aw-font)',
    }}>
      <div style={{
        padding: '8px 12px',
        borderBottom: '1px solid var(--aw-line)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'var(--aw-bg-header)',
      }}>
        <span style={{
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.04em',
          textTransform: 'uppercase',
          color: 'var(--aw-text)',
        }}>
          pins
        </span>
        <button
          type="button"
          onClick={onAddClick}
          title={addMode ? 'Click on map to drop a pin' : 'Click then click on map to drop a pin'}
          style={{
            background: addMode ? 'var(--aw-orange)' : 'transparent',
            border: `1px solid ${addMode ? 'var(--aw-orange)' : 'var(--aw-line-button)'}`,
            color: addMode ? '#ffffff' : 'var(--aw-text)',
            fontFamily: 'var(--aw-font)',
            fontSize: 11,
            fontWeight: 500,
            padding: '2px 8px',
            cursor: 'pointer',
            borderRadius: 2,
          }}
        >
          {addMode ? '× cancel' : '+ pin'}
        </button>
      </div>

      <div style={{ padding: '6px 0' }}>
        {CATEGORIES.map(cat => {
          const count = counts[cat]
          const isVisible = visible.size === 0 || visible.has(cat)
          return (
            <button
              key={cat}
              type="button"
              onClick={() => onToggle(cat)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 12px',
                width: '100%',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                opacity: isVisible ? 1 : 0.4,
                fontFamily: 'var(--aw-font)',
              }}
            >
              <span style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: PIN_CATEGORY_COLORS[cat],
                flexShrink: 0,
                boxShadow: `0 0 4px ${PIN_CATEGORY_COLORS[cat]}66`,
              }} />
              <span style={{ flex: 1, textAlign: 'left', color: 'var(--aw-text)', fontSize: 12 }}>
                {PIN_CATEGORY_LABELS[cat]}
              </span>
              <span style={{
                fontFamily: 'var(--aw-mono)',
                fontSize: 11,
                color: 'var(--aw-text-secondary)',
                fontFeatureSettings: '"tnum"',
              }}>
                {count}
              </span>
            </button>
          )
        })}
      </div>

      {totalValue > 0 && (
        <div style={{
          padding: '6px 12px',
          borderTop: '1px solid var(--aw-line)',
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 11,
        }}>
          <span style={{ color: 'var(--aw-text-secondary)' }}>booked</span>
          <span style={{ fontFamily: 'var(--aw-mono)', color: 'var(--aw-status-success)', fontFeatureSettings: '"tnum"' }}>
            ${totalValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </span>
        </div>
      )}
    </div>
  )
}
