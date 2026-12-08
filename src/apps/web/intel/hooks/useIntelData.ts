import { useEffect, useRef, useState } from 'react'
import type {
  CensusByZip,
  DealerPoint,
  GeoJsonFC,
  IntelEnvelope,
  IntelHealth,
  MarketsManifest,
} from '../types.js'

const FETCH_HEADERS = { 'X-NXFLO-CSRF': '1' } as const

export type FetchStatus = 'idle' | 'loading' | 'ready' | 'error'

interface FetchState<T> {
  status: FetchStatus
  data: T | null
  envelope: IntelEnvelope<T> | null
  error: string | null
}

function initial<T>(): FetchState<T> {
  return { status: 'idle', data: null, envelope: null, error: null }
}

async function fetchEnvelope<T>(url: string, init?: RequestInit): Promise<IntelEnvelope<T>> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: { ...FETCH_HEADERS, ...(init?.headers ?? {}) },
  })
  if (!res.ok) {
    let body = ''
    try { body = (await res.json() as { error?: string }).error ?? '' } catch { /* ignore */ }
    throw new Error(body || `HTTP ${res.status}`)
  }
  return await res.json() as IntelEnvelope<T>
}

export function useManifest() {
  const [state, setState] = useState<FetchState<MarketsManifest>>(initial)
  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading', data: null, envelope: null, error: null })
    void fetchEnvelope<MarketsManifest>('/api/intel/markets')
      .then(env => {
        if (cancelled) return
        setState({ status: 'ready', data: env.data, envelope: env, error: null })
      })
      .catch(err => {
        if (cancelled) return
        setState({ status: 'error', data: null, envelope: null, error: err instanceof Error ? err.message : String(err) })
      })
    return () => { cancelled = true }
  }, [])
  return state
}

// Optional custom bounding box for synthesized markets (search bar). When
// passed, the daemon bypasses the curated market lookup and queries
// Overpass with the bbox directly.
export interface CustomMarketBounds {
  bbox: [number, number, number, number]
  center: [number, number]
  label?: string
}

export function useDealers(
  market: string | null,
  vertical: string | null,
  custom?: CustomMarketBounds | null,
) {
  const [state, setState] = useState<FetchState<DealerPoint[]>>(initial)
  const [reloadNonce, setReloadNonce] = useState(0)
  // Stringify custom so the useEffect dep can change-detect deeply.
  const customKey = custom ? `${custom.bbox.join(',')}|${custom.center.join(',')}|${custom.label ?? ''}` : ''
  useEffect(() => {
    if (!market || !vertical) {
      setState(initial())
      return
    }
    let cancelled = false
    setState({ status: 'loading', data: null, envelope: null, error: null })
    let url = `/api/intel/dealers?market=${encodeURIComponent(market)}&vertical=${encodeURIComponent(vertical)}`
    if (custom) {
      url += `&bbox=${custom.bbox.join(',')}&center=${custom.center.join(',')}`
      if (custom.label) url += `&label=${encodeURIComponent(custom.label)}`
    }
    void fetchEnvelope<DealerPoint[]>(url)
      .then(env => {
        if (cancelled) return
        setState({ status: 'ready', data: env.data, envelope: env, error: null })
      })
      .catch(err => {
        if (cancelled) return
        setState({ status: 'error', data: null, envelope: null, error: err instanceof Error ? err.message : String(err) })
      })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, vertical, customKey, reloadNonce])
  return {
    ...state,
    reload: () => setReloadNonce(n => n + 1),
  }
}

