import { withDbClient, normalizeClientKey } from './connection.js'

export interface CAPIEventRow {
  id: number
  client: string
  platform: string
  eventName: string
  actionSource: string
  eventData: Record<string, unknown>
  userData: Record<string, unknown>
  customData: Record<string, unknown>
  fbTraceId: string | null
  success: boolean
  error: string | null
  userZip: string | null
  createdAt: string
}

export interface LogCAPIEventParams {
  client: string
  platform?: string
  eventName: string
  actionSource?: string
  eventData?: Record<string, unknown>
  userData?: Record<string, unknown>
  customData?: Record<string, unknown>
  fbTraceId?: string
  success: boolean
  error?: string
  // Plaintext 5-digit ZIP — separate from hashed userData so the intel
  // map can bucket events by geography without un-hashing PII.
  userZip?: string
}

export async function logCAPIEvent(params: LogCAPIEventParams): Promise<void> {
  const client = normalizeClientKey(params.client)
  const zip = (params.userZip ?? '').replace(/\D/g, '').slice(0, 5) || null
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_capi_events (client, platform, event_name, action_source, event_data, user_data, custom_data, fb_trace_id, success, error, user_zip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        client,
        params.platform ?? 'meta',
        params.eventName,
        params.actionSource ?? 'website',
        JSON.stringify(params.eventData ?? {}),
        JSON.stringify(params.userData ?? {}),
        JSON.stringify(params.customData ?? {}),
        params.fbTraceId ?? null,
        params.success,
        params.error ?? null,
        zip,
      ],
    )
  })
}

// Streamed pull for /api/intel/capi/stream — events newer than `sinceId` whose
// user_zip lives in the market's ZIP set. Cursor advances ASC by id.
export async function getNewCAPIEventsByZips(
  client: string,
  zips: string[],
  sinceId: number,
  limit = 100,
): Promise<CAPIEventRow[]> {
  if (!zips.length) return []
  const normalized = normalizeClientKey(client)
  return withDbClient(async (db) => {
    const result = await db.query(
      `SELECT id, client, platform, event_name, action_source, event_data, user_data, custom_data, fb_trace_id, success, error, user_zip, created_at
       FROM nxflo_capi_events
       WHERE client = $1 AND user_zip = ANY($2::text[]) AND id > $3
       ORDER BY id ASC
       LIMIT $4`,
      [normalized, zips, sinceId, limit],
    )
    return result.rows.map((row: unknown) => {
      const r = row as Record<string, unknown>
      return {
        id: r.id as number,
        client: r.client as string,
        platform: r.platform as string,
        eventName: r.event_name as string,
        actionSource: r.action_source as string,
        eventData: (r.event_data ?? {}) as Record<string, unknown>,
        userData: (r.user_data ?? {}) as Record<string, unknown>,
        customData: (r.custom_data ?? {}) as Record<string, unknown>,
        fbTraceId: r.fb_trace_id as string | null,
        success: r.success as boolean,
        error: r.error as string | null,
        userZip: r.user_zip as string | null,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      }
    })
  })
}

export async function getRecentCAPIEvents(
  client: string,
  limit = 50,
  since?: string,
): Promise<CAPIEventRow[]> {
  const normalized = normalizeClientKey(client)
  return withDbClient(async (db) => {
    const query = since
      ? `SELECT id, client, platform, event_name, action_source, event_data, user_data, custom_data, fb_trace_id, success, error, user_zip, created_at
         FROM nxflo_capi_events WHERE client = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT $3`
      : `SELECT id, client, platform, event_name, action_source, event_data, user_data, custom_data, fb_trace_id, success, error, user_zip, created_at
         FROM nxflo_capi_events WHERE client = $1 ORDER BY created_at DESC LIMIT $2`

    const params = since ? [normalized, since, limit] : [normalized, limit]
    const result = await db.query(query, params)

    return result.rows.map((row: unknown) => {
      const r = row as Record<string, unknown>
      return {
      id: r.id as number,
      client: r.client as string,
      platform: r.platform as string,
      eventName: r.event_name as string,
      actionSource: r.action_source as string,
      eventData: (r.event_data ?? {}) as Record<string, unknown>,
      userData: (r.user_data ?? {}) as Record<string, unknown>,
      customData: (r.custom_data ?? {}) as Record<string, unknown>,
      fbTraceId: r.fb_trace_id as string | null,
      success: r.success as boolean,
      error: r.error as string | null,
      userZip: r.user_zip as string | null,
      createdAt: r.created_at as string,
      }
    })
  })
}

export async function getCAPIEventStats(
  client: string,
  since?: string,
): Promise<{ total: number; byEvent: Record<string, number>; successRate: number }> {
  const normalized = normalizeClientKey(client)
  return withDbClient(async (db) => {
    const sinceClause = since ? 'AND created_at >= $2' : ''
    const params = since ? [normalized, since] : [normalized]

    const countResult = await db.query(
      `SELECT event_name, COUNT(*)::int AS count, SUM(CASE WHEN success THEN 1 ELSE 0 END)::int AS success_count
       FROM nxflo_capi_events WHERE client = $1 ${sinceClause} GROUP BY event_name`,
      params,
    )

    let total = 0
    let totalSuccess = 0
    const byEvent: Record<string, number> = {}

    for (const row of countResult.rows) {
      const r = row as { event_name: string; count: number; success_count: number }
      byEvent[r.event_name] = r.count
      total += r.count
      totalSuccess += r.success_count
    }

    return {
      total,
      byEvent,
      successRate: total > 0 ? totalSuccess / total : 1,
    }
  })
}
