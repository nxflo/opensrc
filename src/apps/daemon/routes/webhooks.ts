import { createHash, timingSafeEqual } from 'crypto'
import type { WebhookConfig } from '../../../core/integrations/webhooks.js'

function hashTokenForLog(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}
import {
  leadDispositionFromUnknownWebhook,
  sanitizeLeadDispositionInput,
  sanitizeUnknownWebhookLeadPayload,
  upsertCrmFromLeadDisposition,
  upsertSanitizedLeadDisposition,
  type LeadDispositionRow,
  type SanitizedLeadDispositionInput,
} from '../../../core/storage/postgresStorage.js'

type JsonResponse = (data: unknown, status?: number) => Response
type LogLevel = 'info' | 'warn' | 'error'

interface PublicWebhookDeps {
  sendJson: JsonResponse
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  getMetaWebhookVerifyToken: () => string
}

interface WebhookDeps {
  listClients: () => Promise<string[]>
  validateInboundWebhook: (client: string, webhookId: string, secret: string) => Promise<WebhookConfig | null>
  dispatchWebhookWorkflows: (webhookId: string, client: string, payload: Record<string, unknown>) => void
  upsertLeadDisposition?: (input: SanitizedLeadDispositionInput) => Promise<LeadDispositionRow | null>
  upsertCrmFromLeadDisposition?: (row: LeadDispositionRow) => Promise<unknown>
  sendJson: JsonResponse
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
}

const META_WEBHOOK_ROUTE = '/api/webhooks/meta'
const NOTION_WEBHOOK_ROUTE = '/api/webhooks/notion'
const PUBLIC_WEBHOOK_ROUTES = new Set([META_WEBHOOK_ROUTE, NOTION_WEBHOOK_ROUTE])
const WEBHOOK_ROUTE_RE = /^\/api\/webhooks\/([a-z0-9-]+)$/

export function isPublicWebhookRoute(pathname: string): boolean {
  return PUBLIC_WEBHOOK_ROUTES.has(pathname)
}

export async function handlePublicWebhookRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: PublicWebhookDeps,
): Promise<Response | null> {
  if (pathname === META_WEBHOOK_ROUTE) return handleMetaWebhook(req, url, deps)
  if (pathname === NOTION_WEBHOOK_ROUTE && req.method === 'POST') return handleNotionWebhook(req, deps)
  return null
}

export async function handleInboundWebhookRoute(
  pathname: string,
  req: Request,
  deps: WebhookDeps,
): Promise<Response | null> {
  const webhookMatch = pathname.match(WEBHOOK_ROUTE_RE)
  if (!webhookMatch || req.method !== 'POST') return null

  const webhookId = webhookMatch[1]
  const secret = req.headers.get('x-webhook-secret') ?? ''
  if (!secret.trim()) return deps.sendJson({ error: 'Webhook secret required' }, 401)

  const clients = await deps.listClients()
  for (const client of clients) {
    // Tenant boundary: validateInboundWebhook binds this webhook id + secret
    // to exactly one stored workspace webhook config before we persist data.
    const webhook = await deps.validateInboundWebhook(client, webhookId, secret)
    if (!webhook) continue

    let body: Record<string, unknown> = {}
    try { body = await req.json() as Record<string, unknown> } catch { /* empty body is ok */ }

    deps.logEvent('info', 'webhook_inbound', {
      webhook: webhook.name,
      webhookId,
      client,
      payloadPreview: JSON.stringify(body).slice(0, 200),
    })

    // Convert arbitrary webhook JSON into a bounded scalar-only form map
    // before any value can reach the lead-disposition JSONB columns.
    const leadPayload = sanitizeUnknownWebhookLeadPayload(body)
    const leadDisposition = leadDispositionFromUnknownWebhook(client, webhookId, leadPayload)
    if (leadDisposition) {
      void saveWebhookLeadDisposition(webhookId, client, leadDisposition, deps)
    }

    deps.dispatchWebhookWorkflows(webhookId, client, body)

    return deps.sendJson({ ok: true, webhookId, received: true })
  }

  return deps.sendJson({ error: 'Invalid webhook ID or secret' }, 401)
}

