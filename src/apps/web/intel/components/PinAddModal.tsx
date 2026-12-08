import { useState } from 'react'
import {
  PIN_CATEGORY_COLORS,
  PIN_CATEGORY_LABELS,
  type IntelPinCategory,
} from '../hooks/useIntelData.js'

interface PinAddModalProps {
  lat: number
  lng: number
  onCancel: () => void
  onSubmit: (input: {
    category: IntelPinCategory
    label: string
    valueUsd: number | null
    notes: string | null
  }) => Promise<void>
}

const CATEGORIES: IntelPinCategory[] = ['sale', 'prospect', 'lost', 'target', 'note']

export function PinAddModal({ lat, lng, onCancel, onSubmit }: PinAddModalProps) {
  const [category, setCategory] = useState<IntelPinCategory>('prospect')
  const [label, setLabel] = useState('')
  const [valueUsd, setValueUsd] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setError(null)
    if (!label.trim()) {
      setError('Label is required')
      return
    }
    setSaving(true)
    try {
      const valNum = valueUsd.trim() === '' ? null : Number(valueUsd)
      if (valNum !== null && !Number.isFinite(valNum)) {
        setError('Value must be a number')
        setSaving(false)
        return
      }
      await onSubmit({
        category,
        label: label.trim(),
        valueUsd: valNum,
        notes: notes.trim() || null,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save')
      setSaving(false)
    }
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 2000,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--aw-font)',
      }}
      onClick={onCancel}
    >
      <div
        style={{
          width: 380,
          background: 'var(--aw-bg-container)',
          border: '1px solid var(--aw-line-strong)',
          borderRadius: 4,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          color: 'var(--aw-text)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--aw-line)',
          background: 'var(--aw-bg-header)',
          fontSize: 13,
          fontWeight: 700,
        }}>
          drop pin · {lat.toFixed(4)}, {lng.toFixed(4)}
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div style={fieldLabel}>category</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {CATEGORIES.map(cat => {
                const selected = category === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    style={{
                      ...chipStyle,
                      background: selected ? `${PIN_CATEGORY_COLORS[cat]}22` : 'var(--aw-bg-input)',
                      borderColor: selected ? PIN_CATEGORY_COLORS[cat] : 'var(--aw-line)',
                      color: selected ? PIN_CATEGORY_COLORS[cat] : 'var(--aw-text)',
                    }}
                  >
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: PIN_CATEGORY_COLORS[cat] }} />
                    {PIN_CATEGORY_LABELS[cat]}
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <div style={fieldLabel}>label *</div>
            <input
              autoFocus
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. ABC Auto closed deal"
              style={inputStyle}
            />
          </div>

          <div>
            <div style={fieldLabel}>value (USD)</div>
            <input
              value={valueUsd}
              onChange={(e) => setValueUsd(e.target.value)}
              placeholder="optional"
              inputMode="decimal"
              style={inputStyle}
            />
          </div>

          <div>
            <div style={fieldLabel}>notes</div>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="optional"
              rows={3}
              style={{ ...inputStyle, resize: 'vertical', minHeight: 60 }}
            />
          </div>

          {error && <div style={{ fontSize: 12, color: 'var(--aw-status-error)' }}>{error}</div>}
        </div>

        <div style={{
          padding: 12,
          borderTop: '1px solid var(--aw-line)',
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
        }}>
          <button onClick={onCancel} disabled={saving} style={btnStyle}>cancel</button>
          <button onClick={submit} disabled={saving} style={btnSignalStyle}>
            {saving ? 'saving…' : 'drop pin'}
          </button>
        </div>
      </div>
    </div>
  )
}

const fieldLabel: React.CSSProperties = {
  fontFamily: 'var(--aw-mono)',
  fontSize: 11,
  color: 'var(--aw-text-secondary)',
  marginBottom: 4,
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line)',
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-font)',
  fontSize: 13,
  padding: '6px 10px',
  outline: 'none',
  borderRadius: 2,
}

const chipStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 10px',
  border: '1px solid var(--aw-line)',
  borderRadius: 2,
  cursor: 'pointer',
  fontSize: 11,
  fontFamily: 'var(--aw-font)',
}

const btnStyle: React.CSSProperties = {
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line-strong)',
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-font)',
  fontSize: 12,
  fontWeight: 500,
  padding: '6px 14px',
  cursor: 'pointer',
  borderRadius: 2,
  height: 28,
}

const btnSignalStyle: React.CSSProperties = {
  ...btnStyle,
  background: 'var(--aw-orange)',
  borderColor: 'var(--aw-orange)',
  color: '#ffffff',
  fontWeight: 600,
}
