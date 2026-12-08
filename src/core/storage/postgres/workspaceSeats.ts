import { withDbClient, withDbSession } from './connection.js'

export type DbWorkspaceSeatStatus = 'active' | 'invited' | 'disabled'

export interface DbWorkspaceUserRecord {
  id: string
  workspaceToken: string
  client: string
  email: string
  displayName: string | null
  passwordHash: string | null
  role: string
  status: DbWorkspaceSeatStatus
  createdAt: string
  updatedAt: string
}

export interface DbWorkspaceSeatInviteRecord {
  tokenHash: string
  userId: string
  workspaceToken: string
  client: string
  email: string
  role: string
  createdAt: string
  expiresAt: string
  consumedAt: string | null
}

export interface DbWorkspaceSeatInviteConsumeResult {
  invite: DbWorkspaceSeatInviteRecord
  user: DbWorkspaceUserRecord
}

type UserRow = {
  id: string
  workspace_token: string
  client: string
  email: string
  display_name: string | null
  password_hash: string | null
  role: string
  status: DbWorkspaceSeatStatus
  created_at: string
  updated_at: string
}

type InviteRow = {
  token_hash: string
  user_id: string
  workspace_token: string
  client: string
  email: string
  role: string
  created_at: string
  expires_at: string
  consumed_at: string | null
}

function fromUserRow(row: UserRow): DbWorkspaceUserRecord {
  return {
    id: row.id,
    workspaceToken: row.workspace_token,
    client: row.client,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function fromInviteRow(row: InviteRow): DbWorkspaceSeatInviteRecord {
  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    workspaceToken: row.workspace_token,
    client: row.client,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
  }
}

export async function saveWorkspaceUserInDb(record: DbWorkspaceUserRecord): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_workspace_users (
        id, workspace_token, client, email, display_name, password_hash,
        role, status, created_at, updated_at
      )
      VALUES ($1, $2, $3, lower($4), $5, $6, $7, $8, $9, NOW())
      ON CONFLICT (id) DO UPDATE SET
        workspace_token = EXCLUDED.workspace_token,
        client = EXCLUDED.client,
        email = EXCLUDED.email,
        display_name = EXCLUDED.display_name,
        password_hash = EXCLUDED.password_hash,
        role = EXCLUDED.role,
        status = EXCLUDED.status,
        updated_at = NOW()`,
      [
        record.id,
        record.workspaceToken,
        record.client,
        record.email,
        record.displayName,
        record.passwordHash,
        record.role,
        record.status,
        record.createdAt,
      ],
    )
  })
}

export async function listWorkspaceUsersInDb(workspaceToken: string): Promise<DbWorkspaceUserRecord[]> {
  return withDbClient(async (db) => {
    const result = await db.query<UserRow>(
      `SELECT *
       FROM nxflo_workspace_users
       WHERE workspace_token = $1
       ORDER BY created_at ASC`,
      [workspaceToken],
    )
    return result.rows.map(fromUserRow)
  })
}

export async function findWorkspaceUserByIdInDb(id: string): Promise<DbWorkspaceUserRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<UserRow>(
      'SELECT * FROM nxflo_workspace_users WHERE id = $1 LIMIT 1',
      [id],
    )
    const row = result.rows[0]
    return row ? fromUserRow(row) : null
  })
}

export async function findWorkspaceUsersByEmailInDb(email: string): Promise<DbWorkspaceUserRecord[]> {
  return withDbClient(async (db) => {
    const result = await db.query<UserRow>(
      `SELECT *
       FROM nxflo_workspace_users
       WHERE lower(email) = lower($1)
       ORDER BY created_at ASC`,
      [email],
    )
    return result.rows.map(fromUserRow)
  })
}

export async function patchWorkspaceUserInDb(
  id: string,
  patch: Partial<Pick<DbWorkspaceUserRecord, 'displayName' | 'passwordHash' | 'role' | 'status'>>,
): Promise<DbWorkspaceUserRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<UserRow>(
      `UPDATE nxflo_workspace_users
       SET display_name = COALESCE($2, display_name),
           password_hash = COALESCE($3, password_hash),
           role = COALESCE($4, role),
           status = COALESCE($5, status),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        patch.displayName ?? null,
        patch.passwordHash ?? null,
        patch.role ?? null,
        patch.status ?? null,
      ],
    )
    const row = result.rows[0]
    return row ? fromUserRow(row) : null
  })
}

