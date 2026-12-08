import { withDbClient, withDbSession, isPostgresStorageEnabled } from './connection.js'
import type { Workflow, WorkflowRun, WorkflowEdge, WorkflowNode, RunStatus, RunTrigger, WorkflowRunTraceStep } from '../../workflows/types.js'

interface WorkflowRow {
  id: string
  client: string
  name: string
  description: string | null
  nodes: unknown
  edges: unknown
  enabled: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_validated_policy_version?: string | null
  last_policy_validated_at?: string | null
  last_policy_failures?: unknown
  created_at: string
  updated_at: string
}

interface RunRow {
  id: string
  client: string
  workflow_id: string
  status: string
  trigger: string
  trigger_data: unknown
  node_outputs: unknown
  error: string | null
  idempotency_key?: string | null
  policy_version?: string | null
  policy_failures?: unknown
  started_at: string
  completed_at: string | null
}

interface RunResultRow extends RunRow {
  workflow_name: string | null
  workflow_nodes: unknown
}

const TRACE_OUTPUT_KEY = '__trace'
const REDACTED_VALUE = '[redacted]'
const MAX_SANITIZED_STRING_LENGTH = 4000
const MAX_SANITIZED_ARRAY_ITEMS = 25
const MAX_SANITIZED_OBJECT_KEYS = 50
const MAX_SANITIZED_DEPTH = 5
const SENSITIVE_OUTPUT_KEY_RE = /(authorization|cookie|password|secret|token|api[_-]?key|access[_-]?key|refresh[_-]?key|private[_-]?key)/i

export interface WorkflowRunTraceSummary {
  nodeId: string
  nodeType: string
  label: string
  status: string
  durationMs?: number | null
  error?: string | null
}

export interface WorkflowRunResult {
  id: string
  workflowId: string
  workflowName: string
  status: RunStatus
  trigger: RunTrigger
  startedAt: string
  completedAt?: string | null
  error?: string | null
  traceSummary: WorkflowRunTraceSummary[]
  agentOutput: unknown
}

// Process-local fallback used in dev when PG is disabled. Mirrors the table
// shape so callers don't branch on storage backend.
const memoryWorkflows = new Map<string, Workflow>()
const memoryRuns = new Map<string, WorkflowRun>()

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function rowToWorkflow(row: WorkflowRow): Workflow {
  return {
    id: row.id,
    client: row.client,
    name: row.name,
    description: row.description,
    nodes: (row.nodes as WorkflowNode[]) ?? [],
    edges: (row.edges as WorkflowEdge[]) ?? [],
    enabled: row.enabled,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastValidatedPolicyVersion: row.last_validated_policy_version ?? null,
    lastPolicyValidatedAt: row.last_policy_validated_at ?? null,
    lastPolicyFailures: asStringArray(row.last_policy_failures),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToRun(row: RunRow): WorkflowRun {
  const rawOutputs = (row.node_outputs as Record<string, unknown>) ?? {}
  const rawTrace = rawOutputs[TRACE_OUTPUT_KEY]
  const { [TRACE_OUTPUT_KEY]: _trace, ...nodeOutputs } = rawOutputs
  return {
    id: row.id,
    client: row.client,
    workflowId: row.workflow_id,
    status: row.status as RunStatus,
    trigger: row.trigger as RunTrigger,
    triggerData: (row.trigger_data as Record<string, unknown>) ?? {},
    nodeOutputs,
    trace: Array.isArray(rawTrace) ? rawTrace as WorkflowRunTraceStep[] : [],
    error: row.error,
    idempotencyKey: row.idempotency_key ?? null,
    policyVersion: row.policy_version ?? null,
    policyFailures: asStringArray(row.policy_failures),
    startedAt: row.started_at,
    completedAt: row.completed_at,
  }
}

function isSensitiveOutputKey(key: string): boolean {
  return SENSITIVE_OUTPUT_KEY_RE.test(key)
}

function sanitizedString(value: string): string {
  if (value.length <= MAX_SANITIZED_STRING_LENGTH) return value
  return `${value.slice(0, MAX_SANITIZED_STRING_LENGTH)}...[truncated ${value.length - MAX_SANITIZED_STRING_LENGTH} chars]`
}

function sanitizeWorkflowOutput(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') return sanitizedString(value)
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_SANITIZED_ARRAY_ITEMS).map(item => sanitizeWorkflowOutput(item, depth + 1))
    if (value.length > MAX_SANITIZED_ARRAY_ITEMS) items.push(`...[truncated ${value.length - MAX_SANITIZED_ARRAY_ITEMS} items]`)
    return items
  }
  if (!value || typeof value !== 'object') return null
  if (depth >= MAX_SANITIZED_DEPTH) return '[max depth reached]'

  const entries = Object.entries(value as Record<string, unknown>)
  const output: Record<string, unknown> = {}
  for (const [key, item] of entries.slice(0, MAX_SANITIZED_OBJECT_KEYS)) {
    output[key] = isSensitiveOutputKey(key) ? REDACTED_VALUE : sanitizeWorkflowOutput(item, depth + 1)
  }
  if (entries.length > MAX_SANITIZED_OBJECT_KEYS) {
    output.__truncatedKeys = entries.length - MAX_SANITIZED_OBJECT_KEYS
  }
  return output
}

