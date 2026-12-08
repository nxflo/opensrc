import { useEffect, useMemo, useRef } from 'react'
// Must precede leaflet.heat — sets globalThis.L for the plugin's IIFE.
import '../_leafletGlobal.js'
import L, { type FeatureGroup, type LayerGroup, type Map as LeafletMap, type Layer } from 'leaflet'
import * as turf from '@turf/turf'
import 'leaflet.heat'

import type {
  CensusByZip,
  DealerPoint,
  GeoJsonFC,
  MarketsManifest,
} from '../types.js'

export type BaseLayer = 'dark' | 'satellite' | 'hybrid'

export interface VisibilityFlags {
  zipChoropleth: boolean
  voronoi: boolean
  dealers: boolean
  aadt: boolean
  driveTimeTerritory: boolean
  rooftopHeat: boolean
  opportunity: boolean
  footTraffic: boolean
}

export interface DriveTimeByZip {
  /** Map of ZIP → {dealerId, dealerName, hue (0..360), durationSec, durationMin} */
  byZip: Record<string, { dealerId: number; dealerName: string; hue: number; durationSec: number; durationMin: number }>
}

export interface IntelMapProps {
  market: MarketsManifest['markets'][number]
  vertical: MarketsManifest['verticals'][number]
  baseLayer: BaseLayer
  visibility: VisibilityFlags
  dealers: DealerPoint[] | null
  zipsGeoJson: GeoJsonFC | null
  aadtGeoJson: GeoJsonFC | null
  census: CensusByZip | null
  onSelectDealer?: (dealer: DealerPoint) => void
  selectedDealerId?: number | null
  /** ORS-matrix-derived nearest-dealer mapping per ZIP. Drives the drive-time territory layer. */
  driveTimeByZip?: DriveTimeByZip | null
  /** Isochrone polygons for the selected dealer (drill view). */
  isochroneFC?: GeoJsonFC | null
  /** Live geo-tagged event pulses streamed from /api/intel/events/stream. */
  pulses?: PulsePoint[]
  /** Sales annotation pins (filtered by `pinsVisibleSet` when passed). */
  pins?: PinPoint[]
  /** Foot-traffic POI-density bubbles (when `visibility.footTraffic`). */
  footTrafficCells?: FootTrafficBubble[]
  /** When true, a click on the map surfaces lat/lng via `onMapClick` instead
   *  of the default no-op. Used to drop a new pin from the legend UI. */
  pinAddMode?: boolean
  /** Click-to-drop callback used when `pinAddMode` is true. */
  onMapClick?: (lat: number, lng: number) => void
  /** Imperative API surfaced after mount — reset view, capture container for PNG export. */
  onReady?: (api: IntelMapApi) => void
}

export interface PinPoint {
  id: number
  lat: number
  lng: number
  category: 'sale' | 'prospect' | 'lost' | 'target' | 'note'
  label: string
  color: string
}

export interface FootTrafficBubble {
  lat: number
  lng: number
  count: number
  intensity: number // 0..1
  topTags?: Array<{ tag: string; count: number }>
}

export interface PulsePoint {
  id: number | string
  lat: number
  lng: number
  /** Client-side wall clock when received (ms). Used for fade. */
  receivedAt: number
  /** Optional event tag — purchases/leads can render in different hues. */
  eventName?: string
}

export interface IntelMapApi {
  resetView: () => void
  getContainer: () => HTMLDivElement | null
}

const TILE_DARK = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'
const TILE_SAT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const TILE_LABELS = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}.png'

function incomeFill(hhi: number): string {
  if (!hhi) return 'rgba(80,80,80,0.18)'
  if (hhi < 55000) return 'rgba(217,156,165,0.45)'
  if (hhi < 70000) return 'rgba(232,217,163,0.45)'
  if (hhi < 80000) return 'rgba(217,221,229,0.4)'
  return 'rgba(159,199,173,0.45)'
}

function incomeStroke(hhi: number): string {
  if (!hhi) return 'rgba(80,80,80,0.4)'
  if (hhi < 55000) return 'rgba(217,156,165,0.9)'
  if (hhi < 70000) return 'rgba(232,217,163,0.9)'
  if (hhi < 80000) return 'rgba(217,221,229,0.9)'
  return 'rgba(159,199,173,0.9)'
}

