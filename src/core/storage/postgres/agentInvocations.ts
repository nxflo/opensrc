/**
 * agentInvocations.ts — durable record of every chat/workflow-spawned
 * sub-agent + team task. Populated by an onAgentComplete hook registered in
 * src/core/agents/defaultHooks.ts.
 *
 * Schema lives in src/core/storage/postgres/connection.ts (CREATE TABLE IF
 * NOT EXISTS nxflo_agent_invocations) — added in the same PR as this helper.
 *
 * Falls back to an in-memory Map when isPostgresStorageEnabled() is false, so
 * local dev + tests without Postgres still record invocations and the
 * orchestrator's cross-session recall path stays exercised.
 */
import { createHash, randomUUID } from 'node:crypto'
import { isPostgresStorageEnabled, withDbClient } from './connection.js'

export type AgentInvocationKind = 'agent' | 'team' | 'team_task'
export type AgentInvocationStatus = 'running' | 'final' | 'needs_clarification' | 'failed' | 'budget_exceeded' | 'cancelled'

export interface AgentInvocationRecord {
  id: string
  workspaceId: string
  sessionId?: string
  workflowRunId?: string
  parentId?: string
  kind: AgentInvocationKind
  agentType?: string
  teamId?: string
  description: string
  promptHash: string
  status: AgentInvocationStatus
  turnsUsed?: number
  costUsd?: number
  confirmedWrite: boolean
  userConfirmationQuote?: string
  outcomeText?: string
  outcomeData?: Record<string, unknown>
  startedAt: Date
  endedAt?: Date
}

export interface StartAgentInvocationInput {
  workspaceId: string
  sessionId?: string
  workflowRunId?: string
  parentId?: string
  kind: AgentInvocationKind
  agentType?: string
  teamId?: string
  description: string
  prompt: string
  confirmedWrite?: boolean
  userConfirmationQuote?: string
  startedAt?: Date
}

export interface CompleteAgentInvocationInput {
  id: string
  status: AgentInvocationStatus
  turnsUsed?: number
  costUsd?: number
  outcomeText?: string
  outcomeData?: Record<string, unknown>
  endedAt?: Date
}

export interface ListInvocationsFilter {
  workspaceId: string
  sessionId?: string
  agentType?: string
  status?: AgentInvocationStatus
  since?: Date
  limit?: number
}

export interface RecentFinding {
  id: string
  agentType: string
  promptHash: string
  outcomeText: string
  costUsd?: number
  endedAt: Date
}

const memoryInvocations = new Map<string, AgentInvocationRecord>()

export function hashPrompt(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex').slice(0, 32)
}

export async function startAgentInvocation(input: StartAgentInvocationInput): Promise<string> {
  const id = randomUUID()
  const startedAt = input.startedAt ?? new Date()
  const promptHash = hashPrompt(input.prompt)
  const record: AgentInvocationRecord = {
    id,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    workflowRunId: input.workflowRunId,
    parentId: input.parentId,
    kind: input.kind,
    agentType: input.agentType,
    teamId: input.teamId,
    description: input.description,
    promptHash,
    status: 'running',
    confirmedWrite: input.confirmedWrite === true,
    userConfirmationQuote: input.userConfirmationQuote,
    startedAt,
  }

  if (!isPostgresStorageEnabled()) {
    memoryInvocations.set(id, record)
    return id
  }

  await withDbClient(async db => {
    await db.query(
      `INSERT INTO nxflo_agent_invocations (
         id, workspace_id, session_id, workflow_run_id, parent_id, kind, agent_type, team_id,
         description, prompt_hash, status, confirmed_write, user_confirmation_quote, started_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'running', $11, $12, $13)`,
      [
        id,
        input.workspaceId,
        input.sessionId ?? null,
        input.workflowRunId ?? null,
        input.parentId ?? null,
        input.kind,
        input.agentType ?? null,
        input.teamId ?? null,
        input.description,
        promptHash,
        record.confirmedWrite,
        input.userConfirmationQuote ?? null,
        startedAt.toISOString(),
      ],
    )
  })
  return id
}

export async function completeAgentInvocation(input: CompleteAgentInvocationInput): Promise<void> {
  const endedAt = input.endedAt ?? new Date()

  if (!isPostgresStorageEnabled()) {
    const existing = memoryInvocations.get(input.id)
    if (!existing) return
    existing.status = input.status
    existing.turnsUsed = input.turnsUsed
    existing.costUsd = input.costUsd
    existing.outcomeText = input.outcomeText
    existing.outcomeData = input.outcomeData
    existing.endedAt = endedAt
    return
  }

  await withDbClient(async db => {
    await db.query(
      `UPDATE nxflo_agent_invocations
         SET status = $2,
             turns_used = $3,
             cost_usd = $4,
             outcome_text = $5,
             outcome_data = $6::jsonb,
             ended_at = $7
       WHERE id = $1`,
      [
        input.id,
        input.status,
        input.turnsUsed ?? null,
        input.costUsd ?? null,
        input.outcomeText ?? null,
        input.outcomeData ? JSON.stringify(input.outcomeData) : null,
        endedAt.toISOString(),
      ],
    )
  })
}

