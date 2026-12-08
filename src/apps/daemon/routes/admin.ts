import { getApiKey, getAdminToken, setAdminToken } from '../../../shared/config/index.js'
import { listClients, ensureClientExists } from '../../../core/memory/clientMemory.js'
import {
  createWorkspace,
  deactivateWorkspace,
  generateToken,
  hashPassword,
  listWorkspaces,
  normalizeWorkspaceClientName,
  reconcileWorkspaceRecords,
  saveWorkspace,
} from '../../../core/auth/workspaces.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import { issueWorkspaceInvite } from '../../../core/auth/invites.js'
import { isOneTimeInviteLinksEnabled } from '../../../shared/config/featureFlags.js'
import { issueImpersonationSession, revokeImpersonationSession } from '../../../core/auth/sessionTokens.js'
import type { WorkspaceImpersonationClaims } from '../../../core/auth/sessionTokens.js'
import { logAuditEventAsync } from '../../../core/storage/postgresStorage.js'
import { budgetStatusForClient, monthlyCostForClient } from '../../../core/session/budget.js'
import { getGoogleCalendarConnectionStatus, normalizeGoogleAppKeys } from '../../../core/integrations/googleCalendar.js'
import type { GoogleCalendarConnectionStatus } from '../../../core/integrations/googleCalendar.js'
import { listGoogleCalendarAuditEvents } from '../../../core/integrations/googleCalendarAudit.js'
import { hasWorkspacePermission, normalizeWorkspaceRole, type WorkspaceRole } from '../../../core/auth/rbac.js'

type LogLevel = 'info' | 'warn' | 'error'
type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
  sessionId?: string
  impersonation?: WorkspaceImpersonationClaims
}

interface AdminRouteDeps {
  sendJson: JsonResponse
  publicUrl: string
  requestIp: () => string
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  unauthorized: () => Response
  requireAdmin: (req: Request) => Promise<Response | unknown>
  validateBootstrapRequest: (req: Request, body: { bootstrapToken?: string }) => { ok: true } | { ok: false; status: number; error: string }
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  validateCookieCsrf: (req: Request) => CsrfResult
  getWorkspaceByClient: (client: string) => Promise<WorkspaceRecord | null>
  getCookie: (req: Request, name: string) => string | null
  impersonationCookieName: string
  appendImpersonationCookie: (res: Response, accessToken: string, ttlMs: number) => void
  clearImpersonationCookie: (res: Response) => void
  buildDefaultGoogleReturnUrl: () => string
  issueGoogleConnectTicket: (client: string, returnTo: string | undefined, apps: string[]) => string
  buildGoogleCalendarConnectLink: (ticket: string) => string
  onWorkspaceDeactivated?: (client: string) => void
  onAuthSessionRevoked?: (sessionId: string) => void
}

export function isAdminRoute(pathname: string): boolean {
  return pathname === '/api/config'
    || pathname === '/api/clients'
    || pathname.startsWith('/api/admin/')
}

async function requireAdminOrResponse(req: Request, deps: AdminRouteDeps): Promise<Response | null> {
  const adminCheck = await deps.requireAdmin(req)
  return adminCheck instanceof Response ? adminCheck : null
}

