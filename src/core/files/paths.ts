/**
 * Workspace file path guard.
 *
 * Every path that reaches the workspace file store passes through here first.
 * A workspace's files live under `~/.nxflo/clients/<client>/files/` (the GCS
 * mount in production), and nothing a caller sends may resolve outside that
 * subtree: no `..`, no absolute paths, no backslashes, no control characters,
 * no `.git` segment, no `.env*` names. Symlink rejection happens at I/O time in
 * the store (it needs lstat), not here.
 */
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'

export const WORKSPACE_FILES_DIRNAME = 'files'
export const WORKSPACE_PATH_MAX_LENGTH = 1024
export const WORKSPACE_PATH_MAX_SEGMENTS = 32
export const WORKSPACE_SEGMENT_MAX_LENGTH = 255

export class WorkspacePathError extends Error {
  readonly status = 400
  readonly code = 'invalid_path'
  constructor(message: string) {
    super(message)
    this.name = 'WorkspacePathError'
  }
}

export interface ResolvedWorkspacePath {
  /** normalized relative path, '' for the workspace root */
  rel: string
  /** last segment ('' for root) */
  name: string
  /** parent relative path ('' for top-level entries and for root) */
  dir: string
  /** absolute filesystem path */
  abs: string
}

// Characters that are unsafe on at least one filesystem we sync to, plus the
// ones that make shell/URL handling error-prone. Backslash is rejected so a
// Windows-style separator can never smuggle a traversal.
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\:<>"|?*]/
const DOTGIT = /^\.git$/i
const DOTENV = /^\.env(\..*)?$/i

/**
 * Normalize a caller-supplied relative path. Throws WorkspacePathError on
 * anything that could escape or corrupt the workspace subtree.
 */
export function normalizeWorkspaceRelPath(input: string, opts: { allowRoot?: boolean } = {}): string {
  if (typeof input !== 'string') throw new WorkspacePathError('path must be a string')
  let value = input.trim()
  if (value.length > WORKSPACE_PATH_MAX_LENGTH) throw new WorkspacePathError('path too long')
  if (FORBIDDEN_CHARS.test(value)) throw new WorkspacePathError('path contains forbidden characters')
  if (value.startsWith('/')) throw new WorkspacePathError('path must be relative')
  while (value.startsWith('./')) value = value.slice(2)
  while (value.endsWith('/')) value = value.slice(0, -1)
  if (value === '' || value === '.') {
    if (opts.allowRoot) return ''
    throw new WorkspacePathError('path required')
  }
  const segments = value.split('/')
  if (segments.length > WORKSPACE_PATH_MAX_SEGMENTS) throw new WorkspacePathError('path has too many segments')
  for (const segment of segments) {
    if (segment === '' ) throw new WorkspacePathError('path has an empty segment')
    if (segment === '.' || segment === '..') throw new WorkspacePathError('path may not contain . or .. segments')
    if (segment.length > WORKSPACE_SEGMENT_MAX_LENGTH) throw new WorkspacePathError('path segment too long')
    if (DOTGIT.test(segment)) throw new WorkspacePathError('.git is not allowed in the workspace file store')
    if (DOTENV.test(segment)) throw new WorkspacePathError('.env files are not allowed in the workspace file store')
    if (segment !== segment.trim()) throw new WorkspacePathError('path segment has leading or trailing whitespace')
  }
  return segments.join('/')
}

export function splitWorkspaceRelPath(rel: string): { name: string; dir: string } {
  if (rel === '') return { name: '', dir: '' }
  const idx = rel.lastIndexOf('/')
  if (idx === -1) return { name: rel, dir: '' }
  return { name: rel.slice(idx + 1), dir: rel.slice(0, idx) }
}

export function workspaceFilesRoot(client: string): string {
  return join(getClientDir(client), WORKSPACE_FILES_DIRNAME)
}

export function resolveWorkspacePath(
  client: string,
  input: string,
  opts: { allowRoot?: boolean } = {},
): ResolvedWorkspacePath {
  const rel = normalizeWorkspaceRelPath(input, opts)
  const { name, dir } = splitWorkspaceRelPath(rel)
  const root = workspaceFilesRoot(client)
  const abs = rel === '' ? root : join(root, ...rel.split('/'))
  // Defense in depth: join() cannot escape given the normalization above, but
  // assert it anyway so a future regression in normalize() fails closed.
  if (abs !== root && !abs.startsWith(`${root}/`)) throw new WorkspacePathError('path escapes the workspace')
  return { rel, name, dir, abs }
}

/** Every ancestor directory of `rel`, shallowest first (excludes `rel` itself and the root). */
export function ancestorDirs(rel: string): string[] {
  const out: string[] = []
  const segments = rel.split('/')
  for (let i = 1; i < segments.length; i += 1) out.push(segments.slice(0, i).join('/'))
  return out
}