export function useCensus(market: string | null) {
  const [state, setState] = useState<FetchState<CensusByZip>>(initial)
  const [reloadNonce, setReloadNonce] = useState(0)
  useEffect(() => {
    if (!market) { setState(initial()); return }
    let cancelled = false
    setState({ status: 'loading', data: null, envelope: null, error: null })
    void fetchEnvelope<CensusByZip>(`/api/intel/census?market=${encodeURIComponent(market)}`)
      .then(env => {
        if (cancelled) return
        setState({ status: 'ready', data: env.data, envelope: env, error: null })
      })
      .catch(err => {
        if (cancelled) return
        setState({ status: 'error', data: null, envelope: null, error: err instanceof Error ? err.message : String(err) })
      })
    return () => { cancelled = true }
  }, [market, reloadNonce])
  return {
    ...state,
    reload: () => setReloadNonce(n => n + 1),
  }
}

export function useStaticGeoJson(url: string | null) {
  const [state, setState] = useState<{ status: FetchStatus; data: GeoJsonFC | null; error: string | null }>({
    status: 'idle', data: null, error: null,
  })
  const [reloadNonce, setReloadNonce] = useState(0)
  useEffect(() => {
    if (!url) { setState({ status: 'idle', data: null, error: null }); return }
    let cancelled = false
    setState({ status: 'loading', data: null, error: null })
    void (async () => {
      try {
        const res = await fetch(url, { credentials: 'include', cache: reloadNonce > 0 ? 'reload' : 'default' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json() as GeoJsonFC
        if (cancelled) return
        setState({ status: 'ready', data, error: null })
      } catch (err) {
        if (cancelled) return
        setState({ status: 'error', data: null, error: err instanceof Error ? err.message : String(err) })
      }
    })()
    return () => { cancelled = true }
  }, [url, reloadNonce])
  return { ...state, reload: () => setReloadNonce(n => n + 1) }
}

export function useTelemetry(intervalMs = 8000) {
  const [data, setData] = useState<IntelHealth | null>(null)
  const [error, setError] = useState<string | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async () => {
      try {
        const env = await fetchEnvelope<IntelHealth>('/api/intel/health')
        if (!aliveRef.current) return
        setData(env.data)
        setError(null)
      } catch (err) {
        if (!aliveRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      }
      if (aliveRef.current) timer = setTimeout(tick, intervalMs)
    }
    void tick()
    return () => {
      aliveRef.current = false
      if (timer) clearTimeout(timer)
    }
  }, [intervalMs])

  return { data, error }
}

interface MatrixRequest {
  client?: string // unused on FE; backend reads from auth
  sources: [number, number][]
  destinations: [number, number][]
}

export interface MatrixResult {
  durations: (number | null)[][]
  sources: { location: [number, number]; snappedDistance: number | null }[]
  destinations: { location: [number, number]; snappedDistance: number | null }[]
}

export async function fetchDriveTimeMatrix(req: MatrixRequest): Promise<IntelEnvelope<MatrixResult>> {
  return fetchEnvelope<MatrixResult>('/api/intel/drive-time-matrix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sources: req.sources, destinations: req.destinations }),
  })
}

export interface IsochronePolygons { type: 'FeatureCollection'; features: { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> }[] }

export async function fetchIsochrone(origin: [number, number], ranges: number[]): Promise<IntelEnvelope<{ geojson: IsochronePolygons; ranges: number[] }>> {
  return fetchEnvelope<{ geojson: IsochronePolygons; ranges: number[] }>('/api/intel/isochrones', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ origin, ranges }),
  })
}

export interface SnapshotPayload {
  market: string
  vertical: string
  capturedAt: string
  view?: {
    center?: [number, number]
    zoom?: number
    baseLayer?: string
    visibleLayers?: string[]
  }
  stats?: Record<string, unknown>
  embedded?: Record<string, unknown>
  notes?: string
}

export interface SavedSnapshot {
  id: string
  name: string
  type: 'geo_snapshot'
  savedAt: string
}

export async function saveSnapshot(name: string, payload: SnapshotPayload, notes?: string): Promise<IntelEnvelope<SavedSnapshot>> {
  return fetchEnvelope<SavedSnapshot>('/api/intel/snapshots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, payload, notes }),
  })
}