export async function handleAdminRoute(pathname: string, req: Request, url: URL, deps: AdminRouteDeps): Promise<Response | null> {
  if (!isAdminRoute(pathname)) return null

  if (pathname === '/api/admin/setup' && req.method === 'POST') {
    const existing = await getAdminToken()
    if (existing) return deps.sendJson({ error: 'Admin token already configured' }, 409)
    let body: { adminToken?: string; bootstrapToken?: string }
    try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
    const bootstrap = deps.validateBootstrapRequest(req, body)
    if (!bootstrap.ok) return deps.sendJson({ error: bootstrap.error }, bootstrap.status)
    if (!body.adminToken?.trim()) return deps.sendJson({ error: 'adminToken required' }, 400)
    await setAdminToken(body.adminToken.trim())
    return deps.sendJson({ ok: true })
  }

  if (pathname === '/api/admin/validate' && req.method === 'GET') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    return deps.sendJson({ ok: true })
  }

  if (pathname === '/api/admin/rotate' && req.method === 'POST') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    let body: { newToken?: string }
    try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
    if (!body.newToken?.trim()) return deps.sendJson({ error: 'newToken required' }, 400)
    const newToken = body.newToken.trim()
    if (newToken.length < 32) return deps.sendJson({ error: 'Token must be at least 32 characters' }, 400)
    const userAgent = req.headers.get('user-agent') ?? 'unknown'
    await setAdminToken(newToken)
    deps.logEvent('warn', 'admin_token_rotated', { ip: deps.requestIp(), userAgent })
    return deps.sendJson({ ok: true })
  }

  if (pathname === '/api/admin/workspaces' && req.method === 'GET') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    const workspaces = await listWorkspaces()
    const withCost = await Promise.all(
      workspaces.map(async w => ({
        tokenPreview: w.token.slice(0, 8) + '…',
        client: w.client,
        displayName: w.displayName,
        role: normalizeWorkspaceRole(w.role),
        createdAt: w.createdAt,
        active: w.active,
        costUsd: await monthlyCostForClient(w.client),
        billingStatus: w.billing?.status ?? 'none',
        billingCustomerId: w.billing?.customerId,
        billingSubscriptionId: w.billing?.subscriptionId,
      })),
    )
    return deps.sendJson({ workspaces: withCost })
  }

  if (pathname === '/api/admin/integrations/google/calendar' && req.method === 'GET') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    const workspaces = await listWorkspaces()
    const rows = await Promise.all(workspaces.map(async w => buildGoogleCalendarAdminRow(w, deps)))
    return deps.sendJson({ workspaces: rows })
  }

  if (pathname === '/api/admin/workspaces' && req.method === 'POST') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    let body: { displayName?: string; clientName?: string; email?: string; password?: string; role?: WorkspaceRole }
    try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
    if (!body.displayName?.trim() || !body.clientName?.trim()) {
      return deps.sendJson({ error: 'displayName and clientName required' }, 400)
    }
    if (!body.email?.trim() || !body.password?.trim()) {
      return deps.sendJson({ error: 'email and password required' }, 400)
    }
    const client = normalizeWorkspaceClientName(body.clientName)
    if (!client) return deps.sendJson({ error: 'clientName must include at least one alphanumeric character.' }, 400)
    const record = {
      token: generateToken(),
      client,
      displayName: body.displayName.trim(),
      createdAt: new Date().toISOString(),
      active: true,
      sessionVersion: 0,
      role: normalizeWorkspaceRole(body.role),
      email: body.email.trim().toLowerCase(),
      passwordHash: await hashPassword(body.password),
    }
    await createWorkspace(record)
    const invite = isOneTimeInviteLinksEnabled() ? await issueWorkspaceInvite(record) : null
    const legacyInviteUrl = `${deps.publicUrl}/login#token=${record.token}`
    return deps.sendJson({
      token: record.token,
      email: record.email,
      inviteToken: invite?.inviteToken ?? null,
      inviteExpiresAt: invite?.expiresAt ?? null,
      inviteUrl: invite ? `${deps.publicUrl}/login#invite=${invite.inviteToken}` : legacyInviteUrl,
      legacyInviteUrl,
    })
  }

  if (pathname === '/api/admin/workspaces/reconcile' && req.method === 'POST') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    return deps.sendJson(await reconcileWorkspaceRecords())
  }

  if (pathname === '/api/admin/impersonate' && req.method === 'POST') {
    return handleImpersonate(req, deps)
  }

  if (pathname === '/api/admin/impersonate/exit' && req.method === 'POST') {
    return handleImpersonateExit(req, deps)
  }

  const deactivateMatch = pathname.match(/^\/api\/admin\/workspaces\/([a-z0-9-]+)\/deactivate$/)
  if (deactivateMatch && req.method === 'POST') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    const workspaces = await listWorkspaces()
    const workspace = workspaces.find(w => w.client === deactivateMatch[1] && w.active)
    const ok = workspace ? await deactivateWorkspace(workspace.token) : false
    if (ok && workspace) deps.onWorkspaceDeactivated?.(workspace.client)
    return deps.sendJson({ ok })
  }

  if (pathname === '/api/admin/workspaces/budget' && req.method === 'GET') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    const clientParam = url.searchParams.get('client')?.trim()
    if (!clientParam) return deps.sendJson({ error: 'client query param required' }, 400)
    return deps.sendJson(await budgetStatusForClient(clientParam))
  }

  if (pathname === '/api/admin/workspaces/budget' && req.method === 'PUT') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    let body: { client?: string; monthlyBudgetUsd?: number | null }
    try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
    const clientName = body.client?.trim()
    if (!clientName) return deps.sendJson({ error: 'client required' }, 400)
    const cap = body.monthlyBudgetUsd
    if (cap !== null && (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0)) {
      return deps.sendJson({ error: 'monthlyBudgetUsd must be a non-negative number or null' }, 400)
    }
    const workspaces = await listWorkspaces()
    const targets = workspaces.filter(w => w.active && w.client === clientName)
    if (targets.length === 0) return deps.sendJson({ error: 'no active workspace for client' }, 404)
    for (const w of targets) {
      w.monthlyBudgetUsd = cap === null ? undefined : cap
      await saveWorkspace(w)
    }
    return deps.sendJson({ updated: targets.length, status: await budgetStatusForClient(clientName) })
  }

  if (pathname === '/api/config' || pathname === '/api/clients') {
    const denied = await requireAdminOrResponse(req, deps)
    if (denied) return denied
    return handleLegacyAdminRoute(pathname, req, deps)
  }

  return null
}

