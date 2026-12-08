import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from './contexts/AuthContext.js'

type Status = 'draft' | 'ready' | 'scheduled' | 'published' | 'boosted'

interface Entry {
  id: number
  day: number
  scheduledDate: string
  title: string
  hook: string | null
  series: string
  platform: string
  postType: string
  status: Status
  hashtags: string | null
  notes: string | null
  body: string | null
  updatedAt: string
}

const STATUSES: Status[] = ['draft', 'ready', 'scheduled', 'published', 'boosted']

const STATUS_COLORS: Record<Status, string> = {
  draft: '#6b7280',
  ready: '#d9dde5',
  scheduled: '#f59e0b',
  published: '#34d399',
  boosted: '#a855f7',
}

const PLATFORM_COLORS: Record<string, string> = {
  Facebook: '#1877f2',
  Instagram: '#e1306c',
  LinkedIn: '#0a66c2',
}

const POST_TYPE_COLORS: Record<string, string> = {
  'Before/After Reveal': '#e1306c',
  'Process Reel': '#a855f7',
  'Educational Series': '#34d399',
  'Social Proof': '#f59e0b',
  'Seasonal/Local': '#eab308',
  'Commercial Case Study': '#8b5a2b',
  'Team/BTS': '#9ca3af',
  'CTA/Promotional': '#ef4444',
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  const dow = d.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })
  const md = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return `${dow.toUpperCase()} ${md.toUpperCase()}`
}

