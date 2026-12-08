import { useEffect, useState } from 'react'
import { workflowApi, type WorkflowRun, type WorkflowRunTraceStep } from './api.js'

interface RunHistoryProps {
  workflowId: string
  refreshKey: number
}

function statusPillClass(status: WorkflowRun['status']): string {
  if (status === 'success') return 'ed-pill ed-pill-jade'
  if (status === 'failed') return 'ed-pill ed-pill-rust'
  if (status === 'running' || status === 'queued') return 'ed-pill ed-pill-signal'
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

function formatPolicyVersion(version: string | null | undefined): string {
  return version?.trim() || 'unvalidated'
}

function rerunActionLabel(status: WorkflowRun['status'], working: boolean): string {
  if (working) return 'Working...'
  return status === 'running' ? 'Cancel' : 'Retry'
}

export function RunHistory({ workflowId, refreshKey }: RunHistoryProps) {
  const [runs, setRuns] = useState<WorkflowRun[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [rerunningId, setRerunningId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadRuns(() => cancelled)
    return () => { cancelled = true }
  }, [workflowId, refreshKey])

  async function loadRuns(isCancelled = () => false) {
    setLoading(true)
    try {
      const { runs } = await workflowApi.runs(workflowId, 20)
      if (!isCancelled()) setRuns(runs)
    } catch {
      if (!isCancelled()) setRuns([])
    } finally {
      if (!isCancelled()) setLoading(false)
    }
  }

  async function rerun(run: WorkflowRun) {
    setRerunningId(run.id)
    try {
      const { run: nextRun } = await workflowApi.run(workflowId, {
        trigger: run.trigger,
        triggerData: run.triggerData,
        idempotencyKey: run.idempotencyKey ?? undefined,
      })
      setExpanded(nextRun.id)
      await loadRuns()
    } finally {
      setRerunningId(null)
    }
  }

  async function cancelRun(run: WorkflowRun) {
    setRerunningId(run.id)
    try {
      await workflowApi.cancelRun(workflowId, run.id)
      await loadRuns()
    } finally {
      setRerunningId(null)
    }
  }

  return (
    <div className="workflow-run-history" style={{
      borderTop: '1px solid var(--aw-line)',
      backgroundColor: 'var(--aw-bg-container)',
      maxHeight: '240px',
      overflowY: 'auto',
    }}>
      <div className="ed-eyebrow" style={{
        padding: '8px 16px',
        fontSize: '10px',
        position: 'sticky',
        top: 0,
        backgroundColor: 'var(--aw-bg-header)',
        borderBottom: '1px solid var(--aw-line)',
      }}>
        Recent Runs {loading && '…'}
      </div>

      {!loading && runs.length === 0 && (
        <div style={{ padding: '16px', fontSize: '11px', color: 'var(--aw-text-secondary)' }}>
          No runs yet. Click <strong>Run</strong> to test this workflow.
        </div>
      )}

      {runs.map(run => {
        const trace = run.trace ?? []
        const durationMs = run.completedAt
          ? Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())
          : null
        return (
        <div
          key={run.id}
          className="workflow-run-entry"
          style={{
            borderBottom: '1px solid var(--aw-line)',
            fontSize: '11px',
          }}
        >
          <button
            type="button"
            className="workflow-run-summary"
            onClick={() => setExpanded(expanded === run.id ? null : run.id)}
            style={{
              width: '100%',
              background: 'transparent',
              border: 0,
              color: 'inherit',
              padding: '8px 16px',
              textAlign: 'left',
              cursor: 'pointer',
              font: 'inherit',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={statusPillClass(run.status)}>
                  {run.status}
                </span>
                <span className="ed-tag">{run.trigger}</span>
                {trace.length > 0 && (
                  <span style={{ color: 'var(--aw-text-secondary)', fontSize: '9px' }}>
                    {trace.length} steps
                  </span>
                )}
                <span style={{ color: 'var(--aw-text-secondary)', fontSize: '9px' }}>
                  policy {formatPolicyVersion(run.policyVersion)}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                {durationMs !== null && (
                  <span style={{ color: 'var(--aw-text-secondary)', fontFamily: 'var(--aw-mono)', fontSize: '10px' }}>{formatDuration(durationMs)}</span>
                )}
                <span style={{ color: 'var(--aw-text-secondary)', fontFamily: 'var(--aw-mono)', fontSize: '10px' }}>
                  {new Date(run.startedAt).toLocaleTimeString()}
                </span>
              </div>
            </div>
            {run.error && (
              <div style={{ color: 'var(--aw-status-error)', marginTop: '4px', fontSize: '10px', overflowWrap: 'anywhere', lineHeight: 1.45 }}>
                {displayRunError(run.error)}
              </div>
            )}
          </button>
          {expanded === run.id && (
            <div style={{ padding: '2px 16px 12px', display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <div className="ed-eyebrow" style={{ fontSize: 10 }}>
                  Run trace
                </div>
                <button
                  type="button"
                  onClick={() => run.status === 'running' ? void cancelRun(run) : void rerun(run)}
                  disabled={rerunningId === run.id}
                  className="ed-btn"
                  style={{
                    height: 22,
                    fontSize: 10,
                    color: run.status === 'running' ? 'var(--aw-status-error)' : undefined,
                  }}
                >
                  {rerunActionLabel(run.status, rerunningId === run.id)}
                </button>
              </div>

              <TraceBlock title="Trigger payload" value={run.triggerData} />
              {(run.policyFailures?.length ?? 0) > 0 && (
                <TraceBlock title="Policy failures" value={run.policyFailures} />
              )}
              {trace.length > 0 ? (
                <div style={{ display: 'grid', gap: 8 }}>
                  {trace.map(step => <TraceStep key={step.id} step={step} />)}
                </div>
              ) : (
                <TraceBlock title="Outputs" value={run.nodeOutputs} />
              )}
            </div>
          )}
        </div>
        )
      })}
    </div>
  )
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

function statusPillClassForStep(status: WorkflowRunTraceStep['status']): string {
  if (status === 'success') return 'ed-pill ed-pill-jade'
  if (status === 'failed') return 'ed-pill ed-pill-rust'
  if (status === 'stopped') return 'ed-pill ed-pill-signal'
  return 'ed-pill ed-pill-mute'
}

function TraceStep({ step }: { step: WorkflowRunTraceStep }) {
  return (
    <div style={{
      border: '1px solid var(--aw-line)',
      background: 'var(--aw-bg-input)',
      borderRadius: 'var(--aw-radius-sm)',
      padding: 10,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
        <div>
          <div style={{ color: 'var(--aw-text-strong)', fontSize: 12, fontWeight: 600 }}>{step.label}</div>
          <div style={{ color: 'var(--aw-text-secondary)', fontSize: 10, fontFamily: 'var(--aw-mono)', marginTop: 2 }}>
            {step.nodeType} · {step.nodeId}
            {step.attemptCount ? ` · attempt ${step.attemptCount}` : ''}
            {step.reusedIdempotencyResult ? ' · reused' : ''}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
          <span className={statusPillClassForStep(step.status)} style={{ fontSize: 10 }}>
            {step.status}{step.handle ? `:${step.handle}` : ''}
          </span>
          {typeof step.durationMs === 'number' && (
            <div style={{ color: 'var(--aw-text-secondary)', fontFamily: 'var(--aw-mono)', fontSize: 10 }}>{formatDuration(step.durationMs)}</div>
          )}
        </div>
      </div>
      {step.error && (
        <div style={{ color: 'var(--aw-status-error)', fontSize: 10, marginBottom: 8, overflowWrap: 'anywhere', lineHeight: 1.45 }}>
          {displayRunError(step.error)}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
        <TraceBlock title="Input" value={step.input ?? null} compact />
        <TraceBlock title="Output" value={step.output ?? null} compact />
      </div>
      {step.nextNodeIds && step.nextNodeIds.length > 0 && (
        <div style={{ color: 'var(--aw-text-secondary)', fontSize: 10, marginTop: 8 }}>
          Next: {step.nextNodeIds.join(', ')}
        </div>
      )}
    </div>
  )
}

function TraceBlock({ title, value, compact = false }: { title: string; value: unknown; compact?: boolean }) {
  return (
    <div>
      <div className="ed-eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>
        {title}
      </div>
      <pre style={{
        margin: 0,
        padding: 8,
        background: 'var(--aw-bg-body)',
        border: '1px solid var(--aw-line)',
        borderRadius: 'var(--aw-radius-sm)',
        fontFamily: 'var(--aw-mono)',
        fontSize: 10,
        lineHeight: 1.45,
        overflow: 'auto',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
        maxHeight: compact ? 150 : 210,
        color: 'var(--aw-text)',
      }}>
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  )
}
