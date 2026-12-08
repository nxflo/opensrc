import { useEffect, useRef, useState } from 'react'

export interface GeocodeHit {
  id: string
  label: string
  state?: string | null
  lat: number
  lng: number
  bbox: [number, number, number, number]
  source: 'place' | 'address' | 'zip'
}

export interface CuratedMarket {
  id: string
  label: string
}

interface MarketSearchProps {
  curated: CuratedMarket[]
  currentLabel: string
  onPickCurated: (id: string) => void
  onPickGeocoded: (hit: GeocodeHit) => void
}

// Debounced geocode against /api/intel/geocode. Curated markets sit at the
// top of the dropdown for instant selection; below that, free-text search
// hits the Census geocoder so the user can pick any US city / ZIP.
export function MarketSearch({ curated, currentLabel, onPickCurated, onPickGeocoded }: MarketSearchProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<GeocodeHit[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Close on outside click.
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!query.trim()) { setHits([]); setError(null); setLoading(false); return }
    if (query.trim().length < 2) return
    debounceRef.current = setTimeout(() => {
      setLoading(true)
      setError(null)
      fetch(`/api/intel/geocode?q=${encodeURIComponent(query.trim())}`, {
        credentials: 'include',
        headers: { 'X-NXFLO-CSRF': '1' },
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`geocoder ${res.status}`)
          const body = await res.json() as { data?: { results?: GeocodeHit[]; error?: string | null } }
          setHits(body.data?.results ?? [])
          if (body.data?.error) setError(body.data.error)
        })
        .catch((err) => setError(err instanceof Error ? err.message : 'geocode failed'))
        .finally(() => setLoading(false))
    }, 250)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query])

  const filteredCurated = curated.filter(c =>
    !query.trim() || c.label.toLowerCase().includes(query.trim().toLowerCase()),
  )

  return (
    <div ref={rootRef} style={{ position: 'relative', flex: 1, maxWidth: 480 }}>
      <button
        type="button"
        onClick={() => { setOpen(v => !v); setTimeout(() => inputRef.current?.focus(), 0) }}
        style={{
          width: '100%',
          textAlign: 'left',
          background: 'var(--aw-bg-input)',
          border: `1px solid ${open ? 'var(--aw-orange)' : 'var(--aw-line-strong)'}`,
          color: 'var(--aw-text)',
          fontFamily: 'var(--aw-font)',
          fontSize: 12,
          padding: '6px 12px',
          height: 30,
          cursor: 'pointer',
          borderRadius: 2,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <span style={{ fontFamily: 'var(--aw-mono)', fontSize: 11, color: 'var(--aw-text-secondary)' }}>◎</span>
        <span style={{ flex: 1, color: 'var(--aw-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentLabel}
        </span>
        <span style={{ fontFamily: 'var(--aw-mono)', fontSize: 10, color: 'var(--aw-text-secondary)' }}>
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open && (
        <div style={{
          position: 'absolute',
          top: 'calc(100% + 4px)', left: 0, right: 0,
          background: 'var(--aw-bg-container)',
          border: '1px solid var(--aw-line-strong)',
          borderRadius: 4,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          zIndex: 1000,
          maxHeight: 360,
          overflowY: 'auto',
        }}>
          <div style={{ padding: 8, borderBottom: '1px solid var(--aw-line)' }}>
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search city, state, or ZIP — e.g. 'Phoenix, AZ' or '85001'"
              style={{
                width: '100%',
                background: 'var(--aw-bg-input)',
                border: '1px solid var(--aw-line)',
                color: 'var(--aw-text)',
                fontFamily: 'var(--aw-font)',
                fontSize: 13,
                padding: '6px 10px',
                outline: 'none',
                borderRadius: 2,
              }}
            />
          </div>

          {filteredCurated.length > 0 && (
            <div>
              <div style={sectionLabel}>curated markets</div>
              {filteredCurated.map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => { onPickCurated(m.id); setOpen(false); setQuery('') }}
                  style={rowStyle}
                  onMouseEnter={(e) => e.currentTarget.style.background = 'var(--aw-bg-row-hover)'}
                  onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                >
                  <span style={{ flex: 1 }}>{m.label}</span>
                  <span style={{ fontFamily: 'var(--aw-mono)', fontSize: 10, color: 'var(--aw-text-secondary)' }}>
                    full data
                  </span>
                </button>
              ))}
            </div>
          )}

          {query.trim().length >= 2 && (
            <div>
              <div style={sectionLabel}>
                {loading ? 'searching…' : `census geocoder${hits.length > 0 ? ` · ${hits.length}` : ''}`}
              </div>
              {error && (
                <div style={{ padding: '6px 12px', color: 'var(--aw-status-error)', fontSize: 11 }}>
                  {error}
                </div>
              )}
              {!loading && hits.length === 0 && !error && (
                <div style={{ padding: '6px 12px', color: 'var(--aw-text-secondary)', fontSize: 11 }}>
                  No US matches. Try "city, state" or a 5-digit ZIP.
                </div>
              )}
              {hits.map(hit => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => { onPickGeocoded(hit); setOpen(false); setQuery('') }}
                  style={rowStyle}
                  onMouseEnter={(e) => e.currentTarget.style.background = 'var(--aw-bg-row-hover)'}
                  onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                >
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {hit.label}
                  </span>
                  <span style={{ fontFamily: 'var(--aw-mono)', fontSize: 10, color: 'var(--aw-text-secondary)' }}>
                    {hit.source}
                  </span>
                </button>
              ))}
            </div>
          )}

          {query.trim().length < 2 && (
            <div style={{ padding: '10px 12px', fontSize: 11, color: 'var(--aw-text-secondary)' }}>
              Type 2+ characters to search US cities, states, or ZIPs.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const sectionLabel: React.CSSProperties = {
  padding: '8px 12px 4px',
  fontFamily: 'var(--aw-font)',
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--aw-text-secondary)',
  background: 'var(--aw-bg-header)',
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: '6px 12px',
  background: 'transparent',
  border: 'none',
  borderBottom: '1px solid var(--aw-line)',
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-font)',
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'background 0.08s',
}
