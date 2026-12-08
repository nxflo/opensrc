/**
 * Postgres index for the per-workspace file store (`nxflo_workspace_files`).
 *
 * The bytes live on the GCS-mounted filesystem; this table is what listings,
 * quick-open and the editor's first read hit, so the tree never touches FUSE.
 * Text files under the cache cap keep a copy of their content here.
 */
import { normalizeClientKey, withDbClient } from './connection.js'

export type WorkspaceFileKind = 'file' | 'dir'

export interface DbWorkspaceFileEntry {
  path: string
  name: string
  dir: string
  kind: WorkspaceFileKind
  sizeBytes: number
  sha256: string | null
  mime: string | null
  isText: boolean
  version: number
  updatedBy: string | null
  sourceRepo: string | null
  sourceRef: string | null
  createdAt: string
  updatedAt: string
}

export interface DbWorkspaceFileRecord extends DbWorkspaceFileEntry {
  textContent: string | null
}

export interface DbWorkspaceFileIndexEntry {
  path: string
  kind: WorkspaceFileKind
  sizeBytes: number
  updatedAt: string
}

export interface UpsertWorkspaceFileInput {
  path: string
  name: string
  dir: string
  kind: WorkspaceFileKind
  sizeBytes: number
  sha256: string | null
  mime: string | null
  isText: boolean
  textContent: string | null
  updatedBy: string | null
  sourceRepo?: string | null
  sourceRef?: string | null
}

type Row = {
  path: string
  name: string
  dir: string
  kind: WorkspaceFileKind
  size_bytes: string | number
  sha256: string | null
  mime: string | null
  is_text: boolean
  version: number
  updated_by: string | null
  source_repo: string | null
  source_ref: string | null
  created_at: string
  updated_at: string
  text_content?: string | null
}

const ENTRY_COLUMNS = `path, name, dir, kind, size_bytes, sha256, mime, is_text, version,
  updated_by, source_repo, source_ref, created_at, updated_at`

function fromRow(row: Row): DbWorkspaceFileEntry {
  return {
    path: row.path,
    name: row.name,
    dir: row.dir,
    kind: row.kind,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    mime: row.mime,
    isText: row.is_text,
    version: row.version,
    updatedBy: row.updated_by,
    sourceRepo: row.source_repo,
    sourceRef: row.source_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listWorkspaceFileEntriesInDb(
  client: string,
  dir: string,
  limit = 2000,
): Promise<DbWorkspaceFileEntry[]> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      `SELECT ${ENTRY_COLUMNS} FROM nxflo_workspace_files
       WHERE client = $1 AND dir = $2
       ORDER BY (kind = 'dir') DESC, name ASC
       LIMIT $3`,
      [normalizeClientKey(client), dir, limit],
    )
    return result.rows.map(fromRow)
  })
}

export async function listWorkspaceFileIndexInDb(
  client: string,
  limit = 20000,
): Promise<DbWorkspaceFileIndexEntry[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ path: string; kind: WorkspaceFileKind; size_bytes: string | number; updated_at: string }>(
      `SELECT path, kind, size_bytes, updated_at FROM nxflo_workspace_files
       WHERE client = $1 ORDER BY path ASC LIMIT $2`,
      [normalizeClientKey(client), limit],
    )
    return result.rows.map((r) => ({ path: r.path, kind: r.kind, sizeBytes: Number(r.size_bytes), updatedAt: r.updated_at }))
  })
}

/** (path, sha256) for every file row — one query for bulk importers to diff against. */
export async function listWorkspaceFileShasInDb(client: string): Promise<Array<{ path: string; sha256: string | null }>> {
  return withDbClient(async (db) => {
    const result = await db.query<{ path: string; sha256: string | null }>(
      `SELECT path, sha256 FROM nxflo_workspace_files WHERE client = $1 AND kind = 'file'`,
      [normalizeClientKey(client)],
    )
    return result.rows
  })
}

export async function getWorkspaceFileInDb(client: string, path: string): Promise<DbWorkspaceFileRecord | null> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      `SELECT ${ENTRY_COLUMNS}, text_content FROM nxflo_workspace_files
       WHERE client = $1 AND path = $2`,
      [normalizeClientKey(client), path],
    )
    const row = result.rows[0]
    if (!row) return null
    return { ...fromRow(row), textContent: row.text_content ?? null }
  })
}

