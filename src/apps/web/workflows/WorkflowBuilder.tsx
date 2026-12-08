import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Node,
  type Edge,
  type NodeProps,
  type NodeChange,
  type EdgeChange,
  type Connection,
} from '@xyflow/react'
import { workflowApi, type WorkflowSummary, type NodeCatalogEntry, type WorkflowRun, type WorkflowRunTrigger, type WorkflowPolicyFlags } from './api.js'
import { NodePalette } from './NodePalette.js'
import { NodeInspector } from './NodeInspector.js'
import { RunHistory } from './RunHistory.js'

type WorkflowNodeData = { label: string; nodeType: string; nodeData: Record<string, unknown> }
type RfNode = Node<WorkflowNodeData>
type WorkflowIssue = { level: 'error' | 'warning'; message: string; nodeId?: string }
type WorkflowRisk = NodeCatalogEntry['risk']

const DEFAULT_WORKFLOW_POLICY_FLAGS: WorkflowPolicyFlags = {
  enforcementEnabled: true,
  workspaceWriteConfirmationRequired: true,
  version: 'unknown',
}

const KIND_COLORS: Record<string, string> = {
  webhook_trigger: 'var(--aw-status-success)',
  schedule_trigger: 'var(--aw-status-success)',
  manual_trigger: 'var(--aw-status-success)',
  filter: 'var(--aw-status-warning)',
  branch: 'var(--aw-status-warning)',
  loop: 'var(--aw-status-warning)',
  agent_call: 'var(--aw-text-strong)',
  tool: 'var(--aw-status-info)',
}

function colorFor(nodeType: string): string {
  return KIND_COLORS[nodeType] ?? 'var(--aw-text-secondary)'
}

const handleStyle: React.CSSProperties = {
  width: 9,
  height: 9,
  border: '1px solid var(--aw-bg-body)',
  background: 'var(--aw-text-secondary)',
}

function WorkflowNodeCard({ data, selected }: NodeProps<RfNode>) {
  const accent = colorFor(data.nodeType)
  const isBranch = data.nodeType === 'branch'

  return (
    <div style={{
      background: 'var(--aw-bg-container)',
      border: `1px solid ${accent}`,
      color: 'var(--aw-text)',
      fontSize: 12,
      borderRadius: 'var(--aw-radius-sm)',
      padding: '10px 12px',
      minWidth: 160,
      boxShadow: selected ? `0 0 0 2px ${accent}` : undefined,
      position: 'relative',
    }}>
      <Handle type="target" position={Position.Top} style={handleStyle} />
      <div style={{ fontWeight: 600 }}>{data.label}</div>
      <div style={{
        color: 'var(--aw-text-secondary)',
        fontSize: 10,
        marginTop: 3,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
      }}>
        {data.nodeType}
      </div>
      {isBranch ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 10 }}>
            <span style={{ color: 'var(--aw-status-success)' }}>true</span>
            <span style={{ color: 'var(--aw-status-error)' }}>false</span>
          </div>
          <Handle id="true" type="source" position={Position.Bottom} style={{ ...handleStyle, left: '28%', background: 'var(--aw-status-success)' }} />
          <Handle id="false" type="source" position={Position.Bottom} style={{ ...handleStyle, left: '72%', background: 'var(--aw-status-error)' }} />
        </>
      ) : (
        <Handle type="source" position={Position.Bottom} style={{ ...handleStyle, background: accent }} />
      )}
    </div>
  )
}

function toRfNode(n: { id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }, label: string): RfNode {
  return {
    id: n.id,
    type: 'workflow',
    position: n.position,
    data: { label, nodeType: n.type, nodeData: n.data },
  }
}

function toRfEdge(e: { id: string; source: string; target: string; sourceHandle?: string | null }): Edge {
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? undefined,
    style: { stroke: 'var(--aw-line-strong)', strokeWidth: 1 },
    label: e.sourceHandle ?? undefined,
    labelStyle: { fill: 'var(--aw-text-secondary)', fontSize: 10 },
  }
}

