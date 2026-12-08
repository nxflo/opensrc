import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { workflowApi, type WorkflowResult, type WorkflowRunStatus } from './api.js'

const STATUS_OPTIONS: Array<{ value: WorkflowRunStatus | ''; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'success', label: 'Success' },
  { value: 'failed', label: 'Failed' },
  { value: 'running', label: 'Running' },
  { value: 'queued', label: 'Queued' },
  { value: 'cancelled', label: 'Cancelled' },
]

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'not finished'
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 0) return 'in future'
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function formatDuration(startedAt: string, completedAt: string | null | undefined): string {
  if (!completedAt) return 'running'
  const durationMs = Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime())
  if (durationMs < 1000) return `${durationMs}ms`
  return `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0)}s`
}

function statusPillClass(status: WorkflowRunStatus): string {
  if (status === 'success') return 'ed-pill ed-pill-jade'
  if (status === 'failed') return 'ed-pill ed-pill-rust'
  if (status === 'running' || status === 'queued') return 'ed-pill ed-pill-signal'
  return 'ed-pill ed-pill-mute'
}

function traceStatusPillClass(status: string): string {
  if (status === 'success') return 'ed-pill ed-pill-jade'
  if (status === 'failed') return 'ed-pill ed-pill-rust'
  return 'ed-pill ed-pill-mute'
}

function displayRunError(error: string): string {
  const raw = error.trim()
  const jsonCandidate = raw.replace(/^\d{3}\s+/, '')
  try {
    const parsed = JSON.parse(jsonCandidate) as { error?: { message?: unknown }; message?: unknown }
    const message = parsed.error?.message ?? parsed.message
    if (typeof message === 'string' && message.trim()) return message
  } catch {
    // Plain strings are already display-ready.
  }
  return raw
}

function outputText(value: unknown): string {
  if (value === null || value === undefined) return 'No agent output recorded for this run.'
  if (typeof value === 'string') return value
  if (typeof value === 'object' && !Array.isArray(value)) {
    const text = (value as { text?: unknown }).text
    if (typeof text === 'string' && text.trim()) return text
  }
  return JSON.stringify(value, null, 2)
}

function resultMatchesSearch(result: WorkflowResult, query: string): boolean {
  const haystack = [
    result.workflowName,
    result.status,
    result.error ?? '',
    outputText(result.agentOutput),
  ].join('\n').toLowerCase()
  return haystack.includes(query)
}

export function WorkflowResultsInbox() {
  const [results, setResults] = useState<WorkflowResult[]>([])
  const [status, setStatus] = useState<WorkflowRunStatus | null>(null)
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const { results } = await workflowApi.results({ limit: 50, status })
        if (!cancelled) setResults(results)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load scheduled results')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [status, refreshKey])

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return results
    return results.filter(result => resultMatchesSearch(result, trimmed))
  }, [results, query])

  return (
    <section style={panelStyle} aria-label="Scheduled agent results inbox">
      <div style={headerStyle}>
        <div>
          <div style={eyebrowStyle}>results</div>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Scheduled agent inbox</div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className="ed-input"
            value={status ?? ''}
            onChange={(event) => setStatus(event.target.value ? event.target.value as WorkflowRunStatus : null)}
            style={{ width: 138, height: 28, padding: '4px 8px' }}
          >
            {STATUS_OPTIONS.map(option => (
              <option key={option.value || 'all'} value={option.value}>{option.label}</option>
            ))}
          </select>
          <button className="ed-btn ed-btn-ghost" onClick={() => setRefreshKey(key => key + 1)} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) auto', gap: 10, marginBottom: 10 }}>
        <input
          className="ed-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search result output..."
          style={{ minWidth: 0 }}
        />
        <span className="ed-meta" style={{ alignSelf: 'center' }}>
          <span className="ed-num">{filtered.length}</span> of <span className="ed-num">{results.length}</span>
        </span>
      </div>

      {error && (
        <div style={{ color: 'var(--aw-status-error)', fontSize: 12, padding: '8px 0' }}>
          {error}
        </div>
      )}

      {!error && !loading && filtered.length === 0 && (
        <div style={{ color: 'var(--aw-text-secondary)', fontSize: 12, padding: '12px 0' }}>
          No scheduled agent results yet.
        </div>
      )}

      {!error && filtered.length > 0 && (
        <div style={{ border: '1px solid var(--aw-line)', maxHeight: 360, overflowY: 'auto' }}>
          {filtered.map(result => (
            <ResultRow
              key={result.id}
              result={result}
              expanded={expandedId === result.id}
              onToggle={() => setExpandedId(expandedId === result.id ? null : result.id)}
            />
          ))}
        </div>
      )}

      {loading && (
        <div style={{ color: 'var(--aw-text-secondary)', fontSize: 12, padding: '12px 0' }}>
          Loading scheduled results...
        </div>
      )}
    </section>
  )
}