function aadtStyle(aadt: number): { color: string; weight: number } {
  if (aadt < 5000) return { color: 'rgba(217,221,229,0.4)', weight: 1.5 }
  if (aadt < 15000) return { color: 'rgba(232,217,163,0.7)', weight: 2.5 }
  if (aadt < 25000) return { color: 'rgba(232,184,154,0.85)', weight: 4 }
  return { color: 'rgba(217,156,165,1)', weight: 5 }
}

/**
 * Pick the most recent AADT value across the segment's year columns.
 * The SD DOT feature has Adt01..Adt10 for the last 10 years.
 */
function latestAadt(props: Record<string, unknown>): number {
  let max = 0
  for (let i = 1; i <= 10; i++) {
    const key = `Adt${String(i).padStart(2, '0')}Nbr`
    const v = props[key]
    if (typeof v === 'number' && v > max) max = v
  }
  return max
}

function hueForPulseEvent(eventName?: string): number {
  if (eventName === 'Purchase') return 145
  if (eventName === 'Lead') return 28
  return 200
}

export function IntelMap(props: IntelMapProps) {
  const {
    market, vertical, baseLayer, visibility,
    dealers, zipsGeoJson, aadtGeoJson, census,
    onSelectDealer, selectedDealerId,
    driveTimeByZip, isochroneFC, pulses, pins, footTrafficCells, pinAddMode, onMapClick, onReady,
  } = props

  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<LeafletMap | null>(null)
  const tileRef = useRef<L.TileLayer | null>(null)
  const labelRef = useRef<L.TileLayer | null>(null)
  const onMapClickRef = useRef(onMapClick)
  const pinAddModeRef = useRef(pinAddMode)
  // Track refs so the click handler attached once at mount can read current
  // values without forcing a remount on every prop change.
  useEffect(() => { onMapClickRef.current = onMapClick }, [onMapClick])
  useEffect(() => { pinAddModeRef.current = pinAddMode }, [pinAddMode])
  const layerRefs = useRef<{
    zip: FeatureGroup | null
    voronoi: FeatureGroup | null
    aadt: FeatureGroup | null
    dealers: LayerGroup | null
    driveTime: FeatureGroup | null
    isochrone: FeatureGroup | null
    rooftopHeat: Layer | null
    opportunity: FeatureGroup | null
    pins: LayerGroup | null
    footTraffic: LayerGroup | null
  }>({ zip: null, voronoi: null, aadt: null, dealers: null, driveTime: null, isochrone: null, rooftopHeat: null, opportunity: null, pins: null, footTraffic: null })

  // Mount once. Children layers register/unregister via their own effects.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, {
      center: market.center,
      zoom: market.zoom,
      zoomControl: true,
      attributionControl: true,
    })
    mapRef.current = map

    // Leaflet measures the container at L.map() time. If the parent's flex
    // layout hasn't settled yet (e.g., we're mounted inside a flex column
    // that's still resolving), the map's tile grid renders at the wrong
    // size — visible as "half the map missing". Two recalcs after mount
    // cover both the immediate post-paint case and a slow font/layout pass.
    const fix1 = requestAnimationFrame(() => mapRef.current?.invalidateSize())
    const fix2 = setTimeout(() => mapRef.current?.invalidateSize(), 250)

    // Also recalc on window resize so a sidebar collapse / devtools open
    // doesn't leave half the map gray. Leaflet does its own resize hook
    // for window events, but only when the map element itself resizes —
    // which won't fire if the parent flex item resizes around a fixed
    // child. Cheap to add a redundant listener.
    const onResize = () => mapRef.current?.invalidateSize()
    window.addEventListener('resize', onResize)

    // ResizeObserver catches container-only resizes (chat bar expanding,
    // legend appearing, drill panel toggling) where window stays the same
    // size. Without this the bottom strip turns gray when the chat slides
    // up because the map container shrank but Leaflet didn't know.
    const ro = new ResizeObserver(() => mapRef.current?.invalidateSize())
    if (containerRef.current) ro.observe(containerRef.current)

    // Single click handler that defers to refs so pinAddMode/onMapClick can
    // change without remounting the map. When pin-add mode is armed, fire
    // the callback; otherwise no-op (default Leaflet behavior remains for
    // pan/zoom). The cursor flip is handled in CSS via .intel-map.add-mode.
    const clickHandler = (e: L.LeafletMouseEvent) => {
      if (!pinAddModeRef.current) return
      onMapClickRef.current?.(e.latlng.lat, e.latlng.lng)
    }
    map.on('click', clickHandler)

    onReady?.({
      resetView: () => map.setView(market.center, market.zoom),
      getContainer: () => containerRef.current,
    })
    return () => {
      cancelAnimationFrame(fix1)
      clearTimeout(fix2)
      window.removeEventListener('resize', onResize)
      ro.disconnect()
      map.off('click', clickHandler)
      map.remove()
      mapRef.current = null
      tileRef.current = null
      labelRef.current = null
      layerRefs.current = { zip: null, voronoi: null, aadt: null, dealers: null, driveTime: null, isochrone: null, rooftopHeat: null, opportunity: null, pins: null, footTraffic: null }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Recenter only when the market IDENTITY changes — not on every render.
  // Previously `market.center` was in the deps; because the IntelDashboard
  // rebuilds the market object each render (especially when the search bar
  // synthesizes one), `center` was a fresh array reference every time and
  // setView fired on every state change. That made the map "snap back" the
  // moment the user zoomed/panned, looking like a broken zoom-out bug.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    map.setView(market.center, market.zoom)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market.id])

  // Switch base tile layer
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileRef.current) { map.removeLayer(tileRef.current); tileRef.current = null }
    if (labelRef.current) { map.removeLayer(labelRef.current); labelRef.current = null }

    const attribution = '&copy; OSM &copy; Carto · Esri · SD DOT · Census ACS · @nxflo'
    if (baseLayer === 'dark') {
      tileRef.current = L.tileLayer(TILE_DARK, { attribution, subdomains: 'abcd', maxZoom: 20 }).addTo(map)
    } else if (baseLayer === 'satellite') {
      tileRef.current = L.tileLayer(TILE_SAT, { attribution, maxZoom: 19 }).addTo(map)
    } else {
      tileRef.current = L.tileLayer(TILE_SAT, { attribution, maxZoom: 19 }).addTo(map)
      labelRef.current = L.tileLayer(TILE_LABELS, { subdomains: 'abcd', maxZoom: 20, opacity: 0.95 }).addTo(map)
    }
  }, [baseLayer])

  // ZIP choropleth layer
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.zip) { map.removeLayer(layerRefs.current.zip); layerRefs.current.zip = null }
    if (!visibility.zipChoropleth || !zipsGeoJson || !census) return
    const group = L.featureGroup().addTo(map)
    for (const feature of zipsGeoJson.features) {
      const props = feature.properties as { ZCTA5CE10?: string }
      const zip = props.ZCTA5CE10 ?? ''
      const stats = census[zip]
      const hhi = stats?.income ?? 0
      const layer = L.geoJSON(feature as never, {
        style: () => ({
          fillColor: incomeFill(hhi),
          fillOpacity: 1,
          color: incomeStroke(hhi),
          weight: 1,
          opacity: 0.7,
        }),
      }).bindPopup(`
        <div style="font-family:'Inter',sans-serif;min-width:180px;">
          <div style="font-family:'Space Grotesk',sans-serif;font-size:18px;font-weight:600;color:#e8e8ed;">ZIP ${zip}</div>
          <div style="display:flex;justify-content:space-between;margin-top:6px;font-size:12px;"><span style="color:#9ca3af;">Median HHI</span><span style="font-weight:500;">${stats?.income ? '$' + stats.income.toLocaleString() : '—'}</span></div>
          <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:12px;"><span style="color:#9ca3af;">Population</span><span style="font-weight:500;">${stats?.population ? stats.population.toLocaleString() : '—'}</span></div>
          <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:12px;"><span style="color:#9ca3af;">Median Home</span><span style="font-weight:500;">${stats?.medianHomeValue ? '$' + stats.medianHomeValue.toLocaleString() : '—'}</span></div>
        </div>
      `)
      group.addLayer(layer)
    }
    layerRefs.current.zip = group
  }, [visibility.zipChoropleth, zipsGeoJson, census])

  // AADT layer
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.aadt) { map.removeLayer(layerRefs.current.aadt); layerRefs.current.aadt = null }
    if (!visibility.aadt || !aadtGeoJson) return
    // Sort so heaviest highways draw on top
    const sorted = [...aadtGeoJson.features]
      .map(f => ({ f, aadt: latestAadt(f.properties) }))
      .sort((a, b) => a.aadt - b.aadt)
    const group = L.featureGroup().addTo(map)
    for (const { f, aadt } of sorted) {
      if (aadt === 0) continue
      const style = aadtStyle(aadt)
      const layer = L.geoJSON(f as never, {
        style: () => ({ color: style.color, weight: style.weight, opacity: 0.85 }),
      }).bindPopup(`
        <div style="font-family:'Inter',sans-serif;min-width:160px;">
          <div style="font-family:'Space Grotesk',sans-serif;font-size:14px;font-weight:600;color:#e8e8ed;">Hwy ${(f.properties.HighwayNbr as string | undefined) ?? '?'}</div>
          <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:12px;"><span style="color:#9ca3af;">AADT</span><span style="font-weight:500;">${aadt.toLocaleString()}</span></div>
          <div style="display:flex;justify-content:space-between;font-size:12px;"><span style="color:#9ca3af;">Trucks %</span><span style="font-weight:500;">${typeof f.properties.TruckPercentNbr === 'number' ? f.properties.TruckPercentNbr.toFixed(1) : '—'}</span></div>
        </div>
      `)
      group.addLayer(layer)
    }
    layerRefs.current.aadt = group
  }, [visibility.aadt, aadtGeoJson])

  // Voronoi territories from dealer points
  const voronoiFC = useMemo(() => {
    if (!visibility.voronoi || !vertical.voronoiEnabled || !dealers || dealers.length < 2) return null
    const named = dealers.filter(d => d.named)
    if (named.length < 2) return null
    const points = turf.featureCollection(
      named.map(d => turf.point([d.lng, d.lat], { id: d.id, name: d.name }))
    )
    const [s, w, n, e] = market.bbox
    try {
      return turf.voronoi(points, { bbox: [w, s, e, n] }) as GeoJsonFC
    } catch {
      return null
    }
  }, [visibility.voronoi, vertical.voronoiEnabled, dealers, market.bbox])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.voronoi) { map.removeLayer(layerRefs.current.voronoi); layerRefs.current.voronoi = null }
    if (!voronoiFC) return
    const group = L.featureGroup().addTo(map)
    for (const cell of voronoiFC.features) {
      if (!cell || !cell.geometry) continue
      const layer = L.geoJSON(cell as never, {
        style: () => ({
          color: 'rgba(217,221,229,0.4)',
          weight: 1,
          opacity: 0.6,
          fillColor: 'rgba(217,221,229,0.02)',
          fillOpacity: 1,
          dashArray: '3,4',
        }),
      })
      group.addLayer(layer)
    }
    layerRefs.current.voronoi = group
  }, [voronoiFC])

  // Drive-time territory layer — colors each ZIP by which dealer is closest by drive time.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.driveTime) { map.removeLayer(layerRefs.current.driveTime); layerRefs.current.driveTime = null }
    if (!visibility.driveTimeTerritory || !zipsGeoJson || !driveTimeByZip) return
    const group = L.featureGroup().addTo(map)
    for (const feature of zipsGeoJson.features) {
      const props = feature.properties as { ZCTA5CE10?: string }
      const zip = props.ZCTA5CE10 ?? ''
      const cell = driveTimeByZip.byZip[zip]
      if (!cell) continue
      const fill = `hsla(${cell.hue}, 60%, 65%, 0.32)`
      const stroke = `hsla(${cell.hue}, 70%, 70%, 0.95)`
      const layer = L.geoJSON(feature as never, {
        style: () => ({
          fillColor: fill,
          fillOpacity: 1,
          color: stroke,
          weight: 1.5,
          opacity: 0.9,
          dashArray: '4,3',
        }),
      }).bindPopup(`
        <div style="font-family:'Inter',sans-serif;min-width:200px;">
          <div style="font-family:'Space Grotesk',sans-serif;font-size:18px;font-weight:600;color:#e8e8ed;">ZIP ${zip}</div>
          <div style="font-family:'Space Grotesk',monospace;font-size:9px;letter-spacing:0.15em;text-transform:uppercase;color:hsla(${cell.hue},70%,70%,0.95);margin:4px 0 8px;">⌬ Closest by drive time</div>
          <div style="display:flex;justify-content:space-between;font-size:12px;"><span style="color:#9ca3af;">Dominant dealer</span><span style="font-weight:500;">${cell.dealerName}</span></div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:4px;"><span style="color:#9ca3af;">Drive time</span><span style="font-weight:500;">${cell.durationMin.toFixed(1)} min</span></div>
        </div>
      `)
      group.addLayer(layer)
    }
    layerRefs.current.driveTime = group
  }, [visibility.driveTimeTerritory, zipsGeoJson, driveTimeByZip])

  // Isochrone overlay (drill view) — fades when no dealer selected.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.isochrone) { map.removeLayer(layerRefs.current.isochrone); layerRefs.current.isochrone = null }
    if (!isochroneFC || !isochroneFC.features?.length) return
    const group = L.featureGroup().addTo(map)
    // Sort by range desc so 20-min draws under 10-min
    const features = [...isochroneFC.features].sort((a, b) => {
      const av = (a.properties.value as number | undefined) ?? 0
      const bv = (b.properties.value as number | undefined) ?? 0
      return bv - av
    })
    features.forEach((f, idx) => {
      const isOuter = idx === 0
      const layer = L.geoJSON(f as never, {
        style: () => ({
          color: 'rgba(52, 211, 153, 0.95)',
          weight: 2,
          opacity: isOuter ? 0.6 : 0.95,
          fillColor: 'rgba(52, 211, 153, 0.06)',
          fillOpacity: isOuter ? 1 : 1,
          dashArray: isOuter ? '6,4' : undefined,
        }),
      })
      group.addLayer(layer)
    })
    layerRefs.current.isochrone = group
  }, [isochroneFC])

  // Rooftop density heat layer (KDE via leaflet.heat)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.rooftopHeat) { map.removeLayer(layerRefs.current.rooftopHeat); layerRefs.current.rooftopHeat = null }
    if (!visibility.rooftopHeat || !dealers) return
    const points = dealers.map(d => [d.lat, d.lng, 1.0] as [number, number, number])
    const heat = (L as unknown as { heatLayer: (pts: unknown, opts: unknown) => Layer }).heatLayer(points, {
      radius: 55,
      blur: 45,
      maxZoom: 17,
      gradient: {
        0.0: 'rgba(159,199,173,0)',
        0.2: 'rgba(159,199,173,0.45)',
        0.5: 'rgba(232,217,163,0.55)',
        0.8: 'rgba(217,156,165,0.75)',
        1.0: 'rgba(217,156,165,0.95)',
      },
    }).addTo(map)
    layerRefs.current.rooftopHeat = heat
  }, [visibility.rooftopHeat, dealers])

  // Opportunity Zones (high HHI ∩ low rooftop density per ZIP)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.opportunity) { map.removeLayer(layerRefs.current.opportunity); layerRefs.current.opportunity = null }
    if (!visibility.opportunity || !zipsGeoJson || !census || !dealers) return

    // Count dealers per ZIP via point-in-polygon
    const dealerCounts: Record<string, number> = {}
    for (const feature of zipsGeoJson.features) {
      const zip = String(feature.properties.ZCTA5CE10 ?? feature.properties.ZCTA5CE20 ?? feature.properties.zip ?? '')
      if (!zip) continue
      let count = 0
      for (const d of dealers) {
        try {
          if (turf.booleanPointInPolygon(turf.point([d.lng, d.lat]), feature as never)) count++
        } catch { /* ignore */ }
      }
      dealerCounts[zip] = count
    }

    const group = L.featureGroup().addTo(map)
    for (const feature of zipsGeoJson.features) {
      const zip = String(feature.properties.ZCTA5CE10 ?? feature.properties.ZCTA5CE20 ?? feature.properties.zip ?? '')
      const stats = census[zip]
      if (!stats || stats.population < 1000) continue
      const dealers_ = dealerCounts[zip] ?? 0
      const dealersPerCap = (dealers_ + 0.5) / (stats.population / 10000)
      const incomeScore = Math.max(0, (stats.income - 50000) / 50000)
      const score = incomeScore / Math.max(0.1, dealersPerCap)
      if (score < 1.0) continue // only highlight clear opportunities
      const layer = L.geoJSON(feature as never, {
        style: {
          color: 'rgba(52, 211, 153, 0.95)',
          weight: 2,
          fillColor: 'rgba(52, 211, 153, 0.18)',
          fillOpacity: 1,
          dashArray: '6,4',
        },
      }).bindTooltip(
        `<div style="font-family:'Inter',sans-serif;min-width:180px;">
           <div style="font-weight:600;color:#34d399;font-size:13px;margin-bottom:4px;">ZIP ${zip} · opportunity</div>
           <div style="display:flex;justify-content:space-between;font-size:12px;"><span style="color:#9ca3af;">Median HHI</span><span>$${stats.income.toLocaleString()}</span></div>
           <div style="display:flex;justify-content:space-between;font-size:12px;"><span style="color:#9ca3af;">Dealers</span><span>${dealers_}</span></div>
           <div style="display:flex;justify-content:space-between;font-size:12px;"><span style="color:#9ca3af;">Score</span><span style="color:#34d399;">${score.toFixed(2)}</span></div>
         </div>`,
        { sticky: true },
      )
      group.addLayer(layer)
    }
    layerRefs.current.opportunity = group
  }, [visibility.opportunity, zipsGeoJson, census, dealers])

  // Pin layer — workspace-owned sales annotations. Popup labels are
  // user-controlled strings, so they MUST go through this escape before
  // being interpolated into innerHTML.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const escapeHtml = (s: string): string => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

  // Workspace-owned sales annotations. Re-renders on pins prop
  // change; markers carry a Leaflet popup with the label and category. The
  // layer is recreated wholesale on change because the list is small (<200)
  // and individual marker diffing isn't worth the bookkeeping cost.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.pins) {
      map.removeLayer(layerRefs.current.pins)
      layerRefs.current.pins = null
    }
    if (!pins || pins.length === 0) return
    const group = L.layerGroup().addTo(map)
    for (const p of pins) {
      const icon = L.divIcon({
        className: 'intel-pin-marker',
        html: `<div style="width:14px;height:14px;border-radius:50%;background:${p.color};border:2px solid #050507;box-shadow:0 0 6px ${p.color}99;"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      })
      const marker = L.marker([p.lat, p.lng], { icon, title: p.label })
      marker.bindPopup(`
        <div style="font-family:var(--aw-font,sans-serif);font-size:12px;min-width:160px">
          <div style="font-weight:600;color:${p.color};text-transform:uppercase;letter-spacing:0.05em;font-size:10px;margin-bottom:4px">${escapeHtml(p.category)}</div>
          <div style="color:#e8e8ed;font-size:13px">${escapeHtml(p.label)}</div>
          <div style="color:rgba(255,255,255,0.4);font-size:10px;margin-top:6px;font-family:monospace">${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}</div>
        </div>
      `)
      marker.addTo(group)
    }
    layerRefs.current.pins = group
  }, [pins])

  // Foot-traffic bubble layer — OSM POI density as a proxy. Larger bubble
  // + higher opacity = higher amenity count. Source explained in the popup
  // so the user knows this is live POI data, not paid SafeGraph/Placer.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.footTraffic) {
      map.removeLayer(layerRefs.current.footTraffic)
      layerRefs.current.footTraffic = null
    }
    if (!visibility.footTraffic || !footTrafficCells || footTrafficCells.length === 0) return
    const group = L.layerGroup().addTo(map)
    for (const cell of footTrafficCells) {
      // Bubble radius in meters scales with sqrt(count) so the busiest
      // downtown blocks dominate without dwarfing everything else.
      const radius = 120 + Math.sqrt(cell.count) * 70
      const intensity = Math.max(0.15, Math.min(1, cell.intensity))
      const circle = L.circle([cell.lat, cell.lng], {
        radius,
        color: '#ff9900',
        weight: 1,
        opacity: 0.55 * intensity + 0.25,
        fillColor: '#ff9900',
        fillOpacity: 0.18 * intensity + 0.06,
        interactive: true,
      }).addTo(group)
      const tagSummary = (cell.topTags ?? [])
        .map(t => `${t.tag} ×${t.count}`)
        .join('<br>')
      circle.bindPopup(`
        <div style="font-family:'Inter',sans-serif;font-size:12px;min-width:180px">
          <div style="font-weight:600;color:#ff9900;text-transform:uppercase;letter-spacing:0.05em;font-size:10px;margin-bottom:4px">FOOT-TRAFFIC HOTSPOT</div>
          <div style="color:#e8e8ed;font-size:13px;margin-bottom:6px"><strong>${cell.count}</strong> POIs in this ~500m cell</div>
          ${tagSummary ? `<div style="color:rgba(255,255,255,0.55);font-size:11px;line-height:1.55">${tagSummary}</div>` : ''}
          <div style="color:rgba(255,255,255,0.35);font-size:10px;margin-top:6px;font-style:italic">Source: OSM POIs (proxy). Real foot traffic = paid (SafeGraph / Placer).</div>
        </div>
      `)
    }
    layerRefs.current.footTraffic = group
  }, [visibility.footTraffic, footTrafficCells])

  // Cursor flip when pin-add mode is armed so the user knows the next
  // click drops a pin. Kept inline since it's two lines and tied to the
  // container element.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    el.style.cursor = pinAddMode ? 'crosshair' : ''
  }, [pinAddMode])

  // Pulse layer — animated decay circles for live geo-tagged events.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!pulses || pulses.length === 0) return
    const PULSE_LIFE_MS = 4000
    const MAX_RADIUS_M = 4500
    const layerGroup = L.layerGroup().addTo(map)
    interface PulseEntry { circle: L.Circle; bornAt: number; eventName?: string }
    const entries: PulseEntry[] = []
    const seen = new Set<number | string>()
    for (const p of pulses) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
      if (Date.now() - p.receivedAt > PULSE_LIFE_MS) continue
      const hue = hueForPulseEvent(p.eventName)
      const c = L.circle([p.lat, p.lng], {
        radius: 80,
        color: `hsl(${hue},85%,60%)`,
        weight: 2,
        opacity: 0.95,
        fillColor: `hsl(${hue},85%,55%)`,
        fillOpacity: 0.18,
        interactive: false,
      }).addTo(layerGroup)
      entries.push({ circle: c, bornAt: p.receivedAt, eventName: p.eventName })
    }

    let cancelled = false
    const tick = () => {
      if (cancelled) return
      const now = Date.now()
      let alive = false
      for (const e of entries) {
        const age = now - e.bornAt
        if (age >= PULSE_LIFE_MS) {
          e.circle.setStyle({ opacity: 0, fillOpacity: 0 })
          continue
        }
        alive = true
        const t = age / PULSE_LIFE_MS // 0..1
        const radius = 80 + (MAX_RADIUS_M - 80) * t
        const opacity = 0.95 * (1 - t)
        const fillOpacity = 0.18 * (1 - t)
        e.circle.setRadius(radius)
        e.circle.setStyle({ opacity, fillOpacity })
      }
      if (alive) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)

    return () => {
      cancelled = true
      map.removeLayer(layerGroup)
    }
  }, [pulses])

  // Dealer pins
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (layerRefs.current.dealers) { map.removeLayer(layerRefs.current.dealers); layerRefs.current.dealers = null }
    if (!visibility.dealers || !dealers) return
    const group = L.layerGroup().addTo(map)
    const dimIcon = L.divIcon({
      className: 'nxflo-dealer-dim',
      html: '<div style="width:10px;height:10px;border-radius:50%;background:#9fc7ad;border:2px solid #050507;box-shadow:0 0 8px rgba(159,199,173,0.55);"></div>',
      iconSize: [10, 10], iconAnchor: [5, 5],
    })
    const namedIcon = L.divIcon({
      className: 'nxflo-dealer-named',
      html: '<div style="width:14px;height:14px;border-radius:50%;background:#e8e8ed;border:2px solid #050507;box-shadow:0 0 12px rgba(232,232,237,0.7);"></div>',
      iconSize: [14, 14], iconAnchor: [7, 7],
    })
    const selectedIcon = L.divIcon({
      className: 'nxflo-dealer-selected',
      html: '<div style="width:18px;height:18px;border-radius:50%;background:#34d399;border:3px solid #050507;box-shadow:0 0 18px rgba(52,211,153,0.9);"></div>',
      iconSize: [18, 18], iconAnchor: [9, 9],
    })
    for (const d of dealers) {
      const isSelected = selectedDealerId === d.id
      let icon = dimIcon
      if (d.named) icon = namedIcon
      if (isSelected) icon = selectedIcon
      const m = L.marker([d.lat, d.lng], { icon })
      m.bindPopup(`
        <div style="font-family:'Inter',sans-serif;min-width:200px;">
          <div style="font-weight:600;color:#e8e8ed;font-size:14px;margin-bottom:4px;">${d.name}</div>
          ${d.brand ? `<div style="font-size:10px;color:#34d399;text-transform:uppercase;letter-spacing:0.12em;margin-bottom:6px;">${d.brand}</div>` : ''}
          ${d.addr ? `<div style="font-size:12px;color:#9ca3af;">${d.addr}, ${d.city}</div>` : ''}
        </div>
      `)
      m.on('click', () => { onSelectDealer?.(d) })
      group.addLayer(m)
    }
    layerRefs.current.dealers = group
  }, [visibility.dealers, dealers, selectedDealerId, onSelectDealer])

  return (
    <>
      <style>{`
        .leaflet-container { background: #050507 !important; font-family: 'Inter', sans-serif; }
        .leaflet-popup-content-wrapper {
          background: #0a0a0f;
          color: #e8e8ed;
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 4px;
          box-shadow: 0 4px 24px rgba(0,0,0,0.6);
        }
        .leaflet-popup-tip { background: #0a0a0f; border: 1px solid rgba(255,255,255,0.1); }
        .leaflet-popup-content { margin: 12px 16px; font-family: 'Inter', sans-serif; }
        .leaflet-control-attribution {
          background: rgba(10,10,15,0.92) !important;
          color: rgba(255,255,255,0.4) !important;
          font-size: 10px !important;
        }
        .leaflet-control-attribution a { color: rgba(255,255,255,0.55) !important; }
        .leaflet-control-zoom a {
          background: #0a0a0f !important;
          color: #e8e8ed !important;
          border: 1px solid rgba(255,255,255,0.1) !important;
        }
        .leaflet-control-zoom a:hover { background: rgba(255,255,255,0.05) !important; }
      `}</style>
      <div ref={containerRef} style={{ flex: 1, width: '100%', minHeight: 320, background: '#050507' }} />
    </>
  )
}

interface IntelMapHandle {
  flyTo: (lat: number, lng: number, zoom?: number) => void
}

/** Optional imperative handle for parent components needing to fly the map. */
export function useIntelMapFly(_ref: { current: LeafletMap | null }): IntelMapHandle {
  return useMemo<IntelMapHandle>(() => ({
    flyTo: () => { /* placeholder — wire when parent needs imperative control */ },
  }), [])
}

// Helper: map base-tile string to a pretty label.
export function baseLayerLabel(b: BaseLayer): string {
  if (b === 'satellite') return 'Satellite'
  if (b === 'hybrid') return 'Hybrid'
  return 'Dark'
}
