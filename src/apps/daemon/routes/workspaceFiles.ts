/**
 * Workspace file routes — nxflo v3 Phase 1a.
 *
 *   GET    /api/files/tree?dir=            one level of the tree (lazy explorer)
 *   GET    /api/files/index                every path (quick-open)
 *   GET    /api/files/file?path=[&raw=1]   text as JSON, or the raw bytes with &raw=1
 *   PUT    /api/files/file                 { path, content, baseVersion? } → 409 on a stale baseVersion
 *   POST   /api/files/upload               multipart: file, path
 *   POST   /api/files/mkdir                { path }
 *   POST   /api/files/rename               { from, to }
 *   DELETE /api/files/file?path=
 *   POST   /api/files/reindex              superuser: rebuild the index from the mount
 *   GET    /api/files/usage
 *
 * Reads need only an authenticated seat. Writes are gated to `data_write` by the
 * data-mutation-guard route step (routeAccessGuards.isDataMutationRoute) which
 * runs before this handler, and by CSRF for cookie sessions here. Every write is
 * audited. No cross-workspace access: operators switch workspaces instead.
 */
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import {
  WorkspaceFileError,
  WorkspacePathError,
  WORKSPACE_FILE_LIMITS,
  type WorkspaceFileStore,
} from '../../../core/files/workspaceFileStore.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
  user?: { email: string }
}

export interface WorkspaceFilesAuditInput {
  workspaceId: string
  actor: string
  action: string
  target: string
  payload?: Record<string, unknown>
}

export interface WorkspaceFilesRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  withHeaders: (res: Response) => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  store: WorkspaceFileStore
  isElevatedSuperuser: (workspace: WorkspaceRecord) => boolean
  logAudit: (input: WorkspaceFilesAuditInput) => void
}

const WORKSPACE_FILES_ROUTES = new Set([
  '/api/files/tree',
  '/api/files/index',
  '/api/files/file',
  '/api/files/upload',
  '/api/files/mkdir',
  '/api/files/rename',
  '/api/files/reindex',
  '/api/files/usage',
])

export function isWorkspaceFilesRoute(pathname: string): boolean {
  return WORKSPACE_FILES_ROUTES.has(pathname)
}

/** Which (path, method) pairs mutate the store — shared with routeAccessGuards. */
export function isWorkspaceFilesMutation(pathname: string, method: string): boolean {
  if (pathname === '/api/files/file') return method === 'PUT' || method === 'DELETE'
  if (pathname === '/api/files/upload' || pathname === '/api/files/mkdir' || pathname === '/api/files/rename' || pathname === '/api/files/reindex') {
    return method === 'POST'
  }
  return false
}

function actorOf(auth: WorkspaceAuthContext): string {
  return auth.user?.email ?? auth.workspace.email ?? auth.workspace.client
}

async function readJson<T>(req: Request, deps: WorkspaceFilesRouteDeps): Promise<T | Response> {
  try {
    return (await req.json()) as T
  } catch {
    return deps.sendJson({ error: 'invalid JSON body' }, 400)
  }
}

function errorResponse(err: unknown, deps: WorkspaceFilesRouteDeps): Response {
  if (err instanceof WorkspaceFileError) {
    return deps.sendJson({ error: err.message, code: err.code, ...(err.details ?? {}) }, err.status)
  }
  if (err instanceof WorkspacePathError) {
    return deps.sendJson({ error: err.message, code: err.code }, err.status)
  }
  const message = err instanceof Error ? err.message : String(err)
  return deps.sendJson({ error: `file store error: ${message}` }, 500)
}

