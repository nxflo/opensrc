import { createHash } from 'crypto'
import {
  getIntelCacheEntry,
  setIntelCacheEntry,
  type IntelCacheEntry,
} from '../storage/postgres/intelCache.js'

export type IntelScope = 'global' | { kind: 'workspace'; client: string }

export type IntelSource =
  | 'overpass'
  | 'overpass-foottraffic'
  | 'census'
  | 'ors-matrix'
  | 'ors-iso'
  | 'ors-dir'

export type IntelProvenance = 'real' | 'estimated' | 'simulated'

export interface IntelPayload<T = unknown> {
  data: T
  provenance: IntelProvenance
  source: IntelSource
  fetchedAt: string
  expiresAt: string
  cacheHit: boolean
  ttlSeconds: number
  attribution: string
}

interface GetOrFetchOptions {
  scope: IntelScope
  source: IntelSource
  /** Stable identifier for this cache slot — combined with source+scope into the cache key. */
  key: string
  ttlSeconds: number
  provenance: IntelProvenance
  attribution: string
  /** Set to true when the caller wants to bypass cache and re-fetch upstream. */
  refresh?: boolean
}

export function scopeToString(scope: IntelScope): string {
  return scope === 'global' ? 'global' : `workspace:${scope.client}`
}

export function buildCacheKey(scope: IntelScope, source: IntelSource, key: string): string {
  // Hash long keys (e.g. matrix origin lists) so cache_key stays short.
  const fingerprint = key.length > 80
    ? createHash('sha256').update(key).digest('hex').slice(0, 32)
    : key
  return `${scopeToString(scope)}:${source}:${fingerprint}`
}

const inflight = new Map<string, Promise<IntelPayload<unknown>>>()

export async function getOrFetch<T>(
  opts: GetOrFetchOptions,
  fetchFn: () => Promise<T>,
): Promise<IntelPayload<T>> {
  const cacheKey = buildCacheKey(opts.scope, opts.source, opts.key)

  if (!opts.refresh) {
    try {
      const cached = await getIntelCacheEntry<T>(cacheKey)
      if (cached) return wrap(cached, opts, true)
    } catch (err) {
      console.warn('[intel-cache] read failed, falling through to fetch', {
        cacheKey,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // Single-flight: collapse concurrent identical requests so we don't fan
  // out to upstream APIs when ten map components mount simultaneously.
  const existing = inflight.get(cacheKey)
  if (existing) return existing as Promise<IntelPayload<T>>

  const promise = (async () => {
    try {
      const fresh = await fetchFn()
      const stored = await setIntelCacheEntry(
        cacheKey,
        scopeToString(opts.scope),
        opts.source,
        fresh,
        opts.ttlSeconds,
      )
      return wrap(stored as IntelCacheEntry<T>, opts, false)
    } finally {
      inflight.delete(cacheKey)
    }
  })()

  inflight.set(cacheKey, promise as Promise<IntelPayload<unknown>>)
  return promise
}

function wrap<T>(
  entry: IntelCacheEntry<T>,
  opts: GetOrFetchOptions,
  cacheHit: boolean,
): IntelPayload<T> {
  return {
    data: entry.payload,
    provenance: opts.provenance,
    source: opts.source,
    fetchedAt: entry.fetchedAt,
    expiresAt: entry.expiresAt,
    cacheHit,
    ttlSeconds: opts.ttlSeconds,
    attribution: opts.attribution,
  }
}

/**
 * Per-workspace token bucket for upstream APIs with global rate limits (e.g. ORS).
 * In-memory; resets on daemon restart. Multi-process Cloud Run is fine because
 * the upstream's own rate limit is the real ceiling — this is a polite local guard.
 */
interface TokenBucketState { tokens: number; lastRefill: number }
const buckets = new Map<string, TokenBucketState>()

export interface RateLimitOptions {
  bucketKey: string
  capacity: number
  refillPerSec: number
}

export class IntelRateLimitError extends Error {
  constructor(public readonly bucketKey: string, public readonly retryAfterMs: number) {
    super(`intel rate limit exceeded for ${bucketKey}; retry in ${retryAfterMs}ms`)
    this.name = 'IntelRateLimitError'
  }
}

export function checkRateLimit(opts: RateLimitOptions): void {
  const now = Date.now()
  const state = buckets.get(opts.bucketKey) ?? { tokens: opts.capacity, lastRefill: now }
  const elapsedSec = (now - state.lastRefill) / 1000
  state.tokens = Math.min(opts.capacity, state.tokens + elapsedSec * opts.refillPerSec)
  state.lastRefill = now
  if (state.tokens < 1) {
    const need = 1 - state.tokens
    const retryAfterMs = Math.ceil((need / opts.refillPerSec) * 1000)
    buckets.set(opts.bucketKey, state)
    throw new IntelRateLimitError(opts.bucketKey, retryAfterMs)
  }
  state.tokens -= 1
  buckets.set(opts.bucketKey, state)
}

export function getRateLimitState(bucketKey: string, capacity: number): { tokens: number; capacity: number } {
  const state = buckets.get(bucketKey)
  return {
    tokens: state ? Math.min(capacity, state.tokens) : capacity,
    capacity,
  }
}