function summarizeTrace(trace: WorkflowRunTraceStep[] | undefined): WorkflowRunTraceSummary[] {
  return (trace ?? []).map(step => ({
    nodeId: step.nodeId,
    nodeType: step.nodeType,
    label: step.label,
    status: step.status,
    durationMs: step.durationMs ?? null,
    error: step.error ?? null,
  }))
}

function agentOutputFromRun(run: WorkflowRun, workflowNodes: WorkflowNode[] = []): unknown {
  const trace = run.trace ?? []
  for (let i = trace.length - 1; i >= 0; i -= 1) {
    const step = trace[i]
    if (step.nodeType === 'agent_call' && step.output !== undefined) {
      return sanitizeWorkflowOutput(step.output)
    }
  }

  const nodes = workflowNodes.length > 0 ? workflowNodes : memoryWorkflows.get(run.workflowId)?.nodes ?? []
  for (const [nodeId, output] of Object.entries(run.nodeOutputs).reverse()) {
    const node = nodes.find(item => item.id === nodeId)
    if (node?.type === 'agent_call') return sanitizeWorkflowOutput(output)
  }
  return null
}

function runToWorkflowResult(
  run: WorkflowRun,
  workflowName: string | null | undefined,
  workflowNodes: WorkflowNode[] = [],
): WorkflowRunResult {
  return {
    id: run.id,
    workflowId: run.workflowId,
    workflowName: workflowName ?? 'Deleted workflow',
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt,
    completedAt: run.completedAt ?? null,
    error: run.error ?? null,
    traceSummary: summarizeTrace(run.trace),
    agentOutput: agentOutputFromRun(run, workflowNodes),
  }
}

