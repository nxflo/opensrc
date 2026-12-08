import { randomUUID } from 'crypto'
import {
  listWorkflows,
  getWorkflow,
  upsertWorkflow,
  deleteWorkflow,
  listRuns,
  listWorkflowResults,
} from '../../../core/storage/postgres/workflows.js'
import { cancelWorkflowRun, executeWorkflow } from '../../../core/workflows/runner.js'
import { computeNextRun } from '../../../core/workflows/scheduler.js'
import { getNodeCatalog } from '../../../core/workflows/nodeCatalog.js'
import { getInteractiveAnthropic } from '../../../core/workflows/anthropicProvider.js'
import { promptToWorkflow } from '../../../core/workflows/promptToWorkflow.js'
import {
  CURRENT_WORKFLOW_POLICY_VERSION,
  DEFAULT_WORKFLOW_AGENT_BUDGET_USD,
  MAX_WORKFLOW_AGENT_BUDGET_USD,
  MIN_WORKFLOW_AGENT_BUDGET_USD,
  validateWorkflowForConfiguredTriggers,
  workflowAgentBudgetCeilingUsd,
} from '../../../core/workflows/policy.js'
import { getWorkflowPolicyFlagSnapshot, isNlMultiNodeWorkflowsEnabled } from '../../../shared/config/featureFlags.js'
import type { ReadSafeTool } from '../../../core/workflows/promptToWorkflow.js'
import type { AgentType } from '../../../core/agents/types.js'
import { AGENT_TYPES } from '../../../core/agents/runner.js'
import type { RunStatus, RunTrigger, Workflow, WorkflowEdge, WorkflowNode } from '../../../core/workflows/types.js'
import type { WorkspacePermission } from '../../../core/auth/rbac.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkflowAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

export interface WorkflowRouteDeps {
  client: string
  sendJson: JsonResponse
  logEvent: (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void
  hasPermission?: (permission: WorkspacePermission) => boolean
}

export interface AuthorizedWorkflowRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkflowAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  logEvent: WorkflowRouteDeps['logEvent']
  hasPermission: (permission: WorkspacePermission, context: WorkflowAuthContext) => boolean
}

const PREFIX = '/api/workflows'
const RESULTS_PATH = `${PREFIX}/results`
const SCHEDULED_AGENT_PATH = `${PREFIX}/scheduled-agent`
const FROM_PROMPT_PATH = `${PREFIX}/from-prompt`
const RUN_RE = /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/run$/
const RUNS_RE = /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/runs$/
const CANCEL_RUN_RE = /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/runs\/([a-zA-Z0-9_-]+)\/cancel$/
const ITEM_RE = /^\/api\/workflows\/([a-zA-Z0-9_-]+)$/

type ScheduledAgentToolMode = 'read_only' | 'none' | 'workspace_write' | 'external_write'

interface ScheduledAgentInput {
  name: string
  description: string | null
  prompt: string
  agentType: AgentType
  toolMode: ScheduledAgentToolMode
  connectors: string[]
  budgetCeilingUsd: number
  enabled: boolean
  schedule: { cron?: string; intervalMinutes?: number }
}

const SCHEDULED_AGENT_TOOL_MODES = new Set<ScheduledAgentToolMode>(['read_only', 'none', 'workspace_write', 'external_write'])
const WRITE_AGENT_TOOL_MODES = new Set<ScheduledAgentToolMode>(['workspace_write', 'external_write'])
const RUN_STATUSES = new Set<RunStatus>(['queued', 'running', 'success', 'failed', 'cancelled'])

export function isWorkflowRoute(pathname: string): boolean {
  return pathname === PREFIX || pathname === `${PREFIX}/nodes` || pathname.startsWith(`${PREFIX}/`)
}

