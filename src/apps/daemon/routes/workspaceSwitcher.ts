import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import type { WorkspaceRole } from '../../../core/auth/rbac.js'
import type { WorkspaceUserRecord } from '../../../core/auth/seats.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

// Slim view of the logged-in seat as carried in auth context. Mirrors
// WorkspaceSessionUser in core/auth/sessionTokens.ts.
interface WorkspaceAuthUser {
  id: string
  email: string
  displayName?: string
  role: WorkspaceRole
  status: string
}

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
  user?: WorkspaceAuthUser
}

interface WorkspaceSession {
  accessToken: string
  refreshToken: string
  accessTokenExpiresInMs: number
  refreshTokenExpiresInMs: number
  sessionId: string
}

// Full seat record passed into issueWorkspaceSession. Type-only import keeps
// the dep inversion (no runtime coupling to seats module from this route).
type WorkspaceSeatRecord = WorkspaceUserRecord

interface IssueWorkspaceSessionOptions {
  user?: WorkspaceSeatRecord
}

interface WorkspaceSwitcherRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  listWorkspaces: () => Promise<WorkspaceRecord[]>
  getWorkspaceByClient: (client: string) => Promise<WorkspaceRecord | null>
  issueWorkspaceSession: (workspace: WorkspaceRecord, options?: IssueWorkspaceSessionOptions) => Promise<WorkspaceSession>
  buildSessionAuthHttpResponse: (req: Request, session: WorkspaceSession, workspace: WorkspaceRecord) => Response
  // Returns the active seat record on `workspace` whose email matches
  // `email` (lowercased), or null if none exists. Used to (a) authorize
  // seat-based workspace switches and (b) carry the seat's role into the
  // new session so the switcher cannot silently promote to owner.
  findActiveSeatForWorkspace: (workspace: WorkspaceRecord, email: string) => Promise<WorkspaceSeatRecord | null>
}

const WORKSPACE_SWITCHER_ROUTES = new Set([
  '/api/workspace/available',
  '/api/workspace/switch',
])

export function isWorkspaceSwitcherRoute(pathname: string): boolean {
  return WORKSPACE_SWITCHER_ROUTES.has(pathname)
}

export async function handleWorkspaceSwitcherRoute(
  pathname: string,
  req: Request,
  deps: WorkspaceSwitcherRouteDeps,
): Promise<Response | null> {
  if (!isWorkspaceSwitcherRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/workspace/available' && req.method === 'GET') {
    return handleAvailable(auth, deps)
  }

  if (pathname === '/api/workspace/switch' && req.method === 'POST') {
    return handleSwitch(req, auth, deps)
  }

  return null
}

async function handleAvailable(
  auth: WorkspaceAuthContext,
  deps: WorkspaceSwitcherRouteDeps,
): Promise<Response> {
  const current = {
    client: auth.workspace.client,
    displayName: auth.workspace.displayName,
  }
  const currentEmail = auth.workspace.email?.trim().toLowerCase()
  if (!currentEmail) {
    return deps.sendJson({ current, available: [current] })
  }

  const available = await listAvailableWorkspaces(currentEmail, deps)
  return deps.sendJson({ current, available })
}

async function handleSwitch(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceSwitcherRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readRequiredJson<{ client?: string }>(req, deps)
  if (body instanceof Response) return body

  const targetClient = body.client?.trim().toLowerCase() ?? ''
  if (!targetClient) return deps.sendJson({ error: 'client required' }, 400)
  if (targetClient === auth.workspace.client) {
    return deps.sendJson({ error: 'already on this workspace' }, 400)
  }

  // Acting email is the SEAT user's email when present (seat-based session),
  // else the workspace owner email (legacy single-tenant session). Authorizing
  // against `auth.workspace.email` regardless of seat let any seat in a
  // multi-workspace owner's account switch into the others and inherit owner
  // role via the no-userId branch in resolvePrincipalFromSession.
  const actingEmail = (auth.user?.email ?? auth.workspace.email ?? '').trim().toLowerCase()
  if (!actingEmail) return deps.sendJson({ error: 'session has no email' }, 403)

  const target = await deps.getWorkspaceByClient(targetClient)
  if (!target || !target.active) return deps.sendJson({ error: 'workspace not found' }, 404)

  const targetSeat = await deps.findActiveSeatForWorkspace(target, actingEmail)

  if (auth.user) {
    // Seat-based session: require an active seat on the target. No fallback to
    // owner-email match — that path silently promotes to owner.
    if (!targetSeat) {
      return deps.sendJson({ error: 'not permitted to switch to this workspace' }, 403)
    }
  } else {
    // Legacy session (no seat): keep existing owner-email authorization so
    // pre-seat workspaces still work. Future cleanup once every workspace has
    // a seat: drop this branch and require `auth.user` always.
    const targetEmail = target.email?.trim().toLowerCase()
    if (!targetEmail || targetEmail !== actingEmail) {
      return deps.sendJson({ error: 'not permitted to switch to this workspace' }, 403)
    }
  }

  const session = await deps.issueWorkspaceSession(target, targetSeat ? { user: targetSeat } : {})
  return deps.buildSessionAuthHttpResponse(req, session, target)
}

async function listAvailableWorkspaces(
  ownerEmail: string,
  deps: WorkspaceSwitcherRouteDeps,
): Promise<Array<{ client: string; displayName: string }>> {
  const seen = new Set<string>()
  const available: Array<{ client: string; displayName: string }> = []
  const workspaces = await deps.listWorkspaces()
  for (const workspace of workspaces) {
    if (!workspace.active) continue
    if ((workspace.email?.trim().toLowerCase() ?? '') !== ownerEmail) continue
    if (seen.has(workspace.client)) continue
    seen.add(workspace.client)
    available.push({ client: workspace.client, displayName: workspace.displayName })
  }
  available.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return available
}

async function readRequiredJson<T>(
  req: Request,
  deps: WorkspaceSwitcherRouteDeps,
): Promise<T | Response> {
  try {
    return await req.json() as T
  } catch {
    return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
  }
}
