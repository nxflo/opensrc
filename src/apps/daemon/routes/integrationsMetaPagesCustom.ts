import {
  publishMetaContent,
  setActivePageId,
} from '../../../core/integrations/metaPages.js'
import type {
  MetaPagesConnectionStatus,
  PublishInput,
  PublishResult,
} from '../../../core/integrations/metaPages.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface MetaPagesCustomRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  setActivePageId?: (client: string, pageId: string) => Promise<MetaPagesConnectionStatus>
  publishContent?: (client: string, input: PublishInput) => Promise<PublishResult[]>
}

const META_PAGES_CUSTOM_ROUTES = new Set([
  '/api/integrations/meta-pages/active-page',
  '/api/integrations/meta-pages/publish',
])

export function isMetaPagesCustomRoute(pathname: string): boolean {
  return META_PAGES_CUSTOM_ROUTES.has(pathname)
}

export async function handleMetaPagesCustomRoute(
  pathname: string,
  req: Request,
  deps: MetaPagesCustomRouteDeps,
): Promise<Response | null> {
  if (!isMetaPagesCustomRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/meta-pages/active-page' && req.method === 'POST') {
    return handleActivePage(req, auth, deps)
  }

  if (pathname === '/api/integrations/meta-pages/publish' && req.method === 'POST') {
    return handlePublish(req, auth, deps)
  }

  return null
}

async function handleActivePage(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: MetaPagesCustomRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readRequiredJson<{ pageId?: string }>(req, deps)
  if (body instanceof Response) return body

  const pageId = body.pageId?.trim() ?? ''
  if (!pageId) return deps.sendJson({ error: 'pageId required' }, 400)
  try {
    const setActivePage = deps.setActivePageId ?? setActivePageId
    const status = await setActivePage(auth.workspace.client, pageId)
    return deps.sendJson(status)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to set active page.' }, 400)
  }
}

async function handlePublish(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: MetaPagesCustomRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readRequiredJson<{
    imageUrl?: string
    caption?: string
    targets?: Array<'facebook' | 'instagram'>
  }>(req, deps)
  if (body instanceof Response) return body

  const imageUrl = body.imageUrl?.trim() ?? ''
  const caption = body.caption?.trim() ?? ''
  const targets = Array.isArray(body.targets)
    ? body.targets.filter(target => target === 'facebook' || target === 'instagram')
    : []

  if (!imageUrl) return deps.sendJson({ error: 'imageUrl required' }, 400)
  if (!caption) return deps.sendJson({ error: 'caption required' }, 400)
  if (targets.length === 0) return deps.sendJson({ error: 'targets must include facebook and/or instagram' }, 400)

  try {
    const publishContent = deps.publishContent ?? publishMetaContent
    const results = await publishContent(auth.workspace.client, { imageUrl, caption, targets })
    return deps.sendJson({ ok: true, results })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to publish.' }, 400)
  }
}

async function readRequiredJson<T>(
  req: Request,
  deps: MetaPagesCustomRouteDeps,
): Promise<T | Response> {
  try {
    return await req.json() as T
  } catch {
    return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
  }
}