export async function handleAuthorizedWorkflowRoute(
  pathname: string,
  req: Request,
  deps: AuthorizedWorkflowRouteDeps,
): Promise<Response | null> {
  if (!isWorkflowRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  return handleWorkflowRoute(pathname, req, {
    client: auth.workspace.client,
    sendJson: deps.sendJson,
    logEvent: deps.logEvent,
    hasPermission: permission => deps.hasPermission(permission, auth),
  })
}

function badRequest(send: JsonResponse, msg: string): Response {
  return send({ error: msg }, 400)
}

function notFound(send: JsonResponse): Response {
  return send({ error: 'Workflow not found' }, 404)
}

function forbidden(send: JsonResponse): Response {
  return send({ error: 'Forbidden' }, 403)
}

function can(deps: WorkflowRouteDeps, permission: WorkspacePermission): boolean {
  return deps.hasPermission?.(permission) ?? true
}

// A routine that authorizes connector writes (agent_call toolMode
// workspace_write/external_write) requires the stronger data_write permission
// in addition to workflow_edit. Read-only routines need only workflow_edit.
function nodesGrantWrites(nodes: WorkflowNode[]): boolean {
  return nodes.some(node => {
    if (node.type !== 'agent_call') return false
    const mode = (node.data as { toolMode?: unknown }).toolMode
    return mode === 'workspace_write' || mode === 'external_write'
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function optionalTextField(value: unknown, maxLength: number): string | null {
  const text = textField(value)
  return text ? text.slice(0, maxLength) : null
}

function updatedDescription(value: unknown, fallback: string | null | undefined): string | null {
  if (typeof value === 'string') return value.slice(0, 1000)
  if (value === null) return null
  return fallback ?? null
}

function parseIntervalMinutes(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 525_600) return Number.NaN
  return parsed
}

function parseLimitParam(value: string | null, fallback = 50): number {
  if (!value) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(200, Math.max(1, Math.floor(parsed)))
}

function parseRunStatusParam(value: string | null): RunStatus | null | undefined {
  if (!value) return null
  return RUN_STATUSES.has(value as RunStatus) ? value as RunStatus : undefined
}

function rawBudgetCeiling(body: Record<string, unknown>): unknown {
  if (body.budgetCeilingUsd !== undefined) return body.budgetCeilingUsd
  const budget = body.budget
  if (!isRecord(budget)) return undefined
  return budget.ceilingUsd
}

function normalizeAgentType(value: unknown): AgentType | null {
  if (value === undefined || value === null || value === '') return 'general'
  if (typeof value !== 'string') return null
  return AGENT_TYPES.has(value as AgentType) ? value as AgentType : null
}

function normalizeScheduledAgentToolMode(value: unknown): ScheduledAgentToolMode | null {
  if (value === undefined || value === null || value === '') return 'read_only'
  if (typeof value !== 'string') return null
  return SCHEDULED_AGENT_TOOL_MODES.has(value as ScheduledAgentToolMode) ? value as ScheduledAgentToolMode : null
}

function parseScheduledAgentInput(body: Record<string, unknown>): { input?: ScheduledAgentInput; error?: string } {
  const schedule = isRecord(body.schedule) ? body.schedule : {}
  const name = textField(body.name)
  const prompt = textField(body.prompt)
  const agentType = normalizeAgentType(body.agentType)
  const toolMode = normalizeScheduledAgentToolMode(body.toolMode)
  const cron = optionalTextField(body.cron ?? schedule.cron, 120)
  const intervalMinutes = parseIntervalMinutes(body.intervalMinutes ?? schedule.intervalMinutes)
  const connectors = Array.isArray(body.connectors)
    ? body.connectors.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map(c => c.trim()).slice(0, 32)
    : []
  const budgetRaw = rawBudgetCeiling(body)
  const budgetCeilingUsd = budgetRaw === undefined
    ? DEFAULT_WORKFLOW_AGENT_BUDGET_USD
    : workflowAgentBudgetCeilingUsd(budgetRaw)

  if (!name) return { error: 'name is required' }
  if (name.length > 200) return { error: 'name too long (max 200)' }
  if (!prompt) return { error: 'prompt is required' }
  if (prompt.length > 12_000) return { error: 'prompt too long (max 12000)' }
  if (!agentType) return { error: 'agentType is not supported' }
  if (!toolMode) return { error: 'toolMode must be read_only, none, workspace_write, or external_write' }
  if (WRITE_AGENT_TOOL_MODES.has(toolMode) && connectors.length === 0) {
    return { error: 'Connector writes require at least one authorized connector' }
  }
  if (budgetCeilingUsd === null) {
    return { error: `budgetCeilingUsd must be between ${MIN_WORKFLOW_AGENT_BUDGET_USD} and ${MAX_WORKFLOW_AGENT_BUDGET_USD}` }
  }
  if (Number.isNaN(intervalMinutes)) return { error: 'intervalMinutes must be an integer between 1 and 525600' }
  if (cron && intervalMinutes) return { error: 'Provide either cron or intervalMinutes, not both' }
  if (!cron && !intervalMinutes) return { error: 'cron or intervalMinutes is required' }

  const description = optionalTextField(body.description, 1000) ?? 'Scheduled agent job.'
  const input: ScheduledAgentInput = {
    name,
    description,
    prompt,
    agentType,
    toolMode,
    connectors,
    budgetCeilingUsd,
    enabled: body.enabled === true,
    schedule: cron ? { cron } : { intervalMinutes: intervalMinutes ?? undefined },
  }
  return { input }
}

function buildScheduledAgentWorkflow(client: string, input: ScheduledAgentInput): Workflow {
  const now = new Date().toISOString()
  return {
    id: randomUUID(),
    client,
    name: input.name,
    description: input.description,
    enabled: input.enabled,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'schedule',
        type: 'schedule_trigger',
        position: { x: 120, y: 120 },
        data: input.schedule,
      },
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 120, y: 300 },
        data: {
          agentType: input.agentType,
          description: input.name,
          prompt: input.prompt,
          toolMode: input.toolMode,
          connectors: input.connectors,
          budgetCeilingUsd: input.budgetCeilingUsd,
        },
      },
    ],
    edges: [
      { id: 'edge_schedule_agent', source: 'schedule', target: 'agent' },
    ],
  }
}

