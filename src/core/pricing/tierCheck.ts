/**
 * tierCheck.ts — DB-aware shim over the pure `tierPolicy.checkInvocation()`.
 *
 * Flow: fetch the workspace row + today's invocation count + month's spend,
 * call the pure policy, emit a structured log event, return the verdict.
 *
 * Gated by NXFLO_TIER_POLICY_LOG=1 (observation mode, default off). Callers
 * that receive { allowed: false } may enforce or not — this module doesn't
 * act on the verdict itself. Flag NXFLO_TIER_ENFORCEMENT=1 is checked by
 * the caller via tierPolicy.isTierEnforcementEnabled().
 */

import { withDbClient, withDbSession, isPostgresStorageEnabled } from '../storage/postgres/connection.js'
import { log, logSkillInvocation, logBudgetEvent } from '../../shared/log.js'
import {
  checkInvocation,
  type AllowDecision,
  type WorkspacePolicyView,
} from './tierPolicy.js'

export function isTierPolicyLogEnabled(): boolean {
  return process.env.NXFLO_TIER_POLICY_LOG === '1'
}

interface TierCheckParams {
  /** Workspace token OR client key — whichever the runner has. */
  workspaceToken: string
  /** Model the skill will invoke. Fed to the model-tier gate. */
  modelName: string
  /** Skill id being invoked, for log context. */
  skillId?: string
}

/**
 * Verdict + invocation id. Deny paths also return an id when the phantom
 * observation row was written — callers running in observe-only mode settle
 * that id with the real outcome/cost. settleSkillInvocation preserves the
 * `observed_deny` outcome via a CASE, so the deny-rate signal stays intact
 * while the actual execution data lands on the same row.
 */
type DenyVerdict = Extract<AllowDecision, { allowed: false }>
export type ReservationOutcome =
  | { allowed: true; invocationId: number | null }
  | (DenyVerdict & { invocationId: number | null })

/**
 * SELECT the workspace policy row + today's started invocations + month's
 * billed spend. Kept as a helper so `runTierCheck` (read-only check) and
 * `reserveSkillInvocation` (check-then-insert under lock) share the same query
 * shape. Count filters on `started_at` not `completed_at` — a skill that has
 * started but not finished still consumes its slot of the daily cap.
 */
/**
 * Result of a workspace lookup — the canonical `token` is the authoritative
 * identifier for locking, counting, and INSERTing. Callers that passed a
 * client key still get the token back, so downstream writes land in one
 * place regardless of which alias came in.
 */
interface PolicyViewResult {
  view: WorkspacePolicyView | null
  canonicalToken: string | null
  todaysCount: number
  monthlyBilled: number
}