export async function createWorkspaceSeatInviteInDb(
  user: DbWorkspaceUserRecord,
  invite: DbWorkspaceSeatInviteRecord,
): Promise<void> {
  await withDbSession(async (db) => {
    await db.query('BEGIN')
    try {
      await db.query(
        `INSERT INTO nxflo_workspace_users (
          id, workspace_token, client, email, display_name, password_hash,
          role, status, created_at, updated_at
        )
        VALUES ($1, $2, $3, lower($4), $5, $6, $7, $8, $9, NOW())
        ON CONFLICT (id) DO UPDATE SET
          workspace_token = EXCLUDED.workspace_token,
          client = EXCLUDED.client,
          email = EXCLUDED.email,
          display_name = EXCLUDED.display_name,
          password_hash = EXCLUDED.password_hash,
          role = EXCLUDED.role,
          status = EXCLUDED.status,
          updated_at = NOW()`,
        [
          user.id,
          user.workspaceToken,
          user.client,
          user.email,
          user.displayName,
          user.passwordHash,
          user.role,
          user.status,
          user.createdAt,
        ],
      )
      await db.query(
        `INSERT INTO nxflo_workspace_seat_invites (
          token_hash, user_id, workspace_token, client, email, role,
          created_at, expires_at, consumed_at
        )
        VALUES ($1, $2, $3, $4, lower($5), $6, $7, $8, $9)
        ON CONFLICT (token_hash) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          workspace_token = EXCLUDED.workspace_token,
          client = EXCLUDED.client,
          email = EXCLUDED.email,
          role = EXCLUDED.role,
          expires_at = EXCLUDED.expires_at,
          consumed_at = EXCLUDED.consumed_at`,
        [
          invite.tokenHash,
          invite.userId,
          invite.workspaceToken,
          invite.client,
          invite.email,
          invite.role,
          invite.createdAt,
          invite.expiresAt,
          invite.consumedAt,
        ],
      )
      await db.query('COMMIT')
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {})
      throw err
    }
  })
}

export async function loadWorkspaceSeatInviteInDb(tokenHash: string): Promise<DbWorkspaceSeatInviteRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<InviteRow>(
      `SELECT *
       FROM nxflo_workspace_seat_invites
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash],
    )
    const row = result.rows[0]
    return row ? fromInviteRow(row) : null
  })
}

export async function consumeWorkspaceSeatInviteInDb(
  tokenHash: string,
  passwordHash: string,
): Promise<DbWorkspaceSeatInviteConsumeResult | null> {
  return withDbSession(async (db) => {
    await db.query('BEGIN')
    try {
      const inviteResult = await db.query<InviteRow>(
        `UPDATE nxflo_workspace_seat_invites
         SET consumed_at = NOW()
         WHERE token_hash = $1
           AND consumed_at IS NULL
           AND expires_at > NOW()
         RETURNING *`,
        [tokenHash],
      )
      const inviteRow = inviteResult.rows[0]
      if (!inviteRow) {
        await db.query('ROLLBACK')
        return null
      }

      const userResult = await db.query<UserRow>(
        `UPDATE nxflo_workspace_users
         SET password_hash = $2,
             status = 'active',
             role = $3,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [inviteRow.user_id, passwordHash, inviteRow.role],
      )
      const userRow = userResult.rows[0]
      if (!userRow) {
        await db.query('ROLLBACK')
        return null
      }

      await db.query('COMMIT')
      return {
        invite: fromInviteRow(inviteRow),
        user: fromUserRow(userRow),
      }
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {})
      throw err
    }
  })
}
