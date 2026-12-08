import { withDbClient } from './connection.js'

/**
 * PG-backed storage for workspace auth sessions (access/refresh token state).
 * Mirrors the filesystem format in src/core/auth/sessionTokens.ts.
 *
 * Dual-write: callers write both FS and PG on every save. Reads prefer PG
 * and fall back to FS if the DB is unreachable. Same pattern as workspaces.
 */

export interface DbAuthSessionRecord {
  id: string
  familyId: string
  client: string
  workspaceToken: string
  workspaceSessionVersion: number
  refreshRotation: number
  wsTicketIssuedCounter: number
  wsTicketConsumedCounter: number
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  revocationReason: string | null
  lastRefreshAt: string | null
  userId?: string | null
}

type Row = {
  id: string
  family_id: string
  client: string
  workspace_token: string
  workspace_session_version: number
  refresh_rotation: number
  ws_ticket_issued_counter: number
  ws_ticket_consumed_counter: number
  created_at: string
  expires_at: string
  revoked_at: string | null
  revocation_reason: string | null
  last_refresh_at: string | null
  user_id?: string | null
}

function fromRow(r: Row): DbAuthSessionRecord {
  return {
    id: r.id,
    familyId: r.family_id,
    client: r.client,
    workspaceToken: r.workspace_token,
    workspaceSessionVersion: r.workspace_session_version,
    refreshRotation: r.refresh_rotation,
    wsTicketIssuedCounter: r.ws_ticket_issued_counter,
    wsTicketConsumedCounter: r.ws_ticket_consumed_counter,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    revocationReason: r.revocation_reason,
    lastRefreshAt: r.last_refresh_at,
    userId: r.user_id ?? null,
  }
}

export async function saveAuthSessionInDb(record: DbAuthSessionRecord): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_auth_sessions (
        id, family_id, client, workspace_token, workspace_session_version,
        refresh_rotation, ws_ticket_issued_counter, ws_ticket_consumed_counter,
        created_at, expires_at, revoked_at, revocation_reason, last_refresh_at, user_id,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
      ON CONFLICT (id) DO UPDATE SET
        family_id = EXCLUDED.family_id,
        client = EXCLUDED.client,
        workspace_token = EXCLUDED.workspace_token,
        workspace_session_version = EXCLUDED.workspace_session_version,
        refresh_rotation = EXCLUDED.refresh_rotation,
        ws_ticket_issued_counter = EXCLUDED.ws_ticket_issued_counter,
        ws_ticket_consumed_counter = EXCLUDED.ws_ticket_consumed_counter,
        expires_at = EXCLUDED.expires_at,
        revoked_at = EXCLUDED.revoked_at,
        revocation_reason = EXCLUDED.revocation_reason,
        last_refresh_at = EXCLUDED.last_refresh_at,
        user_id = EXCLUDED.user_id,
        updated_at = NOW()`,
      [
        record.id,
        record.familyId,
        record.client,
        record.workspaceToken,
        record.workspaceSessionVersion,
        record.refreshRotation,
        record.wsTicketIssuedCounter,
        record.wsTicketConsumedCounter,
        record.createdAt,
        record.expiresAt,
        record.revokedAt,
        record.revocationReason,
        record.lastRefreshAt,
        record.userId ?? null,
      ],
    )
  })
}

export async function loadAuthSessionFromDb(id: string): Promise<DbAuthSessionRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      'SELECT * FROM nxflo_auth_sessions WHERE id = $1 LIMIT 1',
      [id],
    )
    const r = result.rows[0]
    return r ? fromRow(r) : null
  })
}

export async function listAuthSessionsByFamilyFromDb(familyId: string): Promise<DbAuthSessionRecord[]> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      'SELECT * FROM nxflo_auth_sessions WHERE family_id = $1',
      [familyId],
    )
    return result.rows.map(fromRow)
  })
}

export async function listAuthSessionsByClientFromDb(client: string): Promise<DbAuthSessionRecord[]> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      'SELECT * FROM nxflo_auth_sessions WHERE client = $1',
      [client],
    )
    return result.rows.map(fromRow)
  })
}
