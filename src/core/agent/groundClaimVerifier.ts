/**
 * groundClaimVerifier.ts — post-stream enforcement for the "verify before
 * stating" discipline.
 *
 * The premise of D-B (ground_claim primitive) was that giving the model a
 * tool to declare provenance would make the discipline measurable. The 2026-
 * 05-28 chat smoke proved that's not enough: asked to list Cloud Run
 * revisions, the orchestrator skipped both routing AND ground_claim, and
 * fabricated three of four infrastructure identifiers from pattern memory.
 * Zero ground_claim calls were emitted that turn.
 *
 * That's the "instruction without enforcement" failure mode. The fix here:
 * after the orchestrator finishes its turn, scan the response text for
 * identifier-shaped strings and dollar amounts. If we find any AND no
 * ground_claim tool call fired this turn AND no data-fetch read tool fired
 * this turn, prepend a visible warning to the response and emit a structured
 * `ground_claim_violation` log line for the metric.
 *
 * This is a flag, not a block. The model still answers. But the user now
 * sees which claims weren't backed by a tool call this turn, and Cloud
 * Monitoring counts every violation across all turns. Discipline becomes
 * observable + visible to the human in the loop.
 *
 * Opt-out: NXFLO_GROUND_CLAIM_VERIFIER=0 (default on).
 */
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'

interface IdentifierPattern {
  name: string
  pattern: RegExp
}

// Conservative pattern set — only shapes that are clearly identifiers/values
// the model could fabricate. We avoid bare numeric strings (too many false
// positives in normal prose) but include dollar amounts because hallucinated
// CPA/spend/budget figures are the single most common discipline failure.
const IDENTIFIER_PATTERNS: IdentifierPattern[] = [
  { name: 'GTM container', pattern: /\bGTM-[A-Z0-9]{6,}\b/g },
  { name: 'GA4 measurement ID', pattern: /\bG-[A-Z0-9]{8,}\b/g },
  { name: 'Google Ads account', pattern: /\bAW-\d{7,}\b/g },
  { name: 'Meta ad account', pattern: /\bact_\d{10,}\b/g },
  { name: 'Cloud Run revision', pattern: /\bnxflo-app-\d{3,5}-[a-z]{3}\b/g },
  { name: 'Cloud SQL instance', pattern: /\b[a-z][a-z0-9-]*:[a-z0-9-]+:[a-z0-9-]+\b/g },
  { name: 'Dollar amount', pattern: /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:[kKmMbB])?\b/g },
]

// Read-class tools whose presence in the turn's tool-use history means the
// model probably DID look something up before stating it. If any of these
// fired this turn, we treat the response as plausibly grounded even without
// an explicit ground_claim call — we don't want to flag every read-then-
// answer flow. ground_claim is preferred but not the only signal of
// good behavior.
const GROUNDING_READ_TOOLS = new Set<string>([
  'ground_claim',
  'cloud_run_list_revisions',
  'cloud_sql_query',
  'gtm_list_tags',
  'gtm_list_triggers',
  'gtm_list_variables',
  'capi_status',
  'capi_test',
  'ga4_status',
  'ga4_test',
  'meta_realtime_status',
  'list_campaigns',
  'get_ad_performance',
  'get_brand_voice',
  'get_personas',
])

export interface GroundClaimViolation {
  identifierType: string
  matched: string[]
}

export interface VerifyResult {
  ok: boolean
  violations: GroundClaimViolation[]
  groundingToolCalls: number
  warning?: string
}

export function isGroundClaimVerifierEnabled(): boolean {
  return process.env.NXFLO_GROUND_CLAIM_VERIFIER !== '0'
}

/**
 * Count tool-use blocks in the turn's assistant messages whose names land in
 * GROUNDING_READ_TOOLS. We scan the entire conversation up to (but not
 * including) the final response — if grounding happened at any prior step in
 * the same orchestrator turn, the claim is considered backed.
 */
export function countGroundingToolCalls(messages: MessageParam[]): number {
  let count = 0
  for (const msg of messages) {
    if (msg.role !== 'assistant') continue
    const content = msg.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block && typeof block === 'object' && 'type' in block && block.type === 'tool_use') {
        const name = (block as { name?: string }).name
        if (typeof name === 'string' && GROUNDING_READ_TOOLS.has(name)) count++
      }
    }
  }
  return count
}

function buildWarning(violations: GroundClaimViolation[]): string {
  const items = violations
    .map(v => `**${v.identifierType}**: ${v.matched.slice(0, 5).join(', ')}${v.matched.length > 5 ? '…' : ''}`)
    .join('; ')
  return [
    '> ⚠️ **Ungrounded values detected.** The response below names identifiers or numbers that were not verified via `ground_claim` or any data-fetch tool this turn:',
    `> ${items}`,
    '>',
    '> They may be hallucinated, stale, or remembered from a prior session. To verify, ask me to look them up explicitly — for example: "use `gtm_list_tags` to list the actual GTM containers" or "call `cloud_run_list_revisions` to show the real revisions."',
  ].join('\n')
}

/**
 * Inspect a finished response. Returns `ok: true` (with empty violations)
 * when either no identifier patterns matched OR a grounding tool was called
 * this turn. Returns `ok: false` with the violation list + a markdown
 * warning string the caller can prepend to the user-facing text.
 */
export function verifyGroundedClaims(
  responseText: string,
  messagesThisTurn: MessageParam[],
): VerifyResult {
  if (!isGroundClaimVerifierEnabled()) {
    return { ok: true, violations: [], groundingToolCalls: 0 }
  }

  const violations: GroundClaimViolation[] = []
  for (const { name, pattern } of IDENTIFIER_PATTERNS) {
    pattern.lastIndex = 0
    const matched = responseText.match(pattern)
    if (matched && matched.length > 0) {
      // De-dup matches per identifier type so the warning isn't spammy.
      violations.push({ identifierType: name, matched: Array.from(new Set(matched)) })
    }
  }

  const groundingToolCalls = countGroundingToolCalls(messagesThisTurn)

  if (violations.length === 0) {
    return { ok: true, violations: [], groundingToolCalls }
  }

  if (groundingToolCalls > 0) {
    // Heuristic pass: the model called at least one grounding tool. We do
    // NOT flag — the claim is plausibly backed even if we can't prove that
    // exactly *these* identifiers came from *that* tool result. Better to
    // under-flag than to warn every honest answer.
    return { ok: true, violations: [], groundingToolCalls }
  }

  return {
    ok: false,
    violations,
    groundingToolCalls,
    warning: buildWarning(violations),
  }
}

/**
 * Single-line JSON log for Cloud Monitoring. Filter:
 *   resource.type="cloud_run_revision" AND
 *   jsonPayload.event="ground_claim_violation"
 * Pair with the existing nxflo_ground_claim log-based metric to get the
 * "ratio of turns that stated identifiers without grounding."
 */
export function logGroundClaimViolation(opts: {
  client: string
  sessionId?: string
  violations: GroundClaimViolation[]
  responseLength: number
}): void {
  try {
    const summary = opts.violations.map(v => ({
      type: v.identifierType,
      count: v.matched.length,
      sample: v.matched[0],
    }))
    console.warn(JSON.stringify({
      event: 'ground_claim_violation',
      client: opts.client,
      sessionId: opts.sessionId,
      violationCount: opts.violations.reduce((sum, v) => sum + v.matched.length, 0),
      violationTypes: summary,
      responseLength: opts.responseLength,
      timestamp: new Date().toISOString(),
    }))
  } catch {
    // Logging must never throw.
  }
}