async function saveWebhookLeadDisposition(
  webhookId: string,
  client: string,
  leadDisposition: ReturnType<typeof leadDispositionFromUnknownWebhook>,
  deps: WebhookDeps,
): Promise<void> {
  if (!leadDisposition) return
  try {
    const upsert = deps.upsertLeadDisposition ?? upsertSanitizedLeadDisposition
    const row = await upsert(sanitizeLeadDispositionInput(leadDisposition))
    deps.logEvent('info', 'webhook_lead_disposition_saved', {
      webhookId,
      client,
      dispositionId: row?.id,
    })
    if (!row) return
    await mirrorWebhookLeadToCrm(row, webhookId, deps)
  } catch (err) {
    deps.logEvent('error', 'webhook_lead_disposition_failed', {
      webhookId,
      client,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

async function mirrorWebhookLeadToCrm(
  row: LeadDispositionRow,
  webhookId: string,
  deps: WebhookDeps,
): Promise<void> {
  const mirror = deps.upsertCrmFromLeadDisposition ?? upsertCrmFromLeadDisposition
  await mirror(row)
  deps.logEvent('info', 'webhook_crm_mirrored', {
    webhookId,
    client: row.client,
    dispositionId: row.id,
    sourceId: row.sourceId,
  })
}

async function handleMetaWebhook(
  req: Request,
  url: URL,
  deps: PublicWebhookDeps,
): Promise<Response | null> {
  if (req.method === 'GET') return verifyMetaWebhook(url, deps)
  if (req.method === 'POST') return recordMetaWebhookEvent(req, deps)
  return null
}

function verifyMetaWebhook(url: URL, deps: PublicWebhookDeps): Response {
  const mode = url.searchParams.get('hub.mode')
  const token = url.searchParams.get('hub.verify_token') ?? ''
  const challenge = url.searchParams.get('hub.challenge') ?? ''
  if (mode === 'subscribe' && webhookTokenMatches(token, deps.getMetaWebhookVerifyToken())) {
    deps.logEvent('info', 'meta_webhook_verify', { challenge: challenge.slice(0, 100) })
    return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return deps.sendJson({ error: 'Verification failed' }, 403)
}

async function recordMetaWebhookEvent(
  req: Request,
  deps: PublicWebhookDeps,
): Promise<Response> {
  const body = await readRecordJson(req)
  if (!body) return deps.sendJson({ error: 'Invalid payload' }, 400)

  deps.logEvent('info', 'meta_webhook_event', {
    object: body.object,
    payloadPreview: JSON.stringify(body).slice(0, 500),
  })
  return deps.sendJson({ ok: true })
}

async function handleNotionWebhook(
  req: Request,
  deps: PublicWebhookDeps,
): Promise<Response> {
  const body = await readRecordJson(req)
  if (!body) return deps.sendJson({ error: 'Invalid payload' }, 400)

  if (typeof body.verification_token === 'string') {
    // Notion's verification_token is the long-lived shared secret used to
    // authenticate subsequent webhook deliveries. Logging it plaintext means
    // anyone with logging.viewer on the GCP project can recover it and forge
    // webhooks. Log presence + length + a SHA-256[:16] fingerprint instead
    // (matches the pattern used in errorLog.ts for workspace-token attribution).
    deps.logEvent('info', 'notion_webhook_verify', {
      tokenPresent: true,
      tokenLength: body.verification_token.length,
      tokenHashPrefix: hashTokenForLog(body.verification_token),
    })
    return deps.sendJson({ verification_token: body.verification_token })
  }

  if (body.type === 'url_verification' && typeof body.challenge === 'string') {
    // Challenge is one-shot in standard Notion flows but treat it like a
    // shared secret for symmetry — anything that authenticates the endpoint
    // should not land in logs.
    deps.logEvent('info', 'notion_webhook_verify', {
      challengePresent: true,
      challengeLength: body.challenge.length,
    })
    return deps.sendJson({ challenge: body.challenge })
  }

  deps.logEvent('info', 'notion_webhook_event', {
    type: body.type,
    payloadPreview: JSON.stringify(body).slice(0, 300),
  })
  return deps.sendJson({ ok: true })
}

async function readRecordJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    return await req.json() as Record<string, unknown>
  } catch {
    return null
  }
}

function webhookTokenMatches(token: string, expected: string): boolean {
  if (expected.length === 0) return false
  const tokenBuf = Buffer.from(token)
  const expectedBuf = Buffer.from(expected)
  return tokenBuf.length === expectedBuf.length && timingSafeEqual(tokenBuf, expectedBuf)
}
