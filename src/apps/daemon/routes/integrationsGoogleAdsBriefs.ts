import { existsSync } from 'fs'
import { readFile, readdir } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import {
  applyAdsBrief,
  type AdsBrief,
  type BriefProgressEvent,
} from '../../../core/integrations/googleAdsOrchestrator.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface GoogleAdsBriefRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  withHeaders: (res: Response) => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
}

interface AdsBriefSummary {
  briefId: string
  client: string
  customerId: string
  campaignCount: number
  campaignNames: string[]
  adGroupCount: number
  keywordCount: number
  adCount: number
  fileName: string
}

export const GOOGLE_ADS_BRIEF_DETAIL_ROUTE = /^\/api\/integrations\/google-ads\/briefs\/[a-z0-9_\-]+$/
export const GOOGLE_ADS_BRIEF_APPLY_ROUTE = /^\/api\/integrations\/google-ads\/briefs\/[a-z0-9_\-]+\/apply$/

const BRIEFS_DIR = findBriefsDir()

export function isGoogleAdsBriefRoute(pathname: string): boolean {
  return pathname === '/api/integrations/google-ads/briefs'
    || GOOGLE_ADS_BRIEF_DETAIL_ROUTE.test(pathname)
    || GOOGLE_ADS_BRIEF_APPLY_ROUTE.test(pathname)
}

export async function handleGoogleAdsBriefRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: GoogleAdsBriefRouteDeps,
): Promise<Response | null> {
  if (!isGoogleAdsBriefRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/google-ads/briefs' && req.method === 'GET') {
    const summaries = await listAdsBriefsForClient(auth.workspace.client)
    return deps.sendJson({ briefs: summaries })
  }

  if (GOOGLE_ADS_BRIEF_DETAIL_ROUTE.test(pathname) && req.method === 'GET') {
    return handleDetail(pathname, auth, deps)
  }

  if (GOOGLE_ADS_BRIEF_APPLY_ROUTE.test(pathname) && req.method === 'POST') {
    return handleApply(pathname, req, url, auth, deps)
  }

  return null
}

async function handleDetail(
  pathname: string,
  auth: WorkspaceAuthContext,
  deps: GoogleAdsBriefRouteDeps,
): Promise<Response> {
  const briefId = pathname.split('/')[5]!
  const brief = await loadAdsBriefForClient(briefId, auth.workspace.client)
  if (!brief) return deps.sendJson({ error: 'Brief not found' }, 404)
  return deps.sendJson({ brief })
}

async function handleApply(
  pathname: string,
  req: Request,
  url: URL,
  auth: WorkspaceAuthContext,
  deps: GoogleAdsBriefRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const briefId = pathname.split('/')[5]!
  const brief = await loadAdsBriefForClient(briefId, auth.workspace.client)
  if (!brief) return deps.sendJson({ error: 'Brief not found' }, 404)

  const dryRun = (url.searchParams.get('dryRun') ?? '1') !== '0'
  const confirm = url.searchParams.get('confirm') === '1'
  if (!dryRun && !confirm) {
    return deps.sendJson({ error: 'Live apply requires confirm=1' }, 400)
  }

  return deps.withHeaders(new Response(createApplyStream(brief, dryRun), {
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  }))
}

function createApplyStream(brief: AdsBrief, dryRun: boolean): ReadableStream<Uint8Array> {
  let alive = true
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      const push = (event: BriefProgressEvent | { kind: 'error'; step: string; error: string }) => {
        if (!alive) return
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        } catch {
          alive = false
        }
      }

      void applyAdsBrief(brief, {
        dryRun,
        onProgress: (event: BriefProgressEvent) => push(event),
      }).catch((err: unknown) => {
        push({ kind: 'error', step: 'apply', error: err instanceof Error ? err.message : String(err) })
      }).finally(() => {
        try {
          controller.close()
        } catch {
          // Ignore stream close races after client cancellation.
        }
        alive = false
      })
    },
    cancel() {
      alive = false
    },
  })
}

function findBriefsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return join(dir, 'briefs')
    dir = dirname(dir)
  }
  return join(process.cwd(), 'briefs')
}

function isAdsBrief(value: unknown): value is AdsBrief {
  if (!value || typeof value !== 'object') return false
  const brief = value as Record<string, unknown>
  return typeof brief.brief_id === 'string'
    && typeof brief.client === 'string'
    && typeof brief.customer_id === 'string'
    && Array.isArray(brief.campaigns)
}

function summarizeBrief(brief: AdsBrief, fileName: string): AdsBriefSummary {
  let adGroupCount = 0
  let keywordCount = 0
  let adCount = 0
  for (const campaign of brief.campaigns) {
    adGroupCount += campaign.ad_groups.length
    for (const adGroup of campaign.ad_groups) {
      keywordCount += adGroup.keywords.length
      adCount += adGroup.ads.length
    }
  }
  return {
    briefId: brief.brief_id,
    client: brief.client,
    customerId: brief.customer_id,
    campaignCount: brief.campaigns.length,
    campaignNames: brief.campaigns.map(campaign => campaign.name),
    adGroupCount,
    keywordCount,
    adCount,
    fileName,
  }
}

async function listAdsBriefsForClient(client: string): Promise<AdsBriefSummary[]> {
  if (!existsSync(BRIEFS_DIR)) return []
  const entries = await readdir(BRIEFS_DIR)
  const summaries: AdsBriefSummary[] = []
  for (const fileName of entries) {
    if (!fileName.endsWith('.json')) continue
    try {
      const raw = await readFile(join(BRIEFS_DIR, fileName), 'utf-8')
      const parsed: unknown = JSON.parse(raw)
      if (!isAdsBrief(parsed)) continue
      if (parsed.client !== client) continue
      summaries.push(summarizeBrief(parsed, fileName))
    } catch {
      // Skip unreadable or malformed brief files.
    }
  }
  return summaries
}

async function loadAdsBriefForClient(briefId: string, client: string): Promise<AdsBrief | null> {
  if (!/^[a-z0-9_\-]+$/i.test(briefId)) return null
  const filePath = join(BRIEFS_DIR, `${briefId}.json`)
  if (!existsSync(filePath)) return null
  try {
    const raw = await readFile(filePath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (!isAdsBrief(parsed)) return null
    if (parsed.client !== client) return null
    if (parsed.brief_id !== briefId) return null
    return parsed
  } catch {
    return null
  }
}
