import { isPostgresStorageEnabled, normalizeClientKey, withDbClient } from './connection.js'

export interface WorkflowCostEntryInput {
  client: string
  workflowId: string
  runId: string
  nodeId: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  createdAt?: string
}

interface WorkflowCostMemoryEntry extends WorkflowCostEntryInput {
  createdAt: string
}

interface MonthlyCostRow {
  total: string | number | null
}

const memoryWorkflowCostEntries: WorkflowCostMemoryEntry[] = []

function cleanTokenCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function cleanCostUsd(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function monthRange(monthKey: string): { startIso: string; endIso: string } {
  const match = monthKey.match(/^(\d{4})-(\d{2})$/)
  if (!match) throw new Error(`Invalid month key "${monthKey}". Expected YYYY-MM.`)
  const year = Number(match[1])
  const monthIndex = Number(match[2]) - 1
  const start = new Date(Date.UTC(year, monthIndex, 1))
  const end = new Date(Date.UTC(year, monthIndex + 1, 1))
  return { startIso: start.toISOString(), endIso: end.toISOString() }
}

export async function recordWorkflowCostEntry(input: WorkflowCostEntryInput): Promise<void> {
  const entry: WorkflowCostMemoryEntry = {
    ...input,
    model: input.model.trim() || 'unknown',
    inputTokens: cleanTokenCount(input.inputTokens),
    outputTokens: cleanTokenCount(input.outputTokens),
    cacheReadTokens: cleanTokenCount(input.cacheReadTokens),
    cacheWriteTokens: cleanTokenCount(input.cacheWriteTokens),
    costUsd: cleanCostUsd(input.costUsd),
    createdAt: input.createdAt ?? new Date().toISOString(),
  }

  if (!isPostgresStorageEnabled()) {
    memoryWorkflowCostEntries.push(entry)
    return
  }

  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_workflow_cost_entries (
         client, workflow_id, run_id, node_id, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         cost_usd, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)`,
      [
        normalizeClientKey(entry.client),
        entry.workflowId,
        entry.runId,
        entry.nodeId,
        entry.model,
        entry.inputTokens,
        entry.outputTokens,
        entry.cacheReadTokens,
        entry.cacheWriteTokens,
        entry.costUsd,
        entry.createdAt,
      ],
    )
  })
}

export async function monthlyWorkflowCostForClient(client: string, monthKey: string): Promise<number> {
  if (!isPostgresStorageEnabled()) {
    return memoryWorkflowCostEntries
      .filter(entry => entry.client === client && entry.createdAt.startsWith(monthKey))
      .reduce((sum, entry) => sum + entry.costUsd, 0)
  }

  const { startIso, endIso } = monthRange(monthKey)
  return withDbClient(async (db) => {
    const result = await db.query<MonthlyCostRow>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total
       FROM nxflo_workflow_cost_entries
       WHERE client = $1
         AND created_at >= $2::timestamptz
         AND created_at < $3::timestamptz`,
      [normalizeClientKey(client), startIso, endIso],
    )
    return Number(result.rows[0]?.total ?? 0)
  })
}

// Ledger workflow_id for the public widget chat endpoint. Shared so the writer
// (widgetChat.recordWorkflowCostEntry) and the widget-only sum below cannot drift.
export const WIDGET_COST_WORKFLOW_ID = 'widget-chat'

// Widget-only month-to-date cost. The public widget is unauthenticated + open-CORS,
// so its spend is bounded by its OWN cap and is excluded from the gate that controls
// the tenant's in-app agent (assertWithinBudget) — public abuse must never lock a
// paying tenant out of their own product. Same monthly window as above, filtered to
// the widget workflow id.
export async function monthlyWidgetWorkflowCostForClient(client: string, monthKey: string): Promise<number> {
  if (!isPostgresStorageEnabled()) {
    return memoryWorkflowCostEntries
      .filter(entry => entry.client === client && entry.workflowId === WIDGET_COST_WORKFLOW_ID && entry.createdAt.startsWith(monthKey))
      .reduce((sum, entry) => sum + entry.costUsd, 0)
  }

  const { startIso, endIso } = monthRange(monthKey)
  return withDbClient(async (db) => {
    const result = await db.query<MonthlyCostRow>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total
       FROM nxflo_workflow_cost_entries
       WHERE client = $1
         AND workflow_id = $2
         AND created_at >= $3::timestamptz
         AND created_at < $4::timestamptz`,
      [normalizeClientKey(client), WIDGET_COST_WORKFLOW_ID, startIso, endIso],
    )
    return Number(result.rows[0]?.total ?? 0)
  })
}