export async function listWorkflows(client: string): Promise<Workflow[]> {
  if (!isPostgresStorageEnabled()) {
    return Array.from(memoryWorkflows.values())
      .filter(w => w.client === client)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  return withDbClient(async (db) => {
    const result = await db.query<WorkflowRow>(
      `SELECT * FROM nxflo_workflows WHERE client = $1 ORDER BY updated_at DESC`,
      [client],
    )
    return result.rows.map(rowToWorkflow)
  })
}

export async function getWorkflow(client: string, id: string): Promise<Workflow | null> {
  if (!isPostgresStorageEnabled()) {
    const wf = memoryWorkflows.get(id)
    return wf && wf.client === client ? wf : null
  }
  return withDbClient(async (db) => {
    const result = await db.query<WorkflowRow>(
      `SELECT * FROM nxflo_workflows WHERE client = $1 AND id = $2`,
      [client, id],
    )
    return result.rows[0] ? rowToWorkflow(result.rows[0]) : null
  })
}

export interface UpsertWorkflowInput {
  id: string
  client: string
  name: string
  description?: string | null
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
  enabled: boolean
  nextRunAt?: string | null
  lastValidatedPolicyVersion?: string | null
  lastPolicyValidatedAt?: string | null
  lastPolicyFailures?: string[]
}

export async function upsertWorkflow(input: UpsertWorkflowInput): Promise<Workflow> {
  const now = new Date().toISOString()
  if (!isPostgresStorageEnabled()) {
    const existing = memoryWorkflows.get(input.id)
    const workflow: Workflow = {
      id: input.id,
      client: input.client,
      name: input.name,
      description: input.description ?? null,
      nodes: input.nodes,
      edges: input.edges,
      enabled: input.enabled,
      nextRunAt: input.nextRunAt ?? null,
      lastRunAt: existing?.lastRunAt ?? null,
      lastValidatedPolicyVersion: input.lastValidatedPolicyVersion ?? existing?.lastValidatedPolicyVersion ?? null,
      lastPolicyValidatedAt: input.lastPolicyValidatedAt ?? existing?.lastPolicyValidatedAt ?? null,
      lastPolicyFailures: input.lastPolicyFailures ?? existing?.lastPolicyFailures ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    memoryWorkflows.set(workflow.id, workflow)
    return workflow
  }
  return withDbClient(async (db) => {
    const result = await db.query<WorkflowRow>(
      `INSERT INTO nxflo_workflows (
         id, client, name, description, nodes, edges, enabled, next_run_at,
         last_validated_policy_version, last_policy_validated_at, last_policy_failures
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $11::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         nodes = EXCLUDED.nodes,
         edges = EXCLUDED.edges,
         enabled = EXCLUDED.enabled,
         next_run_at = EXCLUDED.next_run_at,
         last_validated_policy_version = EXCLUDED.last_validated_policy_version,
         last_policy_validated_at = EXCLUDED.last_policy_validated_at,
         last_policy_failures = EXCLUDED.last_policy_failures,
         updated_at = NOW()
       WHERE nxflo_workflows.client = EXCLUDED.client
       RETURNING *`,
      [
        input.id,
        input.client,
        input.name,
        input.description ?? null,
        JSON.stringify(input.nodes),
        JSON.stringify(input.edges),
        input.enabled,
        input.nextRunAt ?? null,
        input.lastValidatedPolicyVersion ?? null,
        input.lastPolicyValidatedAt ?? null,
        JSON.stringify(input.lastPolicyFailures ?? []),
      ],
    )
    return rowToWorkflow(result.rows[0])
  })
}

/**
 * Seed a reactive workflow that, on every Pipedrive `lead.create` event for
 * the given client, runs a bounded read-only `lifecycle_manager` task that
 * PROPOSES (does not send) a welcome sequence.
 *
 * The workflow listens on the stable webhookId convention emitted by the
 * Pipedrive route: `pipedrive:lead.create:<client>`. Workflow policy at
 * workflows/policy.ts:130 blocks external_write from non-manual triggers,
 * so even if the specialist tried to send email/SMS, the runner would
 * refuse — by construction.
 *
 * Idempotent — re-running upserts the workflow row with id
 * `seed:pipedrive-lead-lifecycle:<client>`.
 */
export async function seedPipedriveLeadLifecycleWorkflow(client: string): Promise<Workflow> {
  const webhookId = `pipedrive:lead.create:${client}`
  const workflowId = `seed:pipedrive-lead-lifecycle:${client}`
  return upsertWorkflow({
    id: workflowId,
    client,
    name: 'Pipedrive lead → lifecycle proposal',
    description: 'On every Pipedrive lead.create event, ask lifecycle_manager to propose (NOT send) a welcome + 3-touch sequence. Read-only by webhook-trigger policy.',
    enabled: true,
    nodes: [
      {
        id: 'trigger',
        type: 'webhook_trigger',
        position: { x: 40, y: 40 },
        data: { webhookId },
      },
      {
        id: 'propose',
        type: 'agent_call',
        position: { x: 40, y: 180 },
        data: {
          agentType: 'lifecycle_manager',
          description: 'Draft welcome sequence proposal for new Pipedrive lead',
          prompt: [
            'A new lead just arrived from Pipedrive:',
            '',
            '```json',
            '{{$trigger}}',
            '```',
            '',
            'Propose (do NOT send) a welcome email + 3-touch nurture sequence:',
            '- Touch 1: welcome + immediate-value content',
            '- Touch 2 (+2 days): social proof / case study aligned to the lead source',
            '- Touch 3 (+5 days): soft CTA + booking link',
            '',
            'For each touch, output: subject line, preview text, full body, and a one-line "why now" rationale.',
            'Pull brand voice + personas before drafting.',
            'Do NOT call google_gmail_send_message or sms_campaign — this is a proposal for human review.',
          ].join('\n'),
          toolMode: 'read_only',
          budgetCeilingUsd: 0.50,
        },
      },
    ],
    edges: [
      { id: 'trigger→propose', source: 'trigger', target: 'propose' },
    ],
  })
}

export async function recordWorkflowPolicyValidation(
  client: string,
  id: string,
  validation: { policyVersion: string; failures: string[]; validatedAt?: string },
): Promise<void> {
  const validatedAt = validation.validatedAt ?? new Date().toISOString()
  if (!isPostgresStorageEnabled()) {
    const workflow = memoryWorkflows.get(id)
    if (!workflow || workflow.client !== client) return
    workflow.lastValidatedPolicyVersion = validation.policyVersion
    workflow.lastPolicyValidatedAt = validatedAt
    workflow.lastPolicyFailures = validation.failures
    memoryWorkflows.set(id, workflow)
    return
  }

  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_workflows
       SET last_validated_policy_version = $3,
           last_policy_validated_at = $4,
           last_policy_failures = $5::jsonb
       WHERE client = $1 AND id = $2`,
      [client, id, validation.policyVersion, validatedAt, JSON.stringify(validation.failures)],
    )
  })
}

export async function deleteWorkflow(client: string, id: string): Promise<boolean> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryWorkflows.get(id)
    if (!existing || existing.client !== client) return false
    memoryWorkflows.delete(id)
    return true
  }
  return withDbClient(async (db) => {
    const result = await db.query(
      `DELETE FROM nxflo_workflows WHERE client = $1 AND id = $2`,
      [client, id],
    )
    return (result.rowCount ?? 0) > 0
  })
}

export async function markWorkflowRan(id: string, nextRunAt: string | null): Promise<void> {
  if (!isPostgresStorageEnabled()) {
    const wf = memoryWorkflows.get(id)
    if (!wf) return
    wf.lastRunAt = new Date().toISOString()
    wf.nextRunAt = nextRunAt
    memoryWorkflows.set(id, wf)
    return
  }
  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_workflows SET last_run_at = NOW(), next_run_at = $2 WHERE id = $1`,
      [id, nextRunAt],
    )
  })
}