function labelFor(nodeType: string, data: Record<string, unknown>, catalog: NodeCatalogEntry[]): string {
  if (nodeType === 'tool') {
    const tool = (data as { tool?: string }).tool ?? 'tool'
    return tool
  }
  const entry = catalog.find(c => c.kind === nodeType)
  return entry?.label ?? nodeType
}

function schemaProps(schema: Record<string, unknown> | undefined): { required: string[] } {
  if (!schema || typeof schema !== 'object') return { required: [] }
  return {
    required: Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string') : [],
  }
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

function entryFor(node: RfNode, catalog: NodeCatalogEntry[]): NodeCatalogEntry | null {
  if (node.data.nodeType === 'tool') {
    const tool = (node.data.nodeData as { tool?: string }).tool
    return catalog.find(item => item.kind === 'tool' && item.tool === tool) ?? null
  }
  return catalog.find(item => item.kind === node.data.nodeType) ?? null
}

function nodeRiskForDraft(node: RfNode, entry: NodeCatalogEntry): WorkflowRisk {
  if (node.data.nodeType !== 'agent_call') return entry.risk
  const toolMode = (node.data.nodeData as { toolMode?: unknown }).toolMode
  return toolMode === 'read_only' || toolMode === 'none' ? 'read' : 'blocked'
}

function issueSort(a: WorkflowIssue, b: WorkflowIssue): number {
  if (a.level !== b.level) return a.level === 'error' ? -1 : 1
  return a.message.localeCompare(b.message)
}

function validateWorkflowDraft(nodes: RfNode[], edges: Edge[], catalog: NodeCatalogEntry[], enabled: boolean, policy: WorkflowPolicyFlags): WorkflowIssue[] {
  const issues: WorkflowIssue[] = []
  const nodeIds = new Set(nodes.map(node => node.id))
  const triggerNodes = nodes.filter(node => node.data.nodeType.endsWith('_trigger'))
  const manualTriggers = nodes.filter(node => node.data.nodeType === 'manual_trigger')
  const liveTriggers = nodes.filter(node => node.data.nodeType === 'schedule_trigger' || node.data.nodeType === 'webhook_trigger')
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, Edge[]>()

  for (const edge of edges) {
    if (!edge.source || !edge.target || !nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      issues.push({ level: 'error', message: 'A connection points at a node that no longer exists.' })
      continue
    }
    incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1)
    const list = outgoing.get(edge.source) ?? []
    list.push(edge)
    outgoing.set(edge.source, list)
  }

  if (nodes.length === 0) {
    issues.push({ level: 'error', message: 'Add at least one trigger node to start the workflow.' })
  }
  if (triggerNodes.length === 0) {
    issues.push({ level: 'error', message: 'Every workflow needs a trigger: Manual, Schedule, or Webhook.' })
  }
  if (manualTriggers.length === 0) {
    issues.push({ level: 'warning', message: 'There is no Manual trigger. Run will test the first schedule or webhook trigger instead.' })
  }

  for (const node of nodes) {
    const entry = entryFor(node, catalog)
    if (!entry) {
      issues.push({ level: 'error', nodeId: node.id, message: `Node "${node.data.label}" is not in the current catalog.` })
      continue
    }

    const risk = nodeRiskForDraft(node, entry)

    if (policy.enforcementEnabled && (risk === 'external_write' || risk === 'destructive' || risk === 'blocked')) {
      issues.push({ level: 'error', nodeId: node.id, message: `"${node.data.label}" is locked for workflows.` })
    }
    if (policy.enforcementEnabled && risk === 'workspace_write') {
      if (manualTriggers.length === 0) {
        const suffix = policy.workspaceWriteConfirmationRequired ? ' and confirmation' : ''
        issues.push({ level: 'error', nodeId: node.id, message: `"${node.data.label}" needs a Manual trigger${suffix}.` })
      } else if (enabled && liveTriggers.length > 0) {
        issues.push({ level: 'error', nodeId: node.id, message: `"${node.data.label}" cannot be enabled with schedule or webhook triggers.` })
      } else if (policy.workspaceWriteConfirmationRequired) {
        issues.push({ level: 'warning', nodeId: node.id, message: `"${node.data.label}" will ask for confirmation before a manual run.` })
      }
    }

    if (!node.data.nodeType.endsWith('_trigger') && (incoming.get(node.id) ?? 0) === 0) {
      issues.push({ level: 'warning', nodeId: node.id, message: `"${node.data.label}" is not connected to anything before it.` })
    }
    if ((outgoing.get(node.id) ?? []).length === 0 && node.data.nodeType.endsWith('_trigger')) {
      issues.push({ level: 'warning', nodeId: node.id, message: `"${node.data.label}" starts the workflow but does not lead to another step yet.` })
    }

    const { required } = schemaProps(entry.inputSchema)
    const data = node.data.nodeType === 'tool'
      ? ((node.data.nodeData as { input?: Record<string, unknown> }).input ?? {})
      : node.data.nodeData
    for (const key of required) {
      if (!hasValue(data[key])) {
        issues.push({ level: enabled ? 'error' : 'warning', nodeId: node.id, message: `"${node.data.label}" needs ${key} before this can be enabled.` })
      }
    }

    if (node.data.nodeType === 'schedule_trigger') {
      const data = node.data.nodeData as { cron?: unknown; intervalMinutes?: unknown }
      if (!hasValue(data.cron) && !hasValue(data.intervalMinutes)) {
        issues.push({ level: enabled ? 'error' : 'warning', nodeId: node.id, message: 'Schedule trigger needs either intervalMinutes or cron.' })
      }
    }

    if (node.data.nodeType === 'branch') {
      const branchEdges = outgoing.get(node.id) ?? []
      const handles = new Set(branchEdges.map(edge => edge.sourceHandle ?? null))
      if (branchEdges.some(edge => !edge.sourceHandle)) {
        issues.push({ level: 'error', nodeId: node.id, message: 'Branch connections must start from the true or false handle.' })
      }
      if (!handles.has('true')) {
        issues.push({ level: 'warning', nodeId: node.id, message: 'Branch has no true path yet.' })
      }
      if (!handles.has('false')) {
        issues.push({ level: 'warning', nodeId: node.id, message: 'Branch has no false path yet.' })
      }
    }
  }

  return issues.sort(issueSort)
}

