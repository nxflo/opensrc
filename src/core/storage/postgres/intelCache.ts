import { withDbClient, isPostgresStorageEnabled } from './connection.js'

export interface IntelCacheEntry<T = unknown> {
  cacheKey: string
  scope: string
  source: string
  payload: T
  fetchedAt: string
  expiresAt: string
}

interface IntelCacheRow {
  cache_key: string
  scope: string
  source: string
  payload: unknown
  fetched_at: string
  expires_at: string
}

// Process-local fallback when Postgres isn't configured (e.g. local dev or
// daemon boot before PG warmup). Mirrors the DB table shape so callers can't
// tell the difference. Cleaned lazily on each read of an expired key.
interface MemoryEntry {
  scope: string
  source: string
  payload: unknown
  fetchedAt: number
  expiresAt: number
}
const memoryCache = new Map<string, MemoryEntry>()

function nowIso(ts: number): string {
  return new Date(ts).toISOString()
}

export async function getIntelCacheEntry<T>(cacheKey: string): Promise<IntelCacheEntry<T> | null> {
  if (!isPostgresStorageEnabled()) {
    const entry = memoryCache.get(cacheKey)
    if (!entry) return null
    if (entry.expiresAt <= Date.now()) {
      memoryCache.delete(cacheKey)
      return null
    }
    return {
      cacheKey,
      scope: entry.scope,
      source: entry.source,
      payload: entry.payload as T,
      fetchedAt: nowIso(entry.fetchedAt),
      expiresAt: nowIso(entry.expiresAt),
    }
  }
  return withDbClient(async (db) => {
    const result = await db.query<IntelCacheRow>(
      `SELECT cache_key, scope, source, payload, fetched_at, expires_at
       FROM nxflo_intel_cache
       WHERE cache_key = $1 AND expires_at > NOW()`,
      [cacheKey],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      cacheKey: row.cache_key,
      scope: row.scope,
      source: row.source,
      payload: row.payload as T,
      fetchedAt: row.fetched_at,
      expiresAt: row.expires_at,
    }
  })
}

export async function setIntelCacheEntry<T>(
  cacheKey: string,
  scope: string,
  source: string,
  payload: T,
  ttlSeconds: number,
): Promise<IntelCacheEntry<T>> {
  if (!isPostgresStorageEnabled()) {
    const fetchedAt = Date.now()
    const expiresAt = fetchedAt + ttlSeconds * 1000
    memoryCache.set(cacheKey, { scope, source, payload, fetchedAt, expiresAt })
    return {
      cacheKey,
      scope,
      source,
      payload,
      fetchedAt: nowIso(fetchedAt),
      expiresAt: nowIso(expiresAt),
    }
  }
  return withDbClient(async (db) => {
    const result = await db.query<IntelCacheRow>(
      `INSERT INTO nxflo_intel_cache (cache_key, scope, source, payload, fetched_at, expires_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW() + ($5 || ' seconds')::interval)
       ON CONFLICT (cache_key) DO UPDATE SET
         scope = EXCLUDED.scope,
         source = EXCLUDED.source,
         payload = EXCLUDED.payload,
         fetched_at = NOW(),
         expires_at = EXCLUDED.expires_at
       RETURNING cache_key, scope, source, payload, fetched_at, expires_at`,
      [cacheKey, scope, source, JSON.stringify(payload), String(ttlSeconds)],
    )
    const row = result.rows[0]
    return {
      cacheKey: row.cache_key,
      scope: row.scope,
      source: row.source,
      payload: row.payload as T,
      fetchedAt: row.fetched_at,
      expiresAt: row.expires_at,
    }
  })
}

export async function deleteIntelCacheEntry(cacheKey: string): Promise<void> {
  if (!isPostgresStorageEnabled()) {
    memoryCache.delete(cacheKey)
    return
  }
  await withDbClient(async (db) => {
    await db.query('DELETE FROM nxflo_intel_cache WHERE cache_key = $1', [cacheKey])
  })
}

export async function purgeExpiredIntelCache(): Promise<number> {
  if (!isPostgresStorageEnabled()) {
    let purged = 0
    const now = Date.now()
    for (const [key, entry] of memoryCache.entries()) {
      if (entry.expiresAt <= now) { memoryCache.delete(key); purged++ }
    }
    return purged
  }
  return withDbClient(async (db) => {
    const result = await db.query('DELETE FROM nxflo_intel_cache WHERE expires_at <= NOW()')
    return result.rowCount ?? 0
  })
}

export interface IntelCacheStats {
  totalEntries: number
  bySource: Record<string, number>
  byScope: Record<string, number>
  oldestFetchedAt: string | null
  backend: 'postgres' | 'memory'
}

export async function getIntelCacheStats(): Promise<IntelCacheStats> {
  if (!isPostgresStorageEnabled()) {
    const bySource: Record<string, number> = {}
    const byScope: Record<string, number> = {}
    let total = 0
    let oldest: number | null = null
    const now = Date.now()
    for (const entry of memoryCache.values()) {
      if (entry.expiresAt <= now) continue
      total++
      bySource[entry.source] = (bySource[entry.source] ?? 0) + 1
      byScope[entry.scope] = (byScope[entry.scope] ?? 0) + 1
      if (oldest == null || entry.fetchedAt < oldest) oldest = entry.fetchedAt
    }
    return {
      totalEntries: total,
      bySource,
      byScope,
      oldestFetchedAt: oldest != null ? nowIso(oldest) : null,
      backend: 'memory',
    }
  }
  return withDbClient(async (db) => {
    const totals = await db.query<{ source: string; scope: string; n: string }>(
      `SELECT source, scope, COUNT(*)::text AS n
       FROM nxflo_intel_cache
       WHERE expires_at > NOW()
       GROUP BY source, scope`,
    )
    const oldest = await db.query<{ oldest: string | null }>(
      `SELECT MIN(fetched_at) AS oldest FROM nxflo_intel_cache WHERE expires_at > NOW()`,
    )
    const bySource: Record<string, number> = {}
    const byScope: Record<string, number> = {}
    let total = 0
    for (const row of totals.rows) {
      const n = Number(row.n)
      total += n
      bySource[row.source] = (bySource[row.source] ?? 0) + n
      byScope[row.scope] = (byScope[row.scope] ?? 0) + n
    }
    return {
      totalEntries: total,
      bySource,
      byScope,
      oldestFetchedAt: oldest.rows[0]?.oldest ?? null,
      backend: 'postgres',
    }
  })
}
