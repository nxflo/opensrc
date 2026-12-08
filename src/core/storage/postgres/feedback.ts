import { withDbClient, isPostgresStorageEnabled, normalizeClientKey } from './connection.js'

// User feedback on assistant outputs (thumbs up/down + optional comment).
// One row per (client, session, message index) — re-voting updates in place so
// a user can change their mind. This is the first half of the feedback loop:
// the telemetry pulse reads it; nothing in the chat hot path ever blocks on it.
//
// A memory fallback mirrors the PG upsert semantics so the PG-less dev daemon
// works and the store tests run without a database (same pattern as bookings).

export interface AgentFeedbackRow {
  client: string
  sessionId: string
  messageIndex: number
  rating: 1 | -1
  comment: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertFeedbackInput {
  sessionId: string
  messageIndex: number
  rating: 1 | -1
  comment?: string | null
}

export interface UpsertFeedbackResult {
  row: AgentFeedbackRow
  inserted: boolean
}

const memFeedback = new Map<string, AgentFeedbackRow>() // key: `${client}:${sessionId}:${messageIndex}`

function nowIso(): string {
  return new Date().toISOString()
}

function memKey(client: string, sessionId: string, messageIndex: number): string {
  return `${client}:${sessionId}:${messageIndex}`
}

export async function upsertFeedback(
  client: string,
  input: UpsertFeedbackInput,
): Promise<UpsertFeedbackResult> {
  const c = normalizeClientKey(client)
  const comment = input.comment?.trim() ? input.comment.trim().slice(0, 2000) : null

  if (!isPostgresStorageEnabled()) {
    const key = memKey(c, input.sessionId, input.messageIndex)
    const existing = memFeedback.get(key)
    const ts = nowIso()
    const row: AgentFeedbackRow = {
      client: c,
      sessionId: input.sessionId,
      messageIndex: input.messageIndex,
      rating: input.rating,
      comment,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    }
    memFeedback.set(key, row)
    return { row, inserted: !existing }
  }

  return withDbClient(async (db) => {
    const r = await db.query<Record<string, unknown>>(
      `INSERT INTO nxflo_agent_feedback (client, session_id, message_index, rating, comment)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (client, session_id, message_index) DO UPDATE SET
         rating = EXCLUDED.rating,
         comment = EXCLUDED.comment,
         updated_at = NOW()
       RETURNING *, (xmax = 0) AS _inserted`,
      [c, input.sessionId, input.messageIndex, input.rating, comment],
    )
    const raw = r.rows[0]
    return { row: rowToFeedback(raw), inserted: raw._inserted === true }
  })
}

export async function listFeedback(
  client: string,
  opts: { sessionId?: string; rating?: 1 | -1; since?: string; limit?: number } = {},
): Promise<AgentFeedbackRow[]> {
  const c = normalizeClientKey(client)
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500)

  if (!isPostgresStorageEnabled()) {
    return [...memFeedback.values()]
      .filter((f) => f.client === c)
      .filter((f) => (opts.sessionId ? f.sessionId === opts.sessionId : true))
      .filter((f) => (opts.rating ? f.rating === opts.rating : true))
      .filter((f) => (opts.since ? f.updatedAt >= opts.since : true))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
  }

  return withDbClient(async (db) => {
    const where: string[] = ['client = $1']
    const params: unknown[] = [c]
    if (opts.sessionId) { params.push(opts.sessionId); where.push(`session_id = $${params.length}`) }
    if (opts.rating) { params.push(opts.rating); where.push(`rating = $${params.length}`) }
    if (opts.since) { params.push(opts.since); where.push(`updated_at >= $${params.length}`) }
    params.push(limit)
    const r = await db.query<Record<string, unknown>>(
      `SELECT * FROM nxflo_agent_feedback WHERE ${where.join(' AND ')}
       ORDER BY updated_at DESC LIMIT $${params.length}`,
      params,
    )
    return r.rows.map(rowToFeedback)
  })
}

function rowToFeedback(r: Record<string, unknown>): AgentFeedbackRow {
  return {
    client: String(r.client),
    sessionId: String(r.session_id),
    messageIndex: Number(r.message_index),
    rating: Number(r.rating) === 1 ? 1 : -1,
    comment: (r.comment as string) ?? null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
  }
}

/** Test-only: clear the in-memory fallback store between cases. */
export function __resetFeedbackMemory(): void {
  memFeedback.clear()
}
