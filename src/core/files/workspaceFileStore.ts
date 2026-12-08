/**
 * Per-workspace file store — nxflo v3 Phase 1a.
 *
 * Bytes live on the filesystem under `~/.nxflo/clients/<client>/files/` (a
 * GCS bucket mount in production). A Postgres index
 * (`nxflo_workspace_files`) serves every listing and caches text content so
 * the editor never waits on FUSE. Writes go disk-first, then index; `reindex`
 * repairs drift (a failed index write, or files copied onto the mount out of
 * band). When Postgres is off (local dev) the store degrades to plain
 * filesystem listings with version 0.
 *
 * Every path is validated by core/files/paths.ts and symlinks anywhere under
 * `files/` are refused at I/O time.
 */
import { createHash } from 'crypto'
import { constants as fsConstants } from 'fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from 'fs/promises'
import { dirname, extname } from 'path'
import { isPostgresStorageEnabled } from '../storage/postgres/connection.js'
import {
  type DbWorkspaceFileEntry,
  deleteWorkspacePathInDb,
  ensureWorkspaceDirRowsInDb,
  getWorkspaceFileInDb,
  listWorkspaceFileEntriesInDb,
  listWorkspaceFileIndexInDb,
  pruneWorkspaceFilesInDb,
  renameWorkspacePathInDb,
  sumWorkspaceFileBytesInDb,
  upsertWorkspaceFileInDb,
  type WorkspaceFileKind,
} from '../storage/postgres/workspaceFiles.js'
import { isDeniedImportPath } from './importDeny.js'
import {
  ancestorDirs,
  type ResolvedWorkspacePath,
  resolveWorkspacePath,
  splitWorkspaceRelPath,
  WorkspacePathError,
  workspaceFilesRoot,
} from './paths.js'

export const WORKSPACE_FILE_LIMITS = {
  /** text content cached in Postgres up to this size; larger text files are read from disk */
  textCacheBytes: 1_000_000,
  /** a single PUT of text content */
  textWriteBytes: 5_000_000,
  /** a single multipart upload */
  uploadBytes: 25_000_000,
  /** total bytes per workspace */
  quotaBytes: 2_000_000_000,
  dirEntries: 2000,
  indexEntries: 20_000,
} as const

export class WorkspaceFileError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'WorkspaceFileError'
  }
}

export interface WorkspaceFileEntry {
  path: string
  name: string
  dir: string
  kind: WorkspaceFileKind
  sizeBytes: number
  sha256: string | null
  mime: string | null
  isText: boolean
  version: number
  updatedAt: string
}

export interface WorkspaceFileText extends WorkspaceFileEntry {
  content: string
}

export interface WorkspaceFileIndexEntry {
  path: string
  kind: WorkspaceFileKind
  sizeBytes: number
  updatedAt: string
}

export interface WorkspaceFileWriteOptions {
  actor: string
  /** optimistic-concurrency token from the last read; mismatch → 409 */
  baseVersion?: number
  sourceRepo?: string | null
  sourceRef?: string | null
  /**
   * Bulk importers check the quota once up front and set this so each file
   * skips the per-write SUM query. Never set from a request handler.
   */
  skipQuotaCheck?: boolean
}