export async function getDueWorkflows(now: Date = new Date()): Promise<Workflow[]> {
  if (!isPostgresStorageEnabled()) {
    const nowIso = now.toISOString()
    return Array.from(memoryWorkflows.values())
      .filter(w => w.enabled && w.nextRunAt && w.nextRunAt <= nowIso)
  }
  return withDbClient(async (db) => {
    const result = await db.query<WorkflowRow>(
      `SELECT * FROM nxflo_workflows
       WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= $1
       ORDER BY next_run_at ASC
       LIMIT 50`,
      [now.toISOString()],
    )
    return result.rows.map(rowToWorkflow)
  })
}

function claimDueMemoryWorkflows(
  computeNextRun: (workflow: Workflow) => string | null,
  now: Date,
  limit: number,
): Workflow[] {
  const nowIso = now.toISOString()
  const due = Array.from(memoryWorkflows.values())
    .filter(w => w.enabled && w.nextRunAt && w.nextRunAt <= nowIso)
    .sort((a, b) => (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? ''))
    .slice(0, limit)

  for (const wf of due) {
    wf.lastRunAt = nowIso
    wf.nextRunAt = computeNextRun(wf)
    memoryWorkflows.set(wf.id, wf)
  }
  return due
}

export async function claimDueWorkflows(
  computeNextRun: (workflow: Workflow) => string | null,
  now: Date = new Date(),
  limit = 50,
): Promise<Workflow[]> {
  if (!isPostgresStorageEnabled()) {
    return claimDueMemoryWorkflows(computeNextRun, now, limit)
  }

  return withDbSession(async (db) => {
    await db.query('BEGIN')
    try {
      const result = await db.query<WorkflowRow>(
        `SELECT * FROM nxflo_workflows
         WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= $1
         ORDER BY next_run_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED`,
        [now.toISOString(), limit],
      )
      const workflows = result.rows.map(rowToWorkflow)
      for (const wf of workflows) {
        await db.query(
          `UPDATE nxflo_workflows SET last_run_at = NOW(), next_run_at = $2 WHERE id = $1`,
          [wf.id, computeNextRun(wf)],
        )
      }
      await db.query('COMMIT')
      return workflows
    } catch (err) {
      await db.query('ROLLBACK').catch(() => undefined)
      throw err
    }
  })
}

