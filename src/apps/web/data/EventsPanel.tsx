import { useMemo, useState } from 'react'
import type { CapiEvent } from './api.js'

interface EventsPanelProps {
  events: CapiEvent[]
  loading: boolean
  error: string | null
  refresh: () => void
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 0) return 'in future'
  const s = Math.floor(diff / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

export function EventsPanel({ events, loading, error, refresh }: EventsPanelProps) {
  const [filter, setFilter] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return events
    return events.filter(e =>
      e.eventName.toLowerCase().includes(q) ||
      (e.userZip ?? '').includes(q) ||
      (e.platform ?? '').toLowerCase().includes(q)
    )
  }, [events, filter])

  const selected = useMemo(
    () => events.find(e => e.id === selectedId) ?? null,
    [events, selectedId],
  )

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ed-filter-bar">
          <input
            className="ed-input"
            placeholder="Search events, ZIP, platform…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span className="ed-meta">
            <span className="ed-num">{filtered.length}</span> of <span className="ed-num">{events.length}</span> shown
          </span>
          <span style={{ flex: 1 }} />
          <button className="ed-btn ed-btn-ghost" onClick={refresh} disabled={loading}>
            {loading ? '…' : 'Refresh'}
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          {error && (
            <div style={{ padding: '20px 22px', color: 'var(--aw-status-error)', fontSize: 12 }}>
              {error}
            </div>
          )}
          {!error && filtered.length === 0 && !loading && (
            <div className="ed-empty">
              <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No events</div>
              <div className="title">{events.length === 0 ? 'No conversion events yet.' : 'Nothing matches that filter.'}</div>
              <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', maxWidth: 380 }}>
                Events appear here as soon as your tracking pixel fires server-side. Connect Meta or GA4 in Integrations to start the feed.
              </div>
            </div>
          )}
          {filtered.length > 0 && (
            <table className="ed-table">
              <thead>
                <tr>
                  <th style={{ width: 64 }}>ID</th>
                  <th>Event</th>
                  <th>Platform</th>
                  <th>ZIP</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>When</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(ev => (
                  <tr
                    key={ev.id}
                    className={selectedId === ev.id ? 'is-selected' : undefined}
                    onClick={() => setSelectedId(prev => prev === ev.id ? null : ev.id)}
                  >
                    <td className="id">{String(ev.id).padStart(5, '0')}</td>
                    <td style={{ fontWeight: 500 }}>{ev.eventName}</td>
                    <td>
                      <span className={ev.platform === 'meta' ? 'ed-tag ed-tag-mineral' : 'ed-tag'}>
                        {ev.platform}
                      </span>
                    </td>
                    <td className="id">{ev.userZip ?? '—'}</td>
                    <td>
                      <span className="ed-tag">{ev.actionSource}</span>
                    </td>
                    <td>
                      {ev.success ? (
                        <span className="ed-pill ed-pill-jade">DELIVERED</span>
                      ) : (
                        <span className="ed-pill ed-pill-rust">FAILED</span>
                      )}
                    </td>
                    <td className="time" style={{ textAlign: 'right' }}>{timeAgo(ev.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {selected && (
        <aside className="ed-detail">
          <div className="ed-detail-head">
            <div className="ed-eyebrow">EVENT · {String(selected.id).padStart(5, '0')}</div>
            <div className="ed-display-2">{selected.eventName}</div>
            <div className="ed-meta">{new Date(selected.createdAt).toLocaleString()}</div>
          </div>
          <div className="ed-detail-body">
            <dl className="ed-kv">
              <dt>Platform</dt>
              <dd>{selected.platform}</dd>
              <dt>Source</dt>
              <dd>{selected.actionSource}</dd>
              <dt>ZIP</dt>
              <dd>{selected.userZip ?? '—'}</dd>
              <dt>Status</dt>
              <dd>
                {selected.success ? (
                  <span className="ed-pill ed-pill-jade">DELIVERED</span>
                ) : (
                  <span className="ed-pill ed-pill-rust">FAILED</span>
                )}
              </dd>
              {selected.error && (
                <>
                  <dt>Error</dt>
                  <dd style={{ color: 'var(--aw-status-error)' }}>{selected.error}</dd>
                </>
              )}
            </dl>
            {selected.customData && Object.keys(selected.customData).length > 0 && (
              <div>
                <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Custom data</div>
                <pre style={{
                  fontFamily: 'var(--aw-mono)',
                  fontSize: 11,
                  background: 'var(--aw-bg-input)',
                  border: '1px solid var(--aw-line)',
                  padding: 12,
                  color: 'var(--aw-text-secondary)',
                  overflow: 'auto',
                  margin: 0,
                  maxHeight: 280,
                }}>
                  {JSON.stringify(selected.customData, null, 2)}
                </pre>
              </div>
            )}
            <div className="ed-quote">
              Events are hashed at ingest. PII (email, phone, IP) is SHA-256d before storage; only the city-level coordinates and ZIP remain queryable.
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
