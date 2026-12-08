import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { workflowApi, type WorkflowSummary, type WorkflowRun } from '../workflows/api.js'

interface WorkflowsPanelProps {
  workflows: WorkflowSummary[]
  loading: boolean
  error: string | null
}

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'never'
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

export function WorkflowsPanel({ workflows, loading, error }: WorkflowsPanelProps) {
  const navigate = useNavigate()
  const [filter, setFilter] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [runs, setRuns] = useState<WorkflowRun[]>([])
  const [runsLoading, setRunsLoading] = useState(false)

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return workflows
    return workflows.filter(w =>
      w.name.toLowerCase().includes(q) ||
      (w.description ?? '').toLowerCase().includes(q),
    )
  }, [workflows, filter])

  const selected = useMemo(
    () => workflows.find(w => w.id === selectedId) ?? null,
    [workflows, selectedId],
  )

  useEffect(() => {
    if (!selectedId) { setRuns([]); return }
    let cancelled = false
    setRunsLoading(true)
    void (async () => {
      try {
        const { runs } = await workflowApi.runs(selectedId, 12)
        if (!cancelled) setRuns(runs)
      } catch {
        if (!cancelled) setRuns([])
      } finally {
        if (!cancelled) setRunsLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [selectedId])

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ed-filter-bar">
          <input
            className="ed-input"
            placeholder="Search workflows by name…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span className="ed-meta">
            <span className="ed-num">{filtered.length}</span> of <span className="ed-num">{workflows.length}</span>
          </span>
          <span style={{ flex: 1 }} />
          <button className="ed-btn ed-btn-signal" onClick={() => navigate('/workflows')}>
            New workflow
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
              <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No workflows</div>
              <div className="title">{workflows.length === 0 ? 'You haven\'t built one yet.' : 'No matches.'}</div>
              <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)' }}>
                Workflows wire triggers, tools, and agents into reusable automations.
              </div>
              {workflows.length === 0 && (
                <button className="ed-btn ed-btn-signal" onClick={() => navigate('/workflows')} style={{ marginTop: 8 }}>
                  Open the builder
                </button>
              )}
            </div>
          )}
          {filtered.length > 0 && (
            <table className="ed-table">
              <thead>
                <tr>
                  <th>Workflow</th>
                  <th style={{ width: 90 }}>Status</th>
                  <th style={{ width: 90, textAlign: 'right' }}>Nodes</th>
                  <th style={{ width: 90, textAlign: 'right' }}>Edges</th>
                  <th style={{ width: 120, textAlign: 'right' }}>Last run</th>
                  <th style={{ width: 120, textAlign: 'right' }}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(wf => (
                  <tr
                    key={wf.id}
                    className={selectedId === wf.id ? 'is-selected' : undefined}
                    onClick={() => setSelectedId(prev => prev === wf.id ? null : wf.id)}
                  >
                    <td>
                      <div style={{ fontWeight: 500 }}>{wf.name}</div>
                      {wf.description && (
                        <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginTop: 3 }}>
                          {wf.description}
                        </div>
                      )}
                    </td>
                    <td>
                      {wf.enabled ? (
                        <span className="ed-pill ed-pill-jade">ENABLED</span>
                      ) : (
                        <span className="ed-pill ed-pill-mute">PAUSED</span>
                      )}
                    </td>
                    <td className="num">{wf.nodes.length}</td>
                    <td className="num">{wf.edges.length}</td>
                    <td className="time" style={{ textAlign: 'right' }}>{timeAgo(wf.lastRunAt)}</td>
                    <td className="time" style={{ textAlign: 'right' }}>{timeAgo(wf.updatedAt)}</td>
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
            <div className="ed-eyebrow">WORKFLOW</div>
            <div className="ed-display-2">{selected.name}</div>
            {selected.description && (
              <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)' }}>{selected.description}</div>
            )}
          </div>
          <div className="ed-detail-body">
            <dl className="ed-kv">
              <dt>Status</dt>
              <dd>{selected.enabled ? <span className="ed-pill ed-pill-jade">ENABLED</span> : <span className="ed-pill ed-pill-mute">PAUSED</span>}</dd>
              <dt>Nodes</dt>
              <dd>{selected.nodes.length}</dd>
              <dt>Edges</dt>
              <dd>{selected.edges.length}</dd>
              <dt>Last run</dt>
              <dd>{selected.lastRunAt ? new Date(selected.lastRunAt).toLocaleString() : 'never'}</dd>
              <dt>Next run</dt>
              <dd>{selected.nextRunAt ? new Date(selected.nextRunAt).toLocaleString() : '—'}</dd>
              <dt>Policy</dt>
              <dd>{selected.lastValidatedPolicyVersion ?? 'unvalidated'}</dd>
              <dt>Policy issues</dt>
              <dd>{selected.lastPolicyFailures?.length ? selected.lastPolicyFailures[0] : 'none'}</dd>
              <dt>Created</dt>
              <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
            </dl>

            <div>
              <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Recent runs</div>
              {runsLoading ? (
                <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)' }}>Loading…</div>
              ) : runs.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)' }}>No runs yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {runs.map(r => (
                    <div key={r.id} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '6px 0', borderBottom: '1px solid var(--aw-line)',
                      fontSize: 11,
                    }}>
                      <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span className={
                          r.status === 'success' ? 'ed-pill ed-pill-jade' :
                          r.status === 'failed' ? 'ed-pill ed-pill-rust' :
                          r.status === 'cancelled' ? 'ed-pill' :
                          'ed-pill ed-pill-signal'
                        }>{r.status.toUpperCase()}</span>
                        <span className="ed-tag">{r.trigger}</span>
                        <span className="ed-tag">{r.policyVersion ?? 'unvalidated'}</span>
                      </span>
                      <span style={{ fontFamily: 'var(--aw-mono)', color: 'var(--aw-text-secondary)' }}>
                        {timeAgo(r.startedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
              <button className="ed-btn" onClick={() => navigate(`/workflows/${selected.id}`)}>
                Open in builder
              </button>
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