export function ContentCalendar() {
  const { session, isLoading: authLoading } = useAuth()
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [typeFilter, setTypeFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [expandedDay, setExpandedDay] = useState<number | null>(null)
  const [editBody, setEditBody] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [copiedDay, setCopiedDay] = useState<number | null>(null)

  useEffect(() => {
    if (authLoading) return
    if (!session) { setLoading(false); return }
    const controller = new AbortController()
    ;(async () => {
      try {
        const res = await fetch('/api/content-calendar', {
          credentials: 'include',
          headers: { 'X-NXFLO-CSRF': '1' },
          signal: controller.signal,
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json() as { entries: Entry[] }
        setEntries(data.entries)
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Failed to load content calendar')
        }
      } finally {
        setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [authLoading, session])

  const filtered = useMemo(() => {
    if (!entries) return []
    return entries.filter(e =>
      (platformFilter === 'all' || e.platform === platformFilter) &&
      (typeFilter === 'all' || e.postType === typeFilter) &&
      (statusFilter === 'all' || e.status === statusFilter)
    )
  }, [entries, platformFilter, typeFilter, statusFilter])

  const totals = useMemo(() => {
    if (!entries) return null
    const byPlatform: Record<string, number> = {}
    const byType: Record<string, number> = {}
    const byStatus: Record<string, number> = {}
    for (const e of entries) {
      byPlatform[e.platform] = (byPlatform[e.platform] ?? 0) + 1
      byType[e.postType] = (byType[e.postType] ?? 0) + 1
      byStatus[e.status] = (byStatus[e.status] ?? 0) + 1
    }
    return { byPlatform, byType, byStatus, total: entries.length }
  }, [entries])

  const platforms = useMemo(() =>
    entries ? Array.from(new Set(entries.map(e => e.platform))).sort() : []
  , [entries])
  const postTypes = useMemo(() =>
    entries ? Array.from(new Set(entries.map(e => e.postType))).sort() : []
  , [entries])

  async function updateStatus(day: number, next: Status) {
    const prev = entries
    if (!prev) return
    setEntries(prev.map(e => e.day === day ? { ...e, status: next } : e))
    try {
      const res = await fetch(`/api/content-calendar/${day}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' },
        body: JSON.stringify({ status: next }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch (err) {
      setEntries(prev)
      setError(err instanceof Error ? err.message : 'Status update failed')
    }
  }

  async function saveBody(day: number) {
    if (!entries) return
    setSaving(true)
    const prev = entries
    setEntries(prev.map(e => e.day === day ? { ...e, body: editBody } : e))
    try {
      const res = await fetch(`/api/content-calendar/${day}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' },
        body: JSON.stringify({ body: editBody }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch (err) {
      setEntries(prev)
      setError(err instanceof Error ? err.message : 'Caption save failed')
    } finally {
      setSaving(false)
    }
  }

  function expandRow(entry: Entry) {
    setExpandedDay(entry.day)
    setEditBody(entry.body ?? '')
  }

  function copyCaption(entry: Entry) {
    const parts = [entry.body ?? '', entry.hashtags ?? ''].filter(Boolean)
    const text = parts.join('\n\n')
    navigator.clipboard.writeText(text).then(() => {
      setCopiedDay(entry.day)
      setTimeout(() => setCopiedDay(prev => prev === entry.day ? null : prev), 1500)
    }).catch(() => { /* clipboard blocked */ })
  }

  if (authLoading || loading) {
    return <div style={page}><div style={loadingBox}>Loading content calendar…</div></div>
  }
  if (!session) {
    return <div style={page}><div style={loadingBox}>Sign in to view the content calendar.</div></div>
  }
  if (error) {
    return <div style={page}><div style={{ ...loadingBox, color: '#ef4444' }}>{error}</div></div>
  }
  if (!entries || entries.length === 0) {
    return <div style={page}><div style={loadingBox}>No content calendar entries yet for this workspace.</div></div>
  }

  return (
    <div style={page}>
      <div style={container}>
        <div style={header}>
          <div>
            <p style={overline}>CONTENT</p>
            <h1 style={h1}>Calendar</h1>
          </div>
          <div style={{ textAlign: 'right' }}>
            <p style={overline}>TOTAL</p>
            <h2 style={h2}>{totals?.total ?? 0}</h2>
          </div>
        </div>

        {totals && (
          <div style={summaryGrid}>
            <SummaryBlock title="PLATFORM" entries={totals.byPlatform} colors={PLATFORM_COLORS} onClick={(k) => setPlatformFilter(platformFilter === k ? 'all' : k)} active={platformFilter} />
            <SummaryBlock title="POST TYPE" entries={totals.byType} colors={POST_TYPE_COLORS} onClick={(k) => setTypeFilter(typeFilter === k ? 'all' : k)} active={typeFilter} />
            <SummaryBlock title="STATUS" entries={totals.byStatus} colors={STATUS_COLORS as Record<string, string>} onClick={(k) => setStatusFilter(statusFilter === k ? 'all' : k)} active={statusFilter} />
          </div>
        )}

        <div style={filterRow}>
          <Filter label="Platform" value={platformFilter} options={['all', ...platforms]} onChange={setPlatformFilter} />
          <Filter label="Type" value={typeFilter} options={['all', ...postTypes]} onChange={setTypeFilter} />
          <Filter label="Status" value={statusFilter} options={['all', ...STATUSES]} onChange={setStatusFilter} />
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
            Showing {filtered.length} of {entries.length}
          </span>
        </div>

        <div style={tableWrap}>
          <div style={tableHead}>
            <div style={{ ...col, flex: '0 0 48px' }}>DAY</div>
            <div style={{ ...col, flex: '0 0 110px' }}>DATE</div>
            <div style={{ ...col, flex: '0 0 110px' }}>PLATFORM</div>
            <div style={{ ...col, flex: '0 0 180px' }}>TYPE</div>
            <div style={{ ...col, flex: '0 0 140px' }}>SERIES</div>
            <div style={{ ...col, flex: '1 1 auto' }}>TITLE</div>
            <div style={{ ...col, flex: '0 0 140px' }}>STATUS</div>
          </div>
          {filtered.map(e => {
            const isOpen = expandedDay === e.day
            return (
              <React.Fragment key={e.id}>
                <div
                  style={{ ...tableRow, cursor: 'pointer', background: isOpen ? 'rgba(255,255,255,0.03)' : 'transparent' }}
                  onClick={() => isOpen ? setExpandedDay(null) : expandRow(e)}
                >
                  <div style={{ ...cell, flex: '0 0 48px', color: 'rgba(255,255,255,0.4)' }}>{e.day}</div>
                  <div style={{ ...cell, flex: '0 0 110px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, letterSpacing: '0.04em' }}>{formatDate(e.scheduledDate)}</div>
                  <div style={{ ...cell, flex: '0 0 110px' }}>
                    <Chip color={PLATFORM_COLORS[e.platform] ?? '#6b7280'} label={e.platform} />
                  </div>
                  <div style={{ ...cell, flex: '0 0 180px' }}>
                    <Chip color={POST_TYPE_COLORS[e.postType] ?? '#6b7280'} label={e.postType} />
                  </div>
                  <div style={{ ...cell, flex: '0 0 140px', fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>{e.series}</div>
                  <div style={{ ...cell, flex: '1 1 auto', color: '#e8e8ed', fontSize: 13 }}>
                    <div>{e.title}</div>
                    {e.hook && <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginTop: 2 }}>{e.hook}</div>}
                  </div>
                  <div style={{ ...cell, flex: '0 0 140px' }} onClick={ev => ev.stopPropagation()}>
                    <select
                      value={e.status}
                      onChange={ev => updateStatus(e.day, ev.target.value as Status)}
                      style={statusSelect(e.status)}
                    >
                      {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
                {isOpen && (
                  <div style={expandedPanel}>
                    <div style={expandedHeader}>
                      <p style={overline}>CAPTION · {e.platform.toUpperCase()}</p>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          onClick={() => copyCaption(e)}
                          style={actionButton}
                        >
                          {copiedDay === e.day ? 'COPIED' : 'COPY'}
                        </button>
                        <button
                          onClick={() => saveBody(e.day)}
                          disabled={saving || editBody === (e.body ?? '')}
                          style={{ ...actionButton, opacity: (saving || editBody === (e.body ?? '')) ? 0.4 : 1 }}
                        >
                          {saving ? 'SAVING…' : 'SAVE'}
                        </button>
                      </div>
                    </div>
                    <textarea
                      value={editBody}
                      onChange={ev => setEditBody(ev.target.value)}
                      style={bodyTextarea}
                      rows={6}
                      spellCheck
                    />
                    <div style={metaBar}>
                      <span style={metaLabel}>HASHTAGS</span>
                      <span style={metaValue}>{e.hashtags ?? '—'}</span>
                    </div>
                    <div style={metaBar}>
                      <span style={metaLabel}>CHAR COUNT</span>
                      <span style={metaValue}>{editBody.length}</span>
                    </div>
                  </div>
                )}
              </React.Fragment>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function SummaryBlock({ title, entries, colors, onClick, active }: {
  title: string
  entries: Record<string, number>
  colors: Record<string, string>
  onClick: (key: string) => void
  active: string
}) {
  const sorted = Object.entries(entries).sort((a, b) => b[1] - a[1])
  return (
    <div style={summaryBlock}>
      <p style={overline}>{title}</p>
      <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {sorted.map(([key, count]) => (
          <button
            key={key}
            onClick={() => onClick(key)}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              background: active === key ? 'rgba(255,255,255,0.06)' : 'transparent',
              border: 'none', padding: '6px 8px', cursor: 'pointer', textAlign: 'left',
              color: '#e8e8ed', fontSize: 12,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 6, height: 6, background: colors[key] ?? '#6b7280', transform: 'rotate(45deg)' }} />
              {key}
            </span>
            <span style={{ color: 'rgba(255,255,255,0.5)' }}>{count}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function Chip({ color, label }: { color: string; label: string }) {
  return (
    <span style={{
      display: 'inline-block', padding: '3px 8px',
      fontFamily: "'Space Grotesk', sans-serif", fontSize: 9, letterSpacing: '0.05em',
      textTransform: 'uppercase', color,
      border: `1px solid ${color}40`, background: `${color}14`,
    }}>{label}</span>
  )
}

function Filter({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
      <span style={{ fontFamily: "'Space Grotesk', sans-serif", letterSpacing: '0.05em', textTransform: 'uppercase', fontSize: 10 }}>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)} style={filterSelect}>
        {options.map(o => <option key={o} value={o}>{o === 'all' ? 'All' : o}</option>)}
      </select>
    </label>
  )
}

// ── Styles ─────────────────────────────────────────────────────────────

// Rewired to VS Code tokens — `var(--aw-*)` from editorial.css, loaded globally.
const page: React.CSSProperties = { flex: 1, overflowY: 'auto', background: 'var(--aw-bg-body)' }
const container: React.CSSProperties = { maxWidth: 1400, margin: '0 auto', padding: 20 }
const loadingBox: React.CSSProperties = { padding: 40, color: 'var(--aw-text-secondary)', textAlign: 'center' }
const header: React.CSSProperties = { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 20 }
const overline: React.CSSProperties = { fontFamily: 'var(--aw-mono)', fontSize: 11, color: 'var(--aw-text-secondary)', textTransform: 'none', letterSpacing: 0, margin: 0 }
const h1: React.CSSProperties = { fontSize: 22, fontWeight: 700, color: 'var(--aw-text-strong)', letterSpacing: 0, margin: '4px 0 0 0' }
const h2: React.CSSProperties = { fontSize: 22, fontWeight: 700, color: 'var(--aw-text-strong)', letterSpacing: 0, margin: '4px 0 0 0', fontFamily: 'var(--aw-mono)', fontFeatureSettings: '"tnum"' }
const summaryGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginBottom: 20 }
const summaryBlock: React.CSSProperties = { border: '1px solid var(--aw-line)', borderRadius: 4, padding: 14, background: 'var(--aw-bg-container)' }
const filterRow: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'center', marginBottom: 12, padding: '10px 14px', border: '1px solid var(--aw-line)', borderRadius: 4, background: 'var(--aw-bg-container)' }
const filterSelect: React.CSSProperties = { background: 'var(--aw-bg-input)', color: 'var(--aw-text)', border: '1px solid var(--aw-line)', borderRadius: 2, padding: '4px 8px', fontSize: 12, fontFamily: 'var(--aw-font)' }
const tableWrap: React.CSSProperties = { border: '1px solid var(--aw-line)', borderRadius: 4, background: 'var(--aw-bg-body)', overflow: 'hidden' }
const tableHead: React.CSSProperties = { display: 'flex', gap: 12, padding: '8px 14px', borderBottom: '1px solid var(--aw-line)', background: 'var(--aw-bg-header)' }
const tableRow: React.CSSProperties = { display: 'flex', gap: 12, padding: '8px 14px', borderBottom: '1px solid var(--aw-line)', alignItems: 'flex-start' }
const col: React.CSSProperties = { fontFamily: 'var(--aw-font)', fontSize: 11, fontWeight: 700, color: 'var(--aw-text)', textTransform: 'none', letterSpacing: 0 }
const cell: React.CSSProperties = { fontSize: 13, color: 'var(--aw-text)', minWidth: 0 }

const expandedPanel: React.CSSProperties = { padding: 16, background: 'var(--aw-bg-header)', borderBottom: '1px solid var(--aw-line)' }
const expandedHeader: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }
const actionButton: React.CSSProperties = { background: 'var(--aw-bg-input)', border: '1px solid var(--aw-line-strong)', borderRadius: 2, color: 'var(--aw-text)', padding: '4px 12px', fontFamily: 'var(--aw-font)', fontSize: 12, fontWeight: 500, letterSpacing: 0, textTransform: 'none', cursor: 'pointer', height: 26 }
const bodyTextarea: React.CSSProperties = { width: '100%', background: 'var(--aw-bg-input)', color: 'var(--aw-text)', border: '1px solid var(--aw-line)', borderRadius: 2, padding: 10, fontSize: 13, lineHeight: 1.55, fontFamily: 'var(--aw-mono)', resize: 'vertical', outline: 'none' }
const metaBar: React.CSSProperties = { display: 'flex', gap: 14, alignItems: 'baseline', marginTop: 10, fontSize: 12 }
const metaLabel: React.CSSProperties = { fontFamily: 'var(--aw-mono)', fontSize: 11, letterSpacing: 0, textTransform: 'none', color: 'var(--aw-text-secondary)', minWidth: 80 }
const metaValue: React.CSSProperties = { color: 'var(--aw-text)' }

function statusSelect(status: Status): React.CSSProperties {
  const color = STATUS_COLORS[status]
  return {
    background: 'transparent',
    color,
    border: `1px solid ${color}40`,
    borderRadius: 2,
    padding: '2px 8px',
    fontSize: 11,
    fontFamily: 'var(--aw-mono)',
    textTransform: 'none',
    letterSpacing: 0,
    cursor: 'pointer',
  }
}