export interface WorkspaceFileStore {
  listDir(client: string, dir: string): Promise<WorkspaceFileEntry[]>
  listIndex(client: string): Promise<WorkspaceFileIndexEntry[]>
  stat(client: string, path: string): Promise<WorkspaceFileEntry | null>
  readText(client: string, path: string): Promise<WorkspaceFileText | null>
  /**
   * Bytes + entry for a raw download; null when missing. The bytes are read here through the
   * same O_NOFOLLOW + inode-verified open as every other read, so the route never touches the
   * path itself (a path handed back for later opening would reopen the check-then-use window).
   * Bounded by WORKSPACE_FILE_LIMITS.uploadBytes, the largest thing that can be in the store.
   */
  openRaw(client: string, path: string): Promise<{ bytes: Uint8Array; entry: WorkspaceFileEntry } | null>
  writeText(client: string, path: string, content: string, opts: WorkspaceFileWriteOptions): Promise<WorkspaceFileEntry>
  writeBytes(client: string, path: string, bytes: Uint8Array, opts: WorkspaceFileWriteOptions & { mime?: string | null }): Promise<WorkspaceFileEntry>
  mkdir(client: string, path: string, actor: string): Promise<WorkspaceFileEntry>
  rename(client: string, from: string, to: string, actor: string): Promise<WorkspaceFileEntry>
  remove(client: string, path: string, actor: string): Promise<{ removed: number }>
  reindex(client: string, actor: string): Promise<{ files: number; dirs: number; pruned: number }>
  usage(client: string): Promise<{ bytes: number; quotaBytes: number }>
}

const MIME_BY_EXT: Record<string, string> = {
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain', '.csv': 'text/csv',
  '.ts': 'text/typescript', '.tsx': 'text/typescript', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.cjs': 'text/javascript', '.jsx': 'text/javascript', '.json': 'application/json', '.yaml': 'application/x-yaml',
  '.yml': 'application/x-yaml', '.toml': 'text/plain', '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css',
  '.py': 'text/x-python', '.sh': 'text/x-shellscript', '.sql': 'text/x-sql', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.zip': 'application/zip',
}
const TEXT_MIMES = new Set(['application/json', 'application/x-yaml', 'application/xml', 'image/svg+xml'])

export function mimeForPath(path: string): string {
  return MIME_BY_EXT[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

export function isTextMime(mime: string): boolean {
  return mime.startsWith('text/') || TEXT_MIMES.has(mime)
}

function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8192)
  for (let i = 0; i < end; i += 1) if (bytes[i] === 0) return true
  return false
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function toEntry(row: DbWorkspaceFileEntry): WorkspaceFileEntry {
  return {
    path: row.path, name: row.name, dir: row.dir, kind: row.kind, sizeBytes: row.sizeBytes,
    sha256: row.sha256, mime: row.mime, isText: row.isText, version: row.version, updatedAt: row.updatedAt,
  }
}

function notFound(path: string): WorkspaceFileError {
  return new WorkspaceFileError(`not found: ${path}`, 404, 'not_found', { path })
}

/**
 * Refuse any symlink between the workspace root and `resolved` (inclusive).
 * A symlink on the mount could point outside the workspace; the path guard
 * cannot see that, only lstat can.
 */
async function assertNoSymlinks(client: string, resolved: ResolvedWorkspacePath): Promise<void> {
  const root = workspaceFilesRoot(client)
  const parts = resolved.rel === '' ? [] : resolved.rel.split('/')
  let current = root
  for (let i = 0; i <= parts.length; i += 1) {
    if (i > 0) current = `${current}/${parts[i - 1]}`
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink()) {
        throw new WorkspaceFileError('symlinks are not allowed in the workspace file store', 400, 'symlink', { path: resolved.rel })
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return // nothing below here exists yet
      throw err
    }
  }
}

