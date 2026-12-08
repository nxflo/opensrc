import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { workflowApi, type WorkflowSummary } from './api.js'
import { WorkflowResultsInbox } from './WorkflowResultsInbox.js'
import { NLWorkflowChat } from './NLWorkflowChat.js'
import { WORKFLOW_TEMPLATES, cloneWorkflowTemplate, type WorkflowTemplate } from './workflowTemplates.js'

const SCHEDULED_AGENT_TYPES = [
  { value: 'general', label: 'General' },
  { value: 'researcher', label: 'Researcher' },
  { value: 'analyst', label: 'Analyst' },
  { value: 'copywriter', label: 'Copywriter' },
  { value: 'ops_engineer', label: 'Ops engineer' },
  { value: 'revops_analyst', label: 'RevOps analyst' },
] as const

export function WorkflowList() {
  const navigate = useNavigate()
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [agentName, setAgentName] = useState('Daily agent job')
  const [agentPrompt, setAgentPrompt] = useState('')
  const [agentCron, setAgentCron] = useState('0 9 * * *')
  const [agentType, setAgentType] = useState('researcher')
  const [agentBudget, setAgentBudget] = useState('0.25')
  const [agentEnabled, setAgentEnabled] = useState(false)
  const [creatingAgent, setCreatingAgent] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { workflows } = await workflowApi.list()
        if (!cancelled) setWorkflows(workflows)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load workflows')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  async function createFromTemplate(template: WorkflowTemplate) {
    setCreating(true)
    setError(null)
    try {
      const draft = cloneWorkflowTemplate(template)
      const { workflow } = await workflowApi.create({
        name: draft.name,
        description: draft.description,
        nodes: draft.nodes,
        edges: draft.edges,
        enabled: draft.enabled,
      })
      navigate(`/workflows/${workflow.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workflow')
      setCreating(false)
    }
  }

  async function createScheduledAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = agentName.trim()
    const prompt = agentPrompt.trim()
    const cron = agentCron.trim()
    const budgetCeilingUsd = Number(agentBudget)
    if (!name || !prompt || !cron) {
      setError('Name, prompt, and cron are required.')
      return
    }
    if (!Number.isFinite(budgetCeilingUsd) || budgetCeilingUsd < 0.01 || budgetCeilingUsd > 25) {
      setError('Budget ceiling must be between $0.01 and $25.00.')
      return
    }

    setCreatingAgent(true)
    setError(null)
    try {
      const { workflow } = await workflowApi.createScheduledAgent({
        name,
        prompt,
        cron,
        agentType,
        enabled: agentEnabled,
        toolMode: 'read_only',
        budgetCeilingUsd,
      })
      navigate(`/workflows/${workflow.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create scheduled agent')
      setCreatingAgent(false)
    }
  }

  async function remove(id: string) {
    if (!confirm('Delete this workflow? This cannot be undone.')) return
    try {
      await workflowApi.remove(id)
      setWorkflows(prev => prev.filter(w => w.id !== id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete')
    }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', width: '100%', color: 'var(--aw-text)' }}>
      <div style={{ padding: 32, maxWidth: 1100, margin: '0 auto' }}>
        <div style={{ marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 16, marginBottom: 10 }}>
            <div>
              <div className="ed-eyebrow">Automations</div>
              <h1 style={{ fontSize: 21, fontWeight: 600, color: 'var(--aw-text-strong)', margin: '4px 0 0', fontFamily: 'var(--aw-font)' }}>
                Workflows
              </h1>
            </div>
            <button type="button" className="ed-btn ed-btn-ghost" style={{ flexShrink: 0 }} onClick={() => navigate('/workflows/new')}>
              + New routine
            </button>
          </div>
          <p style={{ fontSize: 13, color: 'var(--aw-text-secondary)', lineHeight: 1.55, margin: 0, maxWidth: 760 }}>
            A workflow is a reusable automation. The fastest way in: describe what you want below and I&rsquo;ll build it.
            Or pick a recipe, then test it from Run History before turning on scheduled or webhook traffic.
          </p>
        </div>

        {error && (
          <div style={{ ...cardStyle, borderLeft: '2px solid var(--aw-status-error)', marginBottom: 16 }}>
            <div style={{ fontSize: 13, color: 'var(--aw-status-error)' }}>{error}</div>
          </div>
        )}

        {loading && (
          <div style={{ padding: 24, color: 'var(--aw-text-secondary)', fontSize: 13 }}>Loading workflows…</div>
        )}

        {/* Hero: describe-it builder */}
        <NLWorkflowChat onCreated={() => {
          void (async () => {
            try {
              const { workflows } = await workflowApi.list()
              setWorkflows(workflows)
            } catch {
              // List refresh is best-effort; the workflow was still created.
            }
          })()
        }} />

        <WorkflowResultsInbox />

        {/* Scheduled agent quick form */}
        <form onSubmit={(event) => void createScheduledAgent(event)} style={{ ...cardStyle, marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
            <div>
              <div className="ed-eyebrow">Scheduled agent</div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--aw-text-strong)', marginTop: 4 }}>Create a cron agent job</div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--aw-text-secondary)' }}>
              <input type="checkbox" checked={agentEnabled} onChange={(event) => setAgentEnabled(event.target.checked)} />
              Enable schedule
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10, marginBottom: 10 }}>
            <input className="ed-input" value={agentName} onChange={(event) => setAgentName(event.target.value)} placeholder="Job name" style={fieldStyle} />
            <select className="ed-input" value={agentType} onChange={(event) => setAgentType(event.target.value)} style={fieldStyle}>
              {SCHEDULED_AGENT_TYPES.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <input className="ed-input" value={agentCron} onChange={(event) => setAgentCron(event.target.value)} placeholder="0 9 * * *" style={{ ...fieldStyle, fontFamily: 'var(--aw-mono)' }} />
            <input className="ed-input" value={agentBudget} onChange={(event) => setAgentBudget(event.target.value)} placeholder="0.25" inputMode="decimal" aria-label="Budget ceiling" style={fieldStyle} />
          </div>
          <textarea
            className="ed-input"
            value={agentPrompt}
            onChange={(event) => setAgentPrompt(event.target.value)}
            placeholder="What should this agent do each time the schedule fires?"
            rows={3}
            style={{ ...fieldStyle, height: 'auto', resize: 'vertical', minHeight: 72, marginBottom: 10, lineHeight: 1.5 }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', lineHeight: 1.5 }}>
              Runs with workflow-safe read-only tools and a per-run budget ceiling. Writes and shell access stay locked.
            </div>
            <button type="submit" className="ed-btn" disabled={creatingAgent} style={{ opacity: creatingAgent ? 0.55 : 1, flexShrink: 0 }}>
              {creatingAgent ? 'Creating…' : 'Create job'}
            </button>
          </div>
        </form>

        {/* Recipes */}
        <div style={{ marginBottom: 28 }}>
          <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Start with a recipe</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            {WORKFLOW_TEMPLATES.map(template => (
              <button
                key={template.id}
                type="button"
                disabled={creating}
                onClick={() => void createFromTemplate(template)}
                style={{ ...cardStyle, textAlign: 'left', cursor: creating ? 'default' : 'pointer', opacity: creating ? 0.55 : 1 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--aw-text-strong)' }}>{template.title}</div>
                  <span className="ed-tag" style={{ whiteSpace: 'nowrap' }}>{template.badge}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', lineHeight: 1.45, marginBottom: 8 }}>{template.description}</div>
                <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', opacity: 0.7, lineHeight: 1.4 }}>{template.bestFor}</div>
              </button>
            ))}
          </div>
          {creating && <div style={{ marginTop: 8, fontSize: 11, color: 'var(--aw-text-secondary)' }}>Creating workflow…</div>}
        </div>

        {!loading && workflows.length === 0 && (
          <div style={{ padding: 48, border: '1px dashed var(--aw-line)', borderRadius: 'var(--aw-radius-md)', color: 'var(--aw-text-secondary)', textAlign: 'center', fontSize: 13 }}>
            No saved workflows yet. Describe one above, or start with a recipe — the manual agent task is the safest first test.
          </div>
        )}

        {workflows.length > 0 && (
          <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Saved workflows</div>
        )}

        {workflows.map(wf => {
          const triggerCount = wf.nodes.filter(node => node.type.endsWith('_trigger')).length
          const branchCount = wf.nodes.filter(node => node.type === 'branch').length
          return (
            <div
              key={wf.id}
              style={{ ...cardStyle, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}
              onClick={() => navigate(`/workflows/${wf.id}`)}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--aw-text-strong)', marginBottom: 4 }}>{wf.name}</div>
                {wf.description && (
                  <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', marginBottom: 8, lineHeight: 1.35 }}>{wf.description}</div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className={wf.enabled ? 'ed-pill ed-pill-jade' : 'ed-pill ed-pill-mute'}>{wf.enabled ? 'enabled' : 'draft'}</span>
                  <span style={{ fontSize: 11, color: 'var(--aw-text-secondary)' }}>
                    {triggerCount} trigger{triggerCount === 1 ? '' : 's'} · {wf.nodes.length} steps · {branchCount} branch{branchCount === 1 ? '' : 'es'}
                    {wf.nextRunAt && ` · next ${new Date(wf.nextRunAt).toLocaleString()}`}
                    {wf.lastRunAt && ` · last ${new Date(wf.lastRunAt).toLocaleString()}`}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="ed-btn ed-btn-ghost"
                onClick={(e) => { e.stopPropagation(); void remove(wf.id) }}
                style={{ flexShrink: 0 }}
              >
                Delete
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const cardStyle: CSSProperties = {
  background: 'var(--aw-bg-container)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-md)',
  padding: 16,
}

const fieldStyle: CSSProperties = {
  width: '100%',
  height: 'auto',
  padding: '8px 10px',
  fontSize: 13,
}
