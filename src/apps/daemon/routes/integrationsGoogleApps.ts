import {
  createGoogleCalendarEvent,
  disconnectGoogleCalendar,
  exchangeGoogleCalendarCode,
  getGoogleCalendarAuthUrl,
  getGoogleCalendarConnectionStatus,
  getGoogleCalendarFreeBusy,
  getGoogleOAuthRedirectUri,
  listGoogleCalendarEvents,
  normalizeGoogleAppKeys,
  triggerGoogleCalendarSyncFunction,
} from '../../../core/integrations/googleCalendar.js'
import {
  listGoogleCalendarAuditEvents,
  type GoogleCalendarAuditEvent,
} from '../../../core/integrations/googleCalendarAudit.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }
type LogLevel = 'info' | 'warn' | 'error'

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface OAuthStateMeta {
  client: string
  returnTo?: string
  apps?: string[]
}

interface GoogleConnectTicketMeta {
  client: string
  returnTo?: string
  apps?: string[]
}

interface GoogleAppsRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  redirect: (to: string, status?: number) => Response
  serveHtml: (body: string) => Response
  publicUrl: string
  escapeHtml: (value: string) => string
  buildConnectLink: (ticket: string) => string
  buildDefaultReturnUrl: () => string
  normalizeReturnUrl: (raw: string | null, fallback: string) => string
  withRedirectParams: (target: string, params: Record<string, string>) => string
  appendCalendarAuditEvent: (client: string, event: Omit<GoogleCalendarAuditEvent, 'at' | 'client'>) => Promise<void>
  exchangeGoogleCalendarCode: typeof exchangeGoogleCalendarCode
  getGoogleCalendarAuthUrl: typeof getGoogleCalendarAuthUrl
  issueState: (client: string, returnTo: string | undefined, apps: string[]) => string
  consumeState: (state: string) => OAuthStateMeta | null
  issueConnectTicket: (client: string, returnTo: string | undefined, apps: string[]) => string
  consumeConnectTicket: (ticket: string) => GoogleConnectTicketMeta | null
  getWorkspaceByClient: (client: string) => Promise<WorkspaceRecord | null>
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  requestIp: (req: Request) => string
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  logIntegrationAudit: (
    client: string,
    platform: string,
    action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect',
    payload?: Record<string, unknown>,
    actor?: string,
  ) => void
}

const GOOGLE_APPS_ROUTES = new Set([
  '/api/integrations/google/calendar/status',
  '/api/integrations/google/apps/status',
  '/api/integrations/google/calendar/connect',
  '/api/integrations/google/apps/connect',
  '/api/integrations/google/calendar/callback',
  '/api/integrations/google/apps/callback',
  '/api/integrations/google/calendar/disconnect',
  '/api/integrations/google/apps/disconnect',
  '/api/integrations/google/calendar/sync',
  '/api/integrations/google/calendar/events',
  '/api/integrations/google/calendar/freebusy',
  '/api/integrations/google/calendar/audit',
])

export function isGoogleAppsIntegrationRoute(pathname: string): boolean {
  return GOOGLE_APPS_ROUTES.has(pathname)
}

