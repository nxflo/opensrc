import type { IntelProvenance } from '../types.js'

const STYLES: Record<IntelProvenance, { bg: string; fg: string; border: string }> = {
  real: {
    bg: 'rgba(52, 211, 153, 0.12)',
    fg: '#34d399',
    border: 'rgba(52, 211, 153, 0.4)',
  },
  estimated: {
    bg: 'rgba(245, 158, 11, 0.12)',
    fg: '#f59e0b',
    border: 'rgba(245, 158, 11, 0.4)',
  },
  simulated: {
    bg: 'rgba(239, 68, 68, 0.12)',
    fg: '#ef4444',
    border: 'rgba(239, 68, 68, 0.4)',
  },
}

const LABELS: Record<IntelProvenance, string> = {
  real: 'REAL',
  estimated: 'EST',
  simulated: 'SIM',
}

export interface DataLabelProps {
  provenance: IntelProvenance
  source?: string
  fetchedAt?: string
  attribution?: string
  /** Tooltip override; if omitted, computed from source/fetchedAt/attribution. */
  tooltip?: string
}

export function DataLabel({ provenance, source, fetchedAt, attribution, tooltip }: DataLabelProps) {
  const palette = STYLES[provenance]
  const title = tooltip ?? [
    source ? `Source: ${source}` : null,
    fetchedAt ? `Fetched: ${new Date(fetchedAt).toLocaleString()}` : null,
    attribution ? attribution : null,
  ].filter(Boolean).join('\n')
  return (
    <span
      title={title || undefined}
      style={{
        display: 'inline-block',
        padding: '2px 6px',
        borderRadius: 2,
        fontFamily: "'Space Grotesk', monospace",
        fontSize: 9,
        fontWeight: 600,
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        background: palette.bg,
        color: palette.fg,
        border: `1px solid ${palette.border}`,
        verticalAlign: 'middle',
      }}
    >
      {LABELS[provenance]}
    </span>
  )
}