async function statIfExists(abs: string) {
  try {
    return await stat(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function symlinkError(rel: string): WorkspaceFileError {
  return new WorkspaceFileError('symlinks are not allowed in the workspace file store', 400, 'symlink', { path: rel })
}

/**
 * Open the leaf with O_NOFOLLOW so a symlink planted between assertNoSymlinks() and the
 * I/O fails (ELOOP) instead of being followed, then confirm the inode we hold is the one
 * lstat sees — a swapped path fails closed. Every workspace shares one mount root, so the
 * check-then-use window would otherwise be a cross-workspace write. Directory components
 * remain covered by the lstat walk (Node has no openat); the leaf is where bytes land.
 */
async function openNoFollow(abs: string, rel: string, flags: number) {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(abs, flags | fsConstants.O_NOFOLLOW)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'EMLINK') throw symlinkError(rel)
    throw err
  }
  try {
    const [link, fd] = await Promise.all([lstat(abs), handle.stat()])
    if (link.isSymbolicLink() || link.ino !== fd.ino || link.dev !== fd.dev) throw symlinkError(rel)
  } catch (err) {
    await handle.close()
    throw err
  }
  return handle
}

/** After a mkdir/rename, the leaf must be a real directory/file, not a link that appeared meanwhile. */
async function assertLeafNotSymlink(abs: string, rel: string): Promise<void> {
  const info = await lstat(abs)
  if (info.isSymbolicLink()) throw symlinkError(rel)
}

/** The resolved location must still sit inside the workspace root (streams open the path later). */
async function assertContained(client: string, abs: string, rel: string): Promise<void> {
  const [root, real] = await Promise.all([realpath(workspaceFilesRoot(client)), realpath(abs)])
  if (real !== root && !real.startsWith(`${root}/`)) throw symlinkError(rel)
}

export function createWorkspaceFileStore(): WorkspaceFileStore {
  const pg = () => isPostgresStorageEnabled()
  // Directory rows already guaranteed this process lifetime, per client. Rows are
  // INSERT … ON CONFLICT DO NOTHING so a stale entry is harmless except after a
  // remove/rename, which clear the client's cache below.
  const ensuredDirs = new Map<string, Set<string>>()

  async function ensureDirs(client: string, dirs: string[], actor: string): Promise<void> {
    const key = client.toLowerCase()
    let seen = ensuredDirs.get(key)
    if (!seen) {
      seen = new Set()
      ensuredDirs.set(key, seen)
    }
    const missing = dirs.filter((d) => d !== '' && !seen.has(d))
    if (missing.length === 0) return
    await ensureWorkspaceDirRowsInDb(client, missing, actor)
    for (const d of missing) seen.add(d)
  }

  async function fsEntry(client: string, rel: string): Promise<WorkspaceFileEntry | null> {
    const resolved = resolveWorkspacePath(client, rel, { allowRoot: true })
    const info = await statIfExists(resolved.abs)
    if (!info) return null
    const kind: WorkspaceFileKind = info.isDirectory() ? 'dir' : 'file'
    const mime = kind === 'file' ? mimeForPath(rel) : null
    return {
      path: rel, name: resolved.name, dir: resolved.dir, kind, sizeBytes: kind === 'file' ? info.size : 0,
      sha256: null, mime, isText: mime ? isTextMime(mime) : false, version: 0, updatedAt: info.mtime.toISOString(),
    }
  }

  async function fsListDir(client: string, dir: string): Promise<WorkspaceFileEntry[]> {
    const resolved = resolveWorkspacePath(client, dir, { allowRoot: true })
    const info = await statIfExists(resolved.abs)
    if (!info) return []
    if (!info.isDirectory()) throw new WorkspaceFileError('not a directory', 400, 'not_a_directory', { path: dir })
    const names = await readdir(resolved.abs, { withFileTypes: true })
    const out: WorkspaceFileEntry[] = []
    for (const d of names) {
      if (d.isSymbolicLink() || d.name === '.git') continue
      const rel = dir === '' ? d.name : `${dir}/${d.name}`
      const entry = await fsEntry(client, rel)
      if (entry) out.push(entry)
      if (out.length >= WORKSPACE_FILE_LIMITS.dirEntries) break
    }
    out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return out
  }

  async function indexFile(
    client: string,
    resolved: ResolvedWorkspacePath,
    bytes: Uint8Array,
    opts: WorkspaceFileWriteOptions & { mime?: string | null },
  ): Promise<WorkspaceFileEntry> {
    const mime = opts.mime ?? mimeForPath(resolved.rel)
    const isText = isTextMime(mime) && !looksBinary(bytes)
    const cacheText = isText && bytes.length <= WORKSPACE_FILE_LIMITS.textCacheBytes
    if (!pg()) {
      const info = await stat(resolved.abs)
      return {
        path: resolved.rel, name: resolved.name, dir: resolved.dir, kind: 'file', sizeBytes: bytes.length,
        sha256: sha256(bytes), mime, isText, version: 0, updatedAt: info.mtime.toISOString(),
      }
    }
    await ensureDirs(client, ancestorDirs(resolved.rel), opts.actor)
    const row = await upsertWorkspaceFileInDb(client, {
      path: resolved.rel, name: resolved.name, dir: resolved.dir, kind: 'file', sizeBytes: bytes.length,
      sha256: sha256(bytes), mime, isText, textContent: cacheText ? Buffer.from(bytes).toString('utf-8') : null,
      updatedBy: opts.actor, sourceRepo: opts.sourceRepo ?? null, sourceRef: opts.sourceRef ?? null,
    })
    return toEntry(row)
  }

  async function checkQuota(client: string, deltaBytes: number): Promise<void> {
    if (!pg()) return
    const used = await sumWorkspaceFileBytesInDb(client)
    if (used + deltaBytes > WORKSPACE_FILE_LIMITS.quotaBytes) {
      throw new WorkspaceFileError('workspace file quota exceeded', 413, 'quota_exceeded', {
        usedBytes: used, quotaBytes: WORKSPACE_FILE_LIMITS.quotaBytes,
      })
    }
  }

  async function checkVersion(client: string, rel: string, baseVersion: number | undefined): Promise<void> {
    if (baseVersion === undefined || !pg()) return
    const current = await getWorkspaceFileInDb(client, rel)
    const currentVersion = current?.version ?? 0
    if (currentVersion !== baseVersion) {
      throw new WorkspaceFileError('file changed since it was read', 409, 'version_conflict', {
        path: rel, currentVersion, baseVersion,
      })
    }
  }

  async function writeRaw(
    client: string,
    path: string,
    bytes: Uint8Array,
    opts: WorkspaceFileWriteOptions & { mime?: string | null },
  ): Promise<WorkspaceFileEntry> {
    const resolved = resolveWorkspacePath(client, path)
    await assertNoSymlinks(client, resolved)
    const existing = await statIfExists(resolved.abs)
    if (existing?.isDirectory()) throw new WorkspaceFileError('path is a directory', 400, 'is_directory', { path })
    await checkVersion(client, resolved.rel, opts.baseVersion)
    if (!opts.skipQuotaCheck) await checkQuota(client, bytes.length - (existing?.size ?? 0))
    await mkdir(dirname(resolved.abs), { recursive: true })
    const handle = await openNoFollow(resolved.abs, resolved.rel, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC)
    try {
      await handle.writeFile(bytes)
    } finally {
      await handle.close()
    }
    return indexFile(client, resolved, bytes, opts)
  }

  return {
    async listDir(client, dir) {
      const resolved = resolveWorkspacePath(client, dir, { allowRoot: true })
      if (!pg()) return fsListDir(client, resolved.rel)
      return (await listWorkspaceFileEntriesInDb(client, resolved.rel, WORKSPACE_FILE_LIMITS.dirEntries)).map(toEntry)
    },

    async listIndex(client) {
      if (!pg()) {
        const out: WorkspaceFileIndexEntry[] = []
        const walk = async (dir: string): Promise<void> => {
          for (const e of await fsListDir(client, dir)) {
            out.push({ path: e.path, kind: e.kind, sizeBytes: e.sizeBytes, updatedAt: e.updatedAt })
            if (e.kind === 'dir' && out.length < WORKSPACE_FILE_LIMITS.indexEntries) await walk(e.path)
          }
        }
        await walk('')
        return out
      }
      return listWorkspaceFileIndexInDb(client, WORKSPACE_FILE_LIMITS.indexEntries)
    },

    async stat(client, path) {
      const resolved = resolveWorkspacePath(client, path)
      if (!pg()) return fsEntry(client, resolved.rel)
      const row = await getWorkspaceFileInDb(client, resolved.rel)
      return row ? toEntry(row) : null
    },

    async readText(client, path) {
      const resolved = resolveWorkspacePath(client, path)
      await assertNoSymlinks(client, resolved)
      if (pg()) {
        const row = await getWorkspaceFileInDb(client, resolved.rel)
        if (row) {
          if (row.kind === 'dir') throw new WorkspaceFileError('path is a directory', 400, 'is_directory', { path })
          if (!row.isText) throw new WorkspaceFileError('not a text file', 415, 'not_text', { path, mime: row.mime })
          if (row.textContent !== null) return { ...toEntry(row), content: row.textContent }
        }
      }
      const info = await statIfExists(resolved.abs)
      if (!info) return null
      if (info.isDirectory()) throw new WorkspaceFileError('path is a directory', 400, 'is_directory', { path })
      const handle = await openNoFollow(resolved.abs, resolved.rel, fsConstants.O_RDONLY)
      let bytes: Buffer
      try {
        bytes = await handle.readFile()
      } finally {
        await handle.close()
      }
      const mime = mimeForPath(resolved.rel)
      if (!isTextMime(mime) || looksBinary(bytes)) {
        throw new WorkspaceFileError('not a text file', 415, 'not_text', { path, mime })
      }
      const base = (pg() ? await this.stat(client, resolved.rel) : null) ?? (await fsEntry(client, resolved.rel))
      if (!base) return null
      return { ...base, content: bytes.toString('utf-8') }
    },

    async openRaw(client, path) {
      const resolved = resolveWorkspacePath(client, path)
      await assertNoSymlinks(client, resolved)
      const info = await statIfExists(resolved.abs)
      if (!info || info.isDirectory()) return null
      await assertContained(client, resolved.abs, resolved.rel)
      const entry = (await this.stat(client, resolved.rel)) ?? (await fsEntry(client, resolved.rel))
      if (!entry) return null
      const handle = await openNoFollow(resolved.abs, resolved.rel, fsConstants.O_RDONLY)
      try {
        const size = (await handle.stat()).size
        if (size > WORKSPACE_FILE_LIMITS.uploadBytes) {
          throw new WorkspaceFileError('file too large to download', 413, 'too_large', { maxBytes: WORKSPACE_FILE_LIMITS.uploadBytes })
        }
        const bytes = await handle.readFile()
        return { bytes, entry }
      } finally {
        await handle.close()
      }
    },

    async writeText(client, path, content, opts) {
      const bytes = Buffer.from(content, 'utf-8')
      if (bytes.length > WORKSPACE_FILE_LIMITS.textWriteBytes) {
        throw new WorkspaceFileError('content too large', 413, 'too_large', { maxBytes: WORKSPACE_FILE_LIMITS.textWriteBytes })
      }
      return writeRaw(client, path, bytes, opts)
    },

    async writeBytes(client, path, bytes, opts) {
      if (bytes.length > WORKSPACE_FILE_LIMITS.uploadBytes) {
        throw new WorkspaceFileError('upload too large', 413, 'too_large', { maxBytes: WORKSPACE_FILE_LIMITS.uploadBytes })
      }
      return writeRaw(client, path, bytes, opts)
    },

    async mkdir(client, path, actor) {
      const resolved = resolveWorkspacePath(client, path)
      await assertNoSymlinks(client, resolved)
      const existing = await statIfExists(resolved.abs)
      if (existing && !existing.isDirectory()) throw new WorkspaceFileError('a file exists at that path', 409, 'exists', { path })
      await mkdir(resolved.abs, { recursive: true })
      await assertLeafNotSymlink(resolved.abs, resolved.rel)
      if (!pg()) return (await fsEntry(client, resolved.rel)) as WorkspaceFileEntry
      await ensureDirs(client, [...ancestorDirs(resolved.rel), resolved.rel], actor)
      const row = await getWorkspaceFileInDb(client, resolved.rel)
      return toEntry(row as DbWorkspaceFileEntry)
    },

    async rename(client, from, to, actor) {
      const src = resolveWorkspacePath(client, from)
      const dst = resolveWorkspacePath(client, to)
      if (src.rel === dst.rel) throw new WorkspaceFileError('source and destination are the same', 400, 'same_path')
      if (dst.rel.startsWith(`${src.rel}/`)) throw new WorkspaceFileError('cannot move a directory into itself', 400, 'into_self')
      await assertNoSymlinks(client, src)
      await assertNoSymlinks(client, dst)
      if (!(await statIfExists(src.abs))) throw notFound(from)
      if (await statIfExists(dst.abs)) throw new WorkspaceFileError('destination exists', 409, 'exists', { path: dst.rel })
      await mkdir(dirname(dst.abs), { recursive: true })
      await assertLeafNotSymlink(src.abs, src.rel)
      await rename(src.abs, dst.abs)
      await assertLeafNotSymlink(dst.abs, dst.rel)
      if (!pg()) return (await fsEntry(client, dst.rel)) as WorkspaceFileEntry
      ensuredDirs.delete(client.toLowerCase())
      await ensureDirs(client, ancestorDirs(dst.rel), actor)
      await renameWorkspacePathInDb(client, src.rel, dst.rel, actor)
      const row = await getWorkspaceFileInDb(client, dst.rel)
      return row ? toEntry(row) : ((await fsEntry(client, dst.rel)) as WorkspaceFileEntry)
    },

    async remove(client, path, actor) {
      const resolved = resolveWorkspacePath(client, path)
      await assertNoSymlinks(client, resolved)
      if (!(await statIfExists(resolved.abs))) throw notFound(path)
      await rm(resolved.abs, { recursive: true, force: true })
      if (!pg()) return { removed: 1 }
      void actor
      ensuredDirs.delete(client.toLowerCase())
      const removed = await deleteWorkspacePathInDb(client, resolved.rel)
      return { removed: Math.max(1, removed) }
    },

    async reindex(client, actor) {
      const root = workspaceFilesRoot(client)
      await mkdir(root, { recursive: true })
      const seen: string[] = []
      let files = 0
      let dirs = 0
      const walk = async (dir: string): Promise<void> => {
        const abs = dir === '' ? root : `${root}/${dir}`
        for (const d of await readdir(abs, { withFileTypes: true })) {
          if (d.isSymbolicLink() || d.name === '.git') continue
          let rel: string
          try {
            rel = resolveWorkspacePath(client, dir === '' ? d.name : `${dir}/${d.name}`).rel
          } catch (err) {
            if (err instanceof WorkspacePathError) continue // skip names the guard would refuse
            throw err
          }
          // Bulk path: audience/customer-export shapes never enter the index (see importDeny.ts).
          if (isDeniedImportPath(rel)) continue
          if (d.isDirectory()) {
            dirs += 1
            seen.push(rel)
            if (pg()) await ensureDirs(client, [rel], actor)
            await walk(rel)
          } else if (d.isFile()) {
            const info = await stat(`${root}/${rel}`)
            if (info.size > WORKSPACE_FILE_LIMITS.uploadBytes) continue
            const handle = await openNoFollow(`${root}/${rel}`, rel, fsConstants.O_RDONLY)
            let bytes: Buffer
            try {
              bytes = await handle.readFile()
            } finally {
              await handle.close()
            }
            files += 1
            seen.push(rel)
            if (pg()) await indexFile(client, resolveWorkspacePath(client, rel), bytes, { actor, skipQuotaCheck: true })
          }
        }
      }
      await walk('')
      const pruned = pg() ? await pruneWorkspaceFilesInDb(client, seen) : 0
      return { files, dirs, pruned }
    },

    async usage(client) {
      const bytes = pg() ? await sumWorkspaceFileBytesInDb(client) : 0
      return { bytes, quotaBytes: WORKSPACE_FILE_LIMITS.quotaBytes }
    },
  }
}

export { splitWorkspaceRelPath, WorkspacePathError }
