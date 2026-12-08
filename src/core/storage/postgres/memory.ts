import { withDbClient, normalizeClientKey } from './connection.js'
import type { DbMemoryFile } from './connection.js'

type MemoryRow = {
  file_name: string
  name: string
  type: string
  content: string
  summary: string | null
  updated_at: string
}

const LIST_MEMORY_SQL = `
  SELECT file_name, name, type, content, summary, updated_at
  FROM nxflo_memory_files
  WHERE client = $1
  ORDER BY updated_at DESC, file_name ASC
`

const LIST_MEMORY_BY_TYPE_SQL = `
  SELECT file_name, name, type, content, summary, updated_at
  FROM nxflo_memory_files
  WHERE client = $1 AND type = $2
  ORDER BY updated_at DESC, file_name ASC
`

export async function upsertMemoryFileInDb(
  client: string,
  fileName: string,
  name: string,
  type: string,
  content: string,
  summary: string,
): Promise<void> {
  await withDbClient(async (db) => {
    const normalized = normalizeClientKey(client)
    await db.query(
      `
      INSERT INTO nxflo_memory_files (client, file_name, name, type, content, summary, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW())
      ON CONFLICT (client, file_name) DO UPDATE
      SET name = EXCLUDED.name,
          type = EXCLUDED.type,
          content = EXCLUDED.content,
          summary = EXCLUDED.summary,
          updated_at = NOW()
      `,
      [normalized, fileName, name, type, content, summary],
    )
  })
}

export async function deleteMemoryFileInDb(client: string, fileName: string): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      'DELETE FROM nxflo_memory_files WHERE client = $1 AND file_name = $2',
      [normalizeClientKey(client), fileName],
    )
  })
}

export async function loadMemoryFileFromDb(client: string, fileName: string): Promise<DbMemoryFile | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      file_name: string
      name: string
      type: string
      content: string
      summary: string | null
      updated_at: string
    }>(
      `
      SELECT file_name, name, type, content, summary, updated_at
      FROM nxflo_memory_files
      WHERE client = $1 AND file_name = $2
      LIMIT 1
      `,
      [normalizeClientKey(client), fileName],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      fileName: row.file_name,
      name: row.name,
      type: row.type,
      content: row.content,
      summary: row.summary,
      updatedAt: row.updated_at,
    }
  })
}

export async function listMemoryFilesFromDb(client: string, type?: string): Promise<DbMemoryFile[]> {
  return withDbClient(async (db) => {
    const normalized = normalizeClientKey(client)
    const typeFilter = type?.trim()
    const query = typeFilter ? LIST_MEMORY_BY_TYPE_SQL : LIST_MEMORY_SQL
    const params = typeFilter ? [normalized, typeFilter] : [normalized]
    const result = await db.query<MemoryRow>(query, params)

    return result.rows.map(r => ({
      fileName: r.file_name,
      name: r.name,
      type: r.type,
      content: r.content,
      summary: r.summary,
      updatedAt: r.updated_at,
    }))
  })
}