// Find workflows in any client whose webhook_trigger node matches this id.
// Used by the inbound webhook handler to dispatch payloads.
export async function findWorkflowsByWebhookId(webhookId: string): Promise<Workflow[]> {
  if (!isPostgresStorageEnabled()) {
    const matches: Workflow[] = []
    for (const wf of memoryWorkflows.values()) {
      if (!wf.enabled) continue
      const hit = wf.nodes.some(
        n => n.type === 'webhook_trigger' && n.data.webhookId === webhookId,
      )
      if (hit) matches.push(wf)
    }
    return matches
  }
  return withDbClient(async (db) => {
    // jsonb @> filter on each node's webhookId — uses the GIN index if added.
    const result = await db.query<WorkflowRow>(
      `SELECT * FROM nxflo_workflows
       WHERE enabled = true
         AND nodes @> $1::jsonb`,
      [JSON.stringify([{ type: 'webhook_trigger', data: { webhookId } }])],
    )
    return result.rows.map(rowToWorkflow)
  })
}

// ---- Runs ------------------------------------------------------------------

export interface CreateRunInput {
  id: string
  client: string
  workflowId: string
  trigger: RunTrigger
  triggerData: Record<string, unknown>
  idempotencyKey?: string | null
  policyVersion?: string | null
  policyFailures?: string[]
}

export async function createRun(input: CreateRunInput): Promise<WorkflowRun> {
  if (!isPostgresStorageEnabled()) {
    const run: WorkflowRun = {
      id: input.id,
      client: input.client,
      workflowId: input.workflowId,
      status: 'queued',
      trigger: input.trigger,
      triggerData: input.triggerData,
      nodeOutputs: {},
      trace: [],
      error: null,
      idempotencyKey: input.idempotencyKey ?? null,
      policyVersion: input.policyVersion ?? null,
      policyFailures: input.policyFailures ?? [],
      startedAt: new Date().toISOString(),
      completedAt: null,
    }
    memoryRuns.set(run.id, run)
    return run
  }
  return withDbClient(async (db) => {
    const result = await db.query<RunRow>(
      `INSERT INTO nxflo_workflow_runs (
         id, client, workflow_id, status, trigger, trigger_data,
         idempotency_key, policy_version, policy_failures
       )
       VALUES ($1, $2, $3, 'queued', $4, $5::jsonb, $6, $7, $8::jsonb)
       RETURNING *`,
      [
        input.id,
        input.client,
        input.workflowId,
        input.trigger,
        JSON.stringify(input.triggerData),
        input.idempotencyKey ?? null,
        input.policyVersion ?? null,
        JSON.stringify(input.policyFailures ?? []),
      ],
    )
    return rowToRun(result.rows[0])
  })
}