export async function handleGoogleAppsIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: GoogleAppsRouteDeps,
): Promise<Response | null> {
  if (!isGoogleAppsIntegrationRoute(pathname)) return null

  if (isGoogleAppsCallbackRoute(pathname) && req.method === 'GET') {
    return handleCallback(req, url, deps)
  }

  if (isGoogleAppsConnectRoute(pathname) && req.method === 'GET') {
    return handleConnectRedirect(req, url, deps)
  }

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (isGoogleAppsStatusRoute(pathname) && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (isGoogleAppsConnectRoute(pathname) && req.method === 'POST') {
    return handleConnectRequest(req, auth, deps)
  }

  if (isGoogleAppsDisconnectRoute(pathname) && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }

  if (pathname === '/api/integrations/google/calendar/sync' && req.method === 'POST') {
    return handleSync(req, auth, deps)
  }

  if (pathname === '/api/integrations/google/calendar/events' && req.method === 'GET') {
    return handleListEvents(url, auth, deps)
  }

  if (pathname === '/api/integrations/google/calendar/events' && req.method === 'POST') {
    return handleCreateEvent(req, auth, deps)
  }

  if (pathname === '/api/integrations/google/calendar/freebusy' && req.method === 'POST') {
    return handleFreeBusy(req, auth, deps)
  }

  if (pathname === '/api/integrations/google/calendar/audit' && req.method === 'GET') {
    return handleAudit(url, auth, deps)
  }

  return null
}

function isGoogleAppsStatusRoute(pathname: string): boolean {
  return pathname === '/api/integrations/google/calendar/status'
    || pathname === '/api/integrations/google/apps/status'
}

function isGoogleAppsConnectRoute(pathname: string): boolean {
  return pathname === '/api/integrations/google/calendar/connect'
    || pathname === '/api/integrations/google/apps/connect'
}

function isGoogleAppsCallbackRoute(pathname: string): boolean {
  return pathname === '/api/integrations/google/calendar/callback'
    || pathname === '/api/integrations/google/apps/callback'
}

function isGoogleAppsDisconnectRoute(pathname: string): boolean {
  return pathname === '/api/integrations/google/calendar/disconnect'
    || pathname === '/api/integrations/google/apps/disconnect'
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  try {
    const status = await getGoogleCalendarConnectionStatus(auth.workspace.client)
    return deps.sendJson(status)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load Google integration status.' }, 500)
  }
}

async function handleConnectRedirect(
  req: Request,
  url: URL,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const ticket = url.searchParams.get('ticket')?.trim() ?? ''
  const ticketMeta = ticket ? deps.consumeConnectTicket(ticket) : null
  let workspace = ticketMeta ? await deps.getWorkspaceByClient(ticketMeta.client) : null
  let ticketReturnTo = ticketMeta?.returnTo
  let requestedApps = ticketMeta?.apps

  if (!workspace) {
    const auth = await deps.getWorkspaceAuthContext(req)
    if (auth) {
      workspace = auth.workspace
      const returnToParam = url.searchParams.get('returnTo')
      if (typeof returnToParam === 'string' && returnToParam.trim()) {
        ticketReturnTo = returnToParam
      }
      requestedApps = parseGoogleAppsQuery(url.searchParams.get('apps'))
    }
  }

  if (!workspace) return deps.unauthorized()
  const requesterIp = deps.requestIp(req)

  try {
    const fallbackReturnTo = deps.buildDefaultReturnUrl()
    const returnTo = deps.normalizeReturnUrl(ticketReturnTo ?? null, fallbackReturnTo)
    const apps = normalizeGoogleAppKeys(requestedApps)
    await appendCalendarAudit(workspace.client, {
      action: 'connect_initiated',
      actor: 'workspace_user',
      source: 'signed_connect_link',
      ip: requesterIp,
    }, deps)
    deps.logIntegrationAudit(workspace.client, 'google_apps', 'connect.initiated', {
      apps,
      source: ticket ? 'signed_connect_link' : 'workspace_api',
    })
    const state = deps.issueState(workspace.client, returnTo, apps)
    const redirectUri = getGoogleOAuthRedirectUri(deps.publicUrl)
    const authUrl = deps.getGoogleCalendarAuthUrl(state, redirectUri, apps)
    return deps.redirect(authUrl)
  } catch (err) {
    const fallbackReturnTo = deps.buildDefaultReturnUrl()
    const returnTo = deps.normalizeReturnUrl(ticketReturnTo ?? null, fallbackReturnTo)
    const message = err instanceof Error ? err.message : 'Failed to initialize Google OAuth.'
    deps.logIntegrationAudit(workspace.client, 'google_apps', 'connect.failed', { reason: message })
    return deps.redirect(deps.withRedirectParams(returnTo, { gcal: 'error', gcal_message: message }))
  }
}

async function handleConnectRequest(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const body = await readJsonOrEmpty<{ returnTo?: string; apps?: unknown }>(req)
    const fallbackReturnTo = deps.buildDefaultReturnUrl()
    const returnTo = deps.normalizeReturnUrl(body.returnTo ?? null, fallbackReturnTo)
    const apps = normalizeGoogleAppKeys(body.apps)
    await appendCalendarAudit(auth.workspace.client, {
      action: 'connect_initiated',
      actor: 'workspace_user',
      source: 'workspace_api',
      ip: deps.requestIp(req),
    }, deps)
    deps.logIntegrationAudit(auth.workspace.client, 'google_apps', 'connect.initiated', {
      apps,
      source: 'workspace_api',
    })
    const state = deps.issueState(auth.workspace.client, returnTo, apps)
    const redirectUri = getGoogleOAuthRedirectUri(deps.publicUrl)
    const authUrl = deps.getGoogleCalendarAuthUrl(state, redirectUri, apps)
    const connectTicket = deps.issueConnectTicket(auth.workspace.client, returnTo, apps)
    const redirectLink = deps.buildConnectLink(connectTicket)
    return deps.sendJson({ authUrl, redirectLink, returnTo, apps })
  } catch (err) {
    deps.logIntegrationAudit(auth.workspace.client, 'google_apps', 'connect.failed', {
      reason: err instanceof Error ? err.message : 'Failed to initialize Google OAuth.',
    })
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to initialize Google OAuth.' }, 500)
  }
}

