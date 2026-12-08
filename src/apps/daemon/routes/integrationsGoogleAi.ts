import {
  disconnectGoogleAi,
  getGoogleAiConnectionStatus,
  saveGoogleAiConnection,
} from '../../../core/integrations/googleAi.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface GoogleAiRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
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

const GOOGLE_AI_ROUTES = new Set([
  '/api/integrations/google-ai/status',
  '/api/integrations/google-ai/connect',
  '/api/integrations/google-ai/disconnect',
])

export function isGoogleAiIntegrationRoute(pathname: string): boolean {
  return GOOGLE_AI_ROUTES.has(pathname)
}

// Per-workspace Google AI (Gemini / AI Studio) BYOK key. The connect/disconnect
// POSTs are additionally gated by the integration-mutation guard
// (integration_connect permission) before this handler runs. The key is never
// echoed back — status returns connected/label/timestamps only.
export async function handleGoogleAiIntegrationRoute(
  pathname: string,
  req: Request,
  _url: URL,
  deps: GoogleAiRouteDeps,
): Promise<Response | null> {
  if (!isGoogleAiIntegrationRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/google-ai/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }
  if (pathname === '/api/integrations/google-ai/connect' && req.method === 'POST') {
    return handleConnect(req, auth, deps)
  }
  if (pathname === '/api/integrations/google-ai/disconnect' && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }
  return null
}

async function handleStatus(auth: WorkspaceAuthContext, deps: GoogleAiRouteDeps): Promise<Response> {
  try {
    return deps.sendJson(await getGoogleAiConnectionStatus(auth.workspace.client))
  } catch (err) {
    return deps.sendJson({ error: messageFromError(err, 'Failed to load Google AI status.') }, 500)
  }
}

async function handleConnect(req: Request, auth: WorkspaceAuthContext, deps: GoogleAiRouteDeps): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const body = await req.json().catch(() => ({})) as { apiKey?: string; label?: string }
    deps.logIntegrationAudit(auth.workspace.client, 'google_ai', 'connect.initiated')
    const status = await saveGoogleAiConnection(auth.workspace.client, body)
    // Audit records only that a key was set + its label — never the key itself.
    deps.logIntegrationAudit(auth.workspace.client, 'google_ai', 'connect.succeeded', { label: status.label })
    return deps.sendJson(status)
  } catch (err) {
    const message = messageFromError(err, 'Failed to save the Google AI key.')
    deps.logIntegrationAudit(auth.workspace.client, 'google_ai', 'connect.failed', { reason: message })
    return deps.sendJson({ error: message }, 400)
  }
}

async function handleDisconnect(req: Request, auth: WorkspaceAuthContext, deps: GoogleAiRouteDeps): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const deleted = await disconnectGoogleAi(auth.workspace.client)
    deps.logIntegrationAudit(auth.workspace.client, 'google_ai', 'disconnect', { deleted })
    return deps.sendJson({ disconnected: true, deleted })
  } catch (err) {
    return deps.sendJson({ error: messageFromError(err, 'Failed to disconnect Google AI.') }, 500)
  }
}

function messageFromError(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}