function asNodeArray(value: unknown): WorkflowNode[] | null {
  if (!Array.isArray(value)) return null
  for (const n of value) {
    if (!n || typeof n !== 'object') return null
    const node = n as Partial<WorkflowNode>
    if (typeof node.id !== 'string' || typeof node.type !== 'string') return null
    if (!node.position || typeof node.position.x !== 'number' || typeof node.position.y !== 'number') return null
    if (!node.data || typeof node.data !== 'object') return null
  }
  return value as WorkflowNode[]
}

function asEdgeArray(value: unknown): WorkflowEdge[] | null {
  if (!Array.isArray(value)) return null
  for (const e of value) {
    if (!e || typeof e !== 'object') return null
    const edge = e as Partial<WorkflowEdge>
    if (typeof edge.id !== 'string' || typeof edge.source !== 'string' || typeof edge.target !== 'string') return null
  }
  return value as WorkflowEdge[]
}

function buildPolicyValidatedWorkflow(input: Workflow): {
  workflow: Workflow
  lastValidatedPolicyVersion: string
  lastPolicyValidatedAt: string
  lastPolicyFailures: string[]
} {
  const validation = validateWorkflowForConfiguredTriggers(input)
  const lastPolicyValidatedAt = new Date().toISOString()
  return {
    workflow: {
      ...input,
      lastValidatedPolicyVersion: validation.policyVersion,
      lastPolicyValidatedAt,
      lastPolicyFailures: validation.failures,
    },
    lastValidatedPolicyVersion: validation.policyVersion,
    lastPolicyValidatedAt,
    lastPolicyFailures: validation.failures,
  }
}

