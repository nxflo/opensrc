import { listSessions, loadSessionCost } from './storage.js'
import { listWorkspaces } from '../auth/workspaces.js'
import type { WorkspaceRecord } from '../auth/workspaces.js'
import { monthlyWidgetWorkflowCostForClient, monthlyWorkflowCostForClient } from '../storage/postgres/workflowCosts.js'
import { logBudgetEvent } from '../../shared/log.js'

export interface BudgetStatus {
  client: string
  monthKey: string            // "2026-04"
  spentUsd: number            // total LLM spend this month
  capUsd: number | null       // null = unlimited
  remainingUsd: number | null // capUsd - spentUsd (null if unlimited)
  exceeded: boolean           // spentUsd >= capUsd
  approaching: boolean        // spentUsd >= 80% of cap
}

function currentMonthKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

async function monthlySessionCostForClient(client: string, monthKey: string): Promise<number> {
  const sessions = await listSessions(client)
  const costs = await Promise.all(
    sessions
      .filter(s => s.createdAt.startsWith(monthKey))
      .map(s => loadSessionCost(s.id).then(c => c.totalCostUsd).catch(() => 0)),
  )
  return costs.reduce((a, b) => a + b, 0)
}

/**
 * Sum all model costs for a client within the current calendar month.
 * Includes live chat/session turns and autonomous workflow agent turns.
 */
export async function monthlyCostForClient(client: string): Promise<number> {
  const monthKey = currentMonthKey()
  const [sessionCost, workflowCost] = await Promise.all([
    monthlySessionCostForClient(client, monthKey),
    monthlyWorkflowCostForClient(client, monthKey),
  ])
  return sessionCost + workflowCost
}

/**
 * Month-to-date spend from the PUBLIC widget endpoint only. Tracked separately so
 * it is bounded by its own widget cap and EXCLUDED from `assertWithinBudget` — an
 * unauthenticated visitor draining the widget must never block the tenant's own
 * in-app agent or be governed by the tenant's product budget.
 */
export async function monthlyWidgetCostForClient(client: string): Promise<number> {
  return monthlyWidgetWorkflowCostForClient(client, currentMonthKey())
}

/**
 * Return the most permissive cap set across any active workspace for this client.
 * Multiple workspace tokens can share a client (e.g. one token per user);
 * we take the max cap so raising the cap on any token lifts the client's ceiling.
 * Returns null if no cap is configured on any active workspace.
 */
export async function effectiveCapForClient(client: string): Promise<number | null> {
  const workspaces = await listWorkspaces()
  const caps = workspaces
    .filter(w => w.active && w.client === client && typeof w.monthlyBudgetUsd === 'number')
    .map(w => w.monthlyBudgetUsd as number)
  if (caps.length === 0) return null
  return Math.max(...caps)
}

export async function budgetStatusForClient(client: string): Promise<BudgetStatus> {
  const [spentUsd, capUsd] = await Promise.all([
    monthlyCostForClient(client),
    effectiveCapForClient(client),
  ])
  const exceeded = capUsd !== null && spentUsd >= capUsd
  const approaching = capUsd !== null && spentUsd >= capUsd * 0.8 && !exceeded
  return {
    client,
    monthKey: currentMonthKey(),
    spentUsd,
    capUsd,
    remainingUsd: capUsd === null ? null : Math.max(0, capUsd - spentUsd),
    exceeded,
    approaching,
  }
}

export function budgetStatusForWorkspace(record: WorkspaceRecord): Promise<BudgetStatus> {
  return budgetStatusForClient(record.client)
}

/**
 * Throws if the client is over their monthly budget cap.
 * Called from agentRunner before any LLM API call is made.
 */
export async function assertWithinBudget(client: string): Promise<void> {
  const capUsd = await effectiveCapForClient(client)
  if (capUsd === null) return // no cap configured → unlimited (unchanged no-op)
  // Gate the tenant's own in-app agent on PRODUCT spend only. Public widget spend
  // (workflowId 'widget-chat') is bounded by its own cap and excluded here, so an
  // unauthenticated visitor can never drive a paying tenant over their cap and lock
  // them out of the product they pay for.
  const [totalUsd, widgetUsd] = await Promise.all([
    monthlyCostForClient(client),
    monthlyWidgetCostForClient(client),
  ])
  const spentUsd = Math.max(0, totalUsd - widgetUsd)
  const monthKey = currentMonthKey()
  if (spentUsd >= capUsd) {
    // Emit before throwing so the alert trips even if the caller swallows the
    // exception up-stack — breach rate is the signal the team responds to.
    logBudgetEvent({ workspace_id: client, kind: 'breach', scope: 'session_monthly', spent_usd: spentUsd, cap_usd: capUsd })
    throw new Error(
      `Monthly budget exceeded for this workspace: $${spentUsd.toFixed(2)} ` +
      `spent against $${capUsd.toFixed(2)} cap for ${monthKey}. ` +
      `Contact your admin to raise the cap or wait until next month.`,
    )
  }
  if (spentUsd >= capUsd * 0.8) {
    logBudgetEvent({ workspace_id: client, kind: 'warn', scope: 'session_monthly', spent_usd: spentUsd, cap_usd: capUsd })
  }
}
