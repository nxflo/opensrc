import React, { useEffect, useMemo, useState } from 'react'
import { getAdminToken } from './tokenStorage.js'

type HealthPayload = {
  status?: string
  timestamp?: string
  startedAt?: string
  uptimeMs?: number
  database?: {
    ok?: boolean
    latencyMs?: number
    error?: string
    status?: string
  }
}

type WebSocketSnapshot = {
  totalConnections?: number
  activeConnections?: number
  totalMessages?: number
  rateLimitedMessages?: number
  errors?: number
}

type PostgresSnapshot = {
  ok?: boolean
  status?: string
  latencyMs?: number
  error?: string
}

type MetricsPayload = {
  startedAt?: string
  uptimeMs?: number
  totalRequests?: number
  totalLatencyMs?: number
  maxLatencyMs?: number
  averageLatencyMs?: number
  byStatus?: Record<string, number>
  byMethod?: Record<string, number>
  byPath?: Record<string, number>
  errors4xx?: number
  errors5xx?: number
  rateLimitHits?: number
  websocket?: WebSocketSnapshot
  postgres?: PostgresSnapshot
}

type MetricsApiResponse = {
  metrics?: MetricsPayload
  postgres?: PostgresSnapshot
  startedAt?: string
  uptimeMs?: number
  totalRequests?: number
  totalLatencyMs?: number
  maxLatencyMs?: number
  averageLatencyMs?: number
  byStatus?: Record<string, number>
  byMethod?: Record<string, number>
  byPath?: Record<string, number>
  errors4xx?: number
  errors5xx?: number
  rateLimitHits?: number
  websocket?: WebSocketSnapshot
}

type MonitoringSnapshot = {
  health: HealthPayload | null
  metrics: MetricsPayload | null
  loading: boolean
  error: string | null
  lastUpdated: string | null
}

