import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useAuth } from '../contexts/AuthContext.js'
import { BriefApplyPanel, type BriefSummary } from './BriefApplyPanel.js'
import { BrandName } from './BrandName.js'

interface MemoryFile {
  fileName: string
  name: string
  type: string
  content: string
  summary: string | null
  updatedAt: string
}

const TYPE_COLORS: Record<string, string> = {
  brand: '#d9dde5',
  audience: '#34d399',
  campaign: '#f59e0b',
  reference: '#9ca3af',
  offer: '#a855f7',
  persona: '#e1306c',
  competitor: '#ef4444',
}

const KNOWN_TYPE_ORDER = ['brand', 'offer', 'persona', 'competitor', 'audience', 'campaign', 'reference']

export function BrandMemory() {
  const { session, isLoading: authLoading } = useAuth()
  const [files, setFiles] = useState<MemoryFile[] | null>(null)
  const [displayName, setDisplayName] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [typeFilter, setTypeFilter] = useState<string>('all')
  const [query, setQuery] = useState<string>('')
  const [briefs, setBriefs] = useState<BriefSummary[]>([])
  const [activeBrief, setActiveBrief] = useState<BriefSummary | null>(null)

  useEffect(() => {
    if (authLoading) return
    if (!session) { setLoading(false); return }
    const controller = new AbortController()
    ;(async () => {
      try {
        const [memoryRes, briefsRes] = await Promise.all([
          fetch('/api/memory', { credentials: 'include', headers: { 'X-NXFLO-CSRF': '1' }, signal: controller.signal }),
          fetch('/api/integrations/google-ads/briefs', { credentials: 'include', headers: { 'X-NXFLO-CSRF': '1' }, signal: controller.signal }),
        ])
        if (!memoryRes.ok) throw new Error(`HTTP ${memoryRes.status}`)
        const data = await memoryRes.json() as { displayName: string; files: MemoryFile[] }
        setDisplayName(data.displayName ?? '')
        setFiles(data.files)
        if (briefsRes.ok) {
          const briefsData = await briefsRes.json() as { briefs: BriefSummary[] }
          setBriefs(briefsData.briefs ?? [])
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Failed to load memory')
        }
      } finally {
        setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [authLoading, session])

  const types = useMemo(() => {
    if (!files) return []
    const unique = Array.from(new Set(files.map(f => f.type)))
    return unique.sort((a, b) => {
      const ai = KNOWN_TYPE_ORDER.indexOf(a)
      const bi = KNOWN_TYPE_ORDER.indexOf(b)
      if (ai === -1 && bi === -1) return a.localeCompare(b)
      if (ai === -1) return 1
      if (bi === -1) return -1
      return ai - bi
    })
  }, [files])

  const counts = useMemo(() => {
    if (!files) return {} as Record<string, number>
    return files.reduce((acc, f) => {
      acc[f.type] = (acc[f.type] ?? 0) + 1
      return acc
    }, {} as Record<string, number>)
  }, [files])

  const filtered = useMemo(() => {
    if (!files) return []
    const q = query.trim().toLowerCase()
    return files.filter(f =>
      (typeFilter === 'all' || f.type === typeFilter) &&
      (!q || f.name.toLowerCase().includes(q) || f.fileName.toLowerCase().includes(q) || f.content.toLowerCase().includes(q))
    )
  }, [files, typeFilter, query])

  if (authLoading || loading) return <div style={page}><div style={loadingBox}>Loading workspace memory…</div></div>
  if (!session) return <div style={page}><div style={loadingBox}>Sign in to view memory.</div></div>
  if (error) return <div style={page}><div style={{ ...loadingBox, color: '#ef4444' }}>{error}</div></div>
  if (!files) return <div style={page}><div style={loadingBox}>No data.</div></div>

  return (
    <div style={page}>
      <div style={container}>
        <div style={header}>
          <div>
            <p style={overline}>BRAND CONTEXT</p>
            <h1 style={h1}><BrandName value={displayName} fallback="Memory" /></h1>
          </div>
          <div style={{ textAlign: 'right' }}>
            <p style={overline}>TOTAL</p>
            <h2 style={h2}>{files.length}</h2>
          </div>
        </div>

        <div style={summaryGrid}>
          {types.map(t => (
            <button
              key={t}
              onClick={() => setTypeFilter(typeFilter === t ? 'all' : t)}
              style={{
                ...summaryBlock,
                borderColor: typeFilter === t ? (TYPE_COLORS[t] ?? '#6b7280') : 'rgba(255,255,255,0.06)',
                background: typeFilter === t ? `${TYPE_COLORS[t] ?? '#6b7280'}14` : 'rgba(255,255,255,0.04)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <p style={{ ...overline, margin: 0 }}>{t.toUpperCase()}</p>
              <p style={{ margin: '8px 0 0 0', fontSize: 28, color: TYPE_COLORS[t] ?? '#e8e8ed', fontWeight: 600 }}>{counts[t]}</p>
            </button>
          ))}
        </div>

        <div style={filterRow}>
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search name, filename, content…"
            style={searchInput}
          />
          {typeFilter !== 'all' && (
            <button onClick={() => setTypeFilter('all')} style={clearButton}>
              CLEAR {typeFilter.toUpperCase()} FILTER
            </button>
          )}
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
            {filtered.length} of {files.length}
          </span>
        </div>

        <div style={tableWrap}>
          <div style={tableHead}>
            <div style={{ ...col, flex: '0 0 120px' }}>TYPE</div>
            <div style={{ ...col, flex: '0 0 260px' }}>FILE</div>
            <div style={{ ...col, flex: '1 1 auto' }}>SUMMARY</div>
            <div style={{ ...col, flex: '0 0 110px' }}>UPDATED</div>
          </div>
          {filtered.map(f => {
            const isOpen = expanded === f.fileName
            const color = TYPE_COLORS[f.type] ?? '#6b7280'
            return (
              <Fragment key={f.fileName}>
                <div
                  style={{ ...tableRow, cursor: 'pointer', background: isOpen ? 'rgba(255,255,255,0.03)' : 'transparent' }}
                  onClick={() => setExpanded(isOpen ? null : f.fileName)}
                >
                  <div style={{ ...cell, flex: '0 0 120px' }}>
                    <span style={{
                      display: 'inline-block', padding: '3px 8px',
                      fontFamily: "'Space Grotesk', sans-serif", fontSize: 9, letterSpacing: '0.05em',
                      textTransform: 'uppercase', color,
                      border: `1px solid ${color}40`, background: `${color}14`,
                    }}>{f.type}</span>
                  </div>
                  <div style={{ ...cell, flex: '0 0 260px', color: '#e8e8ed' }}>
                    <div>{f.name}</div>
                    <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.35)', marginTop: 2 }}>{f.fileName}</div>
                  </div>
                  <div style={{ ...cell, flex: '1 1 auto', color: 'rgba(255,255,255,0.65)', fontSize: 12 }}>
                    {f.summary ?? f.content.slice(0, 120).replace(/\n/g, ' ')}
                  </div>
                  <div style={{ ...cell, flex: '0 0 110px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, color: 'rgba(255,255,255,0.4)' }}>
                    {new Date(f.updatedAt).toLocaleDateString()}
                  </div>
                </div>
                {isOpen && (
                  <div style={expandedPanel}>
                    {f.type === 'campaign' && briefs.length > 0 && (
                      <div style={briefSection}>
                        <p style={overline}>GOOGLE ADS BRIEFS</p>
                        <div style={briefList}>
                          {briefs.map(b => (
                            <div key={b.briefId} style={briefRow}>
                              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                                <div style={{ color: '#e8e8ed', fontSize: 13 }}>{b.briefId}</div>
                                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)', marginTop: 2 }}>
                                  Customer {b.customerId} · {b.campaignCount} campaigns · {b.adGroupCount} ad groups · {b.keywordCount} keywords · {b.adCount} ads
                                </div>
                              </div>
                              <button style={applyBtn} onClick={() => setActiveBrief(b)}>APPLY</button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    <p style={overline}>CONTENT</p>
                    <pre style={contentPre}>{f.content}</pre>
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>
      </div>
      {activeBrief && (
        <BriefApplyPanel brief={activeBrief} onClose={() => setActiveBrief(null)} />
      )}
    </div>
  )
}

const briefSection: CSSProperties = { marginBottom: 16, padding: 12, background: 'rgba(255,255,255,0.06)', backdropFilter: 'blur(8px)', border: '1px solid rgba(255,255,255,0.22)' }
const briefList: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }
const briefRow: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, padding: '8px 10px', background: 'rgba(255,255,255,0.04)', backdropFilter: 'blur(6px)', border: '1px solid rgba(255,255,255,0.10)' }
const applyBtn: CSSProperties = { background: 'rgba(255,255,255,0.14)', color: '#fff', border: 'none', padding: '6px 12px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', flex: '0 0 auto' }

const page: CSSProperties = { flex: 1, overflowY: 'auto', background: 'transparent' }
const container: CSSProperties = { maxWidth: 1400, margin: '0 auto', padding: 24 }
const loadingBox: CSSProperties = { padding: 40, color: 'rgba(255,255,255,0.5)', textAlign: 'center' }
const header: CSSProperties = { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 24 }
const overline: CSSProperties = { fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, color: 'rgba(255,255,255,0.25)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }
const h1: CSSProperties = { fontSize: 32, fontWeight: 'bold', color: '#e8e8ed', letterSpacing: '-0.03em', margin: '6px 0 0 0' }
const h2: CSSProperties = { fontSize: 24, fontWeight: 600, color: '#e8e8ed', letterSpacing: '-0.02em', margin: '6px 0 0 0' }
const summaryGrid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12, marginBottom: 20 }
const summaryBlock: CSSProperties = { border: '1px solid rgba(255,255,255,0.10)', background: 'rgba(255,255,255,0.04)', backdropFilter: 'blur(6px)', padding: 14 }
const filterRow: CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, padding: '10px 14px', border: '1px solid rgba(255,255,255,0.10)', background: 'rgba(255,255,255,0.04)', backdropFilter: 'blur(6px)' }
const searchInput: CSSProperties = { flex: '0 1 400px', background: 'rgba(255,255,255,0.06)', color: '#e8e8ed', border: '1px solid rgba(255,255,255,0.12)', padding: '6px 10px', fontSize: 12, fontFamily: 'inherit' }
const clearButton: CSSProperties = { background: 'transparent', color: '#e8e8ed', border: '1px solid rgba(255,255,255,0.2)', padding: '4px 10px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, letterSpacing: '0.05em', textTransform: 'uppercase', cursor: 'pointer' }
const tableWrap: CSSProperties = { border: '1px solid rgba(255,255,255,0.10)', background: 'rgba(255,255,255,0.04)', backdropFilter: 'blur(8px)' }
const tableHead: CSSProperties = { display: 'flex', gap: 12, padding: '12px 14px', borderBottom: '1px solid rgba(255,255,255,0.06)', background: '#0f0f16' }
const tableRow: CSSProperties = { display: 'flex', gap: 12, padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.04)', alignItems: 'flex-start' }
const col: CSSProperties = { fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, color: 'rgba(255,255,255,0.3)', textTransform: 'uppercase', letterSpacing: '0.05em' }
const cell: CSSProperties = { fontSize: 12, color: 'rgba(255,255,255,0.8)', minWidth: 0 }
const expandedPanel: CSSProperties = { padding: 16, background: '#0f0f16', borderBottom: '1px solid rgba(255,255,255,0.04)' }
const contentPre: CSSProperties = { marginTop: 10, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#e8e8ed', fontSize: 12, lineHeight: 1.6, fontFamily: 'inherit' }
