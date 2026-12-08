import { isPostgresStorageEnabled, withDbClient } from './connection.js'

export type WorkflowNodeAttemptStatus = 'running' | 'success' | 'failed'

export interface WorkflowNodeAttemptInput {
  client: string
  workflowId: string
  runId: string
  nodeId: string
  nodeType: string
  idempotencyKey: string
  inputHash: string
  risk: string
  toolName?: string | null
}

export interface WorkflowNodeAttemptRecord extends WorkflowNodeAttemptInput {
  status: WorkflowNodeAttemptStatus
  attemptCount: number
  output?: unknown
  error?: string | null
  startedAt: string
  completedAt?: string | null
  updatedAt: string
}

export interface WorkflowNodeAttemptClaim {
  shouldExecute: boolean
  record: WorkflowNodeAttemptRecord
}

type AttemptRow = {
  client: string
  workflow_id: string
  run_id: string
  node_id: string
  node_type: string
  idempotency_key: string
  input_hash: string
  risk: string
  tool_name: string | null
  status: WorkflowNodeAttemptStatus
  attempt_count: number
  output: unknown
  error: string | null
  started_at: string
  completed_at: string | null
  updated_at: string
}

const memoryAttempts = new Map<string, WorkflowNodeAttemptRecord>()

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function fromRow(row: AttemptRow): WorkflowNodeAttemptRecord {
  return {
    client: row.client,
    workflowId: row.workflow_id,
    runId: row.run_id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    idempotencyKey: row.idempotency_key,
    inputHash: row.input_hash,
    risk: row.risk,
    toolName: row.tool_name,
    status: row.status,
    attemptCount: row.attempt_count,
    output: row.output,
    error: row.error,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  }
}

function assertSameInputHash(existing: WorkflowNodeAttemptRecord, inputHash: string): void {
  if (existing.inputHash === inputHash) return
  throw new Error(`Workflow node idempotency key ${existing.idempotencyKey} was reused with different input.`)
}

function claimExistingMemoryAttempt(existing: WorkflowNodeAttemptRecord, input: WorkflowNodeAttemptInput): WorkflowNodeAttemptClaim {
  assertSameInputHash(existing, input.inputHash)
  if (existing.status === 'success') return { shouldExecute: false, record: existing }
  if (existing.status === 'running') return { shouldExecute: false, record: existing }

  const now = new Date().toISOString()
  const next: WorkflowNodeAttemptRecord = {
    ...existing,
    status: 'running',
    attemptCount: existing.attemptCount + 1,
    error: null,
    output: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  }
  memoryAttempts.set(input.idempotencyKey, next)
  return { shouldExecute: true, record: next }
}

export async function claimWorkflowNodeAttempt(input: WorkflowNodeAttemptInput): Promise<WorkflowNodeAttemptClaim> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryAttempts.get(input.idempotencyKey)
    if (existing) return claimExistingMemoryAttempt(existing, input)

    const now = new Date().toISOString()
    const record: WorkflowNodeAttemptRecord = {
      ...input,
      toolName: input.toolName ?? null,
      status: 'running',
      attemptCount: 1,
      output: null,
      error: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    }
    memoryAttempts.set(input.idempotencyKey, record)
    return { shouldExecute: true, record }
  }

  return withDbClient(async (db) => {
    const existing = await db.query<AttemptRow>(
      `SELECT client, workflow_id, run_id, node_id, node_type, idempotency_key, input_hash,
              risk, tool_name, status, attempt_count, output, error,
              started_at::text, completed_at::text, updated_at::text
       FROM nxflo_workflow_node_attempts
       WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    )
    const existingRecord = existing.rows[0] ? fromRow(existing.rows[0]) : null
    if (existingRecord) {
      assertSameInputHash(existingRecord, input.inputHash)
      if (existingRecord.status === 'success') return { shouldExecute: false, record: existingRecord }
      if (existingRecord.status === 'running') return { shouldExecute: false, record: existingRecord }

      const updated = await db.query<AttemptRow>(
        `UPDATE nxflo_workflow_node_attempts
         SET status = 'running',
             attempt_count = attempt_count + 1,
             output = NULL,
             error = NULL,
             started_at = clock_timestamp(),
             completed_at = NULL,
             updated_at = clock_timestamp()
         WHERE idempotency_key = $1
         RETURNING client, workflow_id, run_id, node_id, node_type, idempotency_key, input_hash,
                   risk, tool_name, status, attempt_count, output, error,
                   started_at::text, completed_at::text, updated_at::text`,
        [input.idempotencyKey],
      )
      return { shouldExecute: true, record: fromRow(updated.rows[0]) }
    }

    try {
      const inserted = await db.query<AttemptRow>(
        `INSERT INTO nxflo_workflow_node_attempts (
           client, workflow_id, run_id, node_id, node_type, idempotency_key,
           input_hash, risk, tool_name, status, attempt_count
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', 1)
         RETURNING client, workflow_id, run_id, node_id, node_type, idempotency_key, input_hash,
                   risk, tool_name, status, attempt_count, output, error,
                   started_at::text, completed_at::text, updated_at::text`,
        [
          input.client,
          input.workflowId,
          input.runId,
          input.nodeId,
          input.nodeType,
          input.idempotencyKey,
          input.inputHash,
          input.risk,
          input.toolName ?? null,
        ],
      )
      return { shouldExecute: true, record: fromRow(inserted.rows[0]) }
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      return claimWorkflowNodeAttempt(input)
    }
  })
}

export async function completeWorkflowNodeAttempt(
  idempotencyKey: string,
  result: { status: Exclude<WorkflowNodeAttemptStatus, 'running'>; output?: unknown; error?: string | null },
): Promise<void> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryAttempts.get(idempotencyKey)
    if (!existing) return
    const now = new Date().toISOString()
    memoryAttempts.set(idempotencyKey, {
      ...existing,
      status: result.status,
      output: result.output ?? null,
      error: result.error ?? null,
      completedAt: now,
      updatedAt: now,
    })
    return
  }

  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_workflow_node_attempts
       SET status = $2,
           output = $3::jsonb,
           error = $4,
           completed_at = clock_timestamp(),
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1`,
      [idempotencyKey, result.status, JSON.stringify(result.output ?? null), result.error ?? null],
    )
  })
}
