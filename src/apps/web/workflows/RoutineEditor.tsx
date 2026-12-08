import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { workflowApi, type ConnectorInfo, type WorkflowNode, type WorkflowEdge } from './api.js'

// Single-page routine editor: Name · Instructions · trigger · Connectors /
// Behavior / Permissions tabs · Cancel/Save. On-brand chrome (warm container +
// clay primary action, editorial tokens).
//
// R1 scope: routines created here are READ-ONLY. The Permissions "allow writes"
// toggle is present but disabled until the connector-write authorization lands
// (NXFLO_ROUTINE_EXTERNAL_WRITES), and the banner says so.

const AGENT_TYPES = [
  { value: 'researcher', label: 'Researcher — research & summaries' },
  { value: 'analyst', label: 'Analyst — metrics & diagnosis' },
  { value: 'revops_analyst', label: 'RevOps — pipeline & CRM' },
  { value: 'copywriter', label: 'Copywriter — copy drafts' },
  { value: 'media_buyer', label: 'Media buyer — paid' },
  { value: 'seo_specialist', label: 'SEO specialist' },
  { value: 'lifecycle_manager', label: 'Lifecycle — email/CRM' },
  { value: 'general', label: 'General' },
] as const

type TriggerKind = 'manual' | 'daily' | 'weekdays' | 'weekly'
type TabKey = 'connectors' | 'behavior' | 'permissions'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function cronFor(kind: TriggerKind, time: string, dow: number): string | null {
  if (kind === 'manual') return null
  const [hh, mm] = time.split(':')
  const h = Number(hh)
  const m = Number(mm)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '0 9 * * *'
  if (kind === 'daily') return `${m} ${h} * * *`
  if (kind === 'weekdays') return `${m} ${h} * * 1-5`
  return `${m} ${h} * * ${dow}`
}

function triggerSummary(kind: TriggerKind, time: string, dow: number): string {
  if (kind === 'manual') return 'Runs on demand'
  let label = `every ${WEEKDAYS[dow]}`
  if (kind === 'daily') label = 'every day'
  else if (kind === 'weekdays') label = 'on weekdays'
  return `Runs ${label} at ${time}`
}