export async function handleWorkflowRoute(
  pathname: string,
  req: Request,
  deps: WorkflowRouteDeps,
): Promise<Response | null> {
  if (!isWorkflowRoute(pathname)) return null

  // GET /api/workflows/nodes — node palette
  if (pathname === `${PREFIX}/nodes` && req.method === 'GET') {
    return deps.sendJson({
      nodes: getNodeCatalog(),
      policy: {
        ...getWorkflowPolicyFlagSnapshot(),
        version: CURRENT_WORKFLOW_POLICY_VERSION,
      },
    })
  }

  // GET /api/workflows/results — scheduled-agent result inbox
  if (pathname === RESULTS_PATH && req.method === 'GET') {
    if (!can(deps, 'workflow_run')) return forbidden(deps.sendJson)
    const url = new URL(req.url)
    const status = parseRunStatusParam(url.searchParams.get('status'))
    if (status === undefined) return badRequest(deps.sendJson, 'status must be queued, running, success, failed, or cancelled')
    const limit = parseLimitParam(url.searchParams.get('limit'), 50)
    const results = await listWorkflowResults(deps.client, { limit, status })
    return deps.sendJson({ results })
  }

  // POST /api/workflows/scheduled-agent — create a cron/interval read-safe agent job
  if (pathname === SCHEDULED_AGENT_PATH && req.method === 'POST') {
    if (!can(deps, 'workflow_edit')) return forbidden(deps.sendJson)
    let body: unknown
    try { body = await req.json() } catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    if (!isRecord(body)) return badRequest(deps.sendJson, 'JSON body must be an object')

    const parsed = parseScheduledAgentInput(body)
    if (!parsed.input) return badRequest(deps.sendJson, parsed.error ?? 'Invalid scheduled agent input')
    if (WRITE_AGENT_TOOL_MODES.has(parsed.input.toolMode) && !can(deps, 'data_write')) {
      return forbidden(deps.sendJson)
    }

    const draft = buildScheduledAgentWorkflow(deps.client, parsed.input)
    const policyValidated = buildPolicyValidatedWorkflow(draft)
    if (policyValidated.lastPolicyFailures.length > 0) {
      return deps.sendJson({
        error: 'Scheduled agent did not pass workflow policy',
        failures: policyValidated.lastPolicyFailures,
      }, 400)
    }

    const nextRunAt = parsed.input.enabled ? computeNextRun(policyValidated.workflow) : null
    if (parsed.input.enabled && !nextRunAt) return badRequest(deps.sendJson, 'Invalid schedule')

    const saved = await upsertWorkflow({
      id: draft.id,
      client: deps.client,
      name: draft.name,
      description: draft.description,
      nodes: draft.nodes,
      edges: draft.edges,
      enabled: draft.enabled,
      nextRunAt,
      lastValidatedPolicyVersion: policyValidated.lastValidatedPolicyVersion,
      lastPolicyValidatedAt: policyValidated.lastPolicyValidatedAt,
      lastPolicyFailures: policyValidated.lastPolicyFailures,
    })
    deps.logEvent('info', 'scheduled_agent_workflow_created', {
      workflowId: draft.id,
      client: deps.client,
      enabled: draft.enabled,
      toolMode: parsed.input.toolMode,
    })
    return deps.sendJson({ workflow: saved }, 201)
  }

  // POST /api/workflows/from-prompt — describe a workflow in plain English;
  // we generate a read-only agent workflow, policy-validate, save it, and
  // return it so the UI can show a summary + offer "Run once".
  if (pathname === FROM_PROMPT_PATH && req.method === 'POST') {
    if (!can(deps, 'workflow_edit')) return forbidden(deps.sendJson)
    let body: unknown
    try { body = await req.json() } catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    if (!isRecord(body)) return badRequest(deps.sendJson, 'JSON body must be an object')
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (!prompt) return badRequest(deps.sendJson, 'prompt is required')

    // Multi-step planning (NXFLO_NL_MULTI_NODE_WORKFLOWS) hands the model only
    // the read-risk subset of the catalog. The generated workflow is still run
    // through buildPolicyValidatedWorkflow below — the authoritative gate.
    const multiNode = isNlMultiNodeWorkflowsEnabled()
    const readSafeTools: ReadSafeTool[] | undefined = multiNode
      ? getNodeCatalog()
          .filter(n => n.kind === 'tool' && n.risk === 'read' && typeof n.tool === 'string')
          .map(n => {
            const props = (n.inputSchema && typeof n.inputSchema === 'object'
              ? (n.inputSchema as { properties?: Record<string, unknown> }).properties
              : undefined) ?? {}
            return { name: n.tool as string, description: n.description, inputs: Object.keys(props) }
          })
      : undefined

    let generated: { workflow: Workflow; summary: string }
    try {
      const handle = await getInteractiveAnthropic()
      generated = await promptToWorkflow({
        client: deps.client,
        prompt,
        anthropic: handle.client,
        provider: handle.provider,
        multiNode,
        readSafeTools,
      })
    } catch (err) {
      return deps.sendJson({ error: err instanceof Error ? err.message : 'Could not generate a workflow from that.' }, 502)
    }

    const policyValidated = buildPolicyValidatedWorkflow(generated.workflow)
    if (policyValidated.lastPolicyFailures.length > 0) {
      return deps.sendJson({
        error: 'Generated workflow did not pass workflow policy',
        failures: policyValidated.lastPolicyFailures,
      }, 400)
    }

    const nextRunAt = generated.workflow.enabled ? computeNextRun(policyValidated.workflow) : null
    const saved = await upsertWorkflow({
      id: generated.workflow.id,
      client: deps.client,
      name: generated.workflow.name,
      description: generated.workflow.description,
      nodes: generated.workflow.nodes,
      edges: generated.workflow.edges,
      enabled: generated.workflow.enabled,
      nextRunAt,
      lastValidatedPolicyVersion: policyValidated.lastValidatedPolicyVersion,
      lastPolicyValidatedAt: policyValidated.lastPolicyValidatedAt,
      lastPolicyFailures: policyValidated.lastPolicyFailures,
    })
    deps.logEvent('info', 'workflow_from_prompt_created', {
      workflowId: generated.workflow.id,
      client: deps.client,
      enabled: generated.workflow.enabled,
    })
    return deps.sendJson({ workflow: saved, summary: generated.summary }, 201)
  }

  // GET /api/workflows — list
  if (pathname === PREFIX && req.method === 'GET') {
    const workflows = await listWorkflows(deps.client)
    return deps.sendJson({ workflows })
  }

  // POST /api/workflows — create
  if (pathname === PREFIX && req.method === 'POST') {
    if (!can(deps, 'workflow_edit')) return forbidden(deps.sendJson)
    let body: { name?: unknown; description?: unknown; nodes?: unknown; edges?: unknown; enabled?: unknown }
    try { body = await req.json() } catch { return badRequest(deps.sendJson, 'Invalid JSON body') }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return badRequest(deps.sendJson, 'name is required')
    if (name.length > 200) return badRequest(deps.sendJson, 'name too long (max 200)')

    const nodes = asNodeArray(body.nodes ?? [])
    if (!nodes) return badRequest(deps.sendJson, 'nodes must be an array of {id,type,position,data}')
    const edges = asEdgeArray(body.edges ?? [])
    if (!edges) return badRequest(deps.sendJson, 'edges must be an array of {id,source,target}')
    if (nodesGrantWrites(nodes) && !can(deps, 'data_write')) return forbidden(deps.sendJson)

    const id = randomUUID()
    const description = typeof body.description === 'string' ? body.description.slice(0, 1000) : null
    const enabled = body.enabled !== false
    const draft = {
      id, client: deps.client, name, description, nodes, edges, enabled,
      nextRunAt: null, lastRunAt: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }
    const policyValidated = buildPolicyValidatedWorkflow(draft)
    const nextRunAt = enabled ? computeNextRun(policyValidated.workflow) : null
    const saved = await upsertWorkflow({
      id,
      client: deps.client,
      name,
      description,
      nodes,
      edges,
      enabled,
      nextRunAt,
      lastValidatedPolicyVersion: policyValidated.lastValidatedPolicyVersion,
      lastPolicyValidatedAt: policyValidated.lastPolicyValidatedAt,
      lastPolicyFailures: policyValidated.lastPolicyFailures,
    })
    deps.logEvent('info', 'workflow_created', { workflowId: id, client: deps.client, name })
    return deps.sendJson({ workflow: saved }, 201)
  }

  // PUT /api/workflows/:id — update
  // GET /api/workflows/:id — fetch
  // DELETE /api/workflows/:id — remove
  const itemMatch = pathname.match(ITEM_RE)
  if (itemMatch) {
    const id = itemMatch[1]

    if (req.method === 'GET') {
      const workflow = await getWorkflow(deps.client, id)
      if (!workflow) return notFound(deps.sendJson)
      return deps.sendJson({ workflow })
    }

    if (req.method === 'PUT') {
      if (!can(deps, 'workflow_edit')) return forbidden(deps.sendJson)
      const existing = await getWorkflow(deps.client, id)
      if (!existing) return notFound(deps.sendJson)

      let body: { name?: unknown; description?: unknown; nodes?: unknown; edges?: unknown; enabled?: unknown }
      try { body = await req.json() } catch { return badRequest(deps.sendJson, 'Invalid JSON body') }

      const name = typeof body.name === 'string' ? body.name.trim() : existing.name
      if (!name) return badRequest(deps.sendJson, 'name cannot be empty')
      if (name.length > 200) return badRequest(deps.sendJson, 'name too long (max 200)')

      const nodes = body.nodes !== undefined ? asNodeArray(body.nodes) : existing.nodes
      if (!nodes) return badRequest(deps.sendJson, 'nodes must be an array')
      const edges = body.edges !== undefined ? asEdgeArray(body.edges) : existing.edges
      if (!edges) return badRequest(deps.sendJson, 'edges must be an array')
      if (nodesGrantWrites(nodes) && !can(deps, 'data_write')) return forbidden(deps.sendJson)

      const description = updatedDescription(body.description, existing.description)
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled

      const draft = { ...existing, name, description: description ?? null, nodes, edges, enabled }
      const policyValidated = buildPolicyValidatedWorkflow(draft)
      const nextRunAt = enabled ? computeNextRun(policyValidated.workflow) : null

      const saved = await upsertWorkflow({
        id, client: deps.client, name, description: description ?? null,
        nodes, edges, enabled, nextRunAt,
        lastValidatedPolicyVersion: policyValidated.lastValidatedPolicyVersion,
        lastPolicyValidatedAt: policyValidated.lastPolicyValidatedAt,
        lastPolicyFailures: policyValidated.lastPolicyFailures,
      })
      deps.logEvent('info', 'workflow_updated', { workflowId: id, client: deps.client })
      return deps.sendJson({ workflow: saved })
    }

    if (req.method === 'DELETE') {
      if (!can(deps, 'workflow_edit')) return forbidden(deps.sendJson)
      const removed = await deleteWorkflow(deps.client, id)
      if (!removed) return notFound(deps.sendJson)
      deps.logEvent('info', 'workflow_deleted', { workflowId: id, client: deps.client })
      return deps.sendJson({ ok: true })
    }
  }

  // POST /api/workflows/:id/run — manual fire
  const runMatch = pathname.match(RUN_RE)
  if (runMatch && req.method === 'POST') {
    if (!can(deps, 'workflow_run')) return forbidden(deps.sendJson)
    const id = runMatch[1]
    const workflow = await getWorkflow(deps.client, id)
    if (!workflow) return notFound(deps.sendJson)

    let body: Record<string, unknown> = {}
    try { body = (await req.json()) as Record<string, unknown> } catch { /* empty body ok */ }
    const requestedTrigger = body.trigger
    const trigger: RunTrigger =
      requestedTrigger === 'webhook' || requestedTrigger === 'schedule' || requestedTrigger === 'manual'
        ? requestedTrigger
        : 'manual'
    const triggerData = body.triggerData && typeof body.triggerData === 'object' && !Array.isArray(body.triggerData)
      ? body.triggerData as Record<string, unknown>
      : Object.fromEntries(Object.entries(body).filter(([key]) => ![
        'trigger',
        'allowWorkspaceWrites',
        'confirmWorkspaceWrites',
        'idempotencyKey',
      ].includes(key)))
    const allowWorkspaceWrites = body.allowWorkspaceWrites === true || body.confirmWorkspaceWrites === true
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null

    deps.logEvent('info', 'workflow_run_started', { workflowId: id, client: deps.client, trigger })
    try {
      const run = await executeWorkflow({
        workflow,
        trigger,
        triggerData,
        allowWorkspaceWrites,
        idempotencyKey,
      })
      return deps.sendJson({ run })
    } catch (err) {
      deps.logEvent('error', 'workflow_run_failed', {
        workflowId: id,
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Workflow execution failed' }, 500)
    }
  }

  // POST /api/workflows/:id/runs/:runId/cancel — cancel active run
  const cancelMatch = pathname.match(CANCEL_RUN_RE)
  if (cancelMatch && req.method === 'POST') {
    if (!can(deps, 'workflow_run')) return forbidden(deps.sendJson)
    const workflowId = cancelMatch[1]
    const runId = cancelMatch[2]
    const workflow = await getWorkflow(deps.client, workflowId)
    if (!workflow) return notFound(deps.sendJson)

    const cancelled = cancelWorkflowRun(deps.client, runId)
    deps.logEvent(cancelled ? 'info' : 'warn', 'workflow_run_cancel_requested', {
      workflowId,
      runId,
      client: deps.client,
      active: cancelled,
    })
    return deps.sendJson({ ok: true, runId, cancelled })
  }

  // GET /api/workflows/:id/runs — history
  const runsMatch = pathname.match(RUNS_RE)
  if (runsMatch && req.method === 'GET') {
    const id = runsMatch[1]
    const url = new URL(req.url)
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? '50')))
    const runs = await listRuns(deps.client, id, limit)
    return deps.sendJson({ runs })
  }

  return null
}
