import { listInvocations, type AgentInvocationRecord } from '../storage/postgres/agentInvocations.js'
import { isPostgresStorageEnabled } from '../storage/postgres/connection.js'
import { isTrajectoryRoutingEnabled } from '../../shared/config/featureFlags.js'

// Trajectory-aware routing — the orchestrator learns from specialist history.
// Before dispatching a specialist, the chat harness asks: "how have recent
// runs of this agentType gone in this workspace?" If most recent runs failed,
// a reliability notice is (a) prepended to the specialist's prompt and
// (b) appended to the orchestrator's tool_result so it can re-route or warn
// the user. NEVER hard-blocks — an unreliable specialist may still be the
// right one, and history can be stale.
//
// getAgentTrajectoryNotice sits on the chat hot path, so it is aggressively
// fail-open: flag off → null, PG off → null, query error → null, and the
// whole lookup races a 500ms timeout so a slow pool can't stall dispatch.

const DEFAULT_WINDOW = 5
const DEFAULT_FAIL_THRESHOLD = 3
const LOOKUP_TIMEOUT_MS = 500

const FAILURE_STATUSES = new Set(['failed', 'budget_exceeded'])

export interface TrajectoryEvaluation {
  failed: number
  total: number
  warning: string | null
}

/**
 * Pure reduction of recent invocation records (most-recent-first) into a
 * reliability verdict — the unit-test surface.
 */
export function evaluateTrajectory(
  records: AgentInvocationRecord[],
  opts: { failThreshold?: number; window?: number } = {},
): TrajectoryEvaluation {
  const window = opts.window ?? DEFAULT_WINDOW
  const failThreshold = opts.failThreshold ?? DEFAULT_FAIL_THRESHOLD
  // Ignore in-flight runs — they haven't succeeded or failed yet.
  const settled = records.filter((r) => r.status !== 'running').slice(0, window)
  const failed = settled.filter((r) => FAILURE_STATUSES.has(r.status)).length

  if (settled.length === 0 || failed < failThreshold) {
    return { failed, total: settled.length, warning: null }
  }
  return {
    failed,
    total: settled.length,
    warning: `${failed} of the last ${settled.length} runs of this specialist failed in this workspace. Proceed carefully: prefer smaller, verifiable steps, and report partial findings instead of failing silently. The orchestrator may want to re-route or split this task.`,
  }
}

/**
 * Hot-path lookup. Returns a reliability notice string, or null when there is
 * nothing to say — and null on EVERY failure mode (flag off, PG off, query
 * error, timeout). The dispatch must never block on history.
 */
export async function getAgentTrajectoryNotice(
  workspaceId: string,
  agentType: string,
): Promise<string | null> {
  if (!isTrajectoryRoutingEnabled()) return null
  if (!isPostgresStorageEnabled()) return null
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS))
    const lookup = listInvocations({ workspaceId, agentType, limit: DEFAULT_WINDOW + 2 })
      .then((records) => evaluateTrajectory(records).warning)
      .catch(() => null)
    return await Promise.race([lookup, timeout])
  } catch {
    return null
  }
}
