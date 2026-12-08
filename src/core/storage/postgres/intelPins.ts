import { withDbClient, isPostgresStorageEnabled, normalizeClientKey } from './connection.js'

export type IntelPinCategory = 'sale' | 'prospect' | 'lost' | 'target' | 'note'

export const INTEL_PIN_CATEGORIES: IntelPinCategory[] = [
  'sale', 'prospect', 'lost', 'target', 'note',
]

export interface IntelPin {
  id: number
  client: string
  market: string
  vertical: string
  category: IntelPinCategory
  lat: number
  lng: number
  label: string
  valueUsd: number | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

interface IntelPinRow {
  id: number | string
  client: string
  market: string
  vertical: string
  category: string
  lat: number | string
  lng: number | string
  label: string
  value_usd: number | string | null
  notes: string | null
  created_at: string
  updated_at: string
}

// Process-local fallback for dev environments where PG isn't configured.
// Keyed by id so updates/deletes work; mirrors the table shape so callers
// don't branch on storage backend.
const memoryPins = new Map<number, IntelPin>()
let memorySeq = 1

function rowToPin(row: IntelPinRow): IntelPin {
  return {
    id: typeof row.id === 'string' ? Number(row.id) : row.id,
    client: row.client,
    market: row.market,
    vertical: row.vertical,
    category: row.category as IntelPinCategory,
    lat: typeof row.lat === 'string' ? Number(row.lat) : row.lat,
    lng: typeof row.lng === 'string' ? Number(row.lng) : row.lng,
    label: row.label,
    valueUsd: row.value_usd === null ? null : Number(row.value_usd),
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function isIntelPinCategory(value: unknown): value is IntelPinCategory {
  return typeof value === 'string' && (INTEL_PIN_CATEGORIES as string[]).includes(value)
}

export interface ListIntelPinsOpts {
  client: string
  market: string
  vertical: string
}

export async function listIntelPins(opts: ListIntelPinsOpts): Promise<IntelPin[]> {
  if (!isPostgresStorageEnabled()) {
    return Array.from(memoryPins.values())
      .filter(p => p.client === opts.client && p.market === opts.market && p.vertical === opts.vertical)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  return withDbClient(async (db) => {
    const result = await db.query<IntelPinRow>(
      `SELECT * FROM nxflo_intel_pins
       WHERE client = $1 AND market = $2 AND vertical = $3
       ORDER BY created_at DESC`,
      [normalizeClientKey(opts.client), opts.market, opts.vertical],
    )
    return result.rows.map(rowToPin)
  })
}

export interface CreateIntelPinInput {
  client: string
  market: string
  vertical: string
  category: IntelPinCategory
  lat: number
  lng: number
  label: string
  valueUsd?: number | null
  notes?: string | null
}

export async function createIntelPin(input: CreateIntelPinInput): Promise<IntelPin> {
  if (!isPostgresStorageEnabled()) {
    const now = new Date().toISOString()
    const pin: IntelPin = {
      id: memorySeq++,
      client: input.client,
      market: input.market,
      vertical: input.vertical,
      category: input.category,
      lat: input.lat,
      lng: input.lng,
      label: input.label,
      valueUsd: input.valueUsd ?? null,
      notes: input.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }
    memoryPins.set(pin.id, pin)
    return pin
  }
  return withDbClient(async (db) => {
    const result = await db.query<IntelPinRow>(
      `INSERT INTO nxflo_intel_pins (client, market, vertical, category, lat, lng, label, value_usd, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        normalizeClientKey(input.client),
        input.market,
        input.vertical,
        input.category,
        input.lat,
        input.lng,
        input.label,
        input.valueUsd ?? null,
        input.notes ?? null,
      ],
    )
    return rowToPin(result.rows[0])
  })
}

export interface UpdateIntelPinPatch {
  category?: IntelPinCategory
  label?: string
  valueUsd?: number | null
  notes?: string | null
}

// Update is workspace-scoped — pin id alone isn't enough; the WHERE
// clause also filters by client so a malicious workspace can't mutate
// someone else's pins via a guessed id.
export async function updateIntelPin(client: string, id: number, patch: UpdateIntelPinPatch): Promise<IntelPin | null> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryPins.get(id)
    if (!existing || existing.client !== client) return null
    const next: IntelPin = {
      ...existing,
      ...(patch.category !== undefined && { category: patch.category }),
      ...(patch.label !== undefined && { label: patch.label }),
      ...(patch.valueUsd !== undefined && { valueUsd: patch.valueUsd }),
      ...(patch.notes !== undefined && { notes: patch.notes }),
      updatedAt: new Date().toISOString(),
    }
    memoryPins.set(id, next)
    return next
  }
  return withDbClient(async (db) => {
    const sets: string[] = []
    const values: unknown[] = []
    let i = 1
    if (patch.category !== undefined) { sets.push(`category = $${i++}`); values.push(patch.category) }
    if (patch.label !== undefined) { sets.push(`label = $${i++}`); values.push(patch.label) }
    if (patch.valueUsd !== undefined) { sets.push(`value_usd = $${i++}`); values.push(patch.valueUsd) }
    if (patch.notes !== undefined) { sets.push(`notes = $${i++}`); values.push(patch.notes) }
    if (sets.length === 0) {
      const r = await db.query<IntelPinRow>(
        `SELECT * FROM nxflo_intel_pins WHERE client = $1 AND id = $2`,
        [normalizeClientKey(client), id],
      )
      return r.rows[0] ? rowToPin(r.rows[0]) : null
    }
    sets.push(`updated_at = NOW()`)
    values.push(normalizeClientKey(client), id)
    const result = await db.query<IntelPinRow>(
      `UPDATE nxflo_intel_pins SET ${sets.join(', ')}
       WHERE client = $${i++} AND id = $${i}
       RETURNING *`,
      values,
    )
    return result.rows[0] ? rowToPin(result.rows[0]) : null
  })
}

export async function deleteIntelPin(client: string, id: number): Promise<boolean> {
  if (!isPostgresStorageEnabled()) {
    const existing = memoryPins.get(id)
    if (!existing || existing.client !== client) return false
    memoryPins.delete(id)
    return true
  }
  return withDbClient(async (db) => {
    const result = await db.query(
      `DELETE FROM nxflo_intel_pins WHERE client = $1 AND id = $2`,
      [normalizeClientKey(client), id],
    )
    return (result.rowCount ?? 0) > 0
  })
}