export interface IntelPulseEvent {
  id: number
  eventName: string
  time: string
  lat: number
  lng: number
  city?: string
  region?: string
  success: boolean
  /** Client-side wall clock when the event was received — used for fade animations. */
  receivedAt: number
}

export interface IntelEventStreamState {
  status: 'idle' | 'connecting' | 'open' | 'error' | 'closed'
  pgEnabled: boolean | null
  lastHeartbeat: number | null
  pulses: IntelPulseEvent[]
  error: string | null
}

/**
 * Subscribes to /api/intel/events/stream SSE for the given market.
 * Buffers up to `maxBuffered` recent events; older ones drop off.
 * Returns the connection status + a rolling list of pulses for ticker rendering.
 */
export function useIntelEventStream(marketId: string | null, maxBuffered = 30): IntelEventStreamState {
  const [state, setState] = useState<IntelEventStreamState>({
    status: 'idle',
    pgEnabled: null,
    lastHeartbeat: null,
    pulses: [],
    error: null,
  })

  useEffect(() => {
    if (!marketId) return
    setState(s => ({ ...s, status: 'connecting', error: null }))
    const url = `/api/intel/events/stream?market=${encodeURIComponent(marketId)}`
    const es = new EventSource(url, { withCredentials: true })

    es.addEventListener('ready', e => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as { pgEnabled?: boolean }
        setState(s => ({ ...s, status: 'open', pgEnabled: data.pgEnabled ?? null }))
      } catch { /* ignore */ }
    })

    es.addEventListener('heartbeat', e => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as { t?: number }
        setState(s => ({ ...s, lastHeartbeat: data.t ?? Date.now() }))
      } catch { /* ignore */ }
    })

    es.addEventListener('pulse', e => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as Omit<IntelPulseEvent, 'receivedAt'>
        setState(s => {
          const next = [{ ...data, receivedAt: Date.now() }, ...s.pulses].slice(0, maxBuffered)
          return { ...s, pulses: next }
        })
      } catch { /* ignore */ }
    })

    es.onerror = () => {
      setState(s => ({ ...s, status: 'error', error: 'stream disconnected' }))
    }

    return () => {
      es.close()
      setState(s => ({ ...s, status: 'closed' }))
    }
  }, [marketId, maxBuffered])

  return state
}

// ── Foot-traffic POI density bubbles ───────────────────────────────

export interface FootTrafficCell {
  lat: number
  lng: number
  count: number
  intensity: number // 0..1
  topTags: Array<{ tag: string; count: number }>
}

export function useFootTraffic(
  market: string | null,
  enabled: boolean,
  custom?: CustomMarketBounds | null,
) {
  const [state, setState] = useState<FetchState<{ cells: FootTrafficCell[]; sampledNodes: number }>>(initial)
  const [reloadNonce, setReloadNonce] = useState(0)
  const customKey = custom ? `${custom.bbox.join(',')}|${custom.center.join(',')}|${custom.label ?? ''}` : ''
  useEffect(() => {
    if (!enabled || !market) { setState(initial()); return }
    let cancelled = false
    setState({ status: 'loading', data: null, envelope: null, error: null })
    let url = `/api/intel/foottraffic?market=${encodeURIComponent(market)}`
    if (custom) {
      url += `&bbox=${custom.bbox.join(',')}&center=${custom.center.join(',')}`
      if (custom.label) url += `&label=${encodeURIComponent(custom.label)}`
    }
    void fetchEnvelope<{ cells: FootTrafficCell[]; sampledNodes: number }>(url)
      .then(env => {
        if (cancelled) return
        setState({ status: 'ready', data: env.data, envelope: env, error: null })
      })
      .catch(err => {
        if (cancelled) return
        setState({ status: 'error', data: null, envelope: null, error: err instanceof Error ? err.message : String(err) })
      })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, enabled, customKey, reloadNonce])
  return {
    ...state,
    reload: () => setReloadNonce(n => n + 1),
  }
}

