import { withDbClient, normalizeClientKey } from './connection.js'
import type { DbMemoryFile } from './connection.js'

export async function updateMemoryEmbedding(
  client: string,
  fileName: string,
  embedding: number[],
): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_memory_files
       SET embedding = $3::vector, embedded_at = NOW()
       WHERE client = $1 AND file_name = $2`,
      [normalizeClientKey(client), fileName, `[${embedding.join(',')}]`],
    )
  })
}

export async function searchMemoryByVector(
  client: string,
  queryEmbedding: number[],
  limit = 5,
  minScore = 0.3,
): Promise<Array<DbMemoryFile & { score: number }>> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      file_name: string
      name: string
      type: string
      content: string
      summary: string | null
      updated_at: string
      score: number
    }>(
      `SELECT file_name, name, type, content, summary, updated_at,
              1 - (embedding <=> $2::vector) AS score
       FROM nxflo_memory_files
       WHERE client = $1
         AND embedding IS NOT NULL
         AND 1 - (embedding <=> $2::vector) > $4
       ORDER BY embedding <=> $2::vector
       LIMIT $3`,
      [normalizeClientKey(client), `[${queryEmbedding.join(',')}]`, limit, minScore],
    )
    return result.rows.map(r => ({
      fileName: r.file_name,
      name: r.name,
      type: r.type,
      content: r.content,
      summary: r.summary,
      updatedAt: r.updated_at,
      score: r.score,
    }))
  })
}

export async function getAllUnembeddedMemoryFiles(
  limit = 50,
): Promise<Array<{ client: string; fileName: string; content: string }>> {
  return withDbClient(async (db) => {
    const result = await db.query<{ client: string; file_name: string; content: string }>(
      `SELECT client, file_name, content
       FROM nxflo_memory_files
       WHERE embedding IS NULL
       ORDER BY updated_at DESC
       LIMIT $1`,
      [limit],
    )
    return result.rows.map((r) => ({ client: r.client, fileName: r.file_name, content: r.content }))
  })
}

export async function countAllUnembeddedMemoryFiles(): Promise<number> {
  return withDbClient(async (db) => {
    const result = await db.query<{ count: string }>(
      'SELECT count(*) as count FROM nxflo_memory_files WHERE embedding IS NULL',
    )
    return parseInt(result.rows[0]?.count ?? '0', 10)
  })
}

export async function countUnembeddedMemoryFiles(client: string): Promise<number> {
  return withDbClient(async (db) => {
    const result = await db.query<{ count: string }>(
      'SELECT count(*) as count FROM nxflo_memory_files WHERE client = $1 AND embedding IS NULL',
      [normalizeClientKey(client)],
    )
    return parseInt(result.rows[0]?.count ?? '0', 10)
  })
}

export async function getUnembeddedMemoryFiles(client: string, limit = 50): Promise<DbMemoryFile[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      file_name: string
      name: string
      type: string
      content: string
      summary: string | null
      updated_at: string
    }>(
      `SELECT file_name, name, type, content, summary, updated_at
       FROM nxflo_memory_files
       WHERE client = $1 AND embedding IS NULL
       ORDER BY updated_at DESC
       LIMIT $2`,
      [normalizeClientKey(client), limit],
    )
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