export async function handleWorkspaceFilesRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: WorkspaceFilesRouteDeps,
): Promise<Response | null> {
  if (!isWorkspaceFilesRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  const client = auth.workspace.client

  if (isWorkspaceFilesMutation(pathname, req.method)) {
    const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  try {
    if (pathname === '/api/files/tree' && req.method === 'GET') {
      const dir = url.searchParams.get('dir') ?? ''
      const entries = await deps.store.listDir(client, dir)
      return deps.sendJson({ dir: dir.replace(/^\.?\/+|\/+$/g, ''), entries })
    }

    if (pathname === '/api/files/index' && req.method === 'GET') {
      return deps.sendJson({ entries: await deps.store.listIndex(client) })
    }

    if (pathname === '/api/files/usage' && req.method === 'GET') {
      return deps.sendJson(await deps.store.usage(client))
    }

    if (pathname === '/api/files/file' && req.method === 'GET') {
      const path = url.searchParams.get('path') ?? ''
      if (url.searchParams.get('raw') === '1') {
        const raw = await deps.store.openRaw(client, path)
        if (!raw) return deps.sendJson({ error: 'not found' }, 404)
        // Bytes come from the store's verified open (O_NOFOLLOW + inode match); never reopen the path here.
        const res = new Response(new Uint8Array(raw.bytes), {
          headers: {
            'Content-Type': raw.entry.mime ?? 'application/octet-stream',
            'Content-Length': String(raw.bytes.byteLength),
            'Content-Disposition': `attachment; filename="${encodeURIComponent(raw.entry.name)}"`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
        return deps.withHeaders(res)
      }
      const file = await deps.store.readText(client, path)
      if (!file) return deps.sendJson({ error: 'not found' }, 404)
      return deps.sendJson(file)
    }

    if (pathname === '/api/files/file' && req.method === 'PUT') {
      const body = await readJson<{ path?: string; content?: string; baseVersion?: number }>(req, deps)
      if (body instanceof Response) return body
      if (typeof body.path !== 'string' || typeof body.content !== 'string') {
        return deps.sendJson({ error: 'path and content are required' }, 400)
      }
      if (body.baseVersion !== undefined && (!Number.isInteger(body.baseVersion) || body.baseVersion < 0)) {
        return deps.sendJson({ error: 'baseVersion must be a non-negative integer' }, 400)
      }
      const actor = actorOf(auth)
      const entry = await deps.store.writeText(client, body.path, body.content, { actor, baseVersion: body.baseVersion })
      deps.logAudit({
        workspaceId: client, actor, action: 'files.write', target: `file:${entry.path}`,
        payload: { sizeBytes: entry.sizeBytes, sha256: entry.sha256, version: entry.version },
      })
      return deps.sendJson({ entry })
    }

    if (pathname === '/api/files/file' && req.method === 'DELETE') {
      const path = url.searchParams.get('path') ?? ''
      const actor = actorOf(auth)
      const result = await deps.store.remove(client, path, actor)
      deps.logAudit({ workspaceId: client, actor, action: 'files.delete', target: `file:${path}`, payload: result })
      return deps.sendJson({ ok: true, ...result })
    }

    if (pathname === '/api/files/upload' && req.method === 'POST') {
      const declared = Number(req.headers.get('content-length') ?? '0')
      if (declared > WORKSPACE_FILE_LIMITS.uploadBytes + 65536) {
        return deps.sendJson({ error: 'upload too large', maxBytes: WORKSPACE_FILE_LIMITS.uploadBytes }, 413)
      }
      let form: FormData
      try {
        form = await req.formData()
      } catch {
        return deps.sendJson({ error: 'multipart form body required' }, 400)
      }
      const file = form.get('file')
      const path = form.get('path')
      if (!(file instanceof Blob) || typeof path !== 'string') {
        return deps.sendJson({ error: 'file and path fields are required' }, 400)
      }
      if (file.size > WORKSPACE_FILE_LIMITS.uploadBytes) {
        return deps.sendJson({ error: 'upload too large', maxBytes: WORKSPACE_FILE_LIMITS.uploadBytes }, 413)
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      const actor = actorOf(auth)
      const entry = await deps.store.writeBytes(client, path, bytes, { actor, mime: file.type || null })
      deps.logAudit({
        workspaceId: client, actor, action: 'files.upload', target: `file:${entry.path}`,
        payload: { sizeBytes: entry.sizeBytes, sha256: entry.sha256, mime: entry.mime },
      })
      return deps.sendJson({ entry }, 201)
    }

    if (pathname === '/api/files/mkdir' && req.method === 'POST') {
      const body = await readJson<{ path?: string }>(req, deps)
      if (body instanceof Response) return body
      if (typeof body.path !== 'string') return deps.sendJson({ error: 'path is required' }, 400)
      const actor = actorOf(auth)
      const entry = await deps.store.mkdir(client, body.path, actor)
      deps.logAudit({ workspaceId: client, actor, action: 'files.mkdir', target: `dir:${entry.path}` })
      return deps.sendJson({ entry }, 201)
    }

    if (pathname === '/api/files/rename' && req.method === 'POST') {
      const body = await readJson<{ from?: string; to?: string }>(req, deps)
      if (body instanceof Response) return body
      if (typeof body.from !== 'string' || typeof body.to !== 'string') {
        return deps.sendJson({ error: 'from and to are required' }, 400)
      }
      const actor = actorOf(auth)
      const entry = await deps.store.rename(client, body.from, body.to, actor)
      deps.logAudit({
        workspaceId: client, actor, action: 'files.rename', target: `file:${entry.path}`, payload: { from: body.from },
      })
      return deps.sendJson({ entry })
    }

    if (pathname === '/api/files/reindex' && req.method === 'POST') {
      if (!deps.isElevatedSuperuser(auth.workspace)) return deps.sendJson({ error: 'Forbidden' }, 403)
      const actor = actorOf(auth)
      const result = await deps.store.reindex(client, actor)
      deps.logAudit({ workspaceId: client, actor, action: 'files.reindex', target: `workspace:${client}`, payload: result })
      return deps.sendJson(result)
    }
  } catch (err) {
    return errorResponse(err, deps)
  }

  return null
}
