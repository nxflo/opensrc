/**
 * apiKeys.ts — per-client keys for the Lane A retrieval endpoint.
 *
 * The daemon never holds plaintext keys. `NXFLO_KNOWLEDGE_API_KEYS` is a JSON map of
 * sha256(key) → client slug, bound from Secret Manager at deploy time. A presented key
 * is hashed and compared against every entry with a constant-time compare, so neither
 * the number of entries nor a near-miss leaks through timing. Keys look like
 * `nxk_<64 hex>`; `scripts/knowledge-key.ts` mints and rotates them.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { VAULT_WORKSPACES } from './retrieval.js'

export const KNOWLEDGE_KEY_HEADER = 'x-nxflo-knowledge-key'
export const KNOWLEDGE_KEY_PREFIX = 'nxk_'
const KEY_RE = /^nxk_[0-9a-f]{64}$/

export function hashKnowledgeKey(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export function isWellFormedKnowledgeKey(raw: string): boolean {
  return KEY_RE.test(raw)
}

let warned = false

/**
 * Parse the env map once per call; malformed input yields an empty map (the route then 404s),
 * never a throw. Entries for a founder workspace slug are dropped: a Lane A key must never map
 * to the workspace whose `client-*` namespace is fed from the founder's own vault.
 */
export function loadKnowledgeKeyMap(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  const out = new Map<string, string>()
  const raw = env.NXFLO_KNOWLEDGE_API_KEYS?.trim()
  if (!raw) return out
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const [hash, client] of Object.entries(parsed)) {
      if (/^[0-9a-f]{64}$/.test(hash) && typeof client === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(client)
        && !VAULT_WORKSPACES.has(client)) {
        out.set(hash, client)
      }
    }
  } catch {
    if (!warned) {
      warned = true
      console.warn('[knowledge] NXFLO_KNOWLEDGE_API_KEYS is not valid JSON — retrieval endpoint has no keys')
    }
  }
  return out
}

/** Resolve a presented key to a client slug, or null. Constant-time across all entries. */
export function resolveKnowledgeClient(rawKey: string | null | undefined, map: Map<string, string>): string | null {
  if (!rawKey || !isWellFormedKnowledgeKey(rawKey) || map.size === 0) return null
  const presented = Buffer.from(hashKnowledgeKey(rawKey), 'hex')
  let found: string | null = null
  for (const [hash, client] of map) {
    const candidate = Buffer.from(hash, 'hex')
    if (candidate.length === presented.length && timingSafeEqual(candidate, presented)) found = client
  }
  return found
}