async function buildGoogleCalendarAdminRow(w: WorkspaceRecord, deps: AdminRouteDeps) {
  let status: GoogleCalendarConnectionStatus = {
    connected: false,
    hasRefreshToken: false,
  }
  try {
    status = await getGoogleCalendarConnectionStatus(w.client)
  } catch {
    // Keep disconnected fallback when status read fails.
  }

  let lastAudit: {
    at: string
    action: string
    actor?: string
    source?: string
    email?: string
    detail?: string
  } | undefined
  try {
    const [latest] = await listGoogleCalendarAuditEvents(w.client, 1)
    if (latest) {
      lastAudit = {
        at: latest.at,
        action: latest.action,
        actor: latest.actor,
        source: latest.source,
        email: latest.email,
        detail: latest.detail,
      }
    }
  } catch {
    // Ignore audit read errors for admin listing.
  }

  const returnTo = deps.buildDefaultGoogleReturnUrl()
  const connectTicket = deps.issueGoogleConnectTicket(w.client, returnTo, normalizeGoogleAppKeys(undefined))
  return {
    client: w.client,
    displayName: w.displayName,
    active: w.active,
    connected: status.connected,
    hasRefreshToken: status.hasRefreshToken,
    email: status.email,
    connectedAt: status.connectedAt,
    updatedAt: status.updatedAt,
    connectLink: deps.buildGoogleCalendarConnectLink(connectTicket),
    lastAudit,
  }
}

