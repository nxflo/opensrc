import { withDbClient, normalizeClientKey } from './connection.js'

function parseBudgetUsd(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  const parsed = typeof raw === 'number' ? raw : parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : null
}

export interface DbWorkspaceRecord {
  token: string
  client: string
  displayName: string
  email: string | null
  passwordHash: string | null
  active: boolean
  sessionVersion: number
  role: string
  billing: unknown | null
  monthlyBudgetUsd: number | null
  isSuperuser: boolean
  widget: unknown | null
  createdAt: string
  updatedAt: string
}

export async function saveWorkspaceInDb(record: DbWorkspaceRecord): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_workspaces (token, client, display_name, email, password_hash, active, session_version, role, billing, monthly_budget_usd, widget, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, NOW())
       ON CONFLICT (token) DO UPDATE
       SET client = EXCLUDED.client,
           display_name = EXCLUDED.display_name,
           email = EXCLUDED.email,
           password_hash = EXCLUDED.password_hash,
           active = EXCLUDED.active,
           session_version = EXCLUDED.session_version,
           role = EXCLUDED.role,
           billing = EXCLUDED.billing,
           monthly_budget_usd = EXCLUDED.monthly_budget_usd,
           widget = EXCLUDED.widget,
           updated_at = NOW()`,
      [
        record.token,
        normalizeClientKey(record.client),
        record.displayName,
        record.email ?? null,
        record.passwordHash ?? null,
        record.active,
        record.sessionVersion,
        record.role,
        record.billing ? JSON.stringify(record.billing) : null,
        record.monthlyBudgetUsd ?? null,
        record.widget ? JSON.stringify(record.widget) : null,
        record.createdAt,
      ],
    )
  })
}

export async function loadWorkspaceFromDb(token: string): Promise<DbWorkspaceRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      token: string; client: string; display_name: string; email: string | null
      password_hash: string | null; active: boolean; session_version: number
      role: string | null
      billing: unknown | null; monthly_budget_usd: string | number | null
      is_superuser: boolean | null
      widget: unknown | null
      created_at: string; updated_at: string
    }>(
      'SELECT * FROM nxflo_workspaces WHERE token = $1 LIMIT 1',
      [token],
    )
    const r = result.rows[0]
    if (!r) return null
    return {
      token: r.token, client: r.client, displayName: r.display_name,
      email: r.email, passwordHash: r.password_hash, active: r.active,
      sessionVersion: r.session_version, role: r.role ?? 'owner', billing: r.billing,
      monthlyBudgetUsd: parseBudgetUsd(r.monthly_budget_usd),
      isSuperuser: r.is_superuser === true,
      widget: r.widget,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }
  })
}

export async function listWorkspacesFromDb(): Promise<DbWorkspaceRecord[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      token: string; client: string; display_name: string; email: string | null
      password_hash: string | null; active: boolean; session_version: number
      role: string | null
      billing: unknown | null; monthly_budget_usd: string | number | null
      is_superuser: boolean | null
      widget: unknown | null
      created_at: string; updated_at: string
    }>('SELECT * FROM nxflo_workspaces ORDER BY created_at DESC')
    return result.rows.map(r => ({
      token: r.token, client: r.client, displayName: r.display_name,
      email: r.email, passwordHash: r.password_hash, active: r.active,
      sessionVersion: r.session_version, role: r.role ?? 'owner', billing: r.billing,
      monthlyBudgetUsd: parseBudgetUsd(r.monthly_budget_usd),
      isSuperuser: r.is_superuser === true,
      widget: r.widget,
      createdAt: r.created_at, updatedAt: r.updated_at,
    } satisfies DbWorkspaceRecord))
  })
}

export async function findWorkspaceByEmailInDb(email: string): Promise<DbWorkspaceRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      token: string; client: string; display_name: string; email: string | null
      password_hash: string | null; active: boolean; session_version: number
      role: string | null
      billing: unknown | null; monthly_budget_usd: string | number | null
      is_superuser: boolean | null
      widget: unknown | null
      created_at: string; updated_at: string
    }>(
      'SELECT * FROM nxflo_workspaces WHERE email = $1 AND active = true LIMIT 1',
      [email.toLowerCase().trim()],
    )
    const r = result.rows[0]
    if (!r) return null
    return {
      token: r.token, client: r.client, displayName: r.display_name,
      email: r.email, passwordHash: r.password_hash, active: r.active,
      sessionVersion: r.session_version, role: r.role ?? 'owner', billing: r.billing,
      monthlyBudgetUsd: parseBudgetUsd(r.monthly_budget_usd),
      isSuperuser: r.is_superuser === true,
      widget: r.widget,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }
  })
}
