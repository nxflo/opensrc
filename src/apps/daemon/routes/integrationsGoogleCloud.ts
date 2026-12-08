import {
  bootstrapGoogleCloudSubaccount,
  disconnectGoogleCloud,
  exchangeGoogleCloudCode,
  getGoogleCloudAuthUrl,
  getGoogleCloudConnectionStatus,
  getGoogleCloudOAuthRedirectUri,
  parseGoogleCloudBootstrapQuery,
} from '../../../core/integrations/googleCloud.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface OAuthStateMeta {
  client: string
  returnTo?: string
  apps?: string[]
}

interface GoogleCloudRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  redirect: (to: string, status?: number) => Response
  serveHtml: (body: string) => Response
  publicUrl: string
  escapeHtml: (value: string) => string
  buildDefaultReturnUrl: () => string
  normalizeReturnUrl: (raw: string | null, fallback: string) => string
  withRedirectParams: (target: string, params: Record<string, string>) => string
  exchangeGoogleCloudCode: typeof exchangeGoogleCloudCode
  getGoogleCloudAuthUrl: typeof getGoogleCloudAuthUrl
  issueState: (client: string, returnTo: string | undefined, apps: string[], flow?: string) => string
  consumeState: (state: string, flow: string) => OAuthStateMeta | null
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  logIntegrationAudit: (
    client: string,
    platform: string,
    action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect',
    payload?: Record<string, unknown>,
    actor?: string,
  ) => void
}

const GOOGLE_CLOUD_OAUTH_FLOW = 'google_cloud'

const GOOGLE_CLOUD_ROUTES = new Set([
  '/api/integrations/google/cloud/status',
  '/api/integrations/google/cloud/connect',
  '/api/integrations/google/cloud/callback',
  '/api/integrations/google/cloud/disconnect',
  '/api/integrations/google/cloud/bootstrap',
])

export function isGoogleCloudIntegrationRoute(pathname: string): boolean {
  return GOOGLE_CLOUD_ROUTES.has(pathname)
}

export async function handleGoogleCloudIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: GoogleCloudRouteDeps,
): Promise<Response | null> {
  if (!isGoogleCloudIntegrationRoute(pathname)) return null

  if (pathname === '/api/integrations/google/cloud/callback' && req.method === 'GET') {
    return handleCallback(url, deps)
  }

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/google/cloud/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (pathname === '/api/integrations/google/cloud/connect' && req.method === 'GET') {
    return handleConnect(url, auth, deps)
  }

  if (pathname === '/api/integrations/google/cloud/disconnect' && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }

  if (pathname === '/api/integrations/google/cloud/bootstrap' && req.method === 'POST') {
    return handleBootstrap(req, auth, deps)
  }

  return null
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: GoogleCloudRouteDeps,
): Promise<Response> {
  try {
    const status = await getGoogleCloudConnectionStatus(auth.workspace.client)
    return deps.sendJson(status)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load Google Cloud status.' }, 500)
  }
}

function handleConnect(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: GoogleCloudRouteDeps,
): Response {
  try {
    const returnTo = deps.normalizeReturnUrl(url.searchParams.get('returnTo'), deps.buildDefaultReturnUrl())
    const state = deps.issueState(auth.workspace.client, returnTo, ['cloud'], GOOGLE_CLOUD_OAUTH_FLOW)
    const redirectUri = getGoogleCloudOAuthRedirectUri(deps.publicUrl)
    const authUrl = deps.getGoogleCloudAuthUrl(state, redirectUri)
    deps.logIntegrationAudit(auth.workspace.client, 'google_cloud', 'connect.initiated')
    return deps.redirect(authUrl)
  } catch (err) {
    const returnTo = deps.normalizeReturnUrl(null, deps.buildDefaultReturnUrl())
    const message = err instanceof Error ? err.message : 'Failed to initialize Google Cloud OAuth.'
    deps.logIntegrationAudit(auth.workspace.client, 'google_cloud', 'connect.failed', { reason: message })
    return deps.redirect(deps.withRedirectParams(returnTo, { gcloud: 'error', gcloud_message: message }))
  }
}

async function handleCallback(
  url: URL,
  deps: GoogleCloudRouteDeps,
): Promise<Response> {
  const state = url.searchParams.get('state') ?? ''
  const stateMeta = deps.consumeState(state, GOOGLE_CLOUD_OAUTH_FLOW)
  const code = url.searchParams.get('code') ?? ''
  const error = url.searchParams.get('error')
  const returnTo = stateMeta?.returnTo
    ? deps.normalizeReturnUrl(stateMeta.returnTo, deps.buildDefaultReturnUrl())
    : undefined

  if (error) {
    return handleCallbackError(error, returnTo, stateMeta, deps)
  }

  if (!stateMeta || !code) {
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Google Cloud</title></head><body><h2>Invalid or expired OAuth state</h2><p>Close this tab and reconnect from nxflo.</p></body></html>')
  }

  try {
    const redirectUri = getGoogleCloudOAuthRedirectUri(deps.publicUrl)
    await deps.exchangeGoogleCloudCode(stateMeta.client, code, redirectUri)
    deps.logIntegrationAudit(stateMeta.client, 'google_cloud', 'connect.succeeded', {}, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { gcloud: 'connected' }))
    }
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Google Cloud</title></head><body><h2>Google Cloud Connected</h2><p>You can close this tab and return to nxflo.</p></body></html>')
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    deps.logIntegrationAudit(stateMeta.client, 'google_cloud', 'connect.failed', { reason: message }, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { gcloud: 'error', gcloud_message: message }))
    }
    return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Google Cloud</title></head><body><h2>Google Cloud Connection Failed</h2><p>${deps.escapeHtml(message)}</p><p>Close this tab and try again.</p></body></html>`)
  }
}

function handleCallbackError(
  error: string,
  returnTo: string | undefined,
  stateMeta: OAuthStateMeta | null,
  deps: GoogleCloudRouteDeps,
): Response {
  if (stateMeta?.client) {
    deps.logIntegrationAudit(stateMeta.client, 'google_cloud', 'connect.failed', { reason: error }, 'oauth_callback')
  }
  if (returnTo) {
    return deps.redirect(deps.withRedirectParams(returnTo, { gcloud: 'error', gcloud_message: error }))
  }
  return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Google Cloud</title></head><body><h2>Google Cloud Connection Failed</h2><p>${deps.escapeHtml(error)}</p><p>Close this tab and try again.</p></body></html>`)
}

async function handleDisconnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleCloudRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const ok = await disconnectGoogleCloud(auth.workspace.client)
  deps.logIntegrationAudit(auth.workspace.client, 'google_cloud', 'disconnect', { ok })
  return deps.sendJson({ ok })
}

async function handleBootstrap(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: GoogleCloudRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  let body: Record<string, unknown> = {}
  try {
    body = await req.json() as Record<string, unknown>
  } catch {
    body = {}
  }

  try {
    const request = parseGoogleCloudBootstrapQuery(JSON.stringify(body)) ?? {}
    const result = await bootstrapGoogleCloudSubaccount(auth.workspace.client, request)
    return deps.sendJson({ ok: true, ...result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Bootstrap failed.' }, 500)
  }
}