async function handleImpersonate(req: Request, deps: AdminRouteDeps): Promise<Response> {
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth || !hasWorkspacePermission(auth.workspace, 'admin_impersonation') || auth.impersonation) {
    return deps.unauthorized()
  }
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (csrf.ok === false) return deps.sendJson({ error: csrf.error }, csrf.status)
  let body: { targetClient?: string }
  try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
  const targetClient = body.targetClient?.trim() ?? ''
  if (!targetClient) return deps.sendJson({ error: 'targetClient required' }, 400)
  if (targetClient === auth.workspace.client) return deps.sendJson({ error: 'Cannot impersonate yourself.' }, 400)
  const target = await deps.getWorkspaceByClient(targetClient)
  if (!target || !target.active) return deps.sendJson({ error: 'Target workspace not found or inactive.' }, 404)

  const impClaims: WorkspaceImpersonationClaims = {
    originalClient: auth.workspace.client,
    originalDisplayName: auth.workspace.displayName,
  }
  const impSession = await issueImpersonationSession(target, impClaims)
  deps.logEvent('info', 'impersonation_start', {
    superClient: auth.workspace.client,
    superEmail: auth.workspace.email ?? null,
    targetClient: target.client,
    sessionId: impSession.sessionId,
    expiresInMs: impSession.accessTokenExpiresInMs,
  })
  logAuditEventAsync({
    workspaceId: target.client,
    actor: `superuser:${auth.workspace.client}`,
    action: 'admin.impersonation.started',
    target: `workspace:${target.client}`,
    payload: {
      originalClient: auth.workspace.client,
      originalEmail: auth.workspace.email ?? null,
      targetClient: target.client,
      sessionId: impSession.sessionId,
      expiresInMs: impSession.accessTokenExpiresInMs,
    },
  })
  const res = deps.sendJson({
    ok: true,
    client: target.client,
    displayName: target.displayName,
    expiresInMs: impSession.accessTokenExpiresInMs,
  })
  deps.appendImpersonationCookie(res, impSession.accessToken, impSession.accessTokenExpiresInMs)
  return res
}

async function handleImpersonateExit(req: Request, deps: AdminRouteDeps): Promise<Response> {
  const csrfCookieCheck = deps.validateCookieCsrf(req)
  if (csrfCookieCheck.ok === false) return deps.sendJson({ error: csrfCookieCheck.error }, csrfCookieCheck.status)
  const impCookie = deps.getCookie(req, deps.impersonationCookieName)
  const auth = impCookie ? await deps.getWorkspaceAuthContext(req).catch(() => null) : null
  if (impCookie) {
    try {
      await revokeImpersonationSession(impCookie)
    } catch {
      // Best-effort revoke; still clear cookie below.
    }
    deps.logEvent('info', 'impersonation_stop', {})
    logAuditEventAsync({
      workspaceId: auth?.workspace.client ?? 'unknown',
      actor: auth?.impersonation?.originalClient ? `superuser:${auth.impersonation.originalClient}` : 'superuser',
      action: 'admin.impersonation.stopped',
      target: auth?.workspace.client ? `workspace:${auth.workspace.client}` : null,
      payload: {
        originalClient: auth?.impersonation?.originalClient ?? null,
        targetClient: auth?.workspace.client ?? null,
      },
    })
  }
  const res = deps.sendJson({ ok: true })
  if (auth?.sessionId) deps.onAuthSessionRevoked?.(auth.sessionId)
  deps.clearImpersonationCookie(res)
  return res
}

async function handleLegacyAdminRoute(pathname: string, req: Request, deps: AdminRouteDeps): Promise<Response | null> {
  if (pathname === '/api/config' && req.method === 'GET') {
    return deps.sendJson({ apiKey: await getApiKey() ?? '' })
  }

  if (pathname === '/api/clients' && req.method === 'GET') {
    return deps.sendJson({ clients: await listClients() })
  }

  if (pathname === '/api/clients' && req.method === 'POST') {
    let body: { name?: string }
    try { body = await req.json() } catch { return deps.sendJson({ error: 'Invalid request' }, 400) }
    if (typeof body.name === 'string' && body.name.trim()) {
      await ensureClientExists(body.name.trim())
    }
    return deps.sendJson({ ok: true })
  }

  return null
}
