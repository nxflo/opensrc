import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { hashKnowledgeKey, KNOWLEDGE_KEY_HEADER } from '../src/core/knowledge/apiKeys.js'

// mock.module is process-global; capture the real module and restore in afterAll.
const actualRetrieval = { ...(await import('../src/core/knowledge/retrieval.js')) }
let retrieveCalls: Array<{ namespaces: string[]; query: string; topK: number }> = []
let retrieveFails = false
mock.module('../src/core/knowledge/retrieval.js', () => ({
  ...actualRetrieval,
  retrieveKnowledge: async (namespaces: string[], query: string, topK: number) => {
    retrieveCalls.push({ namespaces, query, topK })
    if (retrieveFails) throw new Error('embedding down')
    return namespaces.map((ns) => ({ namespace: ns, id: `${ns}-1`, score: 0.7, source: `${ns}/doc.md`, section: 'A', text: 'hello' }))
  },
}))
const ENV_KEYS = ['NXFLO_KNOWLEDGE_ENDPOINT', 'NXFLO_KNOWLEDGE_API_KEYS'] as const
const originalEnv = new Map(ENV_KEYS.map((k) => [k, process.env[k]]))
afterAll(() => {
  mock.module('../src/core/knowledge/retrieval.js', () => actualRetrieval)
  for (const k of ENV_KEYS) {
    const v = originalEnv.get(k)
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const { handleKnowledgeRetrieveRoute, KNOWLEDGE_RETRIEVE_ROUTE } = await import('../src/apps/daemon/routes/knowledge.js')

const KEY = `nxk_${'1'.repeat(64)}`
let rateLimited = false
const ip = '203.0.113.7'
const logged: Array<{ level: string; event: string; details?: Record<string, unknown> }> = []
const deps = {
  sendJson: (data: unknown, status = 200) => Response.json(data, { status }),
  requestIp: () => ip,
  isRateLimited: () => rateLimited,
  logEvent: (level: string, event: string, details?: Record<string, unknown>) => { logged.push({ level, event, details }) },
}

interface CallInit { key?: string | null; method?: string; raw?: string; contentLength?: string | null }
function call(body: unknown, init: CallInit = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (init.key !== null) headers[KNOWLEDGE_KEY_HEADER] = init.key ?? KEY
  const method = init.method ?? 'POST'
  const payload = method === 'POST' ? (init.raw ?? JSON.stringify(body)) : undefined
  // Real callers always send Content-Length; the route requires it. Tests set it explicitly.
  if (payload !== undefined && init.contentLength !== null) headers['content-length'] = init.contentLength ?? String(Buffer.byteLength(payload))
  const req = new Request(`http://test${KNOWLEDGE_RETRIEVE_ROUTE}`, { method, headers, body: payload })
  return handleKnowledgeRetrieveRoute(KNOWLEDGE_RETRIEVE_ROUTE, req, deps)
}

describe('POST /api/knowledge/retrieve', () => {
  beforeEach(() => {
    process.env.NXFLO_KNOWLEDGE_ENDPOINT = '1'
    process.env.NXFLO_KNOWLEDGE_API_KEYS = JSON.stringify({ [hashKnowledgeKey(KEY)]: 'acme-plumbing' })
    retrieveCalls = []; retrieveFails = false; rateLimited = false; logged.length = 0
  })

  test('other paths fall through with null', async () => {
    const req = new Request('http://test/api/other', { method: 'POST' })
    expect(await handleKnowledgeRetrieveRoute('/api/other', req, deps)).toBeNull()
  })

  test('404 when the flag is off, even with a valid key', async () => {
    process.env.NXFLO_KNOWLEDGE_ENDPOINT = '0'
    expect((await call({ query: 'competitor brand negatives' }))?.status).toBe(404)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('404 when the key map is empty (endpoint closed), regardless of method or key', async () => {
    process.env.NXFLO_KNOWLEDGE_API_KEYS = ''
    expect((await call({ query: 'anything here' }))?.status).toBe(404)
    expect((await call(null, { method: 'GET' }))?.status).toBe(404)
  })

  test('405 for GET', async () => {
    expect((await call(null, { method: 'GET' }))?.status).toBe(405)
  })

  test('401 for missing, malformed and unknown keys — and nothing is retrieved', async () => {
    expect((await call({ query: 'anything here' }, { key: null }))?.status).toBe(401)
    expect((await call({ query: 'anything here' }, { key: 'nope' }))?.status).toBe(401)
    expect((await call({ query: 'anything here' }, { key: `nxk_${'2'.repeat(64)}` }))?.status).toBe(401)
    expect(retrieveCalls).toHaveLength(0)
    expect(logged.filter((l) => l.event === 'knowledge_auth_failed')).toHaveLength(3)
  })

  test('a key mapped to the founder workspace slug is rejected outright', async () => {
    process.env.NXFLO_KNOWLEDGE_API_KEYS = JSON.stringify({ [hashKnowledgeKey(KEY)]: 'nxflo' })
    // The only entry is filtered out → map empty → endpoint closed.
    expect((await call({ query: 'founder pricing notes' }))?.status).toBe(404)
    process.env.NXFLO_KNOWLEDGE_API_KEYS = JSON.stringify({ [hashKnowledgeKey(KEY)]: 'nxflo', [hashKnowledgeKey(`nxk_${'3'.repeat(64)}`)]: 'acme-plumbing' })
    expect((await call({ query: 'founder pricing notes' }))?.status).toBe(401)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('scopes to doctrine + client namespace only, never vault, and returns structured hits', async () => {
    const res = await call({ query: 'how to fence competitor brand queries', topK: 3 })
    expect(res?.status).toBe(200)
    const body = await res!.json() as { client: string; namespaces: string[]; count: number; results: Array<{ namespace: string }> }
    expect(body.client).toBe('acme-plumbing')
    expect(body.namespaces).toEqual(['doctrine', 'client-acme-plumbing'])
    expect(body.count).toBe(2)
    expect(body.results.map((r) => r.namespace)).toEqual(['doctrine', 'client-acme-plumbing'])
    expect(retrieveCalls[0]).toEqual({ namespaces: ['doctrine', 'client-acme-plumbing'], query: 'how to fence competitor brand queries', topK: 3 })
    expect(logged.some((l) => l.event === 'knowledge_retrieve' && l.details?.client === 'acme-plumbing')).toBe(true)
  })

  test('411 without Content-Length (chunked bodies are refused before reading)', async () => {
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ query: 'streamed body here' }))); c.close() } })
    const req = new Request(`http://test${KNOWLEDGE_RETRIEVE_ROUTE}`, {
      method: 'POST', headers: { 'content-type': 'application/json', [KNOWLEDGE_KEY_HEADER]: KEY }, body: stream,
    })
    const res = await handleKnowledgeRetrieveRoute(KNOWLEDGE_RETRIEVE_ROUTE, req, deps)
    expect(res?.status).toBe(411)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('413 from the declared Content-Length before the body is read, and from the real byte count after', async () => {
    expect((await call({ query: 'short but valid' }, { contentLength: '9000' }))?.status).toBe(413)
    expect((await call({ query: 'x'.repeat(9000) }))?.status).toBe(413)
    // multi-byte text: 3,000 3-byte chars = 9,000 bytes even though .length is 3,000
    expect((await call({ query: '€'.repeat(3000) }, { contentLength: '100' }))?.status).toBe(413)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('validates the body', async () => {
    expect((await call(null, { raw: '{not json' }))?.status).toBe(400)
    expect((await call({ query: 'ab' }))?.status).toBe(400)
    expect((await call({ query: 'x'.repeat(2001) }))?.status).toBe(400)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('clamps topK', async () => {
    await call({ query: 'clamp me please', topK: 99 })
    expect(retrieveCalls[0]?.topK).toBe(10)
  })

  test('429 when rate limited', async () => {
    rateLimited = true
    expect((await call({ query: 'anything here' }))?.status).toBe(429)
    expect(retrieveCalls).toHaveLength(0)
  })

  test('503 when retrieval fails, without leaking internals', async () => {
    retrieveFails = true
    const res = await call({ query: 'anything here' })
    expect(res?.status).toBe(503)
    expect(await res!.json()).toEqual({ error: 'Retrieval unavailable' })
  })
})