export async function listInvocations(filter: ListInvocationsFilter): Promise<AgentInvocationRecord[]> {
  if (!isPostgresStorageEnabled()) {
    const rows = [...memoryInvocations.values()]
      .filter(r => r.workspaceId === filter.workspaceId)
      .filter(r => !filter.sessionId || r.sessionId === filter.sessionId)
      .filter(r => !filter.agentType || r.agentType === filter.agentType)
      .filter(r => !filter.status || r.status === filter.status)
      .filter(r => !filter.since || r.startedAt >= filter.since)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, filter.limit ?? 100)
    return rows
  }

  const where: string[] = ['workspace_id = $1']
  const params: unknown[] = [filter.workspaceId]
  if (filter.sessionId) { params.push(filter.sessionId); where.push(`session_id = $${params.length}`) }
  if (filter.agentType) { params.push(filter.agentType); where.push(`agent_type = $${params.length}`) }
  if (filter.status)    { params.push(filter.status);    where.push(`status = $${params.length}`) }
  if (filter.since)     { params.push(filter.since.toISOString()); where.push(`started_at >= $${params.length}`) }
  const limit = filter.limit ?? 100
  params.push(limit)
  const limitParam = `$${params.length}`

  return withDbClient(async db => {
    const result = await db.query<AgentInvocationRow>(
      `SELECT * FROM nxflo_agent_invocations
        WHERE ${where.join(' AND ')}
        ORDER BY started_at DESC
        LIMIT ${limitParam}`,
      params,
    )
    return result.rows.map(rowToRecord)
  })
}

/**
 * Look up a recent final-status invocation matching workspaceId + agentType +
 * promptHash. Used by the orchestrator to skip re-spawning a researcher when
 * an identical question was answered recently (cross-session memory).
 *
 * `maxAgeMs` defaults to 24h. Returns the most-recent match or null.
 */
export async function findRecentFinding(
  workspaceId: string,
  agentType: string,
  promptHash: string,
  maxAgeMs: number = 24 * 60 * 60 * 1000,
): Promise<RecentFinding | null> {
  const cutoff = new Date(Date.now() - maxAgeMs)

  if (!isPostgresStorageEnabled()) {
    const matches = [...memoryInvocations.values()]
      .filter(r => r.workspaceId === workspaceId)
      .filter(r => r.agentType === agentType)
      .filter(r => r.promptHash === promptHash)
      .filter(r => r.status === 'final')
      .filter(r => r.endedAt && r.endedAt >= cutoff)
      .sort((a, b) => (b.endedAt!.getTime()) - (a.endedAt!.getTime()))
    const m = matches[0]
    if (!m || !m.endedAt) return null
    return {
      id: m.id,
      agentType: m.agentType!,
      promptHash: m.promptHash,
      outcomeText: m.outcomeText ?? '',
      costUsd: m.costUsd,
      endedAt: m.endedAt,
    }
  }

  return withDbClient(async db => {
    const result = await db.query<{
      id: string
      agent_type: string
      prompt_hash: string
      outcome_text: string | null
      cost_usd: string | number | null
      ended_at: string | Date
    }>(
      `SELECT id, agent_type, prompt_hash, outcome_text, cost_usd, ended_at
         FROM nxflo_agent_invocations
        WHERE workspace_id = $1
          AND agent_type = $2
          AND prompt_hash = $3
          AND status = 'final'
          AND ended_at >= $4
        ORDER BY ended_at DESC
        LIMIT 1`,
      [workspaceId, agentType, promptHash, cutoff.toISOString()],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      id: row.id,
      agentType: row.agent_type,
      promptHash: row.prompt_hash,
      outcomeText: row.outcome_text ?? '',
      costUsd: row.cost_usd != null ? Number(row.cost_usd) : undefined,
      endedAt: row.ended_at instanceof Date ? row.ended_at : new Date(row.ended_at),
    }
  })
}

/** Test-only. Clears the in-memory fallback store. */
export function resetAgentInvocationMemory(): void {
  memoryInvocations.clear()
}

// ── Internals ───────────────────────────────────────────────────────────────

interface AgentInvocationRow {
  id: string
  workspace_id: string
  session_id: string | null
  workflow_run_id: string | null
  parent_id: string | null
  kind: string
  agent_type: string | null
  team_id: string | null
  description: string
  prompt_hash: string
  status: string
  turns_used: number | null
  cost_usd: string | number | null
  confirmed_write: boolean | null
  user_confirmation_quote: string | null
  outcome_text: string | null
  outcome_data: Record<string, unknown> | null
  started_at: string | Date
  ended_at: string | Date | null
}

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value)
}

function rowToRecord(row: AgentInvocationRow): AgentInvocationRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id ?? undefined,
    workflowRunId: row.workflow_run_id ?? undefined,
    parentId: row.parent_id ?? undefined,
    kind: row.kind as AgentInvocationKind,
    agentType: row.agent_type ?? undefined,
    teamId: row.team_id ?? undefined,
    description: row.description,
    promptHash: row.prompt_hash,
    status: row.status as AgentInvocationStatus,
    turnsUsed: row.turns_used ?? undefined,
    costUsd: row.cost_usd != null ? Number(row.cost_usd) : undefined,
    confirmedWrite: row.confirmed_write === true,
    userConfirmationQuote: row.user_confirmation_quote ?? undefined,
    outcomeText: row.outcome_text ?? undefined,
    outcomeData: row.outcome_data ?? undefined,
    startedAt: toDate(row.started_at),
    endedAt: row.ended_at ? toDate(row.ended_at) : undefined,
  }
}
