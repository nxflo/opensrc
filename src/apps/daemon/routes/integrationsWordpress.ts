import {
  auditSchemaAcrossSite,
  deleteWordPressCredentials,
  getWordPressConnectionStatus,
  listWordPressPages,
  saveWordPressCredentials,
} from '../../../core/integrations/wordpress.js'
import type {
  SchemaAuditRow,
  WordPressConnectionStatus,
  WordPressCredentials,
  WordPressPage,
} from '../../../core/integrations/wordpress.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface WordPressRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  getConnectionStatus?: (client: string) => Promise<WordPressConnectionStatus>
  saveCredentials?: (
    client: string,
    creds: Omit<WordPressCredentials, 'connected_at' | 'updated_at'>,
  ) => Promise<void>
  deleteCredentials?: (client: string) => Promise<boolean>
  auditSchema?: (client: string, opts: { maxUrls?: number }) => Promise<{
    rows: SchemaAuditRow[]
    duplicates: SchemaAuditRow[]
    scanned: number
  }>
  listPages?: (
    client: string,
    opts: { type?: 'pages' | 'posts'; perPage?: number; search?: string },
  ) => Promise<WordPressPage[]>
  logIntegrationAudit: (
    client: string,
    platform: string,
    action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect',
    payload?: Record<string, unknown>,
    actor?: string,
  ) => void
}

const WORDPRESS_ROUTES = new Set([
  '/api/integrations/wordpress/status',
  '/api/integrations/wordpress/connect',
  '/api/integrations/wordpress/disconnect',
  '/api/integrations/wordpress/audit',
  '/api/integrations/wordpress/pages',
])

export function isWordPressIntegrationRoute(pathname: string): boolean {
  return WORDPRESS_ROUTES.has(pathname)
}

export async function handleWordPressIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: WordPressRouteDeps,
): Promise<Response | null> {
  if (!isWordPressIntegrationRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/wordpress/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (pathname === '/api/integrations/wordpress/connect' && req.method === 'POST') {
    return handleConnect(req, auth, deps)
  }

  if (pathname === '/api/integrations/wordpress/disconnect' && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }

  if (pathname === '/api/integrations/wordpress/audit' && req.method === 'GET') {
    return handleAudit(url, auth, deps)
  }

  if (pathname === '/api/integrations/wordpress/pages' && req.method === 'GET') {
    return handlePages(url, auth, deps)
  }

  return null
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: WordPressRouteDeps,
): Promise<Response> {
  try {
    const getStatus = deps.getConnectionStatus ?? getWordPressConnectionStatus
    const status = await getStatus(auth.workspace.client)
    return deps.sendJson({
      connected: status.connected,
      account: status.siteName ?? status.baseUrl,
      baseUrl: status.baseUrl,
      username: status.username,
      capabilities: status.userCapabilities,
      connectedAt: status.connectedAt,
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load WordPress status.' }, 500)
  }
}

async function handleConnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WordPressRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const body = await req.json() as { base_url?: string; username?: string; app_password?: string }
    if (!body.base_url || !body.username || !body.app_password) {
      return deps.sendJson({ error: 'base_url, username, and app_password are required.' }, 400)
    }
    const baseUrl = body.base_url.replace(/\/+$/, '')
    const saveCredentials = deps.saveCredentials ?? saveWordPressCredentials
    await saveCredentials(auth.workspace.client, {
      base_url: baseUrl,
      username: body.username,
      app_password: body.app_password,
      scopes: ['read', 'write'],
    })
    const getStatus = deps.getConnectionStatus ?? getWordPressConnectionStatus
    const status = await getStatus(auth.workspace.client)
    if (!status.connected) {
      deps.logIntegrationAudit(auth.workspace.client, 'wordpress', 'connect.failed', {
        reason: 'authentication_failed',
        baseUrl,
      })
      return deps.sendJson({ error: 'Credentials saved but authentication failed. Check username and app password.' }, 401)
    }
    deps.logIntegrationAudit(auth.workspace.client, 'wordpress', 'connect.succeeded', {
      account: status.siteName ?? status.baseUrl ?? null,
      baseUrl: status.baseUrl ?? null,
    })
    return deps.sendJson({ connected: true, account: status.siteName ?? status.baseUrl })
  } catch (err) {
    deps.logIntegrationAudit(auth.workspace.client, 'wordpress', 'connect.failed', {
      reason: err instanceof Error ? err.message : 'Failed to save WordPress credentials.',
    })
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to save WordPress credentials.' }, 500)
  }
}

async function handleDisconnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WordPressRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const deleteCredentials = deps.deleteCredentials ?? deleteWordPressCredentials
  const removed = await deleteCredentials(auth.workspace.client)
  deps.logIntegrationAudit(auth.workspace.client, 'wordpress', 'disconnect', { removed })
  return deps.sendJson({ disconnected: removed })
}

async function handleAudit(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: WordPressRouteDeps,
): Promise<Response> {
  const maxUrls = Number(url.searchParams.get('maxUrls') ?? '100')
  try {
    const auditSchema = deps.auditSchema ?? auditSchemaAcrossSite
    const { rows, duplicates, scanned } = await auditSchema(auth.workspace.client, { maxUrls })
    return deps.sendJson({ scanned, duplicates, totalRows: rows.length })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Audit failed.' }, 500)
  }
}

async function handlePages(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: WordPressRouteDeps,
): Promise<Response> {
  const type = (url.searchParams.get('type') === 'posts' ? 'posts' : 'pages') as 'pages' | 'posts'
  const perPage = Number(url.searchParams.get('perPage') ?? '50')
  try {
    const listPages = deps.listPages ?? listWordPressPages
    const pages = await listPages(auth.workspace.client, { type, perPage })
    return deps.sendJson({ pages })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to list pages.' }, 500)
  }
}
