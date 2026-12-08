import { withDbClient } from './connection.js'

export interface DbWorkspaceInviteRecord {
  tokenHash: string
  workspaceToken: string
  client: string
  createdAt: string
  expiresAt: string
  consumedAt: string | null
}

type Row = {
  token_hash: string
  workspace_token: string
  client: string
  created_at: string
  expires_at: string
  consumed_at: string | null
}

function fromRow(row: Row): DbWorkspaceInviteRecord {
  return {
    tokenHash: row.token_hash,
    workspaceToken: row.workspace_token,
    client: row.client,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
  }
}

export async function saveWorkspaceInviteInDb(record: DbWorkspaceInviteRecord): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_workspace_invites (
        token_hash, workspace_token, client, created_at, expires_at, consumed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (token_hash) DO UPDATE SET
        workspace_token = EXCLUDED.workspace_token,
        client = EXCLUDED.client,
        expires_at = EXCLUDED.expires_at,
        consumed_at = EXCLUDED.consumed_at`,
      [
        record.tokenHash,
        record.workspaceToken,
        record.client,
        record.createdAt,
        record.expiresAt,
        record.consumedAt,
      ],
    )
  })
}

export async function consumeWorkspaceInviteFromDb(tokenHash: string): Promise<DbWorkspaceInviteRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      `UPDATE nxflo_workspace_invites
       SET consumed_at = NOW()
       WHERE token_hash = $1
         AND consumed_at IS NULL
         AND expires_at > NOW()
       RETURNING *`,
      [tokenHash],
    )
    const row = result.rows[0]
    return row ? fromRow(row) : null
  })
}

export async function loadWorkspaceInviteFromDb(tokenHash: string): Promise<DbWorkspaceInviteRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      `SELECT token_hash, workspace_token, client, created_at, expires_at, consumed_at
       FROM nxflo_workspace_invites
       WHERE token_hash = $1`,
      [tokenHash],
    )
    const row = result.rows[0]
    return row ? fromRow(row) : null
  })
}
