import { useEffect, useRef, useState } from 'react'

interface TickerEvent {
  id: number | string
  label: string
  meta?: string
  isNew?: boolean
}

interface TickerProps {
  events: TickerEvent[]
  emptyMessage?: string
}

// Editorial Terminal hero element. Recent events scroll horizontally like a
// market feed. New entries flash signal-orange briefly. Track is duplicated
// inline so the CSS keyframe animation seamless-loops translateX(-50%).
export function Ticker({ events, emptyMessage = 'Awaiting first event…' }: TickerProps) {
  const [recent, setRecent] = useState<TickerEvent[]>([])
  const seenIds = useRef(new Set<string | number>())

  useEffect(() => {
    if (events.length === 0) return
    const fresh: TickerEvent[] = []
    for (const ev of events) {
      if (seenIds.current.has(ev.id)) continue
      seenIds.current.add(ev.id)
      fresh.push({ ...ev, isNew: true })
    }
    if (fresh.length === 0) return
    setRecent(prev => [...fresh.reverse(), ...prev].slice(0, 30))
    // Decay the "new" flash after the flash animation settles.
    const decay = setTimeout(() => {
      setRecent(prev => prev.map(p => ({ ...p, isNew: false })))
    }, 1700)
    return () => clearTimeout(decay)
  }, [events])

  const display = recent.length > 0 ? recent : []

  return (
    <div className="ed-ticker" role="status" aria-live="polite">
      <div className="ed-ticker-label">LIVE</div>
      {display.length === 0 ? (
        <div className="ed-ticker-empty">{emptyMessage}</div>
      ) : (
        <div className="ed-ticker-track">
          {/* Render the same list twice — translateX(-50%) loops seamlessly. */}
          {[...display, ...display].map((ev, i) => (
            <span key={`${ev.id}-${i}`} className="ed-ticker-item">
              <span className={ev.isNew ? 'ev new' : 'ev'}>{ev.label}</span>
              {ev.meta && <span className="meta">{ev.meta}</span>}
              <span className="sep">·</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
