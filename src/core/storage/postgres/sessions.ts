import { withDbClient, normalizeClientKey } from './connection.js'
import type { DbSessionMeta, DbCostTotals } from './connection.js'

export async function createSessionInDb(sessionId: string, client: string): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `
      INSERT INTO nxflo_sessions (client, session_id, created_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (client, session_id) DO NOTHING
      `,
      [normalizeClientKey(client), sessionId],
    )
  })
}

export async function appendSessionEntryInDb(
  client: string,
  sessionId: string,
  eventType: string,
  payload: unknown,
  lastPrompt?: string,
): Promise<void> {
  await withDbClient(async (db) => {
    const normalized = normalizeClientKey(client)
    await db.query(
      `
      INSERT INTO nxflo_session_entries (client, session_id, event_type, payload, last_prompt, created_at)
      VALUES ($1, $2, $3, $4::jsonb, $5, NOW())
      `,
      [normalized, sessionId, eventType, JSON.stringify(payload), lastPrompt ?? null],
    )
    if (lastPrompt !== undefined) {
      await db.query(
        'UPDATE nxflo_sessions SET last_prompt = $3 WHERE client = $1 AND session_id = $2',
        [normalized, sessionId, lastPrompt],
      )
    }
  })
}

export async function listSessionsFromDb(client: string): Promise<DbSessionMeta[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      session_id: string
      created_at: string
      last_prompt: string | null
    }>(
      `
      SELECT session_id, created_at, last_prompt
      FROM nxflo_sessions
      WHERE client = $1
      ORDER BY created_at DESC
      `,
      [normalizeClientKey(client)],
    )
    return result.rows.map(r => ({
      id: r.session_id,
      createdAt: r.created_at,
      lastPrompt: r.last_prompt,
    }))
  })
}

export async function findSessionClientInDb(sessionId: string): Promise<string | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{ client: string }>(
      'SELECT client FROM nxflo_sessions WHERE session_id = $1 LIMIT 1',
      [sessionId],
    )
    return result.rows[0]?.client ?? null
  })
}

export async function sessionBelongsToClientInDb(client: string, sessionId: string): Promise<boolean> {
  return withDbClient(async (db) => {
    const result = await db.query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM nxflo_sessions WHERE client = $1 AND session_id = $2) AS exists',
      [normalizeClientKey(client), sessionId],
    )
    return result.rows[0]?.exists ?? false
  })
}

// Hard delete — both the session row AND all of its message/cost entries.
// Returns the number of session rows removed (0 if the session didn't exist
// for that client; the caller should treat that as a 404).
export async function deleteSessionFromDb(client: string, sessionId: string): Promise<number> {
  return withDbClient(async (db) => {
    const normalized = normalizeClientKey(client)
    await db.query(
      'DELETE FROM nxflo_session_entries WHERE client = $1 AND session_id = $2',
      [normalized, sessionId],
    )
    const result = await db.query(
      'DELETE FROM nxflo_sessions WHERE client = $1 AND session_id = $2',
      [normalized, sessionId],
    )
    return result.rowCount ?? 0
  })
}

export async function loadSessionMessagesFromDb(client: string, sessionId: string): Promise<unknown[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ payload: unknown }>(
      `
      SELECT payload
      FROM nxflo_session_entries
      WHERE client = $1 AND session_id = $2 AND event_type = 'message'
      ORDER BY id ASC
      `,
      [normalizeClientKey(client), sessionId],
    )
    return result.rows.map(r => r.payload)
  })
}

export async function loadSessionCostEntriesFromDb(client: string, sessionId: string): Promise<unknown[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ payload: unknown }>(
      `
      SELECT payload
      FROM nxflo_session_entries
      WHERE client = $1 AND session_id = $2 AND event_type = 'cost'
      ORDER BY id ASC
      `,
      [normalizeClientKey(client), sessionId],
    )
    return result.rows.map(r => r.payload)
  })
}

export async function loadSessionCostFromDb(client: string, sessionId: string): Promise<DbCostTotals> {
  return withDbClient(async (db) => {
    const result = await db.query<{ payload: { model?: string; costUsd?: number } }>(
      `
      SELECT payload
      FROM nxflo_session_entries
      WHERE client = $1 AND session_id = $2 AND event_type = 'cost'
      ORDER BY id ASC
      `,
      [normalizeClientKey(client), sessionId],
    )

    let totalCostUsd = 0
    const byModel: Record<string, number> = {}
    for (const row of result.rows) {
      const model = typeof row.payload?.model === 'string' ? row.payload.model : 'unknown'
      const costUsd = typeof row.payload?.costUsd === 'number' ? row.payload.costUsd : 0
      totalCostUsd += costUsd
      byModel[model] = (byModel[model] ?? 0) + costUsd
    }
    return { totalCostUsd, byModel }
  })
}