export function RoutineEditor() {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [triggerKind, setTriggerKind] = useState<TriggerKind>('daily')
  const [time, setTime] = useState('09:00')
  const [dow, setDow] = useState(1)
  const [tab, setTab] = useState<TabKey>('connectors')
  const [agentType, setAgentType] = useState('researcher')
  const [budget, setBudget] = useState('0.25')
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([])
  const [connectorsLoaded, setConnectorsLoaded] = useState(false)
  const [externalWritesEnabled, setExternalWritesEnabled] = useState(false)
  const [writesOn, setWritesOn] = useState(false)
  const [writeConnectors, setWriteConnectors] = useState<string[]>([])
  const [acknowledged, setAcknowledged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await workflowApi.connectors()
        if (!cancelled) {
          setConnectors(res.connectors)
          setExternalWritesEnabled(res.externalWritesEnabled)
        }
      } catch {
        // Non-fatal: the editor still works without the connectors list.
      } finally {
        if (!cancelled) setConnectorsLoaded(true)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const writableConnectors = connectors.filter(c => c.writeTools.length > 0)

  function toggleWriteConnector(platform: string) {
    setWriteConnectors(prev => prev.includes(platform) ? prev.filter(p => p !== platform) : [...prev, platform])
  }

  const cron = useMemo(() => cronFor(triggerKind, time, dow), [triggerKind, time, dow])
  const summary = triggerSummary(triggerKind, time, dow)

  async function save() {
    const trimmedName = name.trim()
    const trimmedInstructions = instructions.trim()
    if (!trimmedName) { setError('Name is required.'); return }
    if (!trimmedInstructions) { setError('Instructions are required.'); return }
    const budgetCeilingUsd = Number(budget)
    if (!Number.isFinite(budgetCeilingUsd) || budgetCeilingUsd < 0.01 || budgetCeilingUsd > 25) {
      setError('Budget ceiling must be between $0.01 and $25.00.')
      return
    }

    const writeGrantOn = externalWritesEnabled && writesOn
    if (writeGrantOn) {
      if (writeConnectors.length === 0) { setError('Pick at least one connector this routine may write to.'); return }
      if (!acknowledged) { setError('Acknowledge the write authorization before saving.'); return }
    }
    const toolMode = writeGrantOn ? 'external_write' : 'read_only'
    const grantedConnectors = writeGrantOn ? writeConnectors : undefined

    setSaving(true)
    setError(null)
    try {
      if (cron) {
        await workflowApi.createScheduledAgent({
          name: trimmedName,
          prompt: trimmedInstructions,
          cron,
          agentType,
          toolMode,
          connectors: grantedConnectors,
          budgetCeilingUsd,
          enabled: true,
        })
      } else {
        const agentData: Record<string, unknown> = {
          agentType,
          description: trimmedName,
          prompt: trimmedInstructions,
          toolMode,
          budgetCeilingUsd,
        }
        if (grantedConnectors) agentData.connectors = grantedConnectors
        const nodes: WorkflowNode[] = [
          { id: 'trigger', type: 'manual_trigger', position: { x: 120, y: 120 }, data: {} },
          { id: 'agent', type: 'agent_call', position: { x: 120, y: 300 }, data: agentData },
        ]
        const edges: WorkflowEdge[] = [{ id: 'edge_trigger_agent', source: 'trigger', target: 'agent' }]
        await workflowApi.create({ name: trimmedName, nodes, edges, enabled: false })
      }
      navigate('/workflows')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the routine.')
      setSaving(false)
    }
  }

  const connectedCount = connectors.length

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', width: '100%', color: 'var(--aw-text)' }}>
      <div style={{ padding: '28px 32px', maxWidth: 760, margin: '0 auto' }}>
        <div style={breadcrumb}>
          <span style={{ color: 'var(--aw-text-strong)', fontWeight: 600 }}>Routines</span>
          <span style={{ color: 'var(--aw-text-secondary)' }}> / New routine</span>
        </div>

        <label className="ed-eyebrow" style={eyebrowLabel}>Name <span style={{ color: 'var(--aw-status-error)' }}>*</span></label>
        <input
          className="ed-input"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="Weekly search terms digest"
          style={{ ...field, marginBottom: 20 }}
        />

        <label className="ed-eyebrow" style={eyebrowLabel}>Instructions</label>
        <textarea
          className="ed-input"
          value={instructions}
          onChange={e => setInstructions(e.target.value)}
          placeholder={`Pull last week's search terms for every connected Google Ads account. For each account, list the ten terms that spent the most without a conversion. Highlight any term that has nothing to do with the business.`}
          style={{ ...field, minHeight: 150, resize: 'vertical', lineHeight: 1.5, marginBottom: 24 }}
        />

        <label className="ed-eyebrow" style={eyebrowLabel}>Select a trigger</label>
        <div style={triggerChip}>
          <span style={{ opacity: 0.6 }}>🕐</span>
          <span style={{ fontWeight: 600 }}>{summary}</span>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10, marginBottom: 6 }}>
          <select className="ed-input" value={triggerKind} onChange={e => setTriggerKind(e.target.value as TriggerKind)} style={inlineField}>
            <option value="manual">Manual (run on demand)</option>
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekly">Weekly</option>
          </select>
          {triggerKind !== 'manual' && (
            <input className="ed-input" type="time" value={time} onChange={e => setTime(e.target.value)} style={inlineField} />
          )}
          {triggerKind === 'weekly' && (
            <select className="ed-input" value={dow} onChange={e => setDow(Number(e.target.value))} style={inlineField}>
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          )}
        </div>
        <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginBottom: 24 }}>+ Add another trigger (one per routine for now)</div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <Tab active={tab === 'connectors'} onClick={() => setTab('connectors')}>Connectors {connectedCount > 0 && <span style={tabCount}>{connectedCount}</span>}</Tab>
          <Tab active={tab === 'behavior'} onClick={() => setTab('behavior')}>Behavior</Tab>
          <Tab active={tab === 'permissions'} onClick={() => setTab('permissions')}>Permissions</Tab>
        </div>

        {tab === 'connectors' && (
          <div style={panel}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4, color: 'var(--aw-text-strong)' }}>Connectors</div>
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', marginBottom: 14 }}>Integrations available to the routine during each run.</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {connectors.map(c => (
                <span key={c.platform} style={connectorChip}>{c.label}</span>
              ))}
              <button type="button" onClick={() => navigate('/integrations')} style={addConnectorChip}>+ Add connector</button>
            </div>
            {connectorsLoaded && connectedCount === 0 && (
              <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', marginTop: 12 }}>
                No integrations connected yet. Connect one in Integrations to give this routine context.
              </div>
            )}
            <div style={banner}>
              ⚠ Routines run with workflow-safe <strong style={{ color: 'var(--aw-status-warning)' }}>read-only</strong> access to these connectors. Writes (sends, ad-spend changes, publishing) and destructive actions stay locked — see the Permissions tab.
            </div>
          </div>
        )}

        {tab === 'behavior' && (
          <div style={panel}>
            <label className="ed-eyebrow" style={eyebrowLabel}>Specialist</label>
            <select className="ed-input" value={agentType} onChange={e => setAgentType(e.target.value)} style={{ ...field, marginBottom: 16 }}>
              {AGENT_TYPES.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
            <label className="ed-eyebrow" style={eyebrowLabel}>Budget ceiling (USD per run)</label>
            <input className="ed-input" value={budget} onChange={e => setBudget(e.target.value)} inputMode="decimal" placeholder="0.25" style={field} />
            <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginTop: 8 }}>Each run stops if model spend exceeds this ceiling.</div>
          </div>
        )}

        {tab === 'permissions' && (
          <div style={panel}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: 'var(--aw-text-strong)' }}>Permissions</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <span className={writesOn ? 'ed-pill ed-pill-signal' : 'ed-pill ed-pill-jade'}>
                {writesOn ? 'Writes enabled' : 'Read-only'}
              </span>
              <span style={{ fontSize: 12, color: 'var(--aw-text-secondary)' }}>
                {writesOn ? 'This routine may write to the selected connectors.' : 'The routine reads but never writes.'}
              </span>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, opacity: externalWritesEnabled ? 1 : 0.5, cursor: externalWritesEnabled ? 'pointer' : 'not-allowed' }}>
              <input
                type="checkbox"
                checked={writesOn}
                disabled={!externalWritesEnabled}
                onChange={e => { setWritesOn(e.target.checked); if (!e.target.checked) setAcknowledged(false) }}
              />
              Allow connector writes (sends, publishing, spend changes)
              {!externalWritesEnabled && <span style={tabCount}>disabled</span>}
            </label>

            {writesOn && externalWritesEnabled && (
              <div style={{ marginTop: 14 }}>
                <div className="ed-eyebrow" style={eyebrowLabel}>Connectors this routine may write to</div>
                {writableConnectors.length === 0 && (
                  <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)' }}>No connected connectors expose write tools yet.</div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {writableConnectors.map(c => (
                    <label key={c.platform} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={writeConnectors.includes(c.platform)} onChange={() => toggleWriteConnector(c.platform)} />
                      {c.label}
                      <span style={{ fontSize: 11, color: 'var(--aw-text-secondary)' }}>
                        ({c.writeTools.map(t => t.label).join(', ')})
                      </span>
                    </label>
                  ))}
                </div>
                <div style={banner}>
                  ⚠ This routine will be able to use the selected connectors' write tools <strong style={{ color: 'var(--aw-status-warning)' }}>unattended on its schedule</strong>, capped by the per-run budget. Destructive actions (deletes, disconnects) stay blocked.
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, marginTop: 12 }}>
                  <input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />
                  I authorize this routine to write to the connectors above.
                </label>
              </div>
            )}

            <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginTop: 12 }}>
              Destructive actions (deletes, disconnects) are never available to routines.
            </div>
          </div>
        )}

        {error && (
          <div style={{ marginTop: 18, padding: 12, border: '1px solid var(--aw-line)', borderLeft: '2px solid var(--aw-status-error)', borderRadius: 'var(--aw-radius-sm)', color: 'var(--aw-status-error)', fontSize: 13 }}>{error}</div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 28 }}>
          <button type="button" className="ed-btn ed-btn-ghost" onClick={() => navigate('/workflows')} disabled={saving}>Cancel</button>
          <button type="button" className="ed-btn ed-btn-signal" style={{ opacity: saving ? 0.5 : 1 }} onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save routine'}
          </button>
        </div>
      </div>
    </div>
  )
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        background: active ? 'var(--aw-bg-input)' : 'transparent',
        border: active ? '1px solid var(--aw-line)' : '1px solid transparent',
        borderRadius: 'var(--aw-radius-sm)',
        color: active ? 'var(--aw-text-strong)' : 'var(--aw-text-secondary)',
        padding: '6px 12px',
        fontSize: 13,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {children}
    </button>
  )
}

