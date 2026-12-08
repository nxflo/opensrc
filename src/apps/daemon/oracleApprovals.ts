/**
 * Server-side store for `consult_oracle(write_confirmation)` outcomes.
 *
 * The orchestrator's confirmedWrite flow looks like:
 *   1. User says "yes proceed" / "confirmed" / "send it"
 *   2. Orchestrator calls `consult_oracle` with decision_type='write_confirmation'
 *   3. Oracle parses the user's intent, returns JSON {confirmed: bool, ...}
 *   4. If confirmed=true, this module records an approval against the session
 *   5. Orchestrator then dispatches `agent({agentType, confirmedWrite: true, ...})`
 *   6. `blockUnapprovedModelToolIfNeeded` consumes the server-side approval
 *      (NOT the model-controlled confirmedWrite flag) — the agent dispatch
 *      proceeds and the specialist executes writes
 *
 * Why server-side: the agent tool's confirmedWrite parameter is model-
 * controlled. A prompt-injected user input could trick the orchestrator
 * into setting confirmedWrite=true without genuine user consent. By
 * recording the oracle's JSON verdict server-side (the runtime parses
 * the oracle's JSON, not the model), we get a cryptographic gap between
 * the orchestrator's intent and the gate's authorization.
 *
 * Single-use, short TTL: each oracle-confirmed write approval is good
 * for exactly one `agent`/`skill` dispatch within 60 seconds. The
 * specialist's individual write tool calls (gtm_create_tag etc.) are
 * NOT gated downstream — they run inside the specialist's harness with
 * the authorization already established by the oracle.
 */

const ORACLE_APPROVAL_TTL_MS = 60_000
const MAX_APPROVALS = 1_000

interface OracleApprovalRecord {
  sessionId: string
  // Task binding: the agentType the orchestrator declared as the intended
  // dispatch target when consulting the oracle. The gate only honors the
  // approval if the subsequent agent tool call targets the SAME agentType.
  // Closes the "approval recorded for task X, redirected to task Y by
  // prompt injection" attack surface. Optional for backward compat — when
  // unset, the approval matches any agent dispatch (legacy behavior).
  intendedAgentType?: string
  approvedAt: number
  expiresAt: number
  consumed: boolean
  userQuote?: string
}

const approvals = new Map<string, OracleApprovalRecord>()

function prune(now = Date.now()): void {
  if (approvals.size <= MAX_APPROVALS) {
    for (const [key, record] of approvals.entries()) {
      if (record.expiresAt <= now) approvals.delete(key)
    }
    return
  }
  const sorted = Array.from(approvals.entries()).sort((a, b) => a[1].approvedAt - b[1].approvedAt)
  for (const [key, record] of sorted) {
    if (record.expiresAt <= now || approvals.size > MAX_APPROVALS) approvals.delete(key)
  }
}

/**
 * Record an oracle-blessed write approval against the session. Called by the
 * agent runner AFTER it parses the oracle's JSON response and sees
 * `{confirmed: true}` on a `write_confirmation` consult.
 *
 * Idempotent: re-recording within the TTL just extends the approval.
 */
export function recordOracleWriteApproval(
  sessionId: string,
  intendedAgentType?: string,
  userQuote?: string,
): void {
  if (!sessionId) return
  const now = Date.now()
  prune(now)
  approvals.set(sessionId, {
    sessionId,
    intendedAgentType,
    approvedAt: now,
    expiresAt: now + ORACLE_APPROVAL_TTL_MS,
    consumed: false,
    userQuote,
  })
}

/**
 * Consume an oracle write approval. Returns true if a valid, unconsumed,
 * unexpired approval existed (and was just marked consumed); false otherwise.
 *
 * Single-use: after consumption, the next agent dispatch requires a fresh
 * oracle consult. Prevents one user "go ahead" from authorizing an unbounded
 * stream of orchestrator dispatches.
 */
/**
 * `currentAgentType` is the agentType field from the agent dispatch being
 * gated. If the original approval was recorded with an intendedAgentType,
 * the dispatch must match — otherwise the approval is treated as invalid
 * for this dispatch (it remains usable in case a matching dispatch follows,
 * up to the TTL).
 */
export function consumeOracleWriteApproval(
  sessionId: string,
  currentAgentType?: string,
): boolean {
  if (!sessionId) return false
  const record = approvals.get(sessionId)
  if (!record) return false
  if (record.consumed) return false
  if (Date.now() > record.expiresAt) {
    approvals.delete(sessionId)
    return false
  }
  // Task binding check: if the oracle was consulted for a SPECIFIC specialist
  // dispatch, only consume the approval when the actual dispatch targets the
  // same specialist. This is the security-defense fix for prompt injection
  // tricks where the oracle approves task X but the dispatch redirects to
  // task Y. If intendedAgentType is unset (legacy approvals), the binding
  // is by sessionId + TTL + single-use only.
  if (record.intendedAgentType && record.intendedAgentType !== currentAgentType) {
    return false
  }
  record.consumed = true
  return true
}

/**
 * Test-only / diagnostic helper. Returns whether a non-consumed approval is
 * currently active for the session, without consuming it.
 */
export function hasActiveOracleWriteApproval(sessionId: string): boolean {
  if (!sessionId) return false
  const record = approvals.get(sessionId)
  if (!record) return false
  if (record.consumed) return false
  return Date.now() <= record.expiresAt
}
