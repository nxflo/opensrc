/**
 * knowledge.ts — POST /api/knowledge/retrieve: the Lane A retrieval endpoint.
 *
 * Client-owned agents (Bedrock, in the client's AWS account) call this with a per-client
 * key to read the nxflo knowledge index. The key resolves to a client slug server-side
 * (sha256 map from NXFLO_KNOWLEDGE_API_KEYS, constant-time compare) and the namespaces
 * are derived from that slug by src/core/knowledge/retrieval.ts with founder=false, so a
 * key can reach `doctrine` + `client-<slug>` and never `vault` or another client.
 *
 * Off by default (NXFLO_KNOWLEDGE_ENDPOINT). Read-only. No CORS: callers are servers.
 */
import { isKnowledgeEndpointEnabled } from '../../../shared/config/featureFlags.js'
import { KNOWLEDGE_KEY_HEADER, loadKnowledgeKeyMap, resolveKnowledgeClient } from '../../../core/knowledge/apiKeys.js'
import { clampTopK, namespacesFor, retrieveKnowledge } from '../../../core/knowledge/retrieval.js'

type LogLevel = 'info' | 'warn' | 'error'

export interface KnowledgeRouteDeps {
  sendJson: (data: unknown, status?: number) => Response
  requestIp: (req: Request) => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
}

export const KNOWLEDGE_RETRIEVE_ROUTE = '/api/knowledge/retrieve'
export const KNOWLEDGE_MAX_BODY_BYTES = 8 * 1024
const MAX_QUERY_CHARS = 2000
const MIN_QUERY_CHARS = 3
const PER_IP_PER_MIN = 30
const PER_CLIENT_PER_MIN = 60

export function isKnowledgeRetrieveRoute(pathname: string): boolean {
  return pathname === KNOWLEDGE_RETRIEVE_ROUTE
}

export async function handleKnowledgeRetrieveRoute(
  pathname: string,
  req: Request,
  deps: KnowledgeRouteDeps,
): Promise<Response | null> {
  if (!isKnowledgeRetrieveRoute(pathname)) return null
  if (!isKnowledgeEndpointEnabled()) return deps.sendJson({ error: 'Not found' }, 404)
  // Flag on but no keys bound = the endpoint is closed, not merely unauthorized.
  const keyMap = loadKnowledgeKeyMap()
  if (keyMap.size === 0) return deps.sendJson({ error: 'Not found' }, 404)
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  const ip = deps.requestIp(req)
  if (deps.isRateLimited(`knowledge-ip:${ip}`, PER_IP_PER_MIN)) {
    return deps.sendJson({ error: 'Too many requests' }, 429)
  }

  const client = resolveKnowledgeClient(req.headers.get(KNOWLEDGE_KEY_HEADER), keyMap)
  if (!client) {
    deps.logEvent('warn', 'knowledge_auth_failed', { ip })
    return deps.sendJson({ error: 'Unauthorized' }, 401)
  }
  if (deps.isRateLimited(`knowledge:${client}`, PER_CLIENT_PER_MIN)) {
    return deps.sendJson({ error: 'Too many requests' }, 429)
  }

  // Both real callers (the forwarder Lambda, the smoke script) send a fixed-length JSON body.
  // Requiring Content-Length lets us refuse oversize bodies BEFORE buffering them — a chunked
  // request would otherwise be read in full first (Bun's maxRequestBodySize does not cover it).
  const declaredHeader = req.headers.get('content-length')
  if (declaredHeader === null || !/^\d{1,7}$/.test(declaredHeader)) {
    return deps.sendJson({ error: 'Content-Length required' }, 411)
  }
  if (Number(declaredHeader) > KNOWLEDGE_MAX_BODY_BYTES) {
    return deps.sendJson({ error: 'Payload too large' }, 413)
  }
  const raw = await req.text()
  if (Buffer.byteLength(raw, 'utf8') > KNOWLEDGE_MAX_BODY_BYTES) {
    return deps.sendJson({ error: 'Payload too large' }, 413)
  }

  let body: { query?: unknown; topK?: unknown }
  try {
    body = JSON.parse(raw) as { query?: unknown; topK?: unknown }
  } catch {
    return deps.sendJson({ error: 'Body must be JSON' }, 400)
  }
  const query = typeof body?.query === 'string' ? body.query.trim() : ''
  if (query.length < MIN_QUERY_CHARS || query.length > MAX_QUERY_CHARS) {
    return deps.sendJson({ error: `query must be ${MIN_QUERY_CHARS}-${MAX_QUERY_CHARS} characters` }, 400)
  }
  const topK = clampTopK(typeof body.topK === 'number' ? body.topK : undefined)

  // founder=false unconditionally: an API key never unlocks the vault namespace.
  const namespaces = namespacesFor(client, 'all', false)
  const started = Date.now()
  try {
    const results = await retrieveKnowledge(namespaces, query, topK)
    deps.logEvent('info', 'knowledge_retrieve', { client, ip, count: results.length, ms: Date.now() - started })
    return deps.sendJson({ client, namespaces, count: results.length, results })
  } catch (err) {
    deps.logEvent('error', 'knowledge_retrieve_failed', { client, ip, error: err instanceof Error ? err.message : String(err) })
    return deps.sendJson({ error: 'Retrieval unavailable' }, 503)
  }
}
