/**
 * Pinecone client for the nxflo-knowledge RAG index (raw REST, no SDK).
 *
 * One serverless index (`nxflo-knowledge`, aws/us-east-1, 768-dim cosine —
 * the same vector space as embeddings.ts) tenanted by NAMESPACE:
 *   doctrine        — client-safe skill corpus (shared)
 *   vault           — founder/platform-only Obsidian vault content
 *   client-<slug>   — that client's own corpus
 * Namespace authorization is the caller's job (see tools/knowledge.ts) —
 * this module is transport only.
 *
 * API key: PINECONE_API_KEY env only. The key is never logged.
 */

const PINECONE_API_VERSION = '2025-01'
const CONTROL_PLANE = 'https://api.pinecone.io'
export const KNOWLEDGE_INDEX = process.env.PINECONE_INDEX ?? 'nxflo-knowledge'
export const KNOWLEDGE_DIMENSIONS = 768

let cachedKey: string | null = null
let cachedHost: string | null = null

function getApiKey(): string {
  if (cachedKey) return cachedKey
  const key = process.env.PINECONE_API_KEY?.trim()
  if (!key) throw new Error('PINECONE_API_KEY not set.')
  cachedKey = key
  return cachedKey
}

function headers(): Record<string, string> {
  return {
    'Api-Key': getApiKey(),
    'Content-Type': 'application/json',
    'X-Pinecone-API-Version': PINECONE_API_VERSION,
  }
}

async function controlFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${CONTROL_PLANE}${path}`, {
    ...init,
    headers: { ...headers(), ...(init?.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(20_000),
  })
}

/** Data-plane host for the knowledge index (cached per process). */
async function getIndexHost(): Promise<string> {
  if (cachedHost) return cachedHost
  const res = await controlFetch(`/indexes/${KNOWLEDGE_INDEX}`)
  if (!res.ok) {
    throw new Error(`Pinecone describe index failed: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
  }
  const data = await res.json() as { host?: string }
  if (!data.host) throw new Error('Pinecone describe index returned no host.')
  cachedHost = data.host
  return cachedHost
}

/** Create the serverless knowledge index if absent. Returns true if created. */
export async function ensureKnowledgeIndex(): Promise<boolean> {
  const probe = await controlFetch(`/indexes/${KNOWLEDGE_INDEX}`)
  if (probe.ok) return false
  if (probe.status !== 404) {
    throw new Error(`Pinecone index probe failed: HTTP ${probe.status}`)
  }
  const res = await controlFetch('/indexes', {
    method: 'POST',
    body: JSON.stringify({
      name: KNOWLEDGE_INDEX,
      dimension: KNOWLEDGE_DIMENSIONS,
      metric: 'cosine',
      spec: { serverless: { cloud: 'aws', region: 'us-east-1' } },
    }),
  })
  if (!res.ok) {
    throw new Error(`Pinecone create index failed: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`)
  }
  // A fresh serverless index rejects data-plane calls (401/404) until ready.
  for (let i = 0; i < 24; i++) {
    const probe2 = await controlFetch(`/indexes/${KNOWLEDGE_INDEX}`)
    if (probe2.ok) {
      const data = await probe2.json() as { status?: { ready?: boolean } }
      if (data.status?.ready) return true
    }
    await new Promise((r) => setTimeout(r, 5_000))
  }
  throw new Error('Pinecone index created but not ready after 120s')
}

export interface PineconeRecord {
  id: string
  values: number[]
  metadata?: Record<string, string | number | boolean | string[]>
}

export interface PineconeMatch {
  id: string
  score: number
  metadata?: Record<string, unknown>
}

async function dataFetch(path: string, body: unknown): Promise<Response> {
  const host = await getIndexHost()
  return fetch(`https://${host}${path}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
}

export async function upsertVectors(namespace: string, records: PineconeRecord[]): Promise<void> {
  for (let i = 0; i < records.length; i += 100) {
    const res = await dataFetch('/vectors/upsert', {
      namespace,
      vectors: records.slice(i, i + 100),
    })
    if (!res.ok) {
      throw new Error(`Pinecone upsert failed (ns=${namespace}): HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
    }
  }
}

export async function deleteVectors(namespace: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const res = await dataFetch('/vectors/delete', { namespace, ids })
  if (!res.ok) {
    throw new Error(`Pinecone delete failed (ns=${namespace}): HTTP ${res.status}`)
  }
}

/** List all vector ids in a namespace (paginated GET). */
export async function listVectorIds(namespace: string): Promise<string[]> {
  const host = await getIndexHost()
  const ids: string[] = []
  let token: string | undefined
  do {
    const qs = new URLSearchParams({ namespace, limit: '99' })
    if (token) qs.set('paginationToken', token)
    const res = await fetch(`https://${host}/vectors/list?${qs}`, {
      headers: headers(),
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) {
      if (res.status === 404) return [] // namespace doesn't exist yet
      throw new Error(`Pinecone list failed (ns=${namespace}): HTTP ${res.status}`)
    }
    const data = await res.json() as {
      vectors?: Array<{ id: string }>
      pagination?: { next?: string }
    }
    for (const v of data.vectors ?? []) ids.push(v.id)
    token = data.pagination?.next
  } while (token)
  return ids
}

export async function queryVectors(
  namespace: string,
  vector: number[],
  topK = 5,
  filter?: Record<string, unknown>,
): Promise<PineconeMatch[]> {
  const res = await dataFetch('/query', {
    namespace,
    vector,
    topK,
    includeMetadata: true,
    ...(filter ? { filter } : {}),
  })
  if (!res.ok) {
    throw new Error(`Pinecone query failed (ns=${namespace}): HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
  }
  const data = await res.json() as { matches?: PineconeMatch[] }
  return data.matches ?? []
}
