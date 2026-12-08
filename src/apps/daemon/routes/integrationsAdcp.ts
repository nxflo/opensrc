import {
  disconnectAdcp,
  getAdcpConnectionStatus,
  saveAdcpConnection,
} from '../../../core/integrations/adcp.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface AdcpRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  redirect: (to: string, status?: number) => Response
  buildDefaultReturnUrl: () => string
  normalizeReturnUrl: (raw: string | null, fallback: string) => string
  withRedirectParams: (target: string, params: Record<string, string>) => string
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

const ADCP_ROUTES = new Set([
  '/api/integrations/adcp/status',
  '/api/integrations/adcp/connect',
  '/api/integrations/adcp/disconnect',
])

export function isAdcpIntegrationRoute(pathname: string): boolean {
  return ADCP_ROUTES.has(pathname)
}

export async function handleAdcpIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: AdcpRouteDeps,
): Promise<Response | null> {
  if (!isAdcpIntegrationRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/adcp/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (pathname === '/api/integrations/adcp/connect' && req.method === 'GET') {
    return handleEnvConnect(url, auth, deps)
  }

  if (pathname === '/api/integrations/adcp/connect' && req.method === 'POST') {
    return handleConnect(req, auth, deps)
  }

  if (pathname === '/api/integrations/adcp/disconnect' && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }

  return null
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: AdcpRouteDeps,
): Promise<Response> {
  try {
    return deps.sendJson(await getAdcpConnectionStatus(auth.workspace.client))
  } catch (err) {
    return deps.sendJson({ error: messageFromError(err, 'Failed to load ADCP status.') }, 500)
  }
}

async function handleEnvConnect(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: AdcpRouteDeps,
): Promise<Response> {
  const returnTo = deps.normalizeReturnUrl(url.searchParams.get('returnTo'), deps.buildDefaultReturnUrl())
  deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.initiated')
  try {
    await saveAdcpConnection(auth.workspace.client)
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.succeeded')
    return deps.redirect(deps.withRedirectParams(returnTo, { adcp: 'connected' }))
  } catch (err) {
    const message = messageFromError(err, 'Failed to connect ADCP.')
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.failed', { reason: message })
    return deps.redirect(deps.withRedirectParams(returnTo, { adcp: 'error', adcp_message: message }))
  }
}

async function handleConnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: AdcpRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const body = await req.json().catch(() => ({})) as { buyerUrl?: string; apiKey?: string; label?: string }
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.initiated')
    const record = await saveAdcpConnection(auth.workspace.client, body)
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.succeeded', { buyerUrl: record.buyerUrl })
    return deps.sendJson(await getAdcpConnectionStatus(auth.workspace.client))
  } catch (err) {
    const message = messageFromError(err, 'Failed to connect ADCP.')
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'connect.failed', { reason: message })
    return deps.sendJson({ error: message }, 400)
  }
}

async function handleDisconnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: AdcpRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const deleted = await disconnectAdcp(auth.workspace.client)
    deps.logIntegrationAudit(auth.workspace.client, 'adcp', 'disconnect', { deleted })
    return deps.sendJson({ disconnected: true, deleted })
  } catch (err) {
    return deps.sendJson({ error: messageFromError(err, 'Failed to disconnect ADCP.') }, 500)
  }
}

function messageFromError(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}
