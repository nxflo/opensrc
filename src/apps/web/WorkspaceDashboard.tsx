import React, { useEffect, useMemo, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from './contexts/AuthContext.js'
import { useSession } from './contexts/SessionContext.js'
import { useWebSocketContext } from './contexts/WebSocketContext.js'
import type { SessionMeta } from './types.js'
import { BrandName } from './components/BrandName.js'

type WorkspaceStatusPayload = {
  onboarded?: boolean
  client?: string
  displayName?: string
  role?: string
  permissions?: string[]
  billing?: {
    status?: string
    configured?: { enabled?: boolean }
  }
}

type IntegrationRow = {
  slug: string
  label: string
  description: string
  statusEndpoint: string
  connectPath: string
  connected: boolean | null
}

type MetaMetrics = {
  spend: number | null
  impressions: number | null
  reach: number | null
  clicks: number | null
  ctr: number | null
  cpc: number | null
  cpm: number | null
  frequency: number | null
}

type MetaMetricsPayload = {
  connected?: boolean
  datePreset?: string
  adAccount?: {
    id: string
    name: string
    currency: string
    status: number
  } | null
  metrics?: MetaMetrics | null
  message?: string
}

type AdSenseSummary = {
  earnings: number
  clicks: number
  impressions: number
  currency: string
  rows: Array<{ cells: Array<{ value?: string }> }>
}

type AdSenseEarningsPayload = {
  connected?: boolean
  dateRange?: string
  account?: { id: string; displayName: string; state?: string } | null
  summary?: AdSenseSummary | null
  message?: string
}

const META_METRICS_ENDPOINT = '/api/integrations/meta/metrics?datePreset=last_7d'
const ADSENSE_EARNINGS_ENDPOINT = '/api/integrations/google/adsense/earnings?dateRange=LAST_30_DAYS'

const INTEGRATIONS: Omit<IntegrationRow, 'connected'>[] = [
  { slug: 'google-apps', label: 'Google Apps', description: 'Calendar, Gmail, Drive, Docs, Sheets', statusEndpoint: '/api/integrations/google/apps/status', connectPath: '/api/integrations/google/apps/connect' },
  { slug: 'google-cloud', label: 'Google Cloud', description: 'Project bootstrap and DNS automation', statusEndpoint: '/api/integrations/google/cloud/status', connectPath: '/api/integrations/google/cloud/connect' },
  { slug: 'google-ads', label: 'Google Ads', description: 'Search, display, and campaign analytics', statusEndpoint: '/api/integrations/google-ads/status', connectPath: '/api/integrations/google-ads/connect' },
  { slug: 'meta', label: 'Meta Ads', description: 'Facebook and Instagram campaigns', statusEndpoint: '/api/integrations/meta/status', connectPath: '/api/integrations/meta/connect' },
  { slug: 'tiktok', label: 'TikTok Ads', description: 'Ad account and campaign performance', statusEndpoint: '/api/integrations/tiktok/status', connectPath: '/api/integrations/tiktok/connect' },
  { slug: 'pinterest', label: 'Pinterest Ads', description: 'Pin campaign metrics and trends', statusEndpoint: '/api/integrations/pinterest/status', connectPath: '/api/integrations/pinterest/connect' },
  { slug: 'linkedin', label: 'LinkedIn Ads', description: 'B2B funnel and ad account insights', statusEndpoint: '/api/integrations/linkedin/status', connectPath: '/api/integrations/linkedin/connect' },
  { slug: 'snapchat', label: 'Snapchat Ads', description: 'Campaign metrics and creative performance', statusEndpoint: '/api/integrations/snapchat/status', connectPath: '/api/integrations/snapchat/connect' },
]

interface SidebarProps {
  displayName: string
  activeSession: string | null
  sessions: SessionMeta[]
  connected: boolean
  onSelectSession(session: SessionMeta): void
  onNewSession(): void
}

function Sidebar({ displayName, activeSession, sessions, connected, onSelectSession, onNewSession }: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="sidebar-logo">
          <span className="brand-wordmark">nxflo</span><span style={{ color: 'var(--accent)' }}>.ai</span> <span>/ <BrandName value={displayName} /></span>
        </div>
        <button className="btn sidebar-new-chat" onClick={onNewSession}>+ New Chat</button>
      </div>

      {sessions.length > 0 && (
        <div className="sidebar-section" style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div className="sidebar-label">Chats</div>
          <div className="sessions-list">
            {sessions.map(s => (
              <div key={s.id} className={`session-item ${s.id === activeSession ? 'active' : ''}`} onClick={() => onSelectSession(s)}>
                <span className="preview">{s.lastPrompt ?? `Session ${s.id.slice(0, 8)}`}</span>
                <span className="date">{new Date(s.createdAt).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ padding: '10px 14px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <div className={`conn-dot ${connected ? 'connected' : 'error'}`} />
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{connected ? 'connected' : 'disconnected'}</span>
      </div>
    </aside>
  )
}

function statusTone(ok: boolean): React.CSSProperties {
  if (ok) {
    return { color: 'var(--green)', background: 'var(--green-bg)', border: '1px solid rgba(159, 199, 173, 0.35)' }
  }
  return { color: 'var(--yellow)', background: 'rgba(216, 203, 158, 0.16)', border: '1px solid rgba(216, 203, 158, 0.35)' }
}

function formatMetricCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString()
}

function formatMetricPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value.toFixed(2)}%`
}

function formatMetricCurrency(value: number | null | undefined, currency: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 2,
    }).format(value)
  } catch {
    return `$${value.toFixed(2)}`
  }
}

function formatMetricFrequency(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toFixed(2)
}

export function WorkspaceDashboard() {
  const navigate = useNavigate()
  const { session, isLoading } = useAuth()
  const { sessions, activeSessionId, createSession, loadSession } = useSession()
  const { connected: wsConnected } = useWebSocketContext()

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatusPayload | null>(null)
  const [integrations, setIntegrations] = useState<IntegrationRow[]>(
    INTEGRATIONS.map(row => ({ ...row, connected: null })),
  )
  const [metaMetrics, setMetaMetrics] = useState<MetaMetricsPayload | null>(null)
  const [metaMetricsError, setMetaMetricsError] = useState<string | null>(null)
  const [adsense, setAdsense] = useState<AdSenseEarningsPayload | null>(null)
  const [adsenseError, setAdsenseError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<string | null>(null)

  useEffect(() => {
    if (!session) return
    let closed = false
    let activeController: AbortController | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    async function refresh() {
      if (closed) return
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      try {
        setLoading(true)
        setError(null)

        const [status, integrationRows, metaResult, adsenseResult] = await Promise.all([
          (async () => {
            const statusRes = await fetch('/api/workspace/status', { signal: controller.signal })
            if (!statusRes.ok) {
              throw new Error(`Workspace status failed (${statusRes.status})`)
            }
            return statusRes.json() as Promise<WorkspaceStatusPayload>
          })(),
          Promise.all(
            INTEGRATIONS.map(async row => {
              try {
                const res = await fetch(row.statusEndpoint, { signal: controller.signal })
                if (!res.ok) return { ...row, connected: false }
                const payload = await res.json() as { connected?: boolean }
                return { ...row, connected: payload.connected === true }
              } catch {
                return { ...row, connected: false }
              }
            }),
          ),
          (async () => {
            try {
              const res = await fetch(META_METRICS_ENDPOINT, { signal: controller.signal })
              if (!res.ok) {
                return {
                  data: null as MetaMetricsPayload | null,
                  error: `Meta metrics unavailable (${res.status})`,
                }
              }
              const payload = await res.json() as MetaMetricsPayload
              return { data: payload, error: null }
            } catch {
              return {
                data: null as MetaMetricsPayload | null,
                error: 'Meta metrics unavailable',
              }
            }
          })(),
          (async () => {
            try {
              const res = await fetch(ADSENSE_EARNINGS_ENDPOINT, { signal: controller.signal })
              if (!res.ok) {
                return {
                  data: null as AdSenseEarningsPayload | null,
                  error: res.status === 401 || res.status === 403 ? null : `AdSense unavailable (${res.status})`,
                }
              }
              const payload = await res.json() as AdSenseEarningsPayload
              return { data: payload, error: null }
            } catch {
              return { data: null as AdSenseEarningsPayload | null, error: null }
            }
          })(),
        ])

        if (closed || controller.signal.aborted) return
        setWorkspaceStatus(status)
        setIntegrations(integrationRows)
        setMetaMetrics(metaResult.data)
        setMetaMetricsError(metaResult.error)
        setAdsense(adsenseResult.data)
        setAdsenseError(adsenseResult.error)
        setLastUpdated(new Date().toISOString())
      } catch (err) {
        if (closed || (err instanceof DOMException && err.name === 'AbortError')) return
        setError(err instanceof Error ? err.message : 'Failed to load dashboard data.')
      } finally {
        if (activeController === controller) activeController = null
        if (!closed) setLoading(false)
        if (!closed) {
          timer = setTimeout(() => {
            void refresh()
          }, 20_000)
        }
      }
    }

    void refresh()

    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      activeController?.abort()
      activeController = null
    }
  }, [session])

  const connectedIntegrations = useMemo(
    () => integrations.filter(row => row.connected === true).length,
    [integrations],
  )
  const metaIntegrationTemplate = INTEGRATIONS.find(row => row.slug === 'meta')
  const metaIntegration = useMemo(
    () => integrations.find(row => row.slug === 'meta') ?? null,
    [integrations],
  )
  const metaCurrency = metaMetrics?.adAccount?.currency ?? 'USD'
  const metaConnected = metaMetrics?.connected === true || metaIntegration?.connected === true

  if (isLoading) return <div className="no-client">Loading…</div>
  if (!session) return <Navigate to="/login" replace />
  if (!session.onboarded) return <Navigate to="/onboarding" replace />

  function handleSelectSession(meta: SessionMeta) {
    loadSession(meta.id)
    navigate('/chat')
  }

  function handleNewSession() {
    createSession()
    navigate('/chat')
  }

  function openConnect(row: Pick<IntegrationRow, 'connectPath'>) {
    const returnTo = `${window.location.origin}${window.location.pathname}`
    window.open(`${row.connectPath}?returnTo=${encodeURIComponent(returnTo)}`, '_blank', 'noopener,noreferrer')
  }

  function openMetaConnect() {
    if (!metaIntegrationTemplate) return
    openConnect(metaIntegrationTemplate)
  }

  return (
    // Strip legacy `<div className="layout">` + nested `<Sidebar>` chrome —
    // AppShell already provides the sidebar/layout. Rendering them again
    // produced a nested 100vh grid with two sidebars on /analytics.
    <main style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0, background: 'transparent' }}>
        <header className="main-header">
          <div className="header-left">
            <span className="client-name">Dashboard</span>
            <span className="header-hint">workspace performance</span>
          </div>
        </header>

        <div style={{ flex: 1, overflowY: 'auto', padding: 24 }}>
          <div style={{ width: 'min(100%, 1120px)', margin: '0 auto', display: 'grid', gap: 14 }}>
            {error && (
              <div style={{ padding: 12, border: '1px solid rgba(217, 156, 165, 0.45)', background: 'rgba(217, 156, 165, 0.14)', color: 'var(--red)', borderRadius: 12 }}>
                {error}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <section style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--bg2)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Workspace</div>
                <div style={{ marginTop: 8, fontSize: 20, color: 'var(--text)' }}>
                  <BrandName value={workspaceStatus?.displayName ?? session.displayName} />
                </div>
                <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-sub)' }}>{workspaceStatus?.client ?? session.client}</div>
              </section>
              <section style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--bg2)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>WebSocket</div>
                <div style={{ marginTop: 8 }}>
                  <span style={{ ...statusTone(wsConnected), padding: '4px 8px', borderRadius: 999, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {wsConnected ? 'Connected' : 'Disconnected'}
                  </span>
                </div>
              </section>
              <section style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--bg2)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Billing</div>
                <div style={{ marginTop: 8, fontSize: 20, color: 'var(--text)', borderLeft: '2px solid var(--aw-orange-glow)', paddingLeft: 10, fontVariantNumeric: 'tabular-nums' }}>{workspaceStatus?.billing?.status ?? 'none'}</div>
                <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-sub)' }}>
                  {workspaceStatus?.billing?.configured?.enabled ? 'Configured' : 'Not configured'}
                </div>
              </section>
              <section style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--bg2)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Connected Integrations</div>
                <div style={{ marginTop: 8, fontSize: 20, color: 'var(--text)', borderLeft: '2px solid var(--aw-orange-glow)', paddingLeft: 10, fontVariantNumeric: 'tabular-nums' }}>{connectedIntegrations} / {integrations.length}</div>
                <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-sub)' }}>{loading ? 'Refreshing…' : `Updated ${lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : '—'}`}</div>
              </section>
            </div>

            <section style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 16, background: 'var(--bg2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <h2 style={{ fontSize: 14, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Integrations</h2>
                <button className="btn btn-subtle" onClick={() => navigate('/integrations')}>Manage</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
                {integrations.map(row => (
                  <div key={row.slug} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, background: 'var(--surface)', backdropFilter: 'blur(var(--blur-md))', display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ color: 'var(--text)', fontSize: 13 }}>{row.label}</div>
                      <div style={{ color: 'var(--text-sub)', fontSize: 11, marginTop: 4 }}>{row.description}</div>
                      <div style={{ marginTop: 8 }}>
                        <span style={{ ...statusTone(row.connected === true), padding: '2px 8px', borderRadius: 999, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                          {row.connected ? 'Connected' : 'Not Connected'}
                        </span>
                      </div>
                    </div>
                    <button className="btn" onClick={() => openConnect(row)}>{row.connected ? 'Reconnect' : 'Connect'}</button>
                  </div>
                ))}
              </div>
            </section>

            <section style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', background: 'rgba(255,255,255,0.04)', backdropFilter: 'blur(8px)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <h2 style={{ fontSize: 14, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Performance Analytics</h2>
                <a href="/chat" style={{ color: 'var(--text-dim)', fontSize: 11, textDecoration: 'none' }}>Return to Chat</a>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 10, padding: 12 }}>
                <div style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface)', backdropFilter: 'blur(var(--blur-md))', padding: 12, display: 'grid', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div>
                      <div style={{ color: 'var(--text)', fontSize: 13, fontWeight: 600 }}>Meta Ads Snapshot</div>
                      <div style={{ color: 'var(--text-sub)', fontSize: 11, marginTop: 2 }}>Last 7 days</div>
                    </div>
                    <span style={{ ...statusTone(metaConnected), padding: '2px 8px', borderRadius: 999, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      {metaConnected ? 'Connected' : 'Not Connected'}
                    </span>
                  </div>

                  {metaMetrics?.adAccount && (
                    <div style={{ fontSize: 11, color: 'var(--text-sub)' }}>
                      Account: <span style={{ color: 'var(--text)' }}>{metaMetrics.adAccount.name}</span> ({metaMetrics.adAccount.id})
                    </div>
                  )}

                  {metaMetricsError && (
                    <div style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid rgba(216, 203, 158, 0.35)', background: 'rgba(216, 203, 158, 0.12)', color: 'var(--yellow)', fontSize: 11 }}>
                      {metaMetricsError}
                    </div>
                  )}

                  {!metaMetricsError && !metaConnected && (
                    <div style={{ fontSize: 11, color: 'var(--text-sub)' }}>
                      Connect Meta Ads to show spend, impressions, CTR, and CPC in this workspace dashboard.
                    </div>
                  )}

                  {!metaMetricsError && metaConnected && metaMetrics?.metrics && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(120px, 1fr))', gap: 8 }}>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Spend</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCurrency(metaMetrics.metrics.spend, metaCurrency)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Impressions</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCount(metaMetrics.metrics.impressions)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Reach</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCount(metaMetrics.metrics.reach)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Clicks</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCount(metaMetrics.metrics.clicks)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>CTR</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricPercent(metaMetrics.metrics.ctr)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>CPC</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCurrency(metaMetrics.metrics.cpc, metaCurrency)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>CPM</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricCurrency(metaMetrics.metrics.cpm, metaCurrency)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Frequency</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{formatMetricFrequency(metaMetrics.metrics.frequency)}</div>
                      </div>
                    </div>
                  )}

                  {!metaMetricsError && metaConnected && !metaMetrics?.metrics && (
                    <div style={{ fontSize: 11, color: 'var(--text-sub)' }}>
                      {metaMetrics?.message ?? 'No metrics are available for this date range yet.'}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    {metaConnected && (
                      <button className="btn" onClick={() => navigate('/analytics/meta')} style={{ background: 'rgba(255,255,255,0.06)', color: '#d9dde5', border: '1px solid rgba(255,255,255,0.22)' }}>
                        Live View
                      </button>
                    )}
                    <button className="btn btn-subtle" onClick={openMetaConnect}>
                      {metaConnected ? 'Reconnect Meta' : 'Connect Meta'}
                    </button>
                  </div>
                </div>

                <div style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface)', backdropFilter: 'blur(var(--blur-md))', padding: 12, display: 'grid', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div>
                      <div style={{ color: 'var(--text)', fontSize: 13, fontWeight: 600 }}>AdSense Earnings</div>
                      <div style={{ color: 'var(--text-sub)', fontSize: 11, marginTop: 2 }}>Last 30 days</div>
                    </div>
                    <span style={{ ...statusTone(adsense?.connected === true), padding: '2px 8px', borderRadius: 999, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      {adsense?.connected ? 'Connected' : 'Not Connected'}
                    </span>
                  </div>

                  {adsense?.account && (
                    <div style={{ fontSize: 11, color: 'var(--text-sub)' }}>
                      Account: <span style={{ color: 'var(--text)' }}>{adsense.account.displayName}</span>{adsense.account.state ? ` — ${adsense.account.state}` : ''}
                    </div>
                  )}

                  {adsenseError && (
                    <div style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid rgba(216, 203, 158, 0.35)', background: 'rgba(216, 203, 158, 0.12)', color: 'var(--yellow)', fontSize: 11 }}>
                      {adsenseError}
                    </div>
                  )}

                  {!adsenseError && !adsense?.connected && (
                    <div style={{ fontSize: 11, color: 'var(--text-sub)' }}>
                      Connect Google Apps with the AdSense scope to show earnings, clicks, and impressions here.
                    </div>
                  )}

                  {!adsenseError && adsense?.connected && adsense?.summary && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(90px, 1fr))', gap: 8 }}>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Earnings</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{new Intl.NumberFormat('en-US', { style: 'currency', currency: adsense.summary.currency, maximumFractionDigits: 2 }).format(adsense.summary.earnings)}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Clicks</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{adsense.summary.clicks.toLocaleString()}</div>
                      </div>
                      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Impressions</div>
                        <div style={{ marginTop: 4, fontSize: 15, color: 'var(--text)' }}>{adsense.summary.impressions.toLocaleString()}</div>
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button className="btn btn-subtle" onClick={() => { window.location.href = '/api/integrations/google/apps/connect?apps=adsense' }}>
                      {adsense?.connected ? 'Reconnect AdSense' : 'Connect AdSense'}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>
  )
}