function formatDuration(ms?: number) {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return 'n/a'
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const secs = totalSeconds % 60
  const mins = minutes % 60
  const hrs = hours % 24
  if (days > 0) return `${days}d ${hrs}h ${mins}m ${secs}s`
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`
  if (minutes > 0) return `${minutes}m ${secs}s`
  return `${secs}s`
}

function clampValue(value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, value)
}

const TONE_STYLES = {
  bad: {
    border: '1px solid var(--red-bg)',
    color: 'var(--red)',
    background: 'var(--red-bg)',
  },
  warn: {
    border: '1px solid rgba(216, 203, 158, 0.35)',
    color: 'var(--yellow)',
    background: 'rgba(216, 203, 158, 0.16)',
  },
  neutral: {
    border: '1px solid rgba(159, 199, 173, 0.35)',
    color: 'var(--green)',
    background: 'var(--green-bg)',
  },
} as const

function monitoringRefreshLabel(snapshot: MonitoringSnapshot): string {
  if (snapshot.loading) return 'Updating…'
  if (snapshot.error) return 'Refresh failed'
  return 'Live (10s)'
}

function formatPostgresStatus(snapshot: MonitoringSnapshot): string {
  const database = snapshot.health?.database ?? snapshot.metrics?.postgres
  if (!database) return 'n/a'

  const status = database.ok ? 'ok' : 'degraded'
  if (typeof database.latencyMs !== 'number') return status
  return `${status} (${database.latencyMs.toFixed(0)}ms)`
}

function requestErrorColor(rate: number): string {
  if (rate > 5) return 'var(--red)'
  if (rate > 1) return 'var(--yellow)'
  return 'var(--green)'
}

function MetricCard({ title, children, tone = 'neutral' }: { title: string; children: React.ReactNode; tone?: 'neutral' | 'warn' | 'bad' }) {
  const toneStyle = TONE_STYLES[tone]
  return (
    <section style={{ border: `1px solid var(--border)`, background: 'rgba(10, 12, 16, 0.66)', borderRadius: 12, padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
        <h2 style={{ fontSize: 13, color: 'rgba(255,255,255,0.78)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{title}</h2>
        <span
          className={`status-pill ${tone}`}
          style={{
            textTransform: 'uppercase',
            fontSize: 10,
            letterSpacing: '0.08em',
            padding: '3px 8px',
            borderRadius: 999,
            border: toneStyle.border,
            color: toneStyle.color,
            background: toneStyle.background,
          }}
        >
          {tone.toUpperCase()}
        </span>
      </div>
      <div style={{ display: 'grid', gap: 10 }}>{children}</div>
    </section>
  )
}

function KeyValue({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 2 }}>
      <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{label}</span>
      <span style={{ color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 15 }}>{value}</span>
    </div>
  )
}

export function MonitoringDashboard() {
  const [snapshot, setSnapshot] = useState<MonitoringSnapshot>({
    health: null,
    metrics: null,
    loading: true,
    error: null,
    lastUpdated: null,
  })

  const authHeaders = useMemo(() => {
    const token = getAdminToken()
    return token ? { Authorization: `Bearer ${token}` } : undefined
  }, [])

  const fetchHealth = async (signal: AbortSignal) => {
    const [healthRes, metricsRes] = await Promise.all([
      fetch('/health', { signal }).then(res => ({ type: 'health', res })),
      fetch('/api/metrics', { signal, headers: authHeaders }).then(res => ({ type: 'metrics', res })),
    ])

    const result: Pick<MonitoringSnapshot, 'health' | 'metrics'> = { health: null, metrics: null }

    if (healthRes.res.ok) {
      result.health = await healthRes.res.json() as HealthPayload
    } else if (healthRes.res.status === 401 || healthRes.res.status === 403) {
      throw new Error('health endpoint unauthorized')
    } else {
      throw new Error(`health endpoint failed (${healthRes.res.status})`)
    }

    if (metricsRes.res.ok) {
      const payload = await metricsRes.res.json() as MetricsApiResponse
      result.metrics = payload.metrics ?? {
        ...payload,
        postgres: payload.postgres,
      }
    } else if (metricsRes.res.status === 401 || metricsRes.res.status === 403) {
      throw new Error('metrics endpoint unauthorized (admin token required)')
    } else {
      throw new Error(`metrics endpoint failed (${metricsRes.res.status})`)
    }

    return result
  }

  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setInterval> | undefined

    async function load() {
      if (stop) return
      try {
        setSnapshot(prev => ({ ...prev, loading: true, error: null }))
        const controller = new AbortController()
        const data = await fetchHealth(controller.signal)
        if (stop) return
        setSnapshot({
          health: data.health,
          metrics: data.metrics,
          loading: false,
          error: null,
          lastUpdated: new Date().toISOString(),
        })
      } catch (e) {
        if (stop) return
        if ((e as DOMException).name === 'AbortError') return
        setSnapshot(prev => ({ ...prev, loading: false, error: (e as Error).message || 'Failed to load monitoring data' }))
      }
    }

    void load()
    timer = setInterval(() => {
      if (!stop) void load()
    }, 10000)

    return () => {
      stop = true
      if (timer) clearInterval(timer)
    }
  }, [fetchHealth])

  const systemState = (() => {
    const status = snapshot.health?.status ?? 'unknown'
    const isOk = status === 'ok' || status === 'healthy'
    const dbOk = snapshot.health?.database?.ok ?? snapshot.metrics?.postgres?.ok
    if (!isOk || dbOk === false) return 'bad'
    if (snapshot.metrics && (snapshot.metrics.errors5xx ?? 0) > 5) return 'warn'
    return 'neutral'
  })()

  const requestErrRate = clampValue(snapshot.metrics ? ((snapshot.metrics.errors5xx ?? 0) / Math.max(1, snapshot.metrics.totalRequests ?? 1)) * 100 : undefined)
  const ws = snapshot.metrics?.websocket
  const byStatus = snapshot.metrics?.byStatus ?? {}
  const byMethod = snapshot.metrics?.byMethod ?? {}

  return (
    <div style={{ minHeight: '100%', color: 'var(--text)', padding: 24, display: 'grid', gap: 14 }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <div>
          <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase' }}>Operations</p>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 28, letterSpacing: '-0.04em' }}>Monitoring</h1>
          <p style={{ color: 'var(--text-dim)', fontSize: 12, marginTop: 4 }}>
            Health and runtime telemetry for <span className="brand-wordmark">nxflo</span> App service
          </p>
        </div>
        <div style={{ display: 'grid', justifyItems: 'end', gap: 4, fontSize: 11, color: 'var(--text-dim)' }}>
          <span>Last updated: {snapshot.lastUpdated ?? '—'}</span>
          <span>{monitoringRefreshLabel(snapshot)}</span>
        </div>
      </header>

      {snapshot.error && (
        <div style={{ padding: 12, border: '1px solid rgba(217, 156, 165, 0.45)', background: 'rgba(217, 156, 165, 0.14)', color: 'var(--red)', borderRadius: 12 }}>
          {snapshot.error}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(240px, 1fr))', gap: 12 }}>
        <MetricCard title="Service health" tone={systemState}>
          <KeyValue label="Overall status" value={(snapshot.health?.status ?? 'unknown').toString()} />
          <KeyValue label="Uptime" value={formatDuration(snapshot.health?.uptimeMs)} />
          <KeyValue
            label="Postgres"
            value={formatPostgresStatus(snapshot)}
          />
          <KeyValue label="Timestamp" value={snapshot.health?.timestamp ?? 'n/a'} />
        </MetricCard>
        <MetricCard title="Request volume" tone="neutral">
          <KeyValue label="Total requests" value={clampValue(snapshot.metrics?.totalRequests).toLocaleString()} />
          <KeyValue label="Avg latency" value={`${Math.round(clampValue(snapshot.metrics?.averageLatencyMs)).toLocaleString()} ms`} />
          <KeyValue label="Max latency" value={`${Math.round(clampValue(snapshot.metrics?.maxLatencyMs)).toLocaleString()} ms`} />
          <KeyValue label="4xx / 5xx" value={`${clampValue(snapshot.metrics?.errors4xx)} / ${clampValue(snapshot.metrics?.errors5xx)}`} />
          <KeyValue label="Rate-limit hits" value={clampValue(snapshot.metrics?.rateLimitHits).toLocaleString()} />
        </MetricCard>
        <MetricCard title="WebSocket" tone="neutral">
          <KeyValue label="Active" value={clampValue(ws?.activeConnections).toLocaleString()} />
          <KeyValue label="Total connections" value={clampValue(ws?.totalConnections).toLocaleString()} />
          <KeyValue label="Messages" value={clampValue(ws?.totalMessages).toLocaleString()} />
          <KeyValue label="Rate-limited msgs" value={clampValue(ws?.rateLimitedMessages).toLocaleString()} />
          <KeyValue label="Errors" value={clampValue(ws?.errors).toLocaleString()} />
        </MetricCard>
      </div>

      <MetricCard title="Traffic signal" tone={requestErrRate > 1 ? 'warn' : 'neutral'}>
        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
            <span style={{ color: 'var(--text-dim)' }}>5xx error rate</span>
            <span style={{ color: requestErrRate > 1 ? 'var(--yellow)' : 'var(--text)' }}>{requestErrRate.toFixed(2)}%</span>
          </div>
          <div style={{ width: '100%', height: 8, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${Math.min(100, requestErrRate)}%`,
                height: '100%',
                background: requestErrorColor(requestErrRate),
                transition: 'width 0.2s ease',
              }}
            />
          </div>
          <div style={{ color: 'var(--text-sub)', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, marginTop: 4 }}>
            <span>Top status:</span>
            <span>{Object.entries(byStatus).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'n/a'}</span>
          </div>
          <div style={{ color: 'var(--text-sub)', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            <span>Top methods:</span>
            <span>{Object.entries(byMethod).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'n/a'}</span>
          </div>
        </div>
      </MetricCard>

      <MetricCard title="Path breakdown (top 8)" tone="neutral">
        <div style={{ display: 'grid', gap: 8 }}>
          {Object.entries(snapshot.metrics?.byPath ?? {}).length === 0
            ? <p style={{ color: 'var(--text-dim)', fontSize: 11 }}>No request path data yet.</p>
            : Object.entries(snapshot.metrics?.byPath ?? {})
              .sort((a, b) => b[1] - a[1])
              .slice(0, 8)
              .map(([path, count]) => (
                <div key={path} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10 }}>
                  <span style={{ color: 'var(--text)' }}>{path}</span>
                  <span style={{ color: 'var(--text-sub)', fontFamily: 'var(--font-mono)' }}>{count}</span>
                </div>
              ))}
        </div>
      </MetricCard>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-sub)', fontSize: 12 }}>
        <a href="/admin" style={{ color: 'var(--text-dim)' }}>Back to Admin</a>
        <a href="/" style={{ color: 'var(--text-dim)' }}>Back to Chat</a>
      </div>
    </div>
  )
}
