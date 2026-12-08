import { createHash, randomUUID } from 'crypto'
import { skillRegistry } from '../../core/tools/index.js'

const APPROVAL_TTL_MS = 10 * 60_000
const MAX_APPROVALS = 1_000

const APPROVAL_REQUIRED_TOOLS = new Set([
  'agent',
  'skill',
  'google_gmail_send_message',
  'google_drive_create_file',
  'google_sheets_write_values',
  'google_calendar_create_event',
  'google_calendar_disconnect',
  'google_cloud_schedule_sync',
  'webhook_send',
  'webhook_create',
  'webhook_fire',
  'webhook_delete',
  'wordpress_connect',
  'wordpress_disconnect',
  'wordpress_update_page',
  'wordpress_purge_cache',
  'gtm_create_variable',
  'gtm_create_tag',
  'gtm_create_trigger',
  'gtm_create_ga4_tag',
  'gtm_create_meta_pixel_tag',
  'gtm_create_google_ads_conversion_tag',
  'gtm_delete_tag',
  'gtm_publish',
  'meta_ads_create_campaign',
  'meta_ads_update_campaign',
  'meta_ads_pause_campaign',
  'capi_configure',
  'capi_send_event',
  'capi_test',
  'capi_disconnect',
  'ga4_configure',
  'ga4_send_event',
  'ga4_test',
  'ga4_disconnect',
  'save_brand_voice',
  'save_persona',
  'save_offer',
  'save_competitor',
  'save_ad_performance',
  'save_campaign',
  'deploy_tracking',
  'narrate',
])

interface ToolApprovalRecord {
  id: string
  client: string
  tool: string
  inputHash: string
  display?: string
  createdAt: number
  expiresAt: number
}

const approvals = new Map<string, ToolApprovalRecord>()

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`
}

function hashApprovalInput(tool: string, input: Record<string, unknown>): string {
  return createHash('sha256')
    .update(tool)
    .update('\0')
    .update(stableStringify(input))
    .digest('hex')
}

function pruneApprovals(now = Date.now()): void {
  if (approvals.size <= MAX_APPROVALS) {
    for (const [id, approval] of approvals.entries()) {
      if (approval.expiresAt <= now) approvals.delete(id)
    }
    return
  }

  const sorted = Array.from(approvals.entries())
    .sort((a, b) => a[1].createdAt - b[1].createdAt)
  for (const [id, approval] of sorted) {
    if (approval.expiresAt <= now || approvals.size > MAX_APPROVALS) {
      approvals.delete(id)
    }
  }
}

/**
 * Does this dispatch need a server-side approval record before it may run?
 *
 * Shared by all three consumers — the model tool-loop gate
 * (blockUnapprovedModelToolIfNeeded), the direct slash path
 * (requireClientToolApprovalIfNeeded) and POST /api/tool-approvals — so the SPA
 * palette and the model always agree.
 *
 * Input-aware for `skill`:
 *   - inline (prompt-only) skills bypass: they are prompt text plus READ-ONLY tool
 *     grants (skillToolGrants.ts drops anything else at boot and per-invocation),
 *     so there is nothing to approve. Keyed on shape (`getPrompt` without
 *     `execute`), not on the `context` label.
 *   - unknown skills bypass so the loop surfaces its plain `Unknown skill` error
 *     instead of oracle-approval text.
 *   - anything with `execute` (team/fork — spawns specialists) stays gated.
 * The name is trimmed to match the dispatcher; an untrimmed lookup would miss the
 * registry and reproduce the approval loop for `/skill-name ` with a trailing space.
 */
export function requiresServerToolApproval(
  tool: string,
  input?: Record<string, unknown> | null,
): boolean {
  if (!APPROVAL_REQUIRED_TOOLS.has(tool)) return false
  if (tool !== 'skill') return true
  const name = typeof input?.name === 'string' ? input.name.trim() : undefined
  const def = name ? skillRegistry.get(name) : undefined
  if (!def) return false
  const promptOnly = typeof def.getPrompt === 'function' && typeof def.execute !== 'function'
  return !promptOnly
}

export function createToolApproval(
  client: string,
  tool: string,
  input: Record<string, unknown>,
  display?: string,
): { approvalId: string; expiresAt: string; ttlMs: number } {
  const now = Date.now()
  pruneApprovals(now)
  const id = randomUUID()
  const expiresAt = now + APPROVAL_TTL_MS
  approvals.set(id, {
    id,
    client,
    tool,
    inputHash: hashApprovalInput(tool, input),
    display,
    createdAt: now,
    expiresAt,
  })
  return {
    approvalId: id,
    expiresAt: new Date(expiresAt).toISOString(),
    ttlMs: APPROVAL_TTL_MS,
  }
}

export function consumeToolApproval(
  client: string,
  approvalId: string | undefined,
  tool: string,
  input: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  pruneApprovals()
  if (!approvalId?.trim()) return { ok: false, reason: 'missing_approval' }
  const approval = approvals.get(approvalId)
  if (!approval) return { ok: false, reason: 'approval_not_found_or_expired' }
  approvals.delete(approvalId)
  if (approval.client !== client) return { ok: false, reason: 'approval_workspace_mismatch' }
  if (approval.tool !== tool) return { ok: false, reason: 'approval_tool_mismatch' }
  if (approval.inputHash !== hashApprovalInput(tool, input)) {
    return { ok: false, reason: 'approval_payload_mismatch' }
  }
  return { ok: true }
}

export function resetToolApprovalsForTest(): void {
  approvals.clear()
}
