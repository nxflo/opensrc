import { isPostgresStorageEnabled, normalizeClientKey, withDbClient } from './connection.js'

const MAX_STRING_LENGTH = 500
const MAX_ARRAY_ITEMS = 50
const MAX_OBJECT_KEYS = 100
const MAX_PAYLOAD_DEPTH = 6
const REDACTED = '[redacted]'
// Match common secret-bearing key names. The earlier regex missed `api_key`,
// `apiKey`, `xi-api-key`, `private_key`, `bearer`, and standalone `key` forms
// (`accessKey`, `signingKey`) — connector configs and integration audit
// payloads commonly use exactly these names, which would otherwise persist
// plaintext to `nxflo_audit_log.payload` JSONB.
const SECRET_KEY_RE = /(token|secret|password|passwd|authorization|auth|cookie|credential|signature|sig|refresh_token|access_token|app_password|api[_-]?key|apikey|private[_-]?key|privatekey|bearer|hash|salt|xi-api-key|client[_-]?secret)/i
// Content-pattern fallback: if a string VALUE looks like an obvious secret
// (Anthropic/OpenAI-style sk- key, PEM block) redact it regardless of key
// name. Kept conservative — only matches values where the secret pattern is
// the whole string, so a log line that incidentally mentions `sk-...` in
// prose is not redacted.
const SECRET_CONTENT_RE = /^(sk-[A-Za-z0-9_\-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/

export interface AuditLogInput {
  workspaceId: string
  actor: string
  action: string
  target?: string | null
  payload?: unknown
  ts?: string
}

export interface AuditLogRow {
  id: string
  workspaceId: string
  actor: string
  action: string
  target: string | null
  payload: unknown
  ts: string
}

export interface ListAuditEventsOptions {
  workspaceId: string
  action?: string
  since?: string
  until?: string
  limit?: number
}

type AuditDbRow = {
  id: string
  workspace_id: string
  actor: string
  action: string
  target: string | null
  payload: unknown
  ts: string
}

function normalizeAuditWorkspaceId(value: string): string {
  const normalized = normalizeClientKey(value)
  return normalized || 'unknown'
}

function truncateText(value: string, maxLength = MAX_STRING_LENGTH): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength)}...[truncated ${value.length - maxLength} chars]`
}

function sanitizeObjectPayload(value: Record<string, unknown>, depth: number): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  const entries = Object.entries(value).slice(0, MAX_OBJECT_KEYS)

  for (const [key, child] of entries) {
    output[key] = SECRET_KEY_RE.test(key) ? REDACTED : sanitizeAuditPayload(child, depth + 1)
  }

  const extraKeys = Object.keys(value).length - entries.length
  if (extraKeys > 0) output._truncatedKeys = extraKeys
  return output
}

export function sanitizeAuditPayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    return SECRET_CONTENT_RE.test(value) ? REDACTED : truncateText(value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (depth >= MAX_PAYLOAD_DEPTH) return '[max-depth]'

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map(item => sanitizeAuditPayload(item, depth + 1))
    if (value.length > MAX_ARRAY_ITEMS) items.push(`[truncated ${value.length - MAX_ARRAY_ITEMS} items]`)
    return items
  }

  if (typeof value === 'object') {
    return sanitizeObjectPayload(value as Record<string, unknown>, depth)
  }

  return truncateText(String(value))
}

function toAuditRow(row: AuditDbRow): AuditLogRow {
  return {
    id: String(row.id),
    workspaceId: row.workspace_id,
    actor: row.actor,
    action: row.action,
    target: row.target,
    payload: row.payload,
    ts: row.ts,
  }
}

export async function logAuditEvent(input: AuditLogInput): Promise<boolean> {
  if (!isPostgresStorageEnabled()) return false

  const workspaceId = normalizeAuditWorkspaceId(input.workspaceId)
  const actor = truncateText(input.actor.trim() || 'system', 120)
  const action = truncateText(input.action.trim() || 'unknown', 160)
  const target = input.target === undefined || input.target === null ? null : truncateText(String(input.target), 300)
  const payload = JSON.stringify(sanitizeAuditPayload(input.payload ?? {}))

  try {
    await withDbClient(async (db) => {
      await db.query(
        `INSERT INTO nxflo_audit_log (workspace_id, actor, action, target, payload, ts)
         VALUES ($1, $2, $3, $4, $5::jsonb, COALESCE($6::timestamptz, clock_timestamp()))`,
        [workspaceId, actor, action, target, payload, input.ts ?? null],
      )
    })
    return true
  } catch {
    return false
  }
}

export function logAuditEventAsync(input: AuditLogInput): void {
  void logAuditEvent(input)
}

export async function listAuditEvents(options: ListAuditEventsOptions): Promise<AuditLogRow[]> {
  if (!isPostgresStorageEnabled()) return []

  const values: unknown[] = [normalizeAuditWorkspaceId(options.workspaceId)]
  const where = ['workspace_id = $1']

  if (options.action?.trim()) {
    values.push(options.action.trim())
    where.push(`action = $${values.length}`)
  }
  if (options.since?.trim()) {
    values.push(options.since.trim())
    where.push(`ts >= $${values.length}::timestamptz`)
  }
  if (options.until?.trim()) {
    values.push(options.until.trim())
    where.push(`ts <= $${values.length}::timestamptz`)
  }

  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)))
  values.push(limit)

  return withDbClient(async (db) => {
    const result = await db.query<AuditDbRow>(
      `SELECT id::text, workspace_id, actor, action, target, payload, ts::text
       FROM nxflo_audit_log
       WHERE ${where.join(' AND ')}
       ORDER BY ts DESC, id DESC
       LIMIT $${values.length}`,
      values,
    )
    return result.rows.map(toAuditRow)
  })
}
