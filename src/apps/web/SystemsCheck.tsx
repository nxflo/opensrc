import { useEffect, useState, useCallback, useRef } from 'react'

/* ─── types ──────────────────────────────────────────────────────────────── */

type SystemStatus = 'nominal' | 'degraded' | 'down' | 'unknown'

type SubsystemState = {
  id: string
  label: string
  status: SystemStatus
  latency?: number
  detail?: string
  lastCheck?: number
}

type HealthData = {
  status?: string
  uptimeMs?: number
  timestamp?: string
  startedAt?: string
  database?: { ok?: boolean; latencyMs?: number; error?: string }
}

type MetricsData = {
  totalRequests?: number
  averageLatencyMs?: number
  maxLatencyMs?: number
  errors4xx?: number
  errors5xx?: number
  rateLimitHits?: number
  websocket?: {
    activeConnections?: number
    totalConnections?: number
    totalMessages?: number
    rateLimitedMessages?: number
    errors?: number
  }
  postgres?: { ok?: boolean; latencyMs?: number; error?: string }
  byStatus?: Record<string, number>
}

type IntegrationStatus = { connected: boolean | null; error?: string }

/* ─── constants ──────────────────────────────────────────────────────────── */

const POLL_MS = 8000
const INTEGRATIONS = [
  { id: 'google-apps', label: 'Google Apps', endpoint: '/api/integrations/google/apps/status' },
  { id: 'meta', label: 'Meta Ads', endpoint: '/api/integrations/meta/status' },
  { id: 'google-ads', label: 'Google Ads', endpoint: '/api/integrations/google-ads/status' },
  { id: 'tiktok', label: 'TikTok', endpoint: '/api/integrations/tiktok/status' },
  { id: 'pinterest', label: 'Pinterest', endpoint: '/api/integrations/pinterest/status' },
  { id: 'linkedin', label: 'LinkedIn', endpoint: '/api/integrations/linkedin/status' },
  { id: 'snapchat', label: 'Snapchat', endpoint: '/api/integrations/snapchat/status' },
  { id: 'stripe', label: 'Stripe', endpoint: '/api/billing/status' },
] as const

const CSRF = { 'X-NXFLO-CSRF': '1' }

/* ─── helpers ────────────────────────────────────────────────────────────── */

