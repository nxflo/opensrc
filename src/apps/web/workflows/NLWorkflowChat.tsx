import { useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { workflowApi, type WorkflowRun, type WorkflowSummary } from './api.js'

// Plain-English workflow builder. Describe what you want; we generate a
// read-only workflow (single agent, or a short multi-step pipeline when
// NXFLO_NL_MULTI_NODE_WORKFLOWS is on), save it, then run it inline and show
// the result right here. On-brand chrome (warm container + clay primary).

const panel: CSSProperties = {
  background: 'var(--aw-bg-container)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-md)',
  padding: 18,
  marginBottom: 24,
}
const title: CSSProperties = {
  fontSize: 16,
  fontWeight: 600,
  color: 'var(--aw-text-strong)',
  margin: '6px 0 4px',
}
const hint: CSSProperties = { fontSize: 12.5, color: 'var(--aw-text-secondary)', lineHeight: 1.5 }
const textareaStyle: CSSProperties = {
  width: '100%',
  height: 'auto',
  minHeight: 74,
  padding: '10px 12px',
  marginTop: 12,
  resize: 'vertical',
  lineHeight: 1.5,
}
const card: CSSProperties = {
  marginTop: 14,
  padding: 14,
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-sm)',
}
const stepRow: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 10,
  padding: '7px 0',
  borderTop: '1px solid var(--aw-line)',
  fontSize: 13,
}
const outputBox: CSSProperties = {
  marginTop: 10,
  padding: '10px 12px',
  background: 'var(--aw-bg-body)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-sm)',
  fontFamily: 'var(--aw-mono)',
  fontSize: 12,
  color: 'var(--aw-text)',
  whiteSpace: 'pre-wrap',
  maxHeight: 280,
  overflow: 'auto',
  lineHeight: 1.55,
}

function triggerLabel(w: WorkflowSummary): string {
  const t = w.nodes.find(n => n.type.endsWith('_trigger'))
  if (t?.type === 'schedule_trigger') {
    const cron = typeof t.data?.cron === 'string' ? t.data.cron : ''
    return `Scheduled${cron ? ` · ${cron}` : ''}`
  }
  return 'Manual · run on demand'
}

interface StepView { kind: string; detail: string }

function stepViews(w: WorkflowSummary): StepView[] {
  return w.nodes
    .filter(n => !n.type.endsWith('_trigger'))
    .map((n): StepView => {
      if (n.type === 'agent_call') {
        return { kind: 'Agent', detail: String(n.data.agentType ?? 'agent') }
      }
      if (n.type === 'tool') {
        return { kind: 'Tool', detail: String(n.data.tool ?? '') }
      }
      if (n.type === 'filter') {
        return { kind: 'Filter', detail: String(n.data.expression ?? '') }
      }
      if (n.type === 'branch') {
        return { kind: 'Branch', detail: `if ${String(n.data.expression ?? '')}` }
      }
      return { kind: n.type, detail: '' }
    })
}

function runPillClass(status: WorkflowRun['status']): string {
  if (status === 'success') return 'ed-pill ed-pill-jade'
  if (status === 'failed' || status === 'cancelled') return 'ed-pill ed-pill-rust'
  return 'ed-pill ed-pill-signal'
}

// The run route awaits executeWorkflow, so the returned run is terminal with
// nodeOutputs populated. The "answer" is the LAST agent step's text (or a tool's
// content if there is no agent output yet).
function resultText(run: WorkflowRun, w: WorkflowSummary): string {
  let best = ''
  for (const n of w.nodes) {
    const out = run.nodeOutputs?.[n.id]
    if (!out || typeof out !== 'object') continue
    const o = out as Record<string, unknown>
    if (n.type === 'agent_call' && typeof o.text === 'string' && o.text.trim()) best = o.text
    else if (n.type === 'tool' && !best && typeof o.content === 'string' && o.content.trim()) best = o.content
  }
  return best
}

