import { withDbClient, normalizeClientKey } from './connection.js'

export async function saveContentInDb(
  client: string,
  id: string,
  item: { name: string; type: string; content: string; notes?: string; savedAt: string },
): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_content_library (id, client, name, type, content, notes, saved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name, type = EXCLUDED.type, content = EXCLUDED.content,
           notes = EXCLUDED.notes, saved_at = EXCLUDED.saved_at`,
      [id, normalizeClientKey(client), item.name, item.type, item.content, item.notes ?? null, item.savedAt],
    )
  })
}

export interface ContentListItem {
  id: string
  name: string
  type: string
  savedAt: string
  preview: string
}

export interface ContentFullItem extends ContentListItem {
  content: string
  notes: string | null
}

export async function listContentFromDb(
  client: string,
): Promise<ContentListItem[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ id: string; name: string; type: string; saved_at: string; preview: string | null }>(
      `SELECT id, name, type, saved_at,
              substring(content from 1 for 500) AS preview
       FROM nxflo_content_library
       WHERE client = $1
       ORDER BY saved_at DESC`,
      [normalizeClientKey(client)],
    )
    return result.rows.map(r => ({
      id: r.id,
      name: r.name,
      type: r.type,
      savedAt: r.saved_at,
      preview: r.preview ?? '',
    }))
  })
}

export async function getContentFromDb(
  client: string,
  id: string,
): Promise<ContentFullItem | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      id: string; name: string; type: string; content: string; notes: string | null; saved_at: string
    }>(
      `SELECT id, name, type, content, notes, saved_at
         FROM nxflo_content_library
        WHERE client = $1 AND id = $2
        LIMIT 1`,
      [normalizeClientKey(client), id],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      content: row.content,
      notes: row.notes,
      savedAt: row.saved_at,
      preview: row.content.slice(0, 500),
    }
  })
}

export async function updateContentMetadataInDb(
  client: string,
  id: string,
  patch: { name?: string; notes?: string },
): Promise<ContentFullItem | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      id: string; name: string; type: string; content: string; notes: string | null; saved_at: string
    }>(
      `UPDATE nxflo_content_library
          SET name  = CASE WHEN $3::text IS NULL THEN name  ELSE $3 END,
              notes = CASE WHEN $4::text IS NULL THEN notes ELSE NULLIF($4, '') END
        WHERE client = $1 AND id = $2
        RETURNING id, name, type, content, notes, saved_at`,
      [normalizeClientKey(client), id, patch.name ?? null, patch.notes ?? null],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      content: row.content,
      notes: row.notes,
      savedAt: row.saved_at,
      preview: row.content.slice(0, 500),
    }
  })
}

export async function deleteContentFromDb(
  client: string,
  id: string,
): Promise<boolean> {
  return withDbClient(async (db) => {
    const result = await db.query(
      'DELETE FROM nxflo_content_library WHERE client = $1 AND id = $2',
      [normalizeClientKey(client), id],
    )
    return (result.rowCount ?? 0) > 0
  })
}
