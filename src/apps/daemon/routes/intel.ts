import { listMarkets, getMarket } from '../../../core/intel/config/markets.js'
import { listVerticals, getVertical } from '../../../core/intel/config/verticals.js'
import { fetchDealers } from '../../../core/intel/overpass.js'
import { fetchCensus } from '../../../core/intel/census.js'
import {
  driveTimeMatrix,
  isochrones,
  directions,
  isOrsConfigured,
  OrsConfigurationError,
  type LngLat,
} from '../../../core/intel/ors.js'
import { getIntelCacheStats } from '../../../core/storage/postgres/intelCache.js'
import { getRateLimitState, IntelRateLimitError, type IntelPayload } from '../../../core/intel/cache.js'
import { saveGeoSnapshot, type GeoSnapshotPayload } from '../../../core/intel/snapshots.js'
import { getRecentCAPIEvents, getNewCAPIEventsByZips } from '../../../core/storage/postgres/capiEvents.js'
import { isPostgresStorageEnabled } from '../../../core/storage/postgres/connection.js'
import { acquireSseSlot } from './sseLimiter.js'
import {
  listIntelPins,
  createIntelPin,
  updateIntelPin,
  deleteIntelPin,
  isIntelPinCategory,
  INTEL_PIN_CATEGORIES,
  type IntelPinCategory,
} from '../../../core/storage/postgres/intelPins.js'
import { runAgent } from '../../../core/agents/runner.js'
import { getAnthropicForWorkflow } from '../../../core/workflows/anthropicProvider.js'
import { geocode } from '../../../core/intel/geocode.js'
import { fetchFootTraffic } from '../../../core/intel/foottraffic.js'
import type { MarketConfig } from '../../../core/intel/config/types.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import { principalIsElevatedSuperuser } from '../../../core/auth/rbac.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface IntelAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

export interface IntelRouteDeps {
  /** Workspace identifier (client name from auth context). */
  client: string
  sendJson: JsonResponse
  logEvent: (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void
}

export interface AuthorizedIntelRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<IntelAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  logEvent: IntelRouteDeps['logEvent']
}

const INTEL_PREFIX = '/api/intel/'

export function isIntelRoute(pathname: string): boolean {
  return pathname.startsWith(INTEL_PREFIX) || pathname === '/api/intel'
}

function isCsrfExemptIntelStream(pathname: string, method: string): boolean {
  return method === 'GET' && (
    pathname === '/api/intel/events/stream' || pathname === '/api/intel/capi/stream'
  )
}