const breadcrumb: CSSProperties = {
  fontSize: 14,
  fontFamily: 'var(--aw-font)',
  marginBottom: 28,
}
const eyebrowLabel: CSSProperties = {
  display: 'block',
  marginBottom: 8,
}
const field: CSSProperties = {
  width: '100%',
  height: 'auto',
  padding: '10px 12px',
  fontSize: 14,
  boxSizing: 'border-box',
}
const inlineField: CSSProperties = {
  height: 'auto',
  padding: '8px 10px',
  fontSize: 13,
}
const triggerChip: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 10,
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-sm)',
  color: 'var(--aw-text)',
  padding: '10px 14px',
  fontSize: 14,
}
const panel: CSSProperties = {
  border: '1px solid var(--aw-line)',
  background: 'var(--aw-bg-container)',
  borderRadius: 'var(--aw-radius-md)',
  padding: 16,
}
const connectorChip: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line)',
  borderRadius: 'var(--aw-radius-sm)',
  color: 'var(--aw-text)',
  padding: '6px 12px',
  fontSize: 13,
}
const addConnectorChip: CSSProperties = {
  ...connectorChip,
  background: 'transparent',
  borderStyle: 'dashed',
  color: 'var(--aw-text-secondary)',
  cursor: 'pointer',
}
const tabCount: CSSProperties = {
  fontSize: 10,
  background: 'var(--aw-bg-body)',
  border: '1px solid var(--aw-line)',
  color: 'var(--aw-text-secondary)',
  padding: '1px 6px',
  borderRadius: 8,
}
const banner: CSSProperties = {
  marginTop: 16,
  padding: '10px 12px',
  border: '1px solid var(--aw-line)',
  borderLeft: '2px solid var(--aw-status-warning)',
  borderRadius: 'var(--aw-radius-sm)',
  background: 'var(--aw-bg-input)',
  color: 'var(--aw-text-secondary)',
  fontSize: 12,
  lineHeight: 1.5,
}