async function loadPolicyView(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
  params: TierCheckParams,
): Promise<PolicyViewResult> {
  const wsResult = await db.query(
    `SELECT token, tier, inference_provider, inference_endpoint, daily_invocation_cap,
            model_tier, monthly_budget_usd
     FROM nxflo_workspaces
     WHERE token = $1 OR client = $1
     LIMIT 1`,
    [params.workspaceToken],
  )
  const row = wsResult.rows[0] as {
    token: string
    tier: string | null
    inference_provider: string | null
    inference_endpoint: string | null
    daily_invocation_cap: number | null
    model_tier: string | null
    monthly_budget_usd: string | null
  } | undefined
  if (!row) return { view: null, canonicalToken: null, todaysCount: 0, monthlyBilled: 0 }

  const canonicalToken = row.token
  const view: WorkspacePolicyView = {
    token: canonicalToken,
    tier: row.tier as WorkspacePolicyView['tier'],
    inferenceProvider: row.inference_provider as WorkspacePolicyView['inferenceProvider'],
    inferenceEndpoint: row.inference_endpoint,
    dailyInvocationCap: row.daily_invocation_cap,
    modelTier: row.model_tier as WorkspacePolicyView['modelTier'],
    monthlyBudgetUsd: row.monthly_budget_usd ? parseFloat(row.monthly_budget_usd) : null,
  }

  let todaysCount = 0
  let monthlyBilled = 0
  if (view.tier !== null && (view.dailyInvocationCap !== null || view.monthlyBudgetUsd !== null)) {
    // Filter by workspace_id = canonicalToken (NOT the raw input) so a client-
    // key caller and a token caller see the same slice of history.
    // Exclude 'observed_deny' rows — those are phantom records written when a
    // verdict would-have-denied; they must not count toward the cap or billed
    // spend themselves, otherwise a workspace being measured would hit its
    // cap via its own deny events.
    //
    // date_trunc('day' | 'month', NOW()) uses the session timezone, which is
    // UTC on our Cloud SQL instance — intentional. All time windows in the
    // tier system are UTC by design so there's no per-workspace timezone
    // column, no DST edge cases, and one documented reset rule. Users in
    // PHX see their daily cap reset at 5pm local; that's the design, not a
    // bug. Do not switch this to AT TIME ZONE without a product review.
    const agg = await db.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE started_at >= date_trunc('day', NOW())
             AND outcome <> 'observed_deny'
         ) ::text AS today_count,
         COALESCE(
           SUM(cost_usd) FILTER (
             WHERE started_at >= date_trunc('month', NOW())
               AND outcome <> 'observed_deny'
           ),
           0
         )::text AS month_usd
       FROM nxflo_skill_invocations
       WHERE workspace_id = $1`,
      [canonicalToken],
    )
    const aggRow = agg.rows[0] as { today_count?: string; month_usd?: string | null } | undefined
    todaysCount = parseInt(aggRow?.today_count ?? '0', 10)
    monthlyBilled = parseFloat(aggRow?.month_usd ?? '0')
  }

  return { view, canonicalToken, todaysCount, monthlyBilled }
}

function logVerdict(params: TierCheckParams, view: WorkspacePolicyView | null, counts: { today: number; monthly: number }, verdict: AllowDecision): void {
  if (!isTierPolicyLogEnabled()) return
  const base = {
    event: 'tier_policy_check',
    workspace: params.workspaceToken,
    skill: params.skillId,
    model: params.modelName,
    tier: view?.tier ?? null,
    today_count: counts.today,
    monthly_billed_usd: counts.monthly,
  }
  if (verdict.allowed) {
    log.debug(base, 'tier check allowed')
  } else {
    log.warn({ ...base, deny_code: verdict.code, deny_reason: verdict.reason }, 'tier check denied')
  }
}

/**
 * Read-only policy check — does NOT reserve a slot. Prefer `reserveSkillInvocation`
 * for code paths that actually run a skill; this exists for UI/status queries
 * that want to show a verdict without side-effects.
 */
export async function runTierCheck(params: TierCheckParams): Promise<AllowDecision> {
  if (!isPostgresStorageEnabled()) return { allowed: true }
  try {
    return await withDbClient(async (db) => {
      const { view, todaysCount, monthlyBilled } = await loadPolicyView(db, params)
      if (!view) {
        log.warn({ workspace: params.workspaceToken, skill: params.skillId }, 'tier_check_no_workspace_row')
        return { allowed: true }
      }
      const verdict = checkInvocation({
        workspace: view,
        modelName: params.modelName,
        todaysInvocationCount: todaysCount,
        monthlyBilledUsd: monthlyBilled,
      })
      logVerdict(params, view, { today: todaysCount, monthly: monthlyBilled }, verdict)
      emitTierDenyBudgetEvents(params, view, { today: todaysCount, monthly: monthlyBilled }, verdict)
      return verdict
    })
  } catch (err) {
    log.error({ err, workspace: params.workspaceToken, skill: params.skillId }, 'tier_check_failed')
    return { allowed: true }
  }
}

/**
 * Emit budget_event structured logs on BUDGET_BREACHED / DAILY_CAP_EXCEEDED
 * deny verdicts. Drives the BUDGET_SPIKE presence alert independently of the
 * `tier_policy_check` log (which is gated behind NXFLO_TIER_POLICY_LOG=1).
 * Called from both runTierCheck (read-only) and reserveSkillInvocation
 * (authoritative) so either code path produces the signal.
 */
function emitTierDenyBudgetEvents(
  params: TierCheckParams,
  view: WorkspacePolicyView,
  counts: { today: number; monthly: number },
  verdict: AllowDecision,
): void {
  if (verdict.allowed) return
  if (verdict.code === 'BUDGET_BREACHED') {
    logBudgetEvent({
      workspace_id: view.token,
      kind: 'tier_deny',
      scope: 'tier_monthly',
      spent_usd: counts.monthly,
      cap_usd: view.monthlyBudgetUsd ?? null,
    })
  } else if (verdict.code === 'DAILY_CAP_EXCEEDED') {
    logBudgetEvent({
      workspace_id: view.token,
      kind: 'tier_deny',
      scope: 'tier_daily',
      spent_usd: counts.monthly,
      cap_usd: view.monthlyBudgetUsd ?? null,
      today_count: counts.today,
      daily_cap: view.dailyInvocationCap,
    })
  }
}

/**
 * Helper: safely coerce a returned id column (which may arrive as number,
 * numeric-string, or null) to number | null.
 */
function coerceId(raw: unknown): number | null {
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string' && raw.length > 0) {
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * Atomic check-and-reserve: under an advisory lock keyed on the workspace,
 * re-count today's started invocations, run the policy, and if allowed,
 * INSERT a pending `nxflo_skill_invocations` row in the same transaction.
 *
 * Returns the invocation id on success — callers must pass it to
 * `settleSkillInvocation` when the skill finishes (or errors). Rows left
 * un-settled still count against the cap, which is the safe failure mode:
 * crashed sessions consume their slot rather than allowing over-limit runs.
 *
 * Fails open on infrastructure errors (returns { allowed: true, invocationId: null }).
 */
export async function reserveSkillInvocation(params: TierCheckParams & {
  sessionId?: string
  provenance?: 'builtin' | 'markdown'
}): Promise<ReservationOutcome> {
  if (!isPostgresStorageEnabled()) return { allowed: true, invocationId: null }

  let verdictForCaller: ReservationOutcome | null = null
  try {
    verdictForCaller = await withDbSession<ReservationOutcome>(async (client) => {
      await client.query('BEGIN')
      try {
        // Pre-read (unlocked) to resolve the canonical token. Workspace rows
        // don't rename concurrently, so a stale read here is a non-issue; the
        // downside of a missed rename is a single orphan row written under
        // the old token, which is acceptable. Doing this before the lock
        // lets token- and client-based callers converge on the same lock key.
        const pre = await loadPolicyView(client, params)
        const canonicalToken = pre.canonicalToken ?? params.workspaceToken

        // Advisory xact lock keyed on (tier-namespace, canonical-token-hash)
        // serializes concurrent reservations for the same workspace across
        // all aliases (client / token / case variants that resolve to this row).
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('nxflo-tier'), hashtext($1::text))",
          [canonicalToken],
        )
        // Re-read under the lock so we see the true post-lock count.
        const { view, todaysCount, monthlyBilled } = await loadPolicyView(client, {
          ...params,
          workspaceToken: canonicalToken,
        })
        if (!view) {
          await client.query('COMMIT')
          log.warn({ workspace: params.workspaceToken, skill: params.skillId }, 'tier_check_no_workspace_row')
          return { allowed: true, invocationId: null }
        }
        const verdict = checkInvocation({
          workspace: view,
          modelName: params.modelName,
          todaysInvocationCount: todaysCount,
          monthlyBilledUsd: monthlyBilled,
        })
        logVerdict(params, view, { today: todaysCount, monthly: monthlyBilled }, verdict)
        // Emit budget_event now (before the phantom INSERT) so the
        // BUDGET_SPIKE alert trips even if the telemetry write fails.
        emitTierDenyBudgetEvents(params, view, { today: todaysCount, monthly: monthlyBilled }, verdict)

        if (!verdict.allowed) {
          // Observe-only mode (NXFLO_TIER_ENFORCEMENT=0) still runs the skill.
          // We insert a row with outcome='observed_deny' so the deny-rate
          // signal is preserved, and return the id so settlement can UPDATE
          // the row with real turns/cost/duration data. settleSkillInvocation
          // preserves outcome='observed_deny' via a CASE expression, so the
          // actual-execution data coexists with the would-have-denied signal.
          //
          // Telemetry INSERT is best-effort: if it fails we still return the
          // denied verdict so enforcement can't be bypassed by a failed write.
          let phantomId: number | null = null
          try {
            const phantom = await client.query(
              `INSERT INTO nxflo_skill_invocations
                 (skill_id, workspace_id, session_id, provenance, outcome, turns_used,
                  failure_reason, started_at, completed_at)
               VALUES ($1, $2, $3, $4, 'observed_deny', 0, $5, NOW(), NOW())
               RETURNING id`,
              [
                params.skillId ?? 'unknown',
                canonicalToken,
                params.sessionId ?? null,
                params.provenance ?? null,
                `${verdict.code}: ${verdict.reason}`,
              ],
            )
            phantomId = coerceId((phantom.rows[0] as { id?: unknown } | undefined)?.id)
            await client.query('COMMIT')
          } catch (phantomErr) {
            // Can't leave the transaction open on phantom-insert failure;
            // roll back and keep going — the verdict is still authoritative.
            await client.query('ROLLBACK').catch(() => {})
            log.error(
              { err: phantomErr, workspace: canonicalToken, skill: params.skillId, deny_code: verdict.code },
              'observed_deny_insert_failed',
            )
          }
          return { ...verdict, invocationId: phantomId }
        }

        // Reserve the slot in the same transaction. Cap check + insert are
        // therefore atomic w.r.t. other sessions waiting on the same advisory
        // lock.
        const inserted = await client.query(
          `INSERT INTO nxflo_skill_invocations
             (skill_id, workspace_id, session_id, provenance, outcome, turns_used, started_at, completed_at)
           VALUES ($1, $2, $3, $4, 'reserved', 0, NOW(), NOW())
           RETURNING id`,
          [
            params.skillId ?? 'unknown',
            canonicalToken,
            params.sessionId ?? null,
            params.provenance ?? null,
          ],
        )
        await client.query('COMMIT')
        const id = coerceId((inserted.rows[0] as { id?: unknown } | undefined)?.id)
        return { allowed: true, invocationId: id }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      }
    })
  } catch (err) {
    log.error({ err, workspace: params.workspaceToken, skill: params.skillId }, 'tier_reserve_failed')
    return { allowed: true, invocationId: null }
  }
  return verdictForCaller
}

/**
 * Close out a previously reserved invocation. Updates outcome, turns, cost,
 * and completion time. If `invocationId` is null (reservation fell back to
 * unreserved, e.g. PG disabled), this is a no-op — no row was created.
 */
export async function settleSkillInvocation(params: {
  invocationId: number | null
  outcome: 'success' | 'verification_failed' | 'error' | 'aborted' | string
  turnsUsed: number
  durationMs?: number
  costUsd?: number
  failureReason?: string
}): Promise<void> {
  if (!isPostgresStorageEnabled()) return
  if (params.invocationId == null) return
  try {
    await withDbClient(async (db) => {
      // Preserve outcome='observed_deny' even when settling — the phantom row
      // represents a would-have-denied verdict and must stay queryable as
      // such for deny-rate analysis. The rest of the row still gets the real
      // execution data (turns, cost, duration, completion time). RETURNING
      // surfaces skill_id + workspace_id for the structured log emission —
      // settle is now the single source of truth for skill_invocation signals
      // in the daemon skill path (recordSkillInvocation is retired there).
      const r = await db.query<{
        skill_id: string
        workspace_id: string
        session_id: string | null
        provenance: string | null
        outcome: string
        turns_used: number
        duration_ms: number | null
        cost_usd: string | null
        failure_reason: string | null
      }>(
        `UPDATE nxflo_skill_invocations
           SET outcome = CASE
                           WHEN outcome = 'observed_deny' THEN outcome
                           ELSE $2
                         END,
               turns_used = $3,
               duration_ms = COALESCE($4, duration_ms),
               cost_usd = COALESCE($5, cost_usd),
               failure_reason = COALESCE($6, failure_reason),
               completed_at = NOW()
         WHERE id = $1
         RETURNING skill_id, workspace_id, session_id, provenance, outcome,
                   turns_used, duration_ms, cost_usd::text, failure_reason`,
        [
          params.invocationId,
          params.outcome,
          params.turnsUsed,
          params.durationMs ?? null,
          params.costUsd ?? null,
          params.failureReason ?? null,
        ],
      )
      const row = r.rows[0]
      if (row) {
        logSkillInvocation({
          skill_id: row.skill_id,
          workspace_id: row.workspace_id,
          session_id: row.session_id ?? undefined,
          provenance: row.provenance ?? undefined,
          outcome: row.outcome,
          turns_used: row.turns_used,
          duration_ms: row.duration_ms ?? undefined,
          cost_usd: row.cost_usd ? parseFloat(row.cost_usd) : undefined,
          failure_reason: row.failure_reason ?? undefined,
        })
      }
    })
  } catch (err) {
    log.error({ err, invocationId: params.invocationId }, 'skill_invocation_settle_failed')
  }
}

/**
 * Record a completed skill invocation so tier-check aggregates see it next time.
 * Separate from tierCheck so callers can record even when tier is null.
 */
export async function recordSkillInvocation(params: {
  skillId: string
  workspaceToken: string
  sessionId?: string
  provenance?: 'builtin' | 'markdown'
  outcome: 'success' | 'verification_failed' | 'error' | string
  turnsUsed: number
  durationMs?: number
  costUsd?: number
  failureReason?: string
  startedAt: Date
}): Promise<void> {
  // Always emit the structured log — even with PG disabled the dashboards +
  // alerts still need the event stream. DB insert is the authoritative row;
  // the log entry is the observability signal.
  logSkillInvocation({
    skill_id: params.skillId,
    workspace_id: params.workspaceToken,
    session_id: params.sessionId,
    provenance: params.provenance,
    outcome: params.outcome,
    turns_used: params.turnsUsed,
    duration_ms: params.durationMs,
    cost_usd: params.costUsd,
    failure_reason: params.failureReason,
  })
  if (!isPostgresStorageEnabled()) return
  try {
    await withDbClient(async (db) => {
      await db.query(
        `INSERT INTO nxflo_skill_invocations
           (skill_id, workspace_id, session_id, provenance, outcome, turns_used,
            duration_ms, cost_usd, failure_reason, started_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
        [
          params.skillId,
          params.workspaceToken,
          params.sessionId ?? null,
          params.provenance ?? null,
          params.outcome,
          params.turnsUsed,
          params.durationMs ?? null,
          params.costUsd ?? null,
          params.failureReason ?? null,
          params.startedAt.toISOString(),
        ],
      )
    })
  } catch (err) {
    log.error({ err, skill: params.skillId, workspace: params.workspaceToken }, 'skill_invocation_record_failed')
  }
}