function ResultRow({ result, expanded, onToggle }: {
  result: WorkflowResult
  expanded: boolean
  onToggle: () => void
}) {
  return (
    <div style={{ borderBottom: '1px solid var(--aw-line)' }}>
      <button type="button" onClick={onToggle} style={rowButtonStyle}>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
            <span className={statusPillClass(result.status)}>{result.status.toUpperCase()}</span>
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {result.workflowName}
            </span>
          </span>
          <span style={{ color: 'var(--aw-text-secondary)', fontSize: 11 }}>
            {new Date(result.startedAt).toLocaleString()} - {formatDuration(result.startedAt, result.completedAt)}
            {result.traceSummary.length > 0 ? ` - ${result.traceSummary.length} steps` : ''}
          </span>
        </span>
        <span style={{ color: 'var(--aw-text-secondary)', fontFamily: 'var(--aw-mono)', fontSize: 11, flexShrink: 0 }}>
          {timeAgo(result.startedAt)}
        </span>
      </button>

      {result.error && (
        <div style={{ color: 'var(--aw-status-error)', fontSize: 11, padding: '0 12px 8px', overflowWrap: 'anywhere' }}>
          {displayRunError(result.error)}
        </div>
      )}

      {expanded && (
        <div style={{ padding: '0 12px 12px', display: 'grid', gap: 10 }}>
          <TraceSummary result={result} />
          <div>
            <div style={eyebrowStyle}>agent output</div>
            <pre style={outputStyle}>{outputText(result.agentOutput)}</pre>
          </div>
        </div>
      )}
    </div>
  )
}

function TraceSummary({ result }: { result: WorkflowResult }) {
  if (result.traceSummary.length === 0) {
    return <div style={{ color: 'var(--aw-text-secondary)', fontSize: 11 }}>No trace summary recorded.</div>
  }
  return (
    <div>
      <div style={eyebrowStyle}>trace</div>
      <div style={{ display: 'grid', gap: 4 }}>
        {result.traceSummary.map(step => (
          <div key={`${result.id}-${step.nodeId}-${step.label}`} style={traceStepStyle}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {step.label}
            </span>
            <span className="ed-tag">{step.nodeType}</span>
            <span className={traceStatusPillClass(step.status)}>
              {step.status.toUpperCase()}
            </span>
            {typeof step.durationMs === 'number' && (
              <span style={{ color: 'var(--aw-text-secondary)', fontFamily: 'var(--aw-mono)' }}>{step.durationMs}ms</span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

const panelStyle: CSSProperties = {
  border: '1px solid rgba(159,199,173,0.18)',
  background: 'rgba(159,199,173,0.028)',
  padding: 16,
  marginBottom: 24,
}

const headerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  marginBottom: 12,
}

const eyebrowStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--aw-text-secondary)',
  fontFamily: 'var(--aw-font)',
  letterSpacing: 0,
  textTransform: 'uppercase',
  marginBottom: 4,
}

const rowButtonStyle: CSSProperties = {
  width: '100%',
  border: 0,
  background: 'transparent',
  color: 'var(--aw-text)',
  cursor: 'pointer',
  display: 'flex',
  justifyContent: 'space-between',
  gap: 12,
  padding: 12,
  textAlign: 'left',
}

const outputStyle: CSSProperties = {
  margin: 0,
  maxHeight: 180,
  overflow: 'auto',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  background: 'rgba(5,5,7,0.72)',
  border: '1px solid var(--aw-line)',
  color: 'var(--aw-text)',
  padding: 10,
  fontSize: 11,
  lineHeight: 1.45,
}

const traceStepStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(120px, 1fr) auto auto auto',
  gap: 8,
  alignItems: 'center',
  fontSize: 11,
  padding: '6px 0',
  borderBottom: '1px solid var(--aw-line)',
}