function pickRunTrigger(nodes: RfNode[]): WorkflowRunTrigger {
  if (nodes.some(node => node.data.nodeType === 'manual_trigger')) return 'manual'
  if (nodes.some(node => node.data.nodeType === 'schedule_trigger')) return 'schedule'
  if (nodes.some(node => node.data.nodeType === 'webhook_trigger')) return 'webhook'
  return 'manual'
}

function displayError(error: string | null | undefined): string {
  if (!error) return ''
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

export function WorkflowBuilder() {
  return (
    <ReactFlowProvider>
      <WorkflowBuilderInner />
    </ReactFlowProvider>
  )
}

function WorkflowBuilderInner() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  const [workflow, setWorkflow] = useState<WorkflowSummary | null>(null)
  const [catalog, setCatalog] = useState<NodeCatalogEntry[]>([])
  const [workflowPolicy, setWorkflowPolicy] = useState<WorkflowPolicyFlags>(DEFAULT_WORKFLOW_POLICY_FLAGS)
  const [nodes, setNodes] = useState<RfNode[]>([])
  const [edges, setEdges] = useState<Edge[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [runResult, setRunResult] = useState<WorkflowRun | null>(null)
  const [runRefreshKey, setRunRefreshKey] = useState(0)
  const positionRef = useRef({ x: 240, y: 100 })
  const nodeTypes = useMemo(() => ({ workflow: WorkflowNodeCard }), [])

  // Load catalog once
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { nodes, policy } = await workflowApi.catalog()
        if (cancelled) return
        setCatalog(nodes)
        if (policy) setWorkflowPolicy(policy)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load node catalog')
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Load workflow whenever the route id changes
  useEffect(() => {
    if (!id) return
    let cancelled = false
    void (async () => {
      try {
        const { workflow } = await workflowApi.get(id)
        if (cancelled) return
        setWorkflow(workflow)
        setName(workflow.name)
        setEnabled(workflow.enabled)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load workflow')
      }
    })()
    return () => { cancelled = true }
  }, [id])

  // Hydrate React Flow state from workflow + catalog
  useEffect(() => {
    if (!workflow || catalog.length === 0) return
    setNodes(workflow.nodes.map(n => toRfNode(n, labelFor(n.type, n.data, catalog))))
    setEdges(workflow.edges.map(toRfEdge))
  }, [workflow, catalog])

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes(nds => applyNodeChanges(changes, nds) as RfNode[])
  }, [])

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setEdges(eds => applyEdgeChanges(changes, eds))
  }, [])

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return
    if (connection.source === connection.target) {
      setError('A node cannot connect to itself.')
      return
    }
    const sourceNode = nodes.find(node => node.id === connection.source)
    if (sourceNode?.data.nodeType === 'branch' && !connection.sourceHandle) {
      setError('Branch nodes need connections from the true or false handle.')
      return
    }
    setEdges(eds => addEdge({
      ...connection,
      id: `e_${connection.source}_${connection.target}_${Date.now()}`,
      style: { stroke: 'var(--aw-line-strong)', strokeWidth: 1 },
      label: connection.sourceHandle ?? undefined,
      labelStyle: { fill: 'var(--aw-text-secondary)', fontSize: 10 },
    }, eds))
    setError(null)
  }, [nodes])

  function addNodeFromPalette(entry: NodeCatalogEntry) {
    const newId = `n_${Date.now().toString(36)}`
    positionRef.current = { x: positionRef.current.x + 40, y: positionRef.current.y + 40 }
    let data: Record<string, unknown> = {}
    if (entry.kind === 'tool') data = { tool: entry.tool, input: {} }
    if (entry.kind === 'agent_call') {
      data = {
        agentType: 'general',
        description: 'Agent task',
        prompt: '',
        toolMode: 'read_only',
        budgetCeilingUsd: 0.25,
      }
    }
    const node: RfNode = toRfNode({
      id: newId,
      type: entry.kind,
      position: positionRef.current,
      data,
    }, entry.label)
    setNodes(prev => [...prev, node])
    setSelectedId(newId)
  }

  function updateSelectedData(newData: Record<string, unknown>) {
    if (!selectedId) return
    setNodes(prev => prev.map(n => {
      if (n.id !== selectedId) return n
      return {
        ...n,
        data: {
          ...n.data,
          nodeData: newData,
          label: labelFor(n.data.nodeType, newData, catalog),
        },
      }
    }))
  }

  function deleteSelected() {
    if (!selectedId) return
    setNodes(prev => prev.filter(n => n.id !== selectedId))
    setEdges(prev => prev.filter(e => e.source !== selectedId && e.target !== selectedId))
    setSelectedId(null)
  }

  const selectedRfNode = nodes.find(n => n.id === selectedId) ?? null
  const selectedNode = useMemo(() => {
    if (!selectedRfNode) return null
    return {
      id: selectedRfNode.id,
      type: selectedRfNode.data.nodeType,
      position: selectedRfNode.position,
      data: selectedRfNode.data.nodeData,
    }
  }, [selectedRfNode])
  const validationIssues = useMemo(
    () => validateWorkflowDraft(nodes, edges, catalog, enabled, workflowPolicy),
    [nodes, edges, catalog, enabled, workflowPolicy],
  )
  const blockingIssues = validationIssues.filter(issue => issue.level === 'error')
  const runTrigger = useMemo(() => pickRunTrigger(nodes), [nodes])
  const needsWorkspaceWriteConfirmation = useMemo(() => nodes.some(node => {
    if (!workflowPolicy.enforcementEnabled || !workflowPolicy.workspaceWriteConfirmationRequired) return false
    const entry = entryFor(node, catalog)
    return entry ? nodeRiskForDraft(node, entry) === 'workspace_write' : false
  }), [nodes, catalog, workflowPolicy])

  async function save(): Promise<WorkflowSummary | null> {
    if (!workflow) return null
    setSaving(true)
    setError(null)
    try {
      if (enabled && blockingIssues.length > 0) {
        const message = `Fix ${blockingIssues.length} workflow issue${blockingIssues.length === 1 ? '' : 's'} before enabling.`
        setError(message)
        throw new Error(message)
      }
      const apiNodes = nodes.map(n => ({
        id: n.id,
        type: n.data.nodeType,
        position: n.position,
        data: n.data.nodeData,
      }))
      const apiEdges = edges.map(e => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
      }))
      const { workflow: saved } = await workflowApi.update(workflow.id, {
        name, nodes: apiNodes, edges: apiEdges, enabled,
      })
      setWorkflow(saved)
      setRunResult(null)
      return saved
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Save failed'
      setError(message)
      throw new Error(message)
    } finally {
      setSaving(false)
    }
  }

  async function runNow() {
    if (!workflow) return
    if (blockingIssues.length > 0) {
      setError(`Fix ${blockingIssues.length} workflow issue${blockingIssues.length === 1 ? '' : 's'} before running.`)
      return
    }
    setRunning(true)
    setError(null)
    setRunResult(null)
    try {
      const saved = await save()
      if (!saved) return
      const allowWorkspaceWrites = needsWorkspaceWriteConfirmation
        ? window.confirm('This workflow contains workspace-write nodes. Run it once now with explicit confirmation?')
        : false
      if (needsWorkspaceWriteConfirmation && !allowWorkspaceWrites) return
      const { run } = await workflowApi.run(saved.id, { trigger: runTrigger, triggerData: {}, allowWorkspaceWrites })
      setRunResult(run)
      if (run.status === 'failed') {
        setError(run.error ?? 'Workflow run failed.')
      }
      setRunRefreshKey(k => k + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Run failed')
    } finally {
      setRunning(false)
    }
  }

  if (!workflow) {
    return (
      <div style={{ padding: '32px', color: 'var(--aw-text-secondary)' }}>
        {error ? <div style={{ color: 'var(--aw-status-error)' }}>{error}</div> : 'Loading workflow…'}
      </div>
    )
  }

  return (
    <div className="workflow-builder" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, backgroundColor: 'transparent' }}>
      {/* Toolbar */}
      <div className="workflow-toolbar" style={{
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        padding: '12px 16px',
        borderBottom: '1px solid var(--aw-line)',
        backgroundColor: 'var(--aw-bg-container)',
      }}>
        <button
          type="button"
          className="ed-btn ed-btn-ghost"
          onClick={() => navigate('/workflows')}
        >
          ← Back
        </button>
        <input
          className="workflow-name-input ed-input"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ minWidth: '240px', height: 26 }}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--aw-text-secondary)' }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
        </label>
        <div style={{ flex: 1 }} />
        {error && (
          <span
            className="workflow-toolbar-error"
            title={displayError(error)}
            style={{ color: 'var(--aw-status-error)', fontSize: '11px', marginRight: '8px' }}
          >
            {displayError(error)}
          </span>
        )}
        <span className="ed-eyebrow" style={{ fontSize: '10px' }}>
          Test trigger: {runTrigger}
        </span>
        <span className="ed-eyebrow" style={{ fontSize: '10px' }}>
          Policy: {formatPolicyVersion(workflow.lastValidatedPolicyVersion ?? workflowPolicy.version)}
        </span>
        {(workflow.lastPolicyFailures?.length ?? 0) > 0 && (
          <span
            className="ed-eyebrow"
            title={workflow.lastPolicyFailures?.join('\n')}
            style={{ color: 'var(--aw-status-error)', fontSize: '10px' }}
          >
            {workflow.lastPolicyFailures?.length} policy issue{workflow.lastPolicyFailures?.length === 1 ? '' : 's'}
          </span>
        )}
        <button
          type="button"
          className="ed-btn ed-btn-signal"
          onClick={save}
          disabled={saving}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          className="ed-btn"
          onClick={runNow}
          disabled={running || blockingIssues.length > 0}
        >
          {running ? 'Running…' : 'Test Run'}
        </button>
      </div>

      <div className="workflow-summary-grid" style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(220px, 0.75fr) minmax(280px, 1.25fr)',
        gap: 12,
        padding: '10px 16px',
        borderBottom: '1px solid var(--aw-line)',
        background: 'var(--aw-bg-body)',
        color: 'var(--aw-text-secondary)',
        fontSize: 12,
      }}>
        <div>
          <div className="ed-eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>
            What this does
          </div>
          <div style={{ lineHeight: 1.45 }}>
            Starts from <strong style={{ color: 'var(--aw-text)' }}>{runTrigger}</strong>, follows connected steps, stores each node output, and shows the result in Recent Runs.
          </div>
        </div>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 5 }}>
            <div className="ed-eyebrow" style={{ fontSize: 10 }}>
              Setup checklist
            </div>
            <span className={blockingIssues.length > 0 ? 'ed-pill ed-pill-rust' : 'ed-pill ed-pill-jade'}>
              {blockingIssues.length > 0 ? `${blockingIssues.length} blocking` : 'Ready to test'}
            </span>
          </div>
          {validationIssues.length === 0 ? (
            <div style={{ color: 'var(--aw-text-secondary)' }}>
              Add a step, connect it to the trigger, then use Test Run before enabling live traffic.
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {validationIssues.slice(0, 5).map((issue, idx) => (
                <button
                  key={`${issue.message}-${idx}`}
                  type="button"
                  onClick={() => issue.nodeId && setSelectedId(issue.nodeId)}
                  className="ed-tag"
                  style={{
                    borderColor: issue.level === 'error' ? 'var(--aw-status-error)' : 'var(--aw-status-warning)',
                    color: issue.level === 'error' ? 'var(--aw-status-error)' : 'var(--aw-status-warning)',
                    height: 'auto',
                    padding: '3px 7px',
                    cursor: issue.nodeId ? 'pointer' : 'default',
                    whiteSpace: 'normal',
                    textAlign: 'left',
                  }}
                >
                  {issue.message}
                </button>
              ))}
              {validationIssues.length > 5 && (
                <span style={{ color: 'var(--aw-text-secondary)', fontSize: 11, padding: '3px 0' }}>
                  +{validationIssues.length - 5} more
                </span>
              )}
            </div>
          )}
          {runResult && (
            <div style={{ marginTop: 7, color: runResult.status === 'success' ? 'var(--aw-status-success)' : 'var(--aw-status-error)', fontSize: 11 }}>
              Last test run: {runResult.status} · policy {formatPolicyVersion(runResult.policyVersion)}
              {runResult.error ? ` - ${displayError(runResult.error)}` : ''}
            </div>
          )}
          {workflow.lastPolicyValidatedAt && (
            <div style={{ marginTop: 6, color: 'var(--aw-text-secondary)', fontSize: 11 }}>
              Policy checked {new Date(workflow.lastPolicyValidatedAt).toLocaleString()}.
              {(workflow.lastPolicyFailures?.length ?? 0) > 0 ? ` ${workflow.lastPolicyFailures?.[0]}` : ' No blocking policy issues on save.'}
            </div>
          )}
        </div>
      </div>

      <div className="workflow-workbench" style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <NodePalette catalog={catalog} policyEnforced={workflowPolicy.enforcementEnabled} onAdd={addNodeFromPalette} />

        <div className="workflow-canvas" style={{ flex: 1, position: 'relative' }}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, node) => setSelectedId(node.id)}
            onPaneClick={() => setSelectedId(null)}
            nodeTypes={nodeTypes}
            fitView
            colorMode="dark"
            proOptions={{ hideAttribution: true }}
          >
            <Background color="var(--aw-line)" gap={16} />
            <Controls />
            <MiniMap
              nodeColor={(n) => colorFor((n.data as { nodeType?: string })?.nodeType ?? '')}
              style={{ background: 'var(--aw-bg-container)' }}
            />
          </ReactFlow>
        </div>

        <NodeInspector
          node={selectedNode}
          catalog={catalog}
          onChange={updateSelectedData}
          onDelete={deleteSelected}
        />
      </div>

      <RunHistory workflowId={workflow.id} refreshKey={runRefreshKey} />
    </div>
  )
}
