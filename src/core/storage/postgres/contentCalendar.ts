import { withDbClient, normalizeClientKey } from './connection.js'

export type ContentCalendarStatus = 'draft' | 'ready' | 'scheduled' | 'published' | 'boosted'

export interface ContentCalendarEntry {
  id: number
  day: number
  scheduledDate: string
  title: string
  hook: string | null
  series: string
  platform: string
  postType: string
  status: ContentCalendarStatus
  hashtags: string | null
  notes: string | null
  body: string | null
  updatedAt: string
}

export async function listContentCalendarFromDb(client: string): Promise<ContentCalendarEntry[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      id: string
      day: number
      scheduled_date: string
      title: string
      hook: string | null
      series: string
      platform: string
      post_type: string
      status: string
      hashtags: string | null
      notes: string | null
      body: string | null
      updated_at: string
    }>(
      `SELECT id, day, scheduled_date, title, hook, series, platform, post_type, status, hashtags, notes, body, updated_at
       FROM nxflo_content_calendar
       WHERE client = $1
       ORDER BY day ASC`,
      [normalizeClientKey(client)],
    )
    return result.rows.map(r => ({
      id: Number(r.id),
      day: r.day,
      scheduledDate: r.scheduled_date,
      title: r.title,
      hook: r.hook,
      series: r.series,
      platform: r.platform,
      postType: r.post_type,
      status: r.status as ContentCalendarStatus,
      hashtags: r.hashtags,
      notes: r.notes,
      body: r.body,
      updatedAt: r.updated_at,
    }))
  })
}

export interface ContentCalendarUpdate {
  status?: ContentCalendarStatus
  title?: string
  hook?: string | null
  hashtags?: string | null
  notes?: string | null
  body?: string | null
}

export async function updateContentCalendarEntry(
  client: string,
  day: number,
  patch: ContentCalendarUpdate,
): Promise<ContentCalendarEntry | null> {
  const sets: string[] = []
  const params: unknown[] = [normalizeClientKey(client), day]
  let i = 3
  if (patch.status !== undefined) { sets.push(`status = $${i++}`); params.push(patch.status) }
  if (patch.title !== undefined) { sets.push(`title = $${i++}`); params.push(patch.title) }
  if (patch.hook !== undefined) { sets.push(`hook = $${i++}`); params.push(patch.hook) }
  if (patch.hashtags !== undefined) { sets.push(`hashtags = $${i++}`); params.push(patch.hashtags) }
  if (patch.notes !== undefined) { sets.push(`notes = $${i++}`); params.push(patch.notes) }
  if (patch.body !== undefined) { sets.push(`body = $${i++}`); params.push(patch.body) }
  if (sets.length === 0) return null
  sets.push('updated_at = NOW()')

  return withDbClient(async (db) => {
    const result = await db.query<{
      id: string
      day: number
      scheduled_date: string
      title: string
      hook: string | null
      series: string
      platform: string
      post_type: string
      status: string
      hashtags: string | null
      notes: string | null
      body: string | null
      updated_at: string
    }>(
      `UPDATE nxflo_content_calendar SET ${sets.join(', ')}
       WHERE client = $1 AND day = $2
       RETURNING id, day, scheduled_date, title, hook, series, platform, post_type, status, hashtags, notes, body, updated_at`,
      params,
    )
    if (result.rows.length === 0) return null
    const r = result.rows[0]
    return {
      id: Number(r.id),
      day: r.day,
      scheduledDate: r.scheduled_date,
      title: r.title,
      hook: r.hook,
      series: r.series,
      platform: r.platform,
      postType: r.post_type,
      status: r.status as ContentCalendarStatus,
      hashtags: r.hashtags,
      notes: r.notes,
      body: r.body,
      updatedAt: r.updated_at,
    }
  })
}
