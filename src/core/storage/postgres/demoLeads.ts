import { withDbClient } from './connection.js'

export interface DemoLeadInput {
  name?: string
  email: string
  company?: string
  role?: string
  spend?: string
  bottleneck?: string
  ip?: string
  userAgent?: string
  referer?: string
  utm?: Record<string, string>
}

export interface DemoLeadRecord extends DemoLeadInput {
  id: number
  createdAt: string
  status: string
  notes?: string
}

export async function saveDemoLead(input: DemoLeadInput): Promise<DemoLeadRecord | null> {
  return withDbClient(async client => {
    const result = await client.query<{
      id: number
      created_at: string
      status: string
    }>(
      `INSERT INTO nxflo_demo_leads (name, email, company, role, spend, bottleneck, ip, user_agent, referer, utm)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, created_at, status`,
      [
        input.name ?? null,
        input.email,
        input.company ?? null,
        input.role ?? null,
        input.spend ?? null,
        input.bottleneck ?? null,
        input.ip ?? null,
        input.userAgent ?? null,
        input.referer ?? null,
        input.utm ? JSON.stringify(input.utm) : null,
      ],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      ...input,
      id: row.id,
      createdAt: row.created_at,
      status: row.status,
    }
  })
}

export async function recentDemoLeads(limit = 50): Promise<DemoLeadRecord[]> {
  const rows = await withDbClient(async client => {
    const result = await client.query<{
      id: number
      created_at: string
      name: string | null
      email: string
      company: string | null
      role: string | null
      spend: string | null
      bottleneck: string | null
      status: string
      notes: string | null
    }>(
      `SELECT id, created_at, name, email, company, role, spend, bottleneck, status, notes
       FROM nxflo_demo_leads
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit],
    )
    return result.rows
  })
  return (rows ?? []).map(r => ({
    id: r.id,
    createdAt: r.created_at,
    name: r.name ?? undefined,
    email: r.email,
    company: r.company ?? undefined,
    role: r.role ?? undefined,
    spend: r.spend ?? undefined,
    bottleneck: r.bottleneck ?? undefined,
    status: r.status,
    notes: r.notes ?? undefined,
  }))
}
