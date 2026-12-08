/**
 * retrieval.ts — the one place that decides WHICH Pinecone namespaces a caller may read
 * and runs the query. Shared by the in-app `retrieve_knowledge` tool and the Lane A
 * retrieval endpoint (`POST /api/knowledge/retrieve`), so both surfaces enforce the
 * same rule:
 *
 *   every workspace / every client key:  doctrine + client-<slug>
 *   the nxflo founder workspace only:     + vault
 *
 * `vault` is never reachable through a client key — the endpoint passes `founder: false`
 * unconditionally. Read-only.
 */
import { generateEmbedding } from '../storage/embeddings.js'
import { queryVectors, type PineconeMatch } from '../storage/pinecone.js'

export const VAULT_WORKSPACES = new Set(['nxflo'])
export const MIN_SCORE = 0.25
export const DEFAULT_TOP_K = 4
export const MAX_TOP_K = 10

export type KnowledgeScope = 'doctrine' | 'client' | 'all'

export interface KnowledgeHit {
  namespace: string
  id: string
  score: number
  source: string
  section: string
  text: string
}

export function clientNamespace(client: string): string {
  return `client-${client.trim().toLowerCase()}`
}

/**
 * Namespaces a caller may read. `founder` must only ever be true for the nxflo
 * workspace's own ToolContext — never for an API key.
 */
export function namespacesFor(client: string, scope: KnowledgeScope = 'all', founder = false): string[] {
  const slug = client.trim().toLowerCase()
  const out: string[] = []
  if (scope !== 'client') out.push('doctrine')
  if (scope !== 'doctrine') out.push(clientNamespace(slug))
  if (scope === 'all' && founder && VAULT_WORKSPACES.has(slug)) out.push('vault')
  return out
}

export function clampTopK(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : DEFAULT_TOP_K
  return Math.min(Math.max(n, 1), MAX_TOP_K)
}

function toHit(ns: string, m: PineconeMatch): KnowledgeHit {
  const meta = m.metadata ?? {}
  return {
    namespace: ns,
    id: m.id,
    score: m.score,
    source: typeof meta.source_path === 'string' ? meta.source_path : m.id,
    section: typeof meta.section === 'string' ? meta.section : '',
    text: typeof meta.text === 'string' ? meta.text : '',
  }
}

/**
 * Embed once, query each namespace, drop weak matches. Hits come back grouped in
 * namespace order (doctrine first), each group sorted by score. A missing client
 * namespace is normal (no corpus ingested yet) and is skipped silently.
 */
export async function retrieveKnowledge(namespaces: string[], query: string, topK = DEFAULT_TOP_K): Promise<KnowledgeHit[]> {
  const vector = await generateEmbedding(query)
  const k = clampTopK(topK)
  const hits: KnowledgeHit[] = []
  for (const ns of namespaces) {
    try {
      const matches = await queryVectors(ns, vector, k)
      hits.push(...matches.filter((m) => m.score >= MIN_SCORE).map((m) => toHit(ns, m)))
    } catch {
      // namespace absent — skip
    }
  }
  return hits
}

export function renderHits(hits: KnowledgeHit[]): string {
  return hits
    .map((h) => `[${h.namespace}] ${h.source}${h.section ? ` § ${h.section}` : ''} (relevance ${(h.score * 100).toFixed(0)}%)\n${h.text}`)
    .join('\n\n---\n\n')
}