export async function updateRun(
  id: string,
  patch: {
    status?: RunStatus
    nodeOutputs?: Record<string, unknown>
    trace?: WorkflowRunTraceStep[]
    error?: string | null
    completed?: boolean
    policyVersion?: string | null
    policyFailures?: string[]
  },
): Promise<void> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryRuns.get(id)
    if (!existing) return
    if (patch.status) existing.status = patch.status
    if (patch.nodeOutputs) existing.nodeOutputs = patch.nodeOutputs
    if (patch.trace) existing.trace = patch.trace
    if (patch.error !== undefined) existing.error = patch.error
    if (patch.policyVersion !== undefined) existing.policyVersion = patch.policyVersion
    if (patch.policyFailures) existing.policyFailures = patch.policyFailures
    if (patch.completed) existing.completedAt = new Date().toISOString()
    memoryRuns.set(id, existing)
    return
  }
  await withDbClient(async (db) => {
    const sets: string[] = []
    const values: unknown[] = []
    let i = 1
    if (patch.status) { sets.push(`status = $${i++}`); values.push(patch.status) }
    if (patch.nodeOutputs || patch.trace) {
      const existingOutputs = patch.nodeOutputs ?? {}
      const outputPayload = patch.trace ? { ...existingOutputs, [TRACE_OUTPUT_KEY]: patch.trace } : existingOutputs
      sets.push(`node_outputs = $${i++}::jsonb`)
      values.push(JSON.stringify(outputPayload))
    }
    if (patch.error !== undefined) { sets.push(`error = $${i++}`); values.push(patch.error) }
    if (patch.policyVersion !== undefined) { sets.push(`policy_version = $${i++}`); values.push(patch.policyVersion) }
    if (patch.policyFailures) {
      sets.push(`policy_failures = $${i++}::jsonb`)
      values.push(JSON.stringify(patch.policyFailures))
    }
    if (patch.completed) { sets.push(`completed_at = NOW()`) }
    if (sets.length === 0) return
    values.push(id)
    await db.query(
      `UPDATE nxflo_workflow_runs SET ${sets.join(', ')} WHERE id = $${i}`,
      values,
    )
  })
}

export async function listRuns(client: string, workflowId: string, limit = 50): Promise<WorkflowRun[]> {
  if (!isPostgresStorageEnabled()) {
    return Array.from(memoryRuns.values())
      .filter(r => r.client === client && r.workflowId === workflowId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
  }
  return withDbClient(async (db) => {
    const result = await db.query<RunRow>(
      `SELECT * FROM nxflo_workflow_runs
       WHERE client = $1 AND workflow_id = $2
       ORDER BY started_at DESC
       LIMIT $3`,
      [client, workflowId, limit],
    )
    return result.rows.map(rowToRun)
  })
}

export async function listWorkflowResults(
  client: string,
  opts: { limit?: number; status?: RunStatus | null } = {},
): Promise<WorkflowRunResult[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)))
  const status = opts.status ?? null

  if (!isPostgresStorageEnabled()) {
    return Array.from(memoryRuns.values())
      .filter(run => run.client === client && run.trigger === 'schedule')
      .filter(run => !status || run.status === status)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
      .map(run => {
        const workflow = memoryWorkflows.get(run.workflowId)
        return runToWorkflowResult(run, workflow?.name, workflow?.nodes ?? [])
      })
  }

  return withDbClient(async (db) => {
    const values: unknown[] = [client]
    const statusClause = status ? `AND r.status = $${values.push(status)}` : ''
    values.push(limit)
    const result = await db.query<RunResultRow>(
      `SELECT r.*, w.name AS workflow_name, w.nodes AS workflow_nodes
       FROM nxflo_workflow_runs r
       LEFT JOIN nxflo_workflows w ON w.client = r.client AND w.id = r.workflow_id
       WHERE r.client = $1
         AND r.trigger = 'schedule'
         ${statusClause}
       ORDER BY r.started_at DESC
       LIMIT $${values.length}`,
      values,
    )
    return result.rows.map(row => runToWorkflowResult(
      rowToRun(row),
      row.workflow_name,
      Array.isArray(row.workflow_nodes) ? row.workflow_nodes as WorkflowNode[] : [],
    ))
  })
}