async function handleCallback(
  req: Request,
  url: URL,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const state = url.searchParams.get('state') ?? ''
  const stateMeta = deps.consumeState(state)
  const code = url.searchParams.get('code') ?? ''
  const error = url.searchParams.get('error')
  const requesterIp = deps.requestIp(req)
  const returnTo = stateMeta?.returnTo
    ? deps.normalizeReturnUrl(stateMeta.returnTo, deps.buildDefaultReturnUrl())
    : undefined

  if (error) {
    return handleCallbackError(error, returnTo, requesterIp, stateMeta, deps)
  }

  if (!stateMeta || !code) {
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Google Apps</title></head><body><h2>Invalid or expired OAuth state</h2><p>Close this tab and reconnect from nxflo.</p></body></html>')
  }

  try {
    const redirectUri = getGoogleOAuthRedirectUri(deps.publicUrl)
    const status = await deps.exchangeGoogleCalendarCode(stateMeta.client, code, redirectUri, { requestedApps: stateMeta.apps })
    await appendCalendarAudit(stateMeta.client, {
      action: 'connect_succeeded',
      actor: 'oauth_callback',
      source: 'oauth_callback',
      ip: requesterIp,
      email: status.email,
    }, deps)
    deps.logIntegrationAudit(stateMeta.client, 'google_apps', 'connect.succeeded', {
      apps: stateMeta.apps,
      email: status.email ?? null,
    }, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { gcal: 'connected' }))
    }
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Google Apps</title></head><body><h2>Google Apps Connected</h2><p>You can close this tab and return to nxflo.</p></body></html>')
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    await appendCalendarAudit(stateMeta.client, {
      action: 'connect_failed',
      actor: 'oauth_callback',
      source: 'oauth_callback',
      ip: requesterIp,
      detail: message,
    }, deps)
    deps.logIntegrationAudit(stateMeta.client, 'google_apps', 'connect.failed', {
      apps: stateMeta.apps,
      reason: message,
    }, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { gcal: 'error', gcal_message: message }))
    }
    return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Google Apps</title></head><body><h2>Google Apps Connection Failed</h2><p>${deps.escapeHtml(message)}</p><p>Close this tab and try again.</p></body></html>`)
  }
}

async function handleCallbackError(
  error: string,
  returnTo: string | undefined,
  requesterIp: string,
  stateMeta: OAuthStateMeta | null,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  if (stateMeta?.client) {
    await appendCalendarAudit(stateMeta.client, {
      action: 'connect_failed',
      actor: 'oauth_callback',
      source: 'oauth_callback',
      ip: requesterIp,
      detail: error,
    }, deps)
    deps.logIntegrationAudit(stateMeta.client, 'google_apps', 'connect.failed', {
      reason: error,
    }, 'oauth_callback')
  }
  if (returnTo) {
    return deps.redirect(deps.withRedirectParams(returnTo, { gcal: 'error', gcal_message: error }))
  }
  return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Google Apps</title></head><body><h2>Google Apps Connection Failed</h2><p>${deps.escapeHtml(error)}</p><p>Close this tab and try again.</p></body></html>`)
}

