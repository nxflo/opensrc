import { withDbClient, isPostgresStorageEnabled, normalizeClientKey } from './connection.js'

// Storage for telemetry pulse findings (see src/core/telemetry/pulseRunner.ts):
// deduped alert rows, one daily synthesis row per day, and queued postmortem
// tasks. The (client, dedupe_key) unique index makes inserts idempotent — the
// `inserted` flag doubles as the alert-storm suppressor AND the email gate
// (only newly inserted alerts get emailed).
//
// client='__global__' for findings that aren't workspace-scoped (route 5xx).
// A memory fallback mirrors the dedupe semantics for PG-less dev + tests.

export const PULSE_GLOBAL_CLIENT = '__global__'

export type PulseKind = 'alert' | 'daily' | 'postmortem_task'
export type PulseStatus = 'open' | 'notified' | 'done' | 'dismissed'

export interface PulseRow {
  id: number
  client: string
  kind: PulseKind
  status: PulseStatus
  dedupeKey: string
  summary: string
  metrics: Record<string, unknown>
  periodStart: string
  periodEnd: string
  createdAt: string
  updatedAt: string
}

export interface InsertPulseRowInput {
  client: string
  kind: PulseKind
  dedupeKey: string
  summary: string
  metrics?: Record<string, unknown>
  periodStart: string
  periodEnd: string
}

const memPulse = new Map<string, PulseRow>() // key: `${client}:${dedupeKey}`
let memNextId = 1

function nowIso(): string {
  return new Date().toISOString()
}

function pulseClient(client: string): string {
  return client === PULSE_GLOBAL_CLIENT ? client : normalizeClientKey(client)
}

export async function insertPulseRow(
  input: InsertPulseRowInput,
): Promise<{ row: PulseRow; inserted: boolean }> {
  const c = pulseClient(input.client)

  if (!isPostgresStorageEnabled()) {
    const key = `${c}:${input.dedupeKey}`
    const existing = memPulse.get(key)
    if (existing) return { row: existing, inserted: false }
    const ts = nowIso()
    const row: PulseRow = {
      id: memNextId++,
      client: c,
      kind: input.kind,
      status: 'open',
      dedupeKey: input.dedupeKey,
      summary: input.summary,
      metrics: input.metrics ?? {},
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      createdAt: ts,
      updatedAt: ts,
    }
    memPulse.set(key, row)
    return { row, inserted: true }
  }

  return withDbClient(async (db) => {
    const r = await db.query<Record<string, unknown>>(
      `INSERT INTO nxflo_telemetry_pulse (client, kind, dedupe_key, summary, metrics, period_start, period_end)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
       ON CONFLICT (client, dedupe_key) DO NOTHING
       RETURNING *`,
      [c, input.kind, input.dedupeKey, input.summary, JSON.stringify(input.metrics ?? {}), input.periodStart, input.periodEnd],
    )
    if (r.rows[0]) return { row: rowToPulse(r.rows[0]), inserted: true }
    const existing = await db.query<Record<string, unknown>>(
      `SELECT * FROM nxflo_telemetry_pulse WHERE client = $1 AND dedupe_key = $2`,
      [c, input.dedupeKey],
    )
    return { row: rowToPulse(existing.rows[0] ?? {}), inserted: false }
  })
}

export async function listPulseRows(
  opts: { client?: string; kind?: PulseKind; status?: PulseStatus; since?: string; limit?: number } = {},
): Promise<PulseRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500)

  if (!isPostgresStorageEnabled()) {
    return [...memPulse.values()]
      .filter((p) => (opts.client ? p.client === pulseClient(opts.client) : true))
      .filter((p) => (opts.kind ? p.kind === opts.kind : true))
      .filter((p) => (opts.status ? p.status === opts.status : true))
      .filter((p) => (opts.since ? p.createdAt >= opts.since : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
  }

  return withDbClient(async (db) => {
    const where: string[] = []
    const params: unknown[] = []
    if (opts.client) { params.push(pulseClient(opts.client)); where.push(`client = $${params.length}`) }
    if (opts.kind) { params.push(opts.kind); where.push(`kind = $${params.length}`) }
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`) }
    if (opts.since) { params.push(opts.since); where.push(`created_at >= $${params.length}`) }
    params.push(limit)
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const r = await db.query<Record<string, unknown>>(
      `SELECT * FROM nxflo_telemetry_pulse ${whereSql} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    )
    return r.rows.map(rowToPulse)
  })
}

export async function markPulseRows(ids: number[], status: PulseStatus): Promise<number> {
  if (ids.length === 0) return 0

  if (!isPostgresStorageEnabled()) {
    let n = 0
    const wanted = new Set(ids)
    for (const row of memPulse.values()) {
      if (wanted.has(row.id)) {
        row.status = status
        row.updatedAt = nowIso()
        n++
      }
    }
    return n
  }

  return withDbClient(async (db) => {
    const r = await db.query(
      `UPDATE nxflo_telemetry_pulse SET status = $2, updated_at = NOW() WHERE id = ANY($1)`,
      [ids, status],
    )
    return r.rowCount ?? 0
  })
}

function rowToPulse(r: Record<string, unknown>): PulseRow {
  return {
    id: Number(r.id),
    client: String(r.client),
    kind: r.kind as PulseKind,
    status: r.status as PulseStatus,
    dedupeKey: String(r.dedupe_key),
    summary: String(r.summary),
    metrics: (r.metrics && typeof r.metrics === 'object' ? r.metrics : {}) as Record<string, unknown>,
    periodStart: iso(r.period_start),
    periodEnd: iso(r.period_end),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString()
  return v ? String(v) : nowIso()
}

/** Test-only: clear the in-memory fallback store between cases. */
export function __resetPulseMemory(): void {
  memPulse.clear()
  memNextId = 1
}