function uptime(ms?: number): string {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return '--'
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${sec}s`
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
}

function num(v: unknown): number {
  return typeof v === 'number' && !Number.isNaN(v) ? Math.max(0, v) : 0
}

function statusOf(ok: boolean | undefined | null): SystemStatus {
  if (ok === true) return 'nominal'
  if (ok === false) return 'down'
  return 'unknown'
}

function overallStatus(systems: SubsystemState[]): SystemStatus {
  if (systems.some(s => s.status === 'down')) return 'down'
  if (systems.some(s => s.status === 'degraded')) return 'degraded'
  if (systems.every(s => s.status === 'nominal')) return 'nominal'
  return 'unknown'
}

const STATUS_COLOR: Record<SystemStatus, string> = {
  nominal: '#34d399',
  degraded: '#f59e0b',
  down: '#ef4444',
  unknown: '#6b7280',
}

const STATUS_BORDER: Record<SystemStatus, string> = {
  nominal: 'rgba(52,211,153,0.25)',
  degraded: 'rgba(245,158,11,0.25)',
  down: 'rgba(239,68,68,0.25)',
  unknown: 'rgba(107,114,128,0.25)',
}

const STATUS_BACKGROUND: Record<SystemStatus, string> = {
  nominal: 'rgba(52,211,153,0.06)',
  degraded: 'rgba(245,158,11,0.06)',
  down: 'rgba(239,68,68,0.06)',
  unknown: 'rgba(107,114,128,0.06)',
}

function statusDotColor(status: SystemStatus): string {
  if (status === 'unknown') return '#374151'
  return STATUS_COLOR[status]
}

function statusDotShadow(status: SystemStatus): string {
  if (status === 'nominal') return '0 0 8px rgba(52,211,153,0.5)'
  if (status === 'down') return '0 0 8px rgba(239,68,68,0.5)'
  return 'none'
}

function statusDotAnimation(status: SystemStatus): string {
  if (status === 'nominal') return 'pulse-dot 2s ease-in-out infinite'
  if (status === 'down') return 'pulse-dot 0.8s ease-in-out infinite'
  return 'none'
}

function integrationCellBackground(connected: boolean | null): string {
  if (connected === true) return 'rgba(52,211,153,0.04)'
  if (connected === false) return 'rgba(239,68,68,0.04)'
  return 'rgba(255,255,255,0.02)'
}

function integrationCellBorder(connected: boolean | null): string {
  if (connected === true) return 'rgba(52,211,153,0.12)'
  if (connected === false) return 'rgba(239,68,68,0.12)'
  return 'rgba(255,255,255,0.04)'
}

function daemonStatus(health: HealthData | null): SystemStatus {
  if (!health) return 'unknown'
  if (health.status === 'ok' || health.status === 'healthy') return 'nominal'
  return 'degraded'
}

function websocketStatus(metrics: MetricsData | null): SystemStatus {
  if (!metrics?.websocket) return 'unknown'
  if (num(metrics.websocket.errors) > 10) return 'degraded'
  return 'nominal'
}

function apiStatus(metrics: MetricsData | null): SystemStatus {
  if (!metrics) return 'unknown'
  if (num(metrics.errors5xx) > 5) return 'degraded'
  return 'nominal'
}

function overallLabel(status: SystemStatus): string {
  if (status === 'nominal') return 'All Systems Nominal'
  if (status === 'degraded') return 'Degraded'
  if (status === 'down') return 'Outage Detected'
  return 'Checking...'
}

function errorRateColor(rate: number): string {
  if (rate > 5) return '#ef4444'
  if (rate > 1) return '#f59e0b'
  return '#34d399'
}

function postgresLatency(health: HealthData | null, metrics: MetricsData | null): string {
  const latency = health?.database?.latencyMs ?? metrics?.postgres?.latencyMs
  if (latency == null) return '--'
  return `${Math.round(latency)}ms`
}

function httpStatusColor(code: string): string {
  if (code.startsWith('5')) return '#ef4444'
  if (code.startsWith('4')) return '#f59e0b'
  if (code.startsWith('2')) return '#34d399'
  return 'rgba(255,255,255,0.35)'
}

function integrationSystemStatus(connected: boolean | null | undefined): SystemStatus {
  if (connected === true) return 'nominal'
  if (connected === false) return 'down'
  return 'unknown'
}

/* ─── styles ─────────────────────────────────────────────────────────────── */

const S = {
  page: {
    minHeight: '100vh',
    background: 'transparent',
    color: '#e8e8ed',
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', ui-monospace, monospace",
    fontSize: 13,
    padding: '0 0 80px',
    position: 'relative' as const,
    overflow: 'hidden' as const,
  },
  scanline: {
    position: 'fixed' as const,
    inset: 0,
    pointerEvents: 'none' as const,
    zIndex: 50,
    background: 'repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,0,0,0.03) 2px, rgba(0,0,0,0.03) 4px)',
    mixBlendMode: 'multiply' as const,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '20px 32px 16px',
    borderBottom: '1px solid rgba(255,255,255,0.06)',
  },
  title: {
    fontSize: 11,
    letterSpacing: '0.18em',
    textTransform: 'uppercase' as const,
    color: 'rgba(255,255,255,0.35)',
    fontWeight: 400,
  },
  overallBadge: (status: SystemStatus) => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 14px',
    fontSize: 11,
    letterSpacing: '0.14em',
    textTransform: 'uppercase' as const,
    fontWeight: 600,
    color: STATUS_COLOR[status],
    border: `1px solid ${STATUS_BORDER[status]}`,
    background: STATUS_BACKGROUND[status],
  }),
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(12, 1fr)',
    gap: 1,
    padding: '1px 32px',
    marginTop: 20,
  },
  cell: (cols: number) => ({
    gridColumn: `span ${cols}`,
    background: 'rgba(255,255,255,0.04)',
    backdropFilter: 'blur(8px)',
    border: '1px solid rgba(255,255,255,0.10)',
    padding: 20,
    position: 'relative' as const,
  }),
  cellLabel: {
    fontSize: 10,
    letterSpacing: '0.16em',
    textTransform: 'uppercase' as const,
    color: 'rgba(255,255,255,0.3)',
    marginBottom: 12,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bigNum: {
    fontSize: 36,
    fontWeight: 300,
    letterSpacing: '-0.03em',
    lineHeight: 1,
    color: '#e8e8ed',
    borderLeft: '2px solid var(--aw-orange-glow)',
    paddingLeft: 12,
    fontVariantNumeric: 'tabular-nums' as const,
  },
  unit: {
    fontSize: 13,
    color: 'rgba(255,255,255,0.25)',
    marginLeft: 6,
    fontWeight: 400,
  },
  kv: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    padding: '6px 0',
    borderBottom: '1px solid rgba(255,255,255,0.03)',
    fontSize: 12,
  },
  kvLabel: { color: 'rgba(255,255,255,0.35)' },
  kvValue: { color: '#e8e8ed', fontVariantNumeric: 'tabular-nums' as const },
  dot: (status: SystemStatus) => ({
    width: 8,
    height: 8,
    background: statusDotColor(status),
    boxShadow: statusDotShadow(status),
    display: 'inline-block',
    animation: statusDotAnimation(status),
  }),
  subsystemRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 0',
    borderBottom: '1px solid rgba(255,255,255,0.03)',
    fontSize: 12,
  },
  subsystemLabel: { flex: 1, color: 'rgba(255,255,255,0.6)' },
  subsystemLatency: { color: 'rgba(255,255,255,0.25)', fontVariantNumeric: 'tabular-nums' as const, minWidth: 60, textAlign: 'right' as const },
  subsystemStatus: (s: SystemStatus) => ({
    fontSize: 10,
    letterSpacing: '0.1em',
    textTransform: 'uppercase' as const,
    color: STATUS_COLOR[s],
    minWidth: 72,
    textAlign: 'right' as const,
  }),
  integrationGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, 1fr)',
    gap: 1,
  },
  integrationCell: (connected: boolean | null) => ({
    padding: '12px 14px',
    background: integrationCellBackground(connected),
    border: `1px solid ${integrationCellBorder(connected)}`,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 11,
  }),
  footer: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '16px 32px',
    fontSize: 11,
    color: 'rgba(255,255,255,0.2)',
    borderTop: '1px solid rgba(255,255,255,0.04)',
    marginTop: 32,
  },
} as const

/* ─── component ──────────────────────────────────────────────────────────── */

export function SystemsCheck() {
  const [health, setHealth] = useState<HealthData | null>(null)
  const [metrics, setMetrics] = useState<MetricsData | null>(null)
  const [integrations, setIntegrations] = useState<Record<string, IntegrationStatus>>({})
  const [lastPoll, setLastPoll] = useState<number>(0)
  const [pollCount, setPollCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const mountRef = useRef(true)

  const poll = useCallback(async () => {
    try {
      const [hRes, mRes] = await Promise.all([
        fetch('/health', { credentials: 'include' }),
        fetch('/api/metrics', { credentials: 'include', headers: CSRF }),
      ])

      if (hRes.ok) setHealth(await hRes.json() as HealthData)
      if (mRes.ok) {
        const raw = await mRes.json() as { metrics?: MetricsData } & MetricsData
        setMetrics(raw.metrics ?? raw)
      }

      // Integrations — fire-and-forget, don't block
      const results: Record<string, IntegrationStatus> = {}
      await Promise.allSettled(
        INTEGRATIONS.map(async (ig) => {
          try {
            const r = await fetch(ig.endpoint, { credentials: 'include', headers: CSRF })
            if (r.ok) {
              const body = await r.json() as { connected?: boolean }
              results[ig.id] = { connected: body.connected ?? null }
            } else if (r.status === 401) {
              results[ig.id] = { connected: null, error: 'auth' }
            } else {
              results[ig.id] = { connected: null }
            }
          } catch {
            results[ig.id] = { connected: null, error: 'network' }
          }
        })
      )
      if (mountRef.current) {
        setIntegrations(results)
        setLastPoll(Date.now())
        setPollCount(c => c + 1)
        setError(null)
      }
    } catch (e) {
      if (mountRef.current) setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    mountRef.current = true
    void poll()
    const t = setInterval(poll, POLL_MS)
    return () => { mountRef.current = false; clearInterval(t) }
  }, [poll])

  /* ── derived state ─── */

  const subsystems: SubsystemState[] = [
    {
      id: 'daemon',
      label: 'Daemon (Bun.serve)',
      status: daemonStatus(health),
      detail: health ? uptime(health.uptimeMs) : undefined,
    },
    {
      id: 'postgres',
      label: 'PostgreSQL (Cloud SQL)',
      status: (() => {
        const pgError = health?.database?.error ?? metrics?.postgres?.error
        if (pgError && /disabled/i.test(pgError)) return 'unknown' as SystemStatus
        return statusOf(health?.database?.ok ?? metrics?.postgres?.ok)
      })(),
      latency: health?.database?.latencyMs ?? metrics?.postgres?.latencyMs,
      detail: (() => {
        const pgError = health?.database?.error ?? metrics?.postgres?.error
        if (pgError && /disabled/i.test(pgError)) return 'disabled'
        return pgError
      })(),
    },
    {
      id: 'websocket',
      label: 'WebSocket gateway',
      status: websocketStatus(metrics),
      detail: metrics?.websocket ? `${num(metrics.websocket.activeConnections)} active` : undefined,
    },
    {
      id: 'api',
      label: 'REST API',
      status: apiStatus(metrics),
      latency: metrics?.averageLatencyMs ? Math.round(metrics.averageLatencyMs) : undefined,
      detail: metrics ? `${num(metrics.totalRequests).toLocaleString()} reqs` : undefined,
    },
  ]

  const overall = overallStatus(subsystems)
  const errRate = metrics ? (num(metrics.errors5xx) / Math.max(1, num(metrics.totalRequests))) * 100 : 0
  const connectedCount = Object.values(integrations).filter(v => v.connected === true).length
  const totalIntegrations = INTEGRATIONS.length

  return (
    <>
      <div style={S.page}>
        {/* scanline overlay */}
        <div style={S.scanline} />

        {/* ── header ─── */}
        <header style={S.header}>
          <div>
            <div style={S.title}><span className="brand-wordmark">nxflo</span> systems check</div>
            <div style={{ fontSize: 22, fontWeight: 300, letterSpacing: '-0.03em', marginTop: 4 }}>
              Infrastructure Status
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ textAlign: 'right' as const, fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>
              <div>poll #{pollCount} · {POLL_MS / 1000}s interval</div>
              <div>{lastPoll ? new Date(lastPoll).toLocaleTimeString() : '--'}</div>
            </div>
            <div style={S.overallBadge(overall)}>
              <span style={S.dot(overall)} />
              {overallLabel(overall)}
            </div>
          </div>
        </header>

        {error && (
          <div style={{ margin: '12px 32px', padding: '10px 14px', border: '1px solid rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)', color: '#ef4444', fontSize: 12 }}>
            {error}
          </div>
        )}

        {/* ── main grid ─── */}
        <div style={S.grid}>

          {/* uptime — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}>
              <span>Uptime</span>
              <span style={S.dot(subsystems[0].status)} />
            </div>
            <div style={S.bigNum}>
              {uptime(health?.uptimeMs)}
            </div>
            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.2)' }}>
              started {health?.startedAt ? new Date(health.startedAt).toLocaleDateString() : '--'}
            </div>
          </div>

          {/* request volume — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}><span>Requests</span></div>
            <div style={S.bigNum}>
              {num(metrics?.totalRequests).toLocaleString()}
            </div>
            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.2)' }}>
              since boot
            </div>
          </div>

          {/* avg latency — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}><span>Avg Latency</span></div>
            <div style={S.bigNum}>
              {Math.round(num(metrics?.averageLatencyMs))}
              <span style={S.unit}>ms</span>
            </div>
            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.2)' }}>
              max {Math.round(num(metrics?.maxLatencyMs))}ms
            </div>
          </div>

          {/* error rate — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}>
              <span>Error Rate</span>
              {errRate > 1 && <span style={{ color: '#f59e0b', fontSize: 10 }}>ELEVATED</span>}
            </div>
            <div style={{ ...S.bigNum, color: errorRateColor(errRate) }}>
              {errRate.toFixed(2)}
              <span style={S.unit}>%</span>
            </div>
            <div style={{ marginTop: 10 }}>
              <div style={{ width: '100%', height: 3, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                <div style={{
                  width: `${Math.min(100, errRate * 10)}%`,
                  height: '100%',
                  background: errorRateColor(errRate),
                  transition: 'width 0.4s ease',
                }} />
              </div>
            </div>
            <div style={{ marginTop: 8, fontSize: 11, color: 'rgba(255,255,255,0.2)' }}>
              4xx: {num(metrics?.errors4xx)} · 5xx: {num(metrics?.errors5xx)}
            </div>
          </div>

          {/* subsystems — 6 cols */}
          <div style={S.cell(6)}>
            <div style={S.cellLabel}><span>Subsystems</span></div>
            {subsystems.map(sys => (
              <div key={sys.id} style={S.subsystemRow}>
                <span style={S.dot(sys.status)} />
                <span style={S.subsystemLabel}>{sys.label}</span>
                <span style={S.subsystemLatency}>
                  {sys.latency != null ? `${sys.latency}ms` : sys.detail ?? ''}
                </span>
                <span style={S.subsystemStatus(sys.status)}>{sys.status}</span>
              </div>
            ))}
          </div>

          {/* websocket detail — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}><span>WebSocket</span></div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Active</span>
              <span style={S.kvValue}>{num(metrics?.websocket?.activeConnections)}</span>
            </div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Total conns</span>
              <span style={S.kvValue}>{num(metrics?.websocket?.totalConnections).toLocaleString()}</span>
            </div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Messages</span>
              <span style={S.kvValue}>{num(metrics?.websocket?.totalMessages).toLocaleString()}</span>
            </div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Rate limited</span>
              <span style={S.kvValue}>{num(metrics?.websocket?.rateLimitedMessages)}</span>
            </div>
            <div style={{ ...S.kv, borderBottom: 'none' }}>
              <span style={S.kvLabel}>Errors</span>
              <span style={{ ...S.kvValue, color: num(metrics?.websocket?.errors) > 0 ? '#f59e0b' : 'inherit' }}>
                {num(metrics?.websocket?.errors)}
              </span>
            </div>
          </div>

          {/* postgres detail — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}>
              <span>PostgreSQL</span>
              <span style={S.dot(statusOf(health?.database?.ok ?? metrics?.postgres?.ok))} />
            </div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Status</span>
              <span style={{ ...S.kvValue, color: (health?.database?.ok ?? metrics?.postgres?.ok) ? '#34d399' : '#ef4444' }}>
                {(health?.database?.ok ?? metrics?.postgres?.ok) ? 'connected' : 'error'}
              </span>
            </div>
            <div style={S.kv}>
              <span style={S.kvLabel}>Latency</span>
              <span style={S.kvValue}>
                {postgresLatency(health, metrics)}
              </span>
            </div>
            <div style={{ ...S.kv, borderBottom: 'none' }}>
              <span style={S.kvLabel}>Engine</span>
              <span style={{ ...S.kvValue, fontSize: 10, color: 'rgba(255,255,255,0.25)' }}>PostgreSQL</span>
            </div>
          </div>

          {/* rate limiting — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}><span>Rate Limiting</span></div>
            <div style={S.bigNum}>
              {num(metrics?.rateLimitHits)}
            </div>
            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.2)' }}>
              blocked requests
            </div>
            <div style={{ marginTop: 16, fontSize: 10, color: 'rgba(255,255,255,0.15)' }}>
              REST 60/min · WS 30/min · Login 5/min
            </div>
          </div>

          {/* HTTP status breakdown — 3 cols */}
          <div style={S.cell(3)}>
            <div style={S.cellLabel}><span>HTTP Status</span></div>
            {Object.entries(metrics?.byStatus ?? {}).length === 0
              ? <div style={{ color: 'rgba(255,255,255,0.15)', fontSize: 11 }}>No data yet</div>
              : Object.entries(metrics?.byStatus ?? {})
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 6)
                  .map(([code, count]) => (
                    <div key={code} style={S.kv}>
                      <span style={{
                        ...S.kvLabel,
                        color: httpStatusColor(code),
                      }}>{code}</span>
                      <span style={S.kvValue}>{count.toLocaleString()}</span>
                    </div>
                  ))
            }
          </div>

          {/* integrations — full 12 cols */}
          <div style={S.cell(12)}>
            <div style={S.cellLabel}>
              <span>Integrations</span>
              <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>
                {connectedCount}/{totalIntegrations} connected
              </span>
            </div>
            <div style={S.integrationGrid}>
              {INTEGRATIONS.map(ig => {
                const st = integrations[ig.id]
                return (
                  <div key={ig.id} style={S.integrationCell(st?.connected ?? null)}>
                    <span style={S.dot(integrationSystemStatus(st?.connected))} />
                    <span style={{ color: st?.connected === true ? '#e8e8ed' : 'rgba(255,255,255,0.35)' }}>
                      {ig.label}
                    </span>
                    {st?.connected === true && (
                      <span style={{ marginLeft: 'auto', fontSize: 9, color: '#34d399', letterSpacing: '0.08em', textTransform: 'uppercase' as const }}>LIVE</span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* ── footer ─── */}
        <footer style={S.footer}>
          <div>
            <a href="/admin" style={{ color: 'rgba(255,255,255,0.3)', textDecoration: 'none' }}>admin</a>
            <span style={{ margin: '0 8px' }}>·</span>
            <a href="/admin/monitoring" style={{ color: 'rgba(255,255,255,0.3)', textDecoration: 'none' }}>monitoring</a>
            <span style={{ margin: '0 8px' }}>·</span>
            <a href="/analytics" style={{ color: 'rgba(255,255,255,0.3)', textDecoration: 'none' }}>dashboard</a>
            <span style={{ margin: '0 8px' }}>·</span>
            <a href="/" style={{ color: 'rgba(255,255,255,0.3)', textDecoration: 'none' }}>chat</a>
          </div>
          <div><span className="brand-wordmark">nxflo</span> · {window.location.host}</div>
        </footer>
      </div>
    </>
  )
}