export function NLWorkflowChat({ onCreated }: { onCreated?: () => void }) {
  const navigate = useNavigate()
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failures, setFailures] = useState<string[]>([])
  const [result, setResult] = useState<{ workflow: WorkflowSummary; summary: string } | null>(null)
  const [running, setRunning] = useState(false)
  const [run, setRun] = useState<WorkflowRun | null>(null)
  const [runError, setRunError] = useState<string | null>(null)

  async function build() {
    const text = prompt.trim()
    if (!text) return
    setBusy(true); setError(null); setFailures([]); setResult(null); setRun(null); setRunError(null)
    try {
      const res = await workflowApi.createFromPrompt(text)
      setResult(res)
      onCreated?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not build that workflow.'
      setError(msg)
      const m = msg.match(/failures?:?\s*(\[.*\])/i)
      if (m) { try { setFailures(JSON.parse(m[1])) } catch { /* ignore */ } }
    } finally {
      setBusy(false)
    }
  }

  async function runNow() {
    if (!result) return
    setRunning(true); setRun(null); setRunError(null)
    try {
      const res = await workflowApi.run(result.workflow.id, { trigger: 'manual' })
      setRun(res.run)
      onCreated?.()
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Could not run it.')
    } finally {
      setRunning(false)
    }
  }

  const scheduled = result?.workflow.nodes.some(n => n.type === 'schedule_trigger') ?? false
  const answer = result && run ? resultText(run, result.workflow) : ''

  return (
    <section style={panel}>
      <div className="ed-eyebrow">Plain English</div>
      <h3 style={title}>Set up a workflow by describing it</h3>
      <p style={hint}>Tell me what you want done and how often. I&rsquo;ll build it, run it here, and show you the result.</p>
      <textarea
        className="ed-input"
        style={textareaStyle}
        placeholder={'e.g. "Every morning, pull yesterday\'s new leads and summarize the hottest ones" — or — "Research what competitors are running on Meta this week"'}
        value={prompt}
        disabled={busy}
        onChange={e => setPrompt(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void build() }}
      />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="ed-btn ed-btn-signal"
          style={{ opacity: busy || !prompt.trim() ? 0.5 : 1 }}
          disabled={busy || !prompt.trim()}
          onClick={() => void build()}
        >
          {busy ? 'Building…' : 'Build it'}
        </button>
        <span style={hint}>Read-only job — writes stay locked. ⌘↵ to build.</span>
      </div>

      {error && (
        <div style={{ ...card, borderLeft: '2px solid var(--aw-status-error)' }}>
          <div style={{ fontSize: 13, color: 'var(--aw-status-error)' }}>{error}</div>
          {failures.length > 0 && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--aw-text-secondary)' }}>
              {failures.map(f => <li key={f}>{f}</li>)}
            </ul>
          )}
        </div>
      )}

      {result && (
        <div style={card}>
          <div style={{ fontSize: 13.5, color: 'var(--aw-text)', marginBottom: 10, lineHeight: 1.5 }}>{result.summary}</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--aw-text-strong)' }}>{result.workflow.name}</div>
          <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', marginTop: 2 }}>{triggerLabel(result.workflow)}</div>

          <div style={{ marginTop: 12 }}>
            {stepViews(result.workflow).map((s, i) => (
              <div key={`${s.kind}-${s.detail}-${i}`} style={stepRow}>
                <span className="ed-tag" style={{ flexShrink: 0 }}>{s.kind}</span>
                <span style={{ color: 'var(--aw-text)', fontFamily: 'var(--aw-mono)', fontSize: 12, wordBreak: 'break-word' }}>{s.detail}</span>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ed-btn ed-btn-signal"
              style={{ opacity: running ? 0.5 : 1 }}
              disabled={running}
              onClick={() => void runNow()}
            >
              {running ? 'Running…' : 'Run it now'}
            </button>
            <button type="button" className="ed-btn ed-btn-ghost" onClick={() => navigate(`/workflows/${result.workflow.id}`)}>
              Open in builder
            </button>
            {scheduled && (
              <span style={{ ...hint, color: 'var(--aw-status-info)' }}>● Active — also runs automatically on schedule.</span>
            )}
          </div>

          {runError && <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--aw-status-error)' }}>{runError}</div>}

          {run && (
            <div style={{ marginTop: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span className={runPillClass(run.status)}>{run.status}</span>
                {run.trace && <span style={hint}>{run.trace.filter(t => !t.nodeType.endsWith('_trigger')).length} steps ran</span>}
              </div>
              {run.error && <div style={{ fontSize: 12.5, color: 'var(--aw-status-error)', marginBottom: 8 }}>{run.error}</div>}
              {answer
                ? <div style={outputBox}>{answer}</div>
                : run.status === 'success' && <div style={hint}>Ran clean — no text output to show.</div>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