/** Insert or update one entry; bumps `version` on update. Returns the stored entry. */
export async function upsertWorkspaceFileInDb(
  client: string,
  input: UpsertWorkspaceFileInput,
): Promise<DbWorkspaceFileEntry> {
  return withDbClient(async (db) => {
    const result = await db.query<Row>(
      `INSERT INTO nxflo_workspace_files (
         client, path, name, dir, kind, size_bytes, sha256, mime, is_text, text_content,
         version, updated_by, source_repo, source_ref, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $12, $13, NOW(), NOW())
       ON CONFLICT (client, path) DO UPDATE SET
         name = EXCLUDED.name,
         dir = EXCLUDED.dir,
         kind = EXCLUDED.kind,
         size_bytes = EXCLUDED.size_bytes,
         sha256 = EXCLUDED.sha256,
         mime = EXCLUDED.mime,
         is_text = EXCLUDED.is_text,
         text_content = EXCLUDED.text_content,
         version = nxflo_workspace_files.version + 1,
         updated_by = EXCLUDED.updated_by,
         source_repo = COALESCE(EXCLUDED.source_repo, nxflo_workspace_files.source_repo),
         source_ref = COALESCE(EXCLUDED.source_ref, nxflo_workspace_files.source_ref),
         updated_at = NOW()
       RETURNING ${ENTRY_COLUMNS}`,
      [
        normalizeClientKey(client), input.path, input.name, input.dir, input.kind, input.sizeBytes,
        input.sha256, input.mime, input.isText, input.textContent, input.updatedBy,
        input.sourceRepo ?? null, input.sourceRef ?? null,
      ],
    )
    return fromRow(result.rows[0])
  })
}

/** Make sure a `dir` row exists for every ancestor of `paths` (no-op when present). */
export async function ensureWorkspaceDirRowsInDb(
  client: string,
  dirPaths: string[],
  updatedBy: string | null,
): Promise<void> {
  const unique = [...new Set(dirPaths.filter((p) => p !== ''))]
  if (unique.length === 0) return
  await withDbClient(async (db) => {
    for (const dirPath of unique) {
      const idx = dirPath.lastIndexOf('/')
      const name = idx === -1 ? dirPath : dirPath.slice(idx + 1)
      const parent = idx === -1 ? '' : dirPath.slice(0, idx)
      await db.query(
        `INSERT INTO nxflo_workspace_files (
           client, path, name, dir, kind, size_bytes, sha256, mime, is_text, text_content,
           version, updated_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'dir', 0, NULL, NULL, FALSE, NULL, 1, $5, NOW(), NOW())
         ON CONFLICT (client, path) DO NOTHING`,
        [normalizeClientKey(client), dirPath, name, parent, updatedBy],
      )
    }
  })
}

/** Rename one path; when it is a directory every descendant row moves with it. */
export async function renameWorkspacePathInDb(
  client: string,
  from: string,
  to: string,
  updatedBy: string | null,
): Promise<number> {
  const idx = to.lastIndexOf('/')
  const toName = idx === -1 ? to : to.slice(idx + 1)
  const toDir = idx === -1 ? '' : to.slice(0, idx)
  return withDbClient(async (db) => {
    const key = normalizeClientKey(client)
    const own = await db.query(
      `UPDATE nxflo_workspace_files
       SET path = $3, name = $4, dir = $5, version = version + 1, updated_by = $6, updated_at = NOW()
       WHERE client = $1 AND path = $2`,
      [key, from, to, toName, toDir, updatedBy],
    )
    // Descendants: replace the prefix, recompute name/dir from the new path.
    const kids = await db.query(
      `UPDATE nxflo_workspace_files
       SET path = $3 || substr(path, length($2) + 1),
           dir = CASE WHEN dir = $2 THEN $3 ELSE $3 || substr(dir, length($2) + 1) END,
           updated_by = $4, updated_at = NOW()
       WHERE client = $1 AND left(path, length($2) + 1) = $2 || '/'`,
      [key, from, to, updatedBy],
    )
    return (own.rowCount ?? 0) + (kids.rowCount ?? 0)
  })
}

/** Delete one path and, for a directory, every descendant row. */
export async function deleteWorkspacePathInDb(client: string, path: string): Promise<number> {
  return withDbClient(async (db) => {
    const result = await db.query(
      `DELETE FROM nxflo_workspace_files
       WHERE client = $1 AND (path = $2 OR left(path, length($2) + 1) = $2 || '/')`,
      [normalizeClientKey(client), path],
    )
    return result.rowCount ?? 0
  })
}

/** Delete every row for the client whose path is not in `keep` (used by reindex). */
export async function pruneWorkspaceFilesInDb(client: string, keep: string[]): Promise<number> {
  return withDbClient(async (db) => {
    const result = await db.query(
      `DELETE FROM nxflo_workspace_files WHERE client = $1 AND NOT (path = ANY($2::text[]))`,
      [normalizeClientKey(client), keep],
    )
    return result.rowCount ?? 0
  })
}

export async function sumWorkspaceFileBytesInDb(client: string): Promise<number> {
  return withDbClient(async (db) => {
    const result = await db.query<{ total: string | null }>(
      `SELECT COALESCE(SUM(size_bytes), 0)::text AS total FROM nxflo_workspace_files
       WHERE client = $1 AND kind = 'file'`,
      [normalizeClientKey(client)],
    )
    return Number(result.rows[0]?.total ?? 0)
  })
}