export async function handleAuthorizedIntelRoute(
  pathname: string,
  req: Request,
  deps: AuthorizedIntelRouteDeps,
): Promise<Response | null> {
  if (!isIntelRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  // Block analyst/billing-only/operator seats in a superuser workspace from
  // reaching the Intel surface — only owner/admin seats (or legacy sessions
  // that default to owner) are allowed.
  if (!principalIsElevatedSuperuser(auth.workspace)) return deps.unauthorized()

  if (!isCsrfExemptIntelStream(pathname, req.method)) {
    const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  return handleIntelRoute(pathname, req, {
    client: auth.workspace.client,
    sendJson: deps.sendJson,
    logEvent: deps.logEvent,
  })
}

interface PayloadEnvelope {
  data: unknown
  provenance: string
  source: string
  attribution: string
  fetchedAt: string
  expiresAt: string
  cacheHit: boolean
  ttlSeconds: number
}

function envelope(payload: IntelPayload): PayloadEnvelope {
  return {
    data: payload.data,
    provenance: payload.provenance,
    source: payload.source,
    attribution: payload.attribution,
    fetchedAt: payload.fetchedAt,
    expiresAt: payload.expiresAt,
    cacheHit: payload.cacheHit,
    ttlSeconds: payload.ttlSeconds,
  }
}

function badRequest(send: JsonResponse, error: string): Response {
  return send({ error }, 400)
}

function notImplemented(send: JsonResponse, error: string): Response {
  return send({ error }, 501)
}

function tooManyRequests(send: JsonResponse, error: string, retryAfterMs: number): Response {
  const res = send({ error, retryAfterMs }, 429)
  res.headers.set('Retry-After', String(Math.ceil(retryAfterMs / 1000)))
  return res
}

function isLngLatPair(value: unknown): value is LngLat {
  return Array.isArray(value)
    && value.length === 2
    && typeof value[0] === 'number'
    && typeof value[1] === 'number'
    && Number.isFinite(value[0])
    && Number.isFinite(value[1])
}

function asLngLatArray(value: unknown): LngLat[] | null {
  if (!Array.isArray(value)) return null
  const out: LngLat[] = []
  for (const v of value) {
    if (!isLngLatPair(v)) return null
    out.push(v as LngLat)
  }
  return out
}

export async function handleIntelRoute(
  pathname: string,
  req: Request,
  deps: IntelRouteDeps,
): Promise<Response | null> {
  if (!isIntelRoute(pathname)) return null
  const url = new URL(req.url)

  // GET /api/intel/markets
  if (pathname === '/api/intel/markets' && req.method === 'GET') {
    return deps.sendJson({
      data: {
        markets: listMarkets(),
        verticals: listVerticals(),
        orsConfigured: isOrsConfigured(),
      },
      provenance: 'real',
      source: 'config',
      attribution: 'nxflo intel registry',
      fetchedAt: new Date().toISOString(),
      cacheHit: false,
      ttlSeconds: 0,
    })
  }

  // GET /api/intel/dealers?market=&vertical=&bbox=s,w,n,e&center=lat,lng&label=...
  //   The bbox+center params let the search bar query Overpass for *any*
  //   US market on the fly, not just the curated ones in markets.ts.
  //   When bbox/center are provided, the market lookup is bypassed and a
  //   synthesized MarketConfig is fed to fetchDealers.
  if (pathname === '/api/intel/dealers' && req.method === 'GET') {
    const marketParam = url.searchParams.get('market')?.trim() ?? ''
    const bboxParam = url.searchParams.get('bbox')?.trim() ?? ''
    const centerParam = url.searchParams.get('center')?.trim() ?? ''
    const labelParam = url.searchParams.get('label')?.trim() ?? ''
    const vertical = getVertical(url.searchParams.get('vertical')?.trim() ?? '')
    if (!vertical) return badRequest(deps.sendJson, 'Unknown or missing vertical')

    let market: MarketConfig | null = getMarket(marketParam)
    if (!market && bboxParam && centerParam) {
      const bboxNums = bboxParam.split(',').map(Number)
      const centerNums = centerParam.split(',').map(Number)
      if (bboxNums.length !== 4 || bboxNums.some(n => !Number.isFinite(n))) {
        return badRequest(deps.sendJson, 'bbox must be 4 finite numbers s,w,n,e')
      }
      if (centerNums.length !== 2 || centerNums.some(n => !Number.isFinite(n))) {
        return badRequest(deps.sendJson, 'center must be 2 finite numbers lat,lng')
      }
      market = {
        id: marketParam || 'custom',
        label: labelParam || marketParam || 'Custom market',
        region: 'USA',
        center: [centerNums[0], centerNums[1]],
        zoom: 11,
        bbox: [bboxNums[0], bboxNums[1], bboxNums[2], bboxNums[3]],
        zips: [],
        assets: { zipsGeoJson: '', aadtGeoJson: '' },
        buyerRatePerCapita: 0.17, // US national default
      }
    }
    if (!market) return badRequest(deps.sendJson, 'Unknown market — provide either ?market=<curated-id> or ?bbox=s,w,n,e&center=lat,lng')

    try {
      const payload = await fetchDealers(market, vertical, {
        refresh: url.searchParams.get('refresh') === '1',
      })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      deps.logEvent('error', 'intel_dealers_failed', {
        market: market.id,
        vertical: vertical.id,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Failed to fetch dealers from Overpass' }, 502)
    }
  }

  // GET /api/intel/foottraffic?market=...&bbox=...&center=...
  //   Returns OSM-POI-density "hotspots" as foot-traffic proxy bubbles.
  //   Same custom-bbox protocol as /api/intel/dealers — works for any
  //   curated or geocoded market.
  if (pathname === '/api/intel/foottraffic' && req.method === 'GET') {
    const marketParam = url.searchParams.get('market')?.trim() ?? ''
    const bboxParam = url.searchParams.get('bbox')?.trim() ?? ''
    const centerParam = url.searchParams.get('center')?.trim() ?? ''
    const labelParam = url.searchParams.get('label')?.trim() ?? ''
    let market: MarketConfig | null = getMarket(marketParam)
    if (!market && bboxParam && centerParam) {
      const bboxNums = bboxParam.split(',').map(Number)
      const centerNums = centerParam.split(',').map(Number)
      if (bboxNums.length !== 4 || bboxNums.some(n => !Number.isFinite(n))) {
        return badRequest(deps.sendJson, 'bbox must be 4 finite numbers s,w,n,e')
      }
      if (centerNums.length !== 2 || centerNums.some(n => !Number.isFinite(n))) {
        return badRequest(deps.sendJson, 'center must be 2 finite numbers lat,lng')
      }
      market = {
        id: marketParam || 'custom',
        label: labelParam || marketParam || 'Custom market',
        region: 'USA',
        center: [centerNums[0], centerNums[1]],
        zoom: 11,
        bbox: [bboxNums[0], bboxNums[1], bboxNums[2], bboxNums[3]],
        zips: [],
        assets: { zipsGeoJson: '', aadtGeoJson: '' },
        buyerRatePerCapita: 0.17,
      }
    }
    if (!market) return badRequest(deps.sendJson, 'Unknown market — provide either ?market=<curated-id> or ?bbox=&center=')
    try {
      const payload = await fetchFootTraffic(market, {
        refresh: url.searchParams.get('refresh') === '1',
      })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      deps.logEvent('error', 'intel_foottraffic_failed', {
        market: market.id, error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Failed to fetch foot-traffic data from Overpass' }, 502)
    }
  }

  // GET /api/intel/geocode?q=phoenix,az — Census geocoder passthrough.
  // Returns hits with center, bbox, state, etc. so the SPA's market search
  // can synthesize a "live" market for any US city/place/ZIP.
  if (pathname === '/api/intel/geocode' && req.method === 'GET') {
    const q = url.searchParams.get('q')?.trim() ?? ''
    if (q.length < 2) return badRequest(deps.sendJson, 'q must be at least 2 chars')
    if (q.length > 200) return badRequest(deps.sendJson, 'q too long (max 200)')
    try {
      const out = await geocode({ query: q, limit: 8 })
      return deps.sendJson({
        data: { results: out.results, query: q, error: out.error ?? null },
        provenance: 'real',
        source: 'census-geocoder',
        attribution: 'US Census Geocoder',
        fetchedAt: new Date().toISOString(),
        cacheHit: false,
        ttlSeconds: 0,
      })
    } catch (err) {
      deps.logEvent('error', 'intel_geocode_failed', {
        query: q, error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Geocoder request failed' }, 502)
    }
  }

  // GET /api/intel/census?market=
  if (pathname === '/api/intel/census' && req.method === 'GET') {
    const market = getMarket(url.searchParams.get('market')?.trim() ?? '')
    if (!market) return badRequest(deps.sendJson, 'Unknown or missing market')
    try {
      const payload = await fetchCensus(market, {
        refresh: url.searchParams.get('refresh') === '1',
      })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      deps.logEvent('error', 'intel_census_failed', {
        market: market.id,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Failed to fetch Census data' }, 502)
    }
  }

  // POST /api/intel/drive-time-matrix
  if (pathname === '/api/intel/drive-time-matrix' && req.method === 'POST') {
    if (!isOrsConfigured()) return notImplemented(deps.sendJson, 'ORS_API_KEY not configured on server')
    let body: { sources?: unknown; destinations?: unknown; refresh?: boolean }
    try { body = await req.json() as { sources?: unknown; destinations?: unknown; refresh?: boolean } }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    const sources = asLngLatArray(body.sources)
    const destinations = asLngLatArray(body.destinations)
    if (!sources || sources.length === 0) return badRequest(deps.sendJson, 'sources must be a non-empty array of [lng,lat] pairs')
    if (!destinations || destinations.length === 0) return badRequest(deps.sendJson, 'destinations must be a non-empty array of [lng,lat] pairs')
    if ((sources.length + destinations.length) > 50) {
      return badRequest(deps.sendJson, 'sources + destinations must not exceed 50 (ORS free-tier matrix limit)')
    }
    try {
      const payload = await driveTimeMatrix(deps.client, sources, destinations, { refresh: body.refresh === true })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      if (err instanceof IntelRateLimitError) {
        return tooManyRequests(deps.sendJson, 'Drive-time matrix rate limit exceeded', err.retryAfterMs)
      }
      if (err instanceof OrsConfigurationError) {
        return notImplemented(deps.sendJson, err.message)
      }
      deps.logEvent('error', 'intel_matrix_failed', {
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Drive-time matrix request failed' }, 502)
    }
  }

  // POST /api/intel/isochrones
  if (pathname === '/api/intel/isochrones' && req.method === 'POST') {
    if (!isOrsConfigured()) return notImplemented(deps.sendJson, 'ORS_API_KEY not configured on server')
    let body: { origin?: unknown; ranges?: unknown; refresh?: boolean }
    try { body = await req.json() as { origin?: unknown; ranges?: unknown; refresh?: boolean } }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    if (!isLngLatPair(body.origin)) return badRequest(deps.sendJson, 'origin must be [lng,lat]')
    if (!Array.isArray(body.ranges) || body.ranges.length === 0) {
      return badRequest(deps.sendJson, 'ranges must be a non-empty array of seconds')
    }
    const ranges = body.ranges
      .map(r => (typeof r === 'number' && Number.isFinite(r) ? Math.round(r) : null))
      .filter((r): r is number => r !== null && r > 0 && r <= 60 * 60)
    if (ranges.length === 0) return badRequest(deps.sendJson, 'ranges must contain positive integers ≤ 3600 seconds')
    try {
      const payload = await isochrones(deps.client, body.origin as LngLat, ranges, { refresh: body.refresh === true })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      if (err instanceof IntelRateLimitError) {
        return tooManyRequests(deps.sendJson, 'Isochrone rate limit exceeded', err.retryAfterMs)
      }
      if (err instanceof OrsConfigurationError) return notImplemented(deps.sendJson, err.message)
      deps.logEvent('error', 'intel_iso_failed', {
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Isochrone request failed' }, 502)
    }
  }

  // POST /api/intel/directions
  if (pathname === '/api/intel/directions' && req.method === 'POST') {
    if (!isOrsConfigured()) return notImplemented(deps.sendJson, 'ORS_API_KEY not configured on server')
    let body: { from?: unknown; to?: unknown; refresh?: boolean }
    try { body = await req.json() as { from?: unknown; to?: unknown; refresh?: boolean } }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    if (!isLngLatPair(body.from)) return badRequest(deps.sendJson, 'from must be [lng,lat]')
    if (!isLngLatPair(body.to)) return badRequest(deps.sendJson, 'to must be [lng,lat]')
    try {
      const payload = await directions(deps.client, body.from as LngLat, body.to as LngLat, { refresh: body.refresh === true })
      return deps.sendJson(envelope(payload))
    } catch (err) {
      if (err instanceof IntelRateLimitError) {
        return tooManyRequests(deps.sendJson, 'Directions rate limit exceeded', err.retryAfterMs)
      }
      if (err instanceof OrsConfigurationError) return notImplemented(deps.sendJson, err.message)
      deps.logEvent('error', 'intel_dir_failed', {
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Directions request failed' }, 502)
    }
  }

  // GET /api/intel/events/stream — SSE feed of geo-tagged CAPI events for the workspace.
  //   Pulls new rows from nxflo_capi_events every ~3s, filters by market bbox if provided,
  //   yields {eventName, time, lat, lng, city} per event. Heartbeats every cycle so the
  //   wire stays warm even when no events are flowing.
  if (pathname === '/api/intel/events/stream' && req.method === 'GET') {
    const market = getMarket(url.searchParams.get('market')?.trim() ?? '')
    const intervalMs = Math.max(2_000, Math.min(15_000, Number(url.searchParams.get('interval')) || 3_000))
    const bbox = market?.bbox ?? null // [s, w, n, e]

    const lease = acquireSseSlot(deps.client)
    if (!lease) return deps.sendJson({ error: 'Too many concurrent streams. Close an open dashboard and retry.' }, 429)

    let alive = true
    let pending: ReturnType<typeof setTimeout> | undefined
    // Cursor: only emit events newer than this. Initialized on first tick.
    let sinceIso: string | null = null

    const teardown = () => {
      alive = false
      if (pending) clearTimeout(pending)
      lease.release()
    }

    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        // Release the slot + stop the poll loop the moment the client
        // disconnects, rather than leaking a timer + DB poll per orphaned tab.
        const onAbort = () => {
          teardown()
          try { controller.close() } catch { /* already closed */ }
        }
        req.signal.addEventListener('abort', onAbort)
        // Already disconnected between slot acquisition and start()? The 'abort'
        // listener won't fire for an already-aborted signal — handle it or leak.
        if (req.signal.aborted) { onAbort(); return }
        const push = (event: string, data: unknown) => {
          if (!alive) return
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
          } catch {
            // enqueue fails when the socket is gone — release now rather than
            // waiting on the runtime to deliver an abort.
            teardown()
          }
        }

        const tick = async () => {
          if (!alive) return
          try {
            if (!isPostgresStorageEnabled()) {
              push('heartbeat', { reason: 'no-pg', t: Date.now() })
            } else {
              const cursor = sinceIso ?? new Date(Date.now() - 60_000).toISOString()
              const rows = await getRecentCAPIEvents(deps.client, 50, cursor)
              // getRecentCAPIEvents returns DESC; flip to ASC so consumers see chronological order.
              const ordered = rows.slice().reverse()
              let emitted = 0
              for (const r of ordered) {
                const cd = r.userData as { geoLat?: unknown; geoLng?: unknown; geoCity?: unknown; geoRegion?: unknown }
                const lat = typeof cd.geoLat === 'number' ? cd.geoLat : null
                const lng = typeof cd.geoLng === 'number' ? cd.geoLng : null
                if (lat == null || lng == null) continue
                if (bbox && (lat < bbox[0] || lat > bbox[2] || lng < bbox[1] || lng > bbox[3])) continue
                push('pulse', {
                  id: r.id,
                  eventName: r.eventName,
                  time: r.createdAt,
                  lat,
                  lng,
                  city: typeof cd.geoCity === 'string' ? cd.geoCity : undefined,
                  region: typeof cd.geoRegion === 'string' ? cd.geoRegion : undefined,
                  success: r.success,
                })
                emitted++
              }
              if (rows.length > 0) sinceIso = rows[0].createdAt // newest createdAt
              push('heartbeat', { emitted, scanned: rows.length, t: Date.now() })
            }
          } catch (err) {
            push('error', { message: err instanceof Error ? err.message : 'tick_failed' })
          }
          if (alive) pending = setTimeout(tick, intervalMs)
        }

        controller.enqueue(encoder.encode(`retry: ${intervalMs}\n\n`))
        push('ready', { market: market?.id ?? null, intervalMs, pgEnabled: isPostgresStorageEnabled() })
        tick()
      },
      cancel() {
        teardown()
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  }

  // POST /api/intel/snapshots — save current dashboard state to content library
  if (pathname === '/api/intel/snapshots' && req.method === 'POST') {
    let body: { name?: unknown; payload?: unknown; notes?: unknown }
    try { body = await req.json() as { name?: unknown; payload?: unknown; notes?: unknown } }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return badRequest(deps.sendJson, 'name is required')
    if (name.length > 200) return badRequest(deps.sendJson, 'name too long (max 200)')
    if (!body.payload || typeof body.payload !== 'object') {
      return badRequest(deps.sendJson, 'payload object is required')
    }
    const payload = body.payload as GeoSnapshotPayload
    if (typeof payload.market !== 'string' || typeof payload.vertical !== 'string') {
      return badRequest(deps.sendJson, 'payload.market and payload.vertical are required')
    }
    const notes = typeof body.notes === 'string' ? body.notes.slice(0, 1000) : undefined
    try {
      const saved = await saveGeoSnapshot({ client: deps.client, name, payload, notes })
      return deps.sendJson({
        data: saved,
        provenance: 'real',
        source: 'config',
        attribution: 'nxflo content library',
        fetchedAt: saved.savedAt,
        cacheHit: false,
        ttlSeconds: 0,
      })
    } catch (err) {
      deps.logEvent('error', 'intel_snapshot_failed', {
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Failed to save snapshot' }, 500)
    }
  }

  // ── Pins (sales annotation layer) ─────────────────────────────────
  // GET    /api/intel/pins?market=&vertical=  — list pins for a market/vertical
  // POST   /api/intel/pins                    — create one
  // PATCH  /api/intel/pins/:id                — update label/value/notes/category
  // DELETE /api/intel/pins/:id                — remove
  if (pathname === '/api/intel/pins' && req.method === 'GET') {
    const market = url.searchParams.get('market')?.trim()
    const vertical = url.searchParams.get('vertical')?.trim()
    if (!market || !vertical) return badRequest(deps.sendJson, 'market and vertical are required')
    try {
      const pins = await listIntelPins({ client: deps.client, market, vertical })
      return deps.sendJson({
        data: { pins, categories: INTEL_PIN_CATEGORIES },
        provenance: 'real',
        source: 'pg',
        attribution: 'nxflo intel pins',
        fetchedAt: new Date().toISOString(),
        cacheHit: false,
        ttlSeconds: 0,
      })
    } catch (err) {
      deps.logEvent('error', 'intel_pins_list_failed', {
        client: deps.client, error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: 'Failed to load pins' }, 500)
    }
  }

  if (pathname === '/api/intel/pins' && req.method === 'POST') {
    let body: Record<string, unknown>
    try { body = await req.json() as Record<string, unknown> }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    const market = typeof body.market === 'string' ? body.market.trim() : ''
    const vertical = typeof body.vertical === 'string' ? body.vertical.trim() : ''
    const category = body.category
    const lat = typeof body.lat === 'number' ? body.lat : null
    const lng = typeof body.lng === 'number' ? body.lng : null
    const label = typeof body.label === 'string' ? body.label.trim() : ''
    if (!market || !vertical) return badRequest(deps.sendJson, 'market and vertical are required')
    if (!isIntelPinCategory(category)) return badRequest(deps.sendJson, `category must be one of: ${INTEL_PIN_CATEGORIES.join(', ')}`)
    if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      return badRequest(deps.sendJson, 'lat and lng must be finite numbers')
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return badRequest(deps.sendJson, 'lat must be in [-90,90], lng in [-180,180]')
    }
    if (!label) return badRequest(deps.sendJson, 'label is required')
    if (label.length > 200) return badRequest(deps.sendJson, 'label too long (max 200)')
    const valueUsd = typeof body.valueUsd === 'number' && Number.isFinite(body.valueUsd) ? body.valueUsd : null
    const notes = typeof body.notes === 'string' ? body.notes.slice(0, 1000) : null
    try {
      const pin = await createIntelPin({
        client: deps.client, market, vertical,
        category: category as IntelPinCategory,
        lat, lng, label, valueUsd, notes,
      })
      deps.logEvent('info', 'intel_pin_created', {
        client: deps.client, market, vertical, category, pinId: pin.id,
      })
      return deps.sendJson({ data: pin, provenance: 'real', source: 'pg', attribution: 'nxflo intel pins', fetchedAt: pin.createdAt, cacheHit: false, ttlSeconds: 0 }, 201)
    } catch (err) {
      deps.logEvent('error', 'intel_pin_create_failed', { client: deps.client, error: err instanceof Error ? err.message : String(err) })
      return deps.sendJson({ error: 'Failed to create pin' }, 500)
    }
  }

  const pinItemMatch = pathname.match(/^\/api\/intel\/pins\/(\d+)$/)
  if (pinItemMatch && req.method === 'PATCH') {
    const id = Number(pinItemMatch[1])
    let body: Record<string, unknown>
    try { body = await req.json() as Record<string, unknown> }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }
    const patch: Parameters<typeof updateIntelPin>[2] = {}
    if (body.category !== undefined) {
      if (!isIntelPinCategory(body.category)) return badRequest(deps.sendJson, `invalid category`)
      patch.category = body.category as IntelPinCategory
    }
    if (body.label !== undefined) {
      if (typeof body.label !== 'string' || !body.label.trim()) return badRequest(deps.sendJson, 'label cannot be empty')
      if (body.label.length > 200) return badRequest(deps.sendJson, 'label too long (max 200)')
      patch.label = body.label.trim()
    }
    if (body.valueUsd !== undefined) {
      if (body.valueUsd !== null && (typeof body.valueUsd !== 'number' || !Number.isFinite(body.valueUsd))) {
        return badRequest(deps.sendJson, 'valueUsd must be a number or null')
      }
      patch.valueUsd = body.valueUsd as number | null
    }
    if (body.notes !== undefined) {
      patch.notes = normalizeNullableNote(body.notes)
    }
    try {
      const updated = await updateIntelPin(deps.client, id, patch)
      if (!updated) return deps.sendJson({ error: 'Not found' }, 404)
      return deps.sendJson({ data: updated })
    } catch (err) {
      deps.logEvent('error', 'intel_pin_update_failed', { client: deps.client, pinId: id, error: err instanceof Error ? err.message : String(err) })
      return deps.sendJson({ error: 'Failed to update pin' }, 500)
    }
  }

  if (pinItemMatch && req.method === 'DELETE') {
    const id = Number(pinItemMatch[1])
    try {
      const ok = await deleteIntelPin(deps.client, id)
      if (!ok) return deps.sendJson({ error: 'Not found' }, 404)
      deps.logEvent('info', 'intel_pin_deleted', { client: deps.client, pinId: id })
      return deps.sendJson({ ok: true })
    } catch (err) {
      deps.logEvent('error', 'intel_pin_delete_failed', { client: deps.client, pinId: id, error: err instanceof Error ? err.message : String(err) })
      return deps.sendJson({ error: 'Failed to delete pin' }, 500)
    }
  }

  // POST /api/intel/chat — one-shot Q&A against the analyst agent with the
  // viewer's current map context inlined. The agent has web_search +
  // performance tools available, so it can pull external context when the
  // viewer asks about competitors, local news, or market conditions.
  if (pathname === '/api/intel/chat' && req.method === 'POST') {
    let body: {
      question?: unknown
      market?: unknown
      vertical?: unknown
      context?: unknown
      agentType?: unknown
    }
    try { body = await req.json() as typeof body }
    catch { return badRequest(deps.sendJson, 'Invalid JSON body') }

    const question = typeof body.question === 'string' ? body.question.trim() : ''
    const marketId = typeof body.market === 'string' ? body.market.trim() : ''
    const verticalId = typeof body.vertical === 'string' ? body.vertical.trim() : ''
    if (!question) return badRequest(deps.sendJson, 'question is required')
    if (question.length > 2000) return badRequest(deps.sendJson, 'question too long (max 2000 chars)')
    if (!marketId || !verticalId) return badRequest(deps.sendJson, 'market and vertical are required')

    const market = getMarket(marketId)
    const vertical = getVertical(verticalId)
    if (!market || !vertical) return badRequest(deps.sendJson, 'unknown market or vertical')

    // Build a context block from current map state. Frontend passes anything
    // it knows: selected dealer, visible pin counts, isochrone status, drill
    // stats. Free-form object — model just reads it as text.
    const contextLines: string[] = [
      `Market: ${market.label} (${market.id})`,
      `Vertical: ${vertical.label} (${vertical.id})`,
    ]
    const ctx = body.context && typeof body.context === 'object' ? body.context as Record<string, unknown> : {}
    if (ctx.selectedDealer && typeof ctx.selectedDealer === 'object') {
      contextLines.push(`Selected dealer: ${JSON.stringify(ctx.selectedDealer).slice(0, 600)}`)
    }
    if (Array.isArray(ctx.pins)) {
      contextLines.push(`Workspace pins on this map: ${ctx.pins.length} total (${JSON.stringify(ctx.pins.slice(0, 20)).slice(0, 1200)})`)
    }
    if (ctx.summary && typeof ctx.summary === 'string') {
      contextLines.push(`Map summary: ${ctx.summary.slice(0, 800)}`)
    }
    const contextBlock = contextLines.join('\n')

    const prompt = [
      '## Intel context',
      contextBlock,
      '',
      '## Question',
      question,
      '',
      'Answer concisely. If the question requires external information (competitor activity, local news, pricing), use the web_search tool. Cite URLs you used.',
    ].join('\n')

    try {
      const handle = await getAnthropicForWorkflow()
      const text = await runAgent(handle.client, {
        client: deps.client,
        provider: handle.provider,
        input: {
          agentType: 'analyst',
          description: 'Intel Q&A',
          prompt,
        },
      })
      deps.logEvent('info', 'intel_chat', { client: deps.client, marketId, verticalId, questionLen: question.length })
      return deps.sendJson({ data: { text, market: market.id, vertical: vertical.id } })
    } catch (err) {
      deps.logEvent('error', 'intel_chat_failed', {
        client: deps.client,
        error: err instanceof Error ? err.message : String(err),
      })
      return deps.sendJson({ error: err instanceof Error ? err.message : 'Intel chat failed' }, 500)
    }
  }

  // GET /api/intel/health  — telemetry strip data source
  if (pathname === '/api/intel/health' && req.method === 'GET') {
    const stats = await getIntelCacheStats().catch(() => ({
      totalEntries: 0,
      bySource: {},
      byScope: {},
      oldestFetchedAt: null,
    }))
    const orsBucket = getRateLimitState(`ors:${deps.client}`, 60)
    return deps.sendJson({
      data: {
        cache: stats,
        orsBucket,
        orsConfigured: isOrsConfigured(),
        censusKeyConfigured: Boolean(process.env.CENSUS_API_KEY?.trim()),
      },
      provenance: 'real',
      source: 'config',
      attribution: 'nxflo intel telemetry',
      fetchedAt: new Date().toISOString(),
      cacheHit: false,
      ttlSeconds: 0,
    })
  }

  // GET /api/intel/capi/stream?market=&since=  — SSE pulse feed of CAPI events
  // bucketed by ZIPs in the named market. Drives the live dot-pulse layer on
  // the intel map. Polls Postgres every 5s; clients reconnect to resume.
  if (pathname === '/api/intel/capi/stream' && req.method === 'GET') {
    const market = getMarket(url.searchParams.get('market')?.trim() ?? '')
    if (!market) return badRequest(deps.sendJson, 'Unknown or missing market')
    if (!isPostgresStorageEnabled()) {
      return notImplemented(deps.sendJson, 'Postgres storage disabled — CAPI stream unavailable')
    }

    const initialSince = Number(url.searchParams.get('since') ?? '0') || 0
    const intervalMs = Math.max(2000, Math.min(15_000, Number(url.searchParams.get('interval') ?? '5000') || 5000))
    const zips = market.zips ?? []
    const client = deps.client

    const lease = acquireSseSlot(client)
    if (!lease) return deps.sendJson({ error: 'Too many concurrent streams. Close an open dashboard and retry.' }, 429)

    let alive = true
    let pending: ReturnType<typeof setTimeout> | undefined
    const teardown = () => {
      alive = false
      if (pending) clearTimeout(pending)
      lease.release()
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder()
        let cursor = initialSince

        const send = (event: string, data: Record<string, unknown>) => {
          if (!alive) return
          try {
            controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
          } catch {
            // enqueue fails when the socket is gone — release now.
            teardown()
          }
        }

        send('hello', { market: market.id, zipCount: zips.length, cursor, intervalMs })

        const tick = async () => {
          if (!alive) return
          try {
            const rows = await getNewCAPIEventsByZips(client, zips, cursor, 100)
            if (rows.length) {
              cursor = rows[rows.length - 1].id
              send('pulses', {
                cursor,
                events: rows.map(r => ({
                  id: r.id,
                  eventName: r.eventName,
                  zip: r.userZip,
                  createdAt: r.createdAt,
                  // Only city-level geo from sanitized userData — never the IP itself
                  geoLat: (r.userData as Record<string, unknown>).geoLat,
                  geoLng: (r.userData as Record<string, unknown>).geoLng,
                  geoCity: (r.userData as Record<string, unknown>).geoCity,
                })),
              })
            } else {
              // Heartbeat keeps the connection open through proxies
              send('heartbeat', { cursor, t: Date.now() })
            }
          } catch (err) {
            send('error', { message: err instanceof Error ? err.message : String(err) })
          }
          if (alive) pending = setTimeout(tick, intervalMs)
        }

        // Tear down on client disconnect
        const onAbort = () => {
          teardown()
          try { controller.close() } catch { /* already closed */ }
        }
        req.signal.addEventListener('abort', onAbort)
        // Already disconnected before start()? The listener won't fire for an
        // already-aborted signal — handle it or the slot + timer leak.
        if (req.signal.aborted) { onAbort(); return }

        // Kick off — first tick after intervalMs so the hello arrives alone
        pending = setTimeout(tick, intervalMs)
      },
      cancel() {
        teardown()
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  }

  // No match in /api/intel/*
  return null
}

function normalizeNullableNote(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') return null
  return value.slice(0, 1000)
}
