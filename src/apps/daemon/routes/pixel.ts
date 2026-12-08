import { normalizeWorkspaceClientName } from '../../../core/auth/workspaces.js'
import {
  normalizePixelEvent,
  pixelEventStoreAvailable,
  pixelStatusForClient,
  savePixelEvents,
  type PixelClientStatus,
  type PixelEventInsert,
} from '../../../core/storage/postgres/pixelEvents.js'
import { isPixelClientEnforcementEnabled } from '../../../shared/config/featureFlags.js'
import { getPublicUrl } from '../../../shared/config/deployment.js'
import { resolveWorkspaceInfo } from './widgetChat.js'

// Public ingest for the first-party behavioral pixel (nxflo-pixel.js).
// POST /api/pixel/events — {client, events: [...]} batch, cross-origin from
// client sites, no credentials. Writes are fire-and-forget into
// nxflo_pixel_events: telemetry must never slow down or fail a client page,
// so the response is 202 as soon as the batch parses.

type JsonResponse = (data: unknown, status?: number) => Response
type CorsJsonResponse = (req: Request, data: unknown, status?: number) => Response
type LogLevel = 'info' | 'warn' | 'error'

const PIXEL_EVENTS_ROUTE = '/api/pixel/events'
const PIXEL_STATUS_ROUTE = '/api/pixel/status'
const MAX_EVENTS_PER_BATCH = 50
const MAX_BODY_BYTES = 256 * 1024
const RATE_MAX_PER_MIN = 600
const CLIENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

type PixelAuthContext = { workspace: { client: string } }

export interface PixelRouteDeps {
  sendJson: JsonResponse
  sendCorsJson: CorsJsonResponse
  corsPreflight: (req: Request) => Response
  requestIp: (req: Request) => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  runBackgroundTask?: (task: Promise<void>) => void
  saveEvents?: (rows: PixelEventInsert[]) => Promise<number>
  getWorkspaceAuthContext?: (req: Request) => Promise<PixelAuthContext | null>
  unauthorized?: () => Response
  publicUrl?: string
  clientExists?: (client: string) => Promise<boolean>
  statusForClient?: (client: string) => Promise<PixelClientStatus>
}

export function isPixelRoute(pathname: string): boolean {
  return pathname === PIXEL_EVENTS_ROUTE || pathname === PIXEL_STATUS_ROUTE
}

/** Existence check for the public ingest path. Reuses the widget routes'
 *  bounded per-instance workspace cache (60s TTL) — slug-spraying cannot grow
 *  it. Note: workspace slugs never contain underscores (the normalizer strips
 *  them), so an underscore client can only pass while enforcement is off. */
async function defaultClientExists(client: string): Promise<boolean> {
  const key = normalizeWorkspaceClientName(client)
  if (!key) return false
  const info = await resolveWorkspaceInfo(key)
  return info.exists
}

/** The Settings → Tracking panel's install snippet, server-built like the
 *  widget's embedSnippet so docs/UI can never drift from the real contract. */
export function buildPixelSnippet(publicUrl: string | undefined, client: string): string {
  const origin = (publicUrl || getPublicUrl()).replace(/\/$/, '')
  return `<script async src="${origin}/nxflo-pixel.js" data-client="${client}"></script>`
}

async function handlePixelStatus(req: Request, deps: PixelRouteDeps): Promise<Response> {
  if (req.method !== 'GET') return deps.sendJson({ error: 'Method not allowed' }, 405)
  if (!deps.getWorkspaceAuthContext || !deps.unauthorized) return deps.sendJson({ error: 'Not found' }, 404)
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  const client = auth.workspace.client
  const fetchStatus = deps.statusForClient ?? pixelStatusForClient
  let status: PixelClientStatus = { lastEventAt: null, events24h: 0, visitors24h: 0, formSubmits24h: 0 }
  try {
    status = await fetchStatus(client)
  } catch (err) {
    deps.logEvent('warn', 'pixel_status_failed', {
      client,
      error: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
    })
  }
  return deps.sendJson({ client, snippet: buildPixelSnippet(deps.publicUrl, client), status })
}

export async function handlePixelRoute(
  pathname: string,
  req: Request,
  deps: PixelRouteDeps,
): Promise<Response | null> {
  if (!isPixelRoute(pathname)) return null
  if (pathname === PIXEL_STATUS_ROUTE) return handlePixelStatus(req, deps)
  if (req.method === 'OPTIONS') return deps.corsPreflight(req)
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  const ip = deps.requestIp(req)
  if (deps.isRateLimited(`pixel:${ip}`, RATE_MAX_PER_MIN)) {
    deps.logEvent('warn', 'pixel_rate_limited', { ip })
    return deps.sendCorsJson(req, { error: 'Too many requests.' }, 429)
  }

  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > MAX_BODY_BYTES) {
    return deps.sendCorsJson(req, { error: 'Batch too large.' }, 413)
  }

  // Parse the body as JSON regardless of the declared Content-Type. The SDK deliberately sends
  // text/plain (CORS-safelisted, so unload-time sendBeacon needs no preflight — see nxflo-pixel.js
  // flush()); older SDKs send application/json. Both must land here.
  let body: unknown
  try {
    body = JSON.parse(await req.text())
  } catch {
    return deps.sendCorsJson(req, { error: 'Invalid JSON body.' }, 400)
  }

  const parsed = parsePixelBatch(body)
  if (!parsed) return deps.sendCorsJson(req, { error: 'client and events[] required.' }, 400)

  // No store, nothing to keep: answer the SDK and skip the lookup and the save.
  const save = deps.saveEvents ?? (pixelEventStoreAvailable() ? savePixelEvents : null)
  if (!save) return deps.sendCorsJson(req, { ok: true, accepted: 0 }, 202)

  // Validate the slug against real workspaces. Fail-open on lookup errors —
  // telemetry must never die on a DB blip — and reject only behind the
  // enforcement flag, so field slugs without a workspace yet keep flowing.
  let known = true
  try {
    known = await (deps.clientExists ?? defaultClientExists)(parsed.client)
  } catch { /* fail-open */ }
  if (!known) {
    deps.logEvent('warn', 'pixel_unknown_client', { client: parsed.client, ip })
    if (isPixelClientEnforcementEnabled()) {
      return deps.sendCorsJson(req, { error: 'Unknown client.' }, 403)
    }
  }

  const userAgent = req.headers.get('user-agent')
  const rows: PixelEventInsert[] = []
  for (const raw of parsed.events.slice(0, MAX_EVENTS_PER_BATCH)) {
    const row = normalizePixelEvent(raw, { client: parsed.client, ip, userAgent })
    if (row) rows.push(row)
  }
  if (rows.length === 0) return deps.sendCorsJson(req, { error: 'No valid events.' }, 400)

  const write = save(rows)
    .then((inserted) => {
      if (inserted < rows.length) {
        deps.logEvent('info', 'pixel_events_deduped', {
          client: parsed.client,
          sent: rows.length,
          inserted,
        })
      }
    })
    .catch((err) => {
      deps.logEvent('error', 'pixel_events_save_failed', {
        client: parsed.client,
        count: rows.length,
        error: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
      })
    })
  if (deps.runBackgroundTask) deps.runBackgroundTask(write)
  else void write

  return deps.sendCorsJson(req, { ok: true, accepted: rows.length }, 202)
}

export function parsePixelBatch(body: unknown): { client: string; events: unknown[] } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  const client = typeof record.client === 'string' ? record.client.trim().toLowerCase() : ''
  if (!CLIENT_RE.test(client)) return null
  if (!Array.isArray(record.events) || record.events.length === 0) return null
  return { client, events: record.events }
}