async function handleDisconnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  let email: string | undefined
  try {
    const status = await getGoogleCalendarConnectionStatus(auth.workspace.client)
    email = status.email
  } catch {
    email = undefined
  }
  const ok = await disconnectGoogleCalendar(auth.workspace.client)
  await appendCalendarAudit(auth.workspace.client, {
    action: 'disconnect',
    actor: 'workspace_user',
    source: 'workspace_api',
    ip: deps.requestIp(req),
    email,
    detail: ok ? 'disconnected' : 'already_disconnected',
  }, deps)
  deps.logIntegrationAudit(auth.workspace.client, 'google_apps', 'disconnect', {
    ok,
    email: email ?? null,
  })
  return deps.sendJson({ ok })
}

async function handleSync(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonOrEmpty<Record<string, unknown>>(req)
  try {
    const result = await triggerGoogleCalendarSyncFunction(auth.workspace.client, body)
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Cloud Function sync failed.' }, 500)
  }
}

async function handleListEvents(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  try {
    const result = await listGoogleCalendarEvents(auth.workspace.client, {
      calendarId: url.searchParams.get('calendarId') ?? undefined,
      timeMin: url.searchParams.get('timeMin') ?? undefined,
      timeMax: url.searchParams.get('timeMax') ?? undefined,
      maxResults: Number(url.searchParams.get('maxResults') ?? '10'),
      query: url.searchParams.get('query') ?? undefined,
    })
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to list calendar events.' }, 500)
  }
}

async function handleCreateEvent(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readRequiredJson(req, deps)
  if (body instanceof Response) return body

  try {
    const result = await createGoogleCalendarEvent(auth.workspace.client, body)
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to create calendar event.' }, 500)
  }
}

async function handleFreeBusy(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readRequiredJson(req, deps)
  if (body instanceof Response) return body

  try {
    const result = await getGoogleCalendarFreeBusy(auth.workspace.client, body)
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to check calendar availability.' }, 500)
  }
}

async function handleAudit(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: GoogleAppsRouteDeps,
): Promise<Response> {
  try {
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') ?? '12')))
    const events = await listGoogleCalendarAuditEvents(auth.workspace.client, limit)
    return deps.sendJson({ events })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load calendar audit log.' }, 500)
  }
}

async function appendCalendarAudit(
  client: string,
  event: Omit<GoogleCalendarAuditEvent, 'at' | 'client'>,
  deps: GoogleAppsRouteDeps,
): Promise<void> {
  try {
    await deps.appendCalendarAuditEvent(client, event)
  } catch (err) {
    deps.logEvent('error', 'google_calendar_audit_error', {
      action: event.action,
      client,
      source: event.source,
      actor: event.actor,
      error: err instanceof Error ? err.message : 'Unknown error',
      stack: err instanceof Error ? err.stack : undefined,
      detail: event.detail,
    })
  }
}

async function readJsonOrEmpty<T>(req: Request): Promise<T> {
  try {
    return await req.json() as T
  } catch {
    return {} as T
  }
}

async function readRequiredJson(
  req: Request,
  deps: GoogleAppsRouteDeps,
): Promise<Record<string, unknown> | Response> {
  try {
    return await req.json() as Record<string, unknown>
  } catch {
    return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
  }
}

function parseGoogleAppsQuery(raw: string | null): string[] | undefined {
  if (!raw) return undefined
  const values = raw
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
  return values.length > 0 ? values : undefined
}