// ── Pins (sales annotation layer) ──────────────────────────────────

export type IntelPinCategory = 'sale' | 'prospect' | 'lost' | 'target' | 'note'

export interface IntelPin {
  id: number
  client: string
  market: string
  vertical: string
  category: IntelPinCategory
  lat: number
  lng: number
  label: string
  valueUsd: number | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface IntelPinsState {
  pins: IntelPin[]
  status: FetchStatus
  error: string | null
  reload: () => void
  add: (input: Omit<IntelPin, 'id' | 'client' | 'createdAt' | 'updatedAt'>) => Promise<IntelPin | null>
  update: (id: number, patch: Partial<Pick<IntelPin, 'category' | 'label' | 'valueUsd' | 'notes'>>) => Promise<IntelPin | null>
  remove: (id: number) => Promise<boolean>
}

export function useIntelPins(market: string | null, vertical: string | null): IntelPinsState {
  const [pins, setPins] = useState<IntelPin[]>([])
  const [status, setStatus] = useState<FetchStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const reloadRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!market || !vertical) {
      setPins([])
      setStatus('idle')
      return
    }
    let cancelled = false
    const load = async () => {
      setStatus('loading')
      try {
        const env = await fetchEnvelope<{ pins: IntelPin[] }>(
          `/api/intel/pins?market=${encodeURIComponent(market)}&vertical=${encodeURIComponent(vertical)}`,
        )
        if (cancelled) return
        setPins(env.data.pins ?? [])
        setStatus('ready')
        setError(null)
      } catch (err) {
        if (cancelled) return
        setStatus('error')
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    reloadRef.current = () => { void load() }
    void load()
    return () => { cancelled = true }
  }, [market, vertical])

  const add: IntelPinsState['add'] = async (input) => {
    if (!market || !vertical) return null
    try {
      const res = await fetch('/api/intel/pins', {
        method: 'POST',
        credentials: 'include',
        headers: { ...FETCH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, market, vertical }),
      })
      if (!res.ok) return null
      const env = await res.json() as { data: IntelPin }
      // Optimistic insert so the pin appears immediately without a refetch.
      setPins(prev => [env.data, ...prev])
      return env.data
    } catch {
      return null
    }
  }

  const update: IntelPinsState['update'] = async (id, patch) => {
    try {
      const res = await fetch(`/api/intel/pins/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { ...FETCH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!res.ok) return null
      const body = await res.json() as { data: IntelPin }
      setPins(prev => prev.map(p => p.id === id ? body.data : p))
      return body.data
    } catch {
      return null
    }
  }

  const remove: IntelPinsState['remove'] = async (id) => {
    try {
      const res = await fetch(`/api/intel/pins/${id}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: FETCH_HEADERS,
      })
      if (!res.ok) return false
      setPins(prev => prev.filter(p => p.id !== id))
      return true
    } catch {
      return false
    }
  }

  return { pins, status, error, reload: () => reloadRef.current(), add, update, remove }
}

// Color palette shared between map layer + legend so the visual mapping is
// defined once. Picked from the editorial.css `--aw-*` semantic colors so
// they fit the VS Code Modern Dark surface.
export const PIN_CATEGORY_COLORS: Record<IntelPinCategory, string> = {
  sale:     '#4ec9b0', // VS Code teal — success/closed
  prospect: '#ff9900', // amber — open opportunity
  lost:     '#f48771', // warm red — closed-lost
  target:   '#5b8def', // mineral blue — pre-prospect target list
  note:     '#969696', // gray — neutral annotation
}

export const PIN_CATEGORY_LABELS: Record<IntelPinCategory, string> = {
  sale:     'Sales',
  prospect: 'Prospects',
  lost:     'Lost',
  target:   'Targets',
  note:     'Notes',
}
