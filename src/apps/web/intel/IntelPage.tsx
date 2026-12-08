import { useEffect, useMemo, useState } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import * as turf from '@turf/turf'
import { toPng } from 'html-to-image'
import { BrandName } from '../components/BrandName.js'
import { useAuth } from '../contexts/AuthContext.js'
import {
  useManifest,
  useDealers,
  useCensus,
  useStaticGeoJson,
  useTelemetry,
  useIntelEventStream,
  useIntelPins,
  useFootTraffic,
  PIN_CATEGORY_COLORS,
  fetchDriveTimeMatrix,
  fetchIsochrone,
  saveSnapshot,
  type FetchStatus,
  type IntelPinCategory,
} from './hooks/useIntelData.js'
import { IntelMap, type BaseLayer, type DriveTimeByZip, type IntelMapApi, type PinPoint, type VisibilityFlags } from './components/IntelMap.js'
import { PinLegend } from './components/PinLegend.js'
import { PinAddModal } from './components/PinAddModal.js'
import { IntelChatBar } from './components/IntelChatBar.js'
import { MarketSearch, type GeocodeHit } from './components/MarketSearch.js'
import { DataLabel } from './components/DataLabel.js'
import type { DealerPoint, GeoJsonFC } from './types.js'

export function IntelPage() {
  const params = useParams<{ vertical?: string; market?: string }>()
  const verticalId = params.vertical ?? ''
  const marketId = params.market ?? ''
  const { session } = useAuth()
  const manifest = useManifest()

  if (manifest.status === 'loading') return <Shell title="Intel" subtitle="Loading registry…" />
  if (manifest.status === 'error' || !manifest.data) {
    return (
      <Shell title="Intel — Unavailable" subtitle={manifest.error ?? 'Registry fetch failed'}>
        <p style={msgText}>The intel registry could not be loaded. Super-user access required.</p>
      </Shell>
    )
  }

  const market = manifest.data.markets.find(x => x.id === marketId) ?? null
  const vertical = manifest.data.verticals.find(x => x.id === verticalId) ?? null

  if (!market || !vertical) {
    return (
      <Shell title="Intel — Unknown configuration" subtitle={`${verticalId || '—'} / ${marketId || '—'}`}>
        <p style={msgText}>That vertical/market combination isn't configured.</p>
        <p style={{ ...msgText, marginTop: 16 }}>Available combinations:</p>
        <ul style={{ listStyle: 'none', padding: 0, marginTop: 8 }}>
          {manifest.data.verticals.flatMap(v =>
            manifest.data!.markets.map(mk => (
              <li key={`${v.id}-${mk.id}`} style={{ padding: '4px 0' }}>
                <Link to={`/intel/${v.id}/${mk.id}`} style={linkStyle}>
                  {v.label} / {mk.label}
                </Link>
              </li>
            ))
          )}
        </ul>
      </Shell>
    )
  }

  return (
    <IntelDashboardWithNav
      market={market}
      vertical={vertical}
      orsConfigured={manifest.data.orsConfigured}
      viewerName={session?.displayName ?? null}
      curated={manifest.data.markets.map(m => ({ id: m.id, label: m.label }))}
    />
  )
}

function IntelDashboardWithNav(props: Omit<IntelDashboardProps, 'onPickCurated'> & { curated: IntelDashboardProps['curated'] }) {
  const navigate = useNavigate()
  return (
    <IntelDashboard
      {...props}
      onPickCurated={(id) => navigate(`/intel/${props.vertical.id}/${id}`)}
    />
  )
}

interface IntelDashboardProps {
  market: NonNullable<ReturnType<typeof useManifest>['data']>['markets'][number]
  vertical: NonNullable<ReturnType<typeof useManifest>['data']>['verticals'][number]
  orsConfigured: boolean
  viewerName: string | null
  /** Curated markets list — surfaced in the search bar as instant picks. */
  curated: Array<{ id: string; label: string }>
  /** Called when user picks a curated market — caller navigates the URL. */
  onPickCurated: (id: string) => void
}

type ActiveMarket = IntelDashboardProps['market']

// Synthesize a MarketConfig-compatible object from a Census geocoder hit.
// Empty asset paths cause useStaticGeoJson to stay idle and useCensus to
// return an error envelope — both layers gracefully degrade.
function synthesizeMarket(hit: GeocodeHit): ActiveMarket {
  return {
    id: hit.id,
    label: hit.label,
    region: hit.state ?? 'USA',
    center: [hit.lat, hit.lng],
    zoom: 11,
    bbox: hit.bbox,
    zips: [],
    assets: { zipsGeoJson: '', aadtGeoJson: '' },
    buyerRatePerCapita: 0.17, // US national default
  } as ActiveMarket
}

function IntelDashboard({ market: routeMarket, vertical, orsConfigured, viewerName, curated, onPickCurated }: IntelDashboardProps) {
  // Search bar can swap to any US city via the Census geocoder. When
  // `searchMarket` is set, all map data flows reference the synthesized
  // bounds. URL stays on the route market so reload returns to the curated
  // view — that's intentional for v1; custom markets aren't shareable yet.
  const [searchMarket, setSearchMarket] = useState<GeocodeHit | null>(null)
  const market: ActiveMarket = searchMarket ? synthesizeMarket(searchMarket) : routeMarket
  const isCustomMarket = searchMarket !== null
  const [baseLayer, setBaseLayer] = useState<BaseLayer>('dark')
  const [visibility, setVisibility] = useState<VisibilityFlags>({
    zipChoropleth: true,
    voronoi: vertical.voronoiEnabled,
    dealers: true,
    aadt: true,
    driveTimeTerritory: false,
    rooftopHeat: false,
    opportunity: false,
    footTraffic: false,
  })
  const [mapApi, setMapApi] = useState<IntelMapApi | null>(null)
  const [pngState, setPngState] = useState<{ status: 'idle' | 'rendering' | 'error'; message: string | null }>({ status: 'idle', message: null })
  const [selectedDealer, setSelectedDealer] = useState<DealerPoint | null>(null)
  const [isochrone, setIsochrone] = useState<{ fc: GeoJsonFC; dealerId: number } | null>(null)
  const [isochroneStatus, setIsochroneStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [driveTimeByZip, setDriveTimeByZip] = useState<DriveTimeByZip | null>(null)
  const [driveTimeStatus, setDriveTimeStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [driveTimeError, setDriveTimeError] = useState<string | null>(null)
  const [exportState, setExportState] = useState<{ status: 'idle' | 'saving' | 'saved' | 'error'; message: string | null }>({ status: 'idle', message: null })

  const dealers = useDealers(
    market.id,
    vertical.id,
    isCustomMarket ? { bbox: market.bbox, center: market.center, label: market.label } : null,
  )
  const census = useCensus(market.id)
  const zipsGeoJson = useStaticGeoJson(market.assets.zipsGeoJson)
  const aadtGeoJson = useStaticGeoJson(market.assets.aadtGeoJson)
  const telemetry = useTelemetry(8000)
  const eventStream = useIntelEventStream(market.id, 30)
  const pinsState = useIntelPins(market.id, vertical.id)
  const footTraffic = useFootTraffic(
    market.id,
    visibility.footTraffic,
    isCustomMarket ? { bbox: market.bbox, center: market.center, label: market.label } : null,
  )

  // Empty set means "show all"; non-empty filters to selected categories.
  const [pinVisibility, setPinVisibility] = useState<Set<IntelPinCategory>>(new Set())
  const [pinAddMode, setPinAddMode] = useState(false)
  const [pendingPinLatLng, setPendingPinLatLng] = useState<{ lat: number; lng: number } | null>(null)

  const visiblePins: PinPoint[] = useMemo(() => {
    const filterActive = pinVisibility.size > 0
    return pinsState.pins
      .filter(p => !filterActive || pinVisibility.has(p.category))
      .map(p => ({
        id: p.id,
        lat: p.lat,
        lng: p.lng,
        category: p.category,
        label: p.label,
        color: PIN_CATEGORY_COLORS[p.category],
      }))
  }, [pinsState.pins, pinVisibility])

  const popTotal = useMemo(() => {
    if (!census.data) return null
    return Object.values(census.data).reduce((acc, z) => acc + (z.population || 0), 0)
  }, [census.data])

  const medianHhi = useMemo(() => {
    if (!census.data || !popTotal) return null
    const sum = Object.values(census.data).reduce((acc, z) => acc + (z.income * z.population), 0)
    return Math.round(sum / popTotal)
  }, [census.data, popTotal])

  // Drill stats — recomputed when selectedDealer or supporting data changes.
  const drillStats = useMemo(() => {
    if (!selectedDealer || !census.data || !zipsGeoJson.data || !dealers.data) return null
    return computeDealerStats({
      dealer: selectedDealer,
      allDealers: dealers.data,
      zipsGeoJson: zipsGeoJson.data,
      aadtGeoJson: aadtGeoJson.data,
      census: census.data,
      catchmentMiles: vertical.defaultCatchmentMiles,
      buyerRatePerCapita: market.buyerRatePerCapita,
    })
  }, [selectedDealer, dealers.data, zipsGeoJson.data, aadtGeoJson.data, census.data, vertical.defaultCatchmentMiles, market.buyerRatePerCapita])

  // Fetch isochrone for the selected dealer (only if a dealer is picked).
  useEffect(() => {
    if (!selectedDealer || !orsConfigured) {
      setIsochrone(null)
      setIsochroneStatus('idle')
      return
    }
    let cancelled = false
    setIsochroneStatus('loading')
    void fetchIsochrone([selectedDealer.lng, selectedDealer.lat], vertical.isochroneRanges)
      .then(env => {
        if (cancelled) return
        setIsochrone({ fc: env.data.geojson as GeoJsonFC, dealerId: selectedDealer.id })
        setIsochroneStatus('idle')
      })
      .catch(() => { if (!cancelled) setIsochroneStatus('error') })
    return () => { cancelled = true }
  }, [selectedDealer, orsConfigured, vertical.isochroneRanges])

  // Build drive-time territory matrix (one shot per data set + when toggle enabled).
  useEffect(() => {
    if (!visibility.driveTimeTerritory) return
    if (driveTimeByZip || driveTimeStatus === 'loading' || driveTimeStatus === 'error') return
    if (!orsConfigured || !zipsGeoJson.data || !dealers.data) return
    const named = dealers.data.filter(d => d.named).slice(0, 50)
    if (named.length < 2) return
    let cancelled = false
    setDriveTimeStatus('loading')
    setDriveTimeError(null)
    const sources: [number, number][] = zipsGeoJson.data.features.map(f => {
      const c = turf.centroid(f as never)
      const [lng, lat] = c.geometry.coordinates as [number, number]
      return [lng, lat]
    })
    const destinations: [number, number][] = named.map(d => [d.lng, d.lat])
    void fetchDriveTimeMatrix({ sources, destinations })
      .then(env => {
        if (cancelled) return
        const byZip: DriveTimeByZip['byZip'] = {}
        env.data.durations.forEach((row, zIdx) => {
          let minDur = Infinity
          let minIdx = -1
          row.forEach((dur, dIdx) => {
            if (typeof dur === 'number' && dur < minDur) { minDur = dur; minIdx = dIdx }
          })
          const zipFeature = zipsGeoJson.data!.features[zIdx]
          const zip = (zipFeature?.properties as { ZCTA5CE10?: string } | undefined)?.ZCTA5CE10 ?? ''
          const dealer = minIdx >= 0 ? named[minIdx] : null
          if (zip && dealer) {
            byZip[zip] = {
              dealerId: dealer.id,
              dealerName: dealer.name,
              hue: dealerHue(dealer.name),
              durationSec: minDur,
              durationMin: minDur / 60,
            }
          }
        })
        setDriveTimeByZip({ byZip })
        setDriveTimeStatus('ready')
      })
      .catch(err => {
        if (cancelled) return
        setDriveTimeStatus('error')
        setDriveTimeError(err instanceof Error ? err.message : String(err))
      })
    return () => { cancelled = true }
  }, [visibility.driveTimeTerritory, dealers.data, zipsGeoJson.data, orsConfigured, driveTimeByZip, driveTimeStatus])

  return (
    // `flex: 1; minHeight: 0` so the dashboard fills AppShell's flex column.
    // `height: 100%` was unreliable inside flex-column parents and collapsed
    // the layout to content height.
    <div style={{ display: 'flex', flex: 1, minHeight: 0, background: 'transparent', color: '#e8e8ed' }}>
      {/* Map column */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header style={{
          padding: '10px 24px',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: 1, minWidth: 0 }}>
            <div style={{ flexShrink: 0 }}>
              <span style={titleEyebrow}>◆ INTEL // {isCustomMarket ? 'CUSTOM' : 'OPERATIONAL'}</span>
              <h1 style={{ ...titleH1, fontSize: 16, margin: '2px 0 0' }}>{vertical.label}</h1>
            </div>
            <MarketSearch
              curated={curated}
              currentLabel={market.label}
              onPickCurated={(id) => {
                setSearchMarket(null)
                onPickCurated(id)
              }}
              onPickGeocoded={(hit) => {
                setSearchMarket(hit)
                setSelectedDealer(null)
                setIsochrone(null)
                setDriveTimeByZip(null)
              }}
            />
            {isCustomMarket && (
              <button
                type="button"
                onClick={() => setSearchMarket(null)}
                title="Return to the curated market for this URL"
                style={{
                  background: 'transparent',
                  border: '1px solid rgba(255,255,255,0.15)',
                  color: 'rgba(255,255,255,0.7)',
                  padding: '4px 10px',
                  fontSize: 11,
                  fontFamily: "'Space Grotesk', monospace",
                  letterSpacing: '0.04em',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                clear search
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              onClick={async () => {
                setExportState({ status: 'saving', message: null })
                const visibleLayers = Object.entries(visibility).filter(([, v]) => v).map(([k]) => k)
                const stats = {
                  dealers: dealers.data?.length ?? 0,
                  populationTotal: popTotal,
                  medianHhi,
                  selectedDealerId: selectedDealer?.id ?? null,
                  selectedDealerName: selectedDealer?.name ?? null,
                  selectedDealerStats: drillStats,
                }
                const name = `${vertical.label} · ${market.label} · ${new Date().toLocaleDateString()}${selectedDealer ? ` · ${selectedDealer.name}` : ''}`
                try {
                  await saveSnapshot(name, {
                    market: market.id,
                    vertical: vertical.id,
                    capturedAt: new Date().toISOString(),
                    view: {
                      center: market.center,
                      zoom: market.zoom,
                      baseLayer,
                      visibleLayers,
                    },
                    stats,
                  })
                  setExportState({ status: 'saved', message: 'Saved to /library' })
                  setTimeout(() => setExportState({ status: 'idle', message: null }), 2400)
                } catch (err) {
                  setExportState({
                    status: 'error',
                    message: err instanceof Error ? err.message : String(err),
                  })
                }
              }}
              disabled={exportState.status === 'saving'}
              style={{
                background: exportButtonBackground(exportState.status),
                color: exportButtonColor(exportState.status),
                border: `1px solid ${exportButtonBorder(exportState.status)}`,
                padding: '8px 14px',
                fontFamily: "'Space Grotesk', monospace",
                fontSize: 10,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                cursor: exportState.status === 'saving' ? 'wait' : 'pointer',
                borderRadius: 3,
              }}
              title={exportState.message ?? 'Save current view + stats to /library'}
            >
              {exportButtonLabel(exportState.status)}
            </button>
            <button
              onClick={async () => {
                setPngState({ status: 'rendering', message: null })
                try {
                  const drill = document.querySelector('[data-export="drill-panel"]') as HTMLElement | null
                  const target = drill ?? mapApi?.getContainer()
                  if (!target) {
                    setPngState({ status: 'error', message: 'No target' })
                    return
                  }
                  const dataUrl = await toPng(target, { cacheBust: true, backgroundColor: '#050507', pixelRatio: 2 })
                  const link = document.createElement('a')
                  const tag = drill ? 'drill' : 'map'
                  link.download = `nxflo-intel-${market.id}-${tag}-${new Date().toISOString().slice(0, 10)}.png`
                  link.href = dataUrl
                  link.click()
                  setPngState({ status: 'idle', message: null })
                } catch (err) {
                  setPngState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
                }
              }}
              disabled={pngState.status === 'rendering'}
              title={pngState.message ?? 'Capture drill panel if open, otherwise map view'}
              style={{
                background: pngState.status === 'error' ? 'rgba(239,68,68,0.08)' : 'rgba(255,255,255,0.03)',
                color: pngState.status === 'error' ? '#ef4444' : '#e8e8ed',
                border: `1px solid ${pngState.status === 'error' ? 'rgba(239,68,68,0.5)' : 'rgba(255,255,255,0.1)'}`,
                padding: '8px 14px',
                fontFamily: "'Space Grotesk', monospace",
                fontSize: 10,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                cursor: pngState.status === 'rendering' ? 'wait' : 'pointer',
                borderRadius: 3,
              }}
            >
              {pngButtonLabel(pngState.status)}
            </button>
            <button
              onClick={() => mapApi?.resetView()}
              title="Recenter map on default market view"
              style={{
                background: 'rgba(255,255,255,0.03)',
                color: '#e8e8ed',
                border: '1px solid rgba(255,255,255,0.1)',
                padding: '8px 14px',
                fontFamily: "'Space Grotesk', monospace",
                fontSize: 10,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                borderRadius: 3,
              }}
            >
              ⊙ Reset
            </button>
            <div style={{ display: 'flex', gap: 4, padding: 4, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 4 }}>
            {(['dark', 'satellite', 'hybrid'] as BaseLayer[]).map(b => (
              <button
                key={b}
                onClick={() => setBaseLayer(b)}
                style={{
                  background: baseLayer === b ? 'rgba(52,211,153,0.12)' : 'transparent',
                  color: baseLayer === b ? '#34d399' : 'rgba(255,255,255,0.55)',
                  border: 'none',
                  padding: '6px 12px',
                  fontFamily: "'Space Grotesk', monospace",
                  fontSize: 10,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                  borderRadius: 3,
                }}
              >
                {b}
              </button>
            ))}
            </div>
          </div>
        </header>

        <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <IntelMap
            market={market}
            vertical={vertical}
            baseLayer={baseLayer}
            visibility={visibility}
            dealers={dealers.data}
            zipsGeoJson={zipsGeoJson.data}
            aadtGeoJson={aadtGeoJson.data}
            census={census.data}
            onSelectDealer={setSelectedDealer}
            selectedDealerId={selectedDealer?.id ?? null}
            driveTimeByZip={driveTimeByZip}
            isochroneFC={isochrone && selectedDealer && isochrone.dealerId === selectedDealer.id ? isochrone.fc : null}
            pulses={eventStream.pulses}
            pins={visiblePins}
            footTrafficCells={footTraffic.data?.cells}
            pinAddMode={pinAddMode}
            onMapClick={(lat, lng) => {
              setPendingPinLatLng({ lat, lng })
              setPinAddMode(false)
            }}
            onReady={setMapApi}
          />
          {/* Floating pin legend — top-right of map. */}
          <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 500 }}>
            <PinLegend
              pins={pinsState.pins}
              visible={pinVisibility}
              onToggle={(cat) => {
                setPinVisibility(prev => {
                  const next = new Set(prev)
                  if (next.has(cat)) next.delete(cat)
                  else next.add(cat)
                  // Empty == show all; if user toggled all 5 on, switch back to "show all".
                  if (next.size === 5) return new Set()
                  return next
                })
              }}
              addMode={pinAddMode}
              onAddClick={() => setPinAddMode(v => !v)}
            />
          </div>
          {/* Slide-up intel chat — analyst agent with web_search + workspace data. */}
          <IntelChatBar
            marketId={market.id}
            verticalId={vertical.id}
            getContext={() => ({
              selectedDealer: selectedDealer ? {
                id: selectedDealer.id,
                name: selectedDealer.name,
                lat: selectedDealer.lat,
                lng: selectedDealer.lng,
              } : null,
              pins: pinsState.pins.slice(0, 50).map(p => ({
                id: p.id,
                category: p.category,
                label: p.label,
                lat: p.lat,
                lng: p.lng,
              })),
              summary: [
                `${dealers.data?.length ?? 0} dealers visible`,
                popTotal ? `population ${popTotal.toLocaleString()}` : null,
                medianHhi ? `median HHI $${medianHhi.toLocaleString()}` : null,
                pinsState.pins.length ? `${pinsState.pins.length} workspace pins on file` : null,
              ].filter(Boolean).join(' · '),
            })}
          />
        </div>
      </div>

      {pendingPinLatLng && (
        <PinAddModal
          lat={pendingPinLatLng.lat}
          lng={pendingPinLatLng.lng}
          onCancel={() => setPendingPinLatLng(null)}
          onSubmit={async (input) => {
            await pinsState.add({
              market: market.id,
              vertical: vertical.id,
              category: input.category,
              lat: pendingPinLatLng.lat,
              lng: pendingPinLatLng.lng,
              label: input.label,
              valueUsd: input.valueUsd,
              notes: input.notes,
            })
            setPendingPinLatLng(null)
          }}
        />
      )}

      {/* Side panel */}
      <aside style={{
        width: 380,
        padding: 20,
        borderLeft: '1px solid rgba(255,255,255,0.10)',
        background: 'rgba(255,255,255,0.04)',
        backdropFilter: 'blur(8px)',
        overflowY: 'auto',
      }}>
        {selectedDealer && drillStats ? (
          <DrillPanel
            dealer={selectedDealer}
            stats={drillStats}
            isochroneStatus={isochroneStatus}
            orsConfigured={orsConfigured}
            buyerRatePerCapita={market.buyerRatePerCapita}
            buyerRateSource={market.buyerRateSource}
            ranges={vertical.isochroneRanges}
            onClose={() => setSelectedDealer(null)}
          />
        ) : (
          <DefaultSidebar
            viewerName={viewerName}
            telemetryError={telemetry.error}
            dealers={dealers}
            census={census}
            popTotal={popTotal}
            medianHhi={medianHhi}
            market={market}
            vertical={vertical}
            visibility={visibility}
            setVisibility={setVisibility}
            telemetryData={telemetry.data}
            orsConfigured={orsConfigured}
            zipsGeoJson={zipsGeoJson}
            aadtGeoJson={aadtGeoJson}
            driveTimeStatus={driveTimeStatus}
            driveTimeError={driveTimeError}
            driveTimeZipCount={driveTimeByZip ? Object.keys(driveTimeByZip.byZip).length : 0}
            onRefreshDriveTime={() => {
              setDriveTimeByZip(null)
              setDriveTimeError(null)
              setDriveTimeStatus('idle')
            }}
            eventStream={eventStream}
            footTraffic={footTraffic}
            pinsState={pinsState}
          />
        )}
      </aside>
    </div>
  )
}

interface DefaultSidebarProps {
  viewerName: string | null
  telemetryError: string | null
  dealers: ReturnType<typeof useDealers>
  census: ReturnType<typeof useCensus>
  popTotal: number | null
  medianHhi: number | null
  market: IntelDashboardProps['market']
  vertical: IntelDashboardProps['vertical']
  visibility: VisibilityFlags
  setVisibility: React.Dispatch<React.SetStateAction<VisibilityFlags>>
  telemetryData: ReturnType<typeof useTelemetry>['data']
  orsConfigured: boolean
  zipsGeoJson: ReturnType<typeof useStaticGeoJson>
  aadtGeoJson: ReturnType<typeof useStaticGeoJson>
  driveTimeStatus: 'idle' | 'loading' | 'ready' | 'error'
  driveTimeError: string | null
  driveTimeZipCount: number
  onRefreshDriveTime: () => void
  eventStream: ReturnType<typeof useIntelEventStream>
  footTraffic: ReturnType<typeof useFootTraffic>
  pinsState: ReturnType<typeof useIntelPins>
}

type LayerStatusTone = 'off' | 'idle' | 'loading' | 'ready' | 'empty' | 'error' | 'blocked'
type ExportStatus = 'idle' | 'saving' | 'saved' | 'error'
type PngStatus = 'idle' | 'rendering' | 'error'
type DriveTimeStatus = 'idle' | 'loading' | 'ready' | 'error'
type IsochroneStatus = 'idle' | 'loading' | 'error'

const LAYER_STATUS: Record<LayerStatusTone, { label: string; fg: string; bg: string; border: string }> = {
  off: { label: 'OFF', fg: 'rgba(255,255,255,0.42)', bg: 'rgba(255,255,255,0.04)', border: 'rgba(255,255,255,0.08)' },
  idle: { label: 'WAIT', fg: '#93c5fd', bg: 'rgba(147,197,253,0.1)', border: 'rgba(147,197,253,0.22)' },
  loading: { label: 'LOAD', fg: '#f59e0b', bg: 'rgba(245,158,11,0.1)', border: 'rgba(245,158,11,0.25)' },
  ready: { label: 'READY', fg: '#34d399', bg: 'rgba(52,211,153,0.1)', border: 'rgba(52,211,153,0.25)' },
  empty: { label: 'EMPTY', fg: '#cbd5e1', bg: 'rgba(203,213,225,0.08)', border: 'rgba(203,213,225,0.18)' },
  error: { label: 'ERR', fg: '#ef4444', bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.25)' },
  blocked: { label: 'SETUP', fg: '#f97316', bg: 'rgba(249,115,22,0.1)', border: 'rgba(249,115,22,0.24)' },
}

function exportButtonBackground(status: ExportStatus): string {
  if (status === 'saved') return 'rgba(52,211,153,0.15)'
  return 'rgba(255,255,255,0.03)'
}

function exportButtonColor(status: ExportStatus): string {
  if (status === 'saved') return '#34d399'
  if (status === 'error') return '#ef4444'
  return '#e8e8ed'
}

function exportButtonBorder(status: ExportStatus): string {
  if (status === 'saved') return 'rgba(52,211,153,0.5)'
  if (status === 'error') return 'rgba(239,68,68,0.5)'
  return 'rgba(255,255,255,0.1)'
}

function exportButtonLabel(status: ExportStatus): string {
  if (status === 'saving') return 'Saving…'
  if (status === 'saved') return '✓ Saved'
  if (status === 'error') return '✕ Failed'
  return '⤓ Snapshot'
}

function pngButtonLabel(status: PngStatus): string {
  if (status === 'rendering') return 'Rendering…'
  if (status === 'error') return '✕ PNG'
  return '⇩ PNG'
}

function driveTimeDetail(status: DriveTimeStatus, zipCount: number): string {
  if (status === 'ready') return `${pluralCount(zipCount, 'ZIP')} assigned`
  if (status === 'loading') return 'Building road-time territories'
  if (status === 'error') return 'Matrix failed'
  return 'Builds when enabled'
}

function eventStreamValue(eventStream: ReturnType<typeof useIntelEventStream>): string {
  if (eventStream.status !== 'open') return eventStream.status
  if (eventStream.pgEnabled === false) return 'open · no pg locally'
  return 'open'
}

function intelEventColor(eventName: string): string {
  if (eventName === 'Purchase') return '#34d399'
  if (eventName === 'Lead') return '#e8b89a'
  return '#9ca3af'
}

function isochroneLabel(orsConfigured: boolean, status: IsochroneStatus): string {
  if (!orsConfigured) return 'not configured'
  if (status === 'loading') return 'loading…'
  if (status === 'error') return 'failed'
  return 'rendered on map'
}

function fetchLayerStatus(
  enabled: boolean,
  statuses: FetchStatus[],
  errors: Array<string | null | undefined>,
  hasData: boolean,
  blocked = false,
): LayerStatusTone {
  if (!enabled) return 'off'
  if (blocked) return 'blocked'
  if (errors.some(Boolean) || statuses.includes('error')) return 'error'
  if (statuses.includes('loading')) return 'loading'
  if (statuses.every(s => s === 'ready')) return hasData ? 'ready' : 'empty'
  return 'idle'
}

function driveLayerStatus(
  enabled: boolean,
  orsConfigured: boolean,
  status: 'idle' | 'loading' | 'ready' | 'error',
  zipCount: number,
): LayerStatusTone {
  if (!enabled) return 'off'
  if (!orsConfigured) return 'blocked'
  if (status === 'error') return 'error'
  if (status === 'loading') return 'loading'
  if (status === 'ready') return zipCount > 0 ? 'ready' : 'empty'
  return 'idle'
}

function fetchedMeta(envelope: { source: string; fetchedAt: string; cacheHit?: boolean } | null | undefined, fallback: string): string {
  if (!envelope) return fallback
  const fetched = new Date(envelope.fetchedAt)
  const stamp = Number.isNaN(fetched.getTime())
    ? null
    : fetched.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return [envelope.cacheHit ? 'Cache' : 'Live', envelope.source, stamp].filter(Boolean).join(' - ')
}

function pluralCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`
}

function DefaultSidebar(p: DefaultSidebarProps) {
  const pinNounPlural = (p.vertical.pinNounPlural ?? 'pins').replace(/^./, c => c.toUpperCase())
  const censusRows = Object.keys(p.census.data ?? {}).length
  const zipFeatureCount = p.zipsGeoJson.data?.features.length ?? 0
  const aadtFeatureCount = p.aadtGeoJson.data?.features.length ?? 0
  const dealerCount = p.dealers.data?.length ?? 0
  const footTrafficCells = p.footTraffic.data?.cells.length ?? 0
  const sampledNodes = p.footTraffic.data?.sampledNodes ?? 0
  const incomeStatus = fetchLayerStatus(
    p.visibility.zipChoropleth,
    [p.census.status, p.zipsGeoJson.status],
    [p.census.error, p.zipsGeoJson.error],
    censusRows > 0 && zipFeatureCount > 0,
  )
  const dealerStatus = fetchLayerStatus(p.visibility.dealers, [p.dealers.status], [p.dealers.error], dealerCount > 0)
  const dealerDependentStatus = fetchLayerStatus(true, [p.dealers.status], [p.dealers.error], dealerCount > 0)
  const aadtStatus = fetchLayerStatus(p.visibility.aadt, [p.aadtGeoJson.status], [p.aadtGeoJson.error], aadtFeatureCount > 0)
  const opportunityStatus = fetchLayerStatus(
    p.visibility.opportunity,
    [p.census.status, p.zipsGeoJson.status, p.dealers.status],
    [p.census.error, p.zipsGeoJson.error, p.dealers.error],
    censusRows > 0 && zipFeatureCount > 0 && dealerCount > 0,
  )
  const footTrafficStatus = fetchLayerStatus(
    p.visibility.footTraffic,
    [p.footTraffic.status],
    [p.footTraffic.error],
    footTrafficCells > 0,
  )
  const marketRefresh = () => {
    p.dealers.reload()
    p.census.reload()
    p.zipsGeoJson.reload()
    p.aadtGeoJson.reload()
    p.pinsState.reload()
    if (p.visibility.footTraffic) p.footTraffic.reload()
    if (p.visibility.driveTimeTerritory && p.orsConfigured) p.onRefreshDriveTime()
  }

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#34d399' }} />
        <span style={{ ...titleEyebrow, marginBottom: 0 }}>{p.telemetryError ? 'DEGRADED' : 'OPERATIONAL'}</span>
        <button
          type="button"
          onClick={marketRefresh}
          title="Refresh market data"
          style={{ ...miniButton, marginLeft: 'auto' }}
        >
          refresh
        </button>
      </div>
      <h2 style={{ ...titleH1, fontSize: 18 }}>
        <BrandName value={p.viewerName} fallback="nxflo" />
      </h2>

      <div style={statRow}>
        <Stat
          label="Rooftops"
          value={p.dealers.data ? String(p.dealers.data.length) : '—'}
          sub={p.dealers.envelope ? `${p.dealers.envelope.cacheHit ? 'Cache' : 'Live'} · OSM` : 'OSM'}
          provenance="real"
          envelope={p.dealers.envelope}
        />
        <Stat
          label="ZIPs"
          value={p.market.zips.length.toString()}
          sub="Census ACS"
          provenance="real"
        />
      </div>
      <div style={statRow}>
        <Stat
          label="Population"
          value={p.popTotal != null ? `${(p.popTotal / 1000).toFixed(0)}k` : '—'}
          sub="Sum across catchment"
          provenance="real"
          envelope={p.census.envelope}
        />
        <Stat
          label="Median HHI"
          value={p.medianHhi != null ? `$${(p.medianHhi / 1000).toFixed(0)}k` : '—'}
          sub="Pop-weighted"
          provenance="real"
        />
      </div>

      <Section title="Layers">
        <ToggleRow
          label="Income choropleth"
          meta="Census ACS + ZIP geometry"
          detail={`${pluralCount(zipFeatureCount, 'ZIP shape')} - ${pluralCount(censusRows, 'census row')} - ${fetchedMeta(p.census.envelope, 'Census ACS')}`}
          status={incomeStatus}
          error={p.census.error ?? p.zipsGeoJson.error}
          on={p.visibility.zipChoropleth}
          onRefresh={() => {
            p.census.reload()
            p.zipsGeoJson.reload()
          }}
          onClick={() => p.setVisibility(v => ({ ...v, zipChoropleth: !v.zipChoropleth }))}
        />
        {p.vertical.voronoiEnabled && (
          <ToggleRow
            label="Voronoi territories"
            meta="Crow-flies nearest rooftop"
            detail={`${pluralCount(dealerCount, p.vertical.pinNoun ?? 'pin')} - ${fetchedMeta(p.dealers.envelope, 'OSM')}`}
            status={fetchLayerStatus(p.visibility.voronoi, [p.dealers.status], [p.dealers.error], dealerCount > 1)}
            error={p.dealers.error}
            on={p.visibility.voronoi}
            onRefresh={() => p.dealers.reload()}
            onClick={() => p.setVisibility(v => ({ ...v, voronoi: !v.voronoi }))}
          />
        )}
        <ToggleRow
          label="Drive-time territory"
          meta={p.orsConfigured ? 'ORS matrix - real road network' : 'ORS credentials missing'}
          detail={driveTimeDetail(p.driveTimeStatus, p.driveTimeZipCount)}
          status={driveLayerStatus(p.visibility.driveTimeTerritory, p.orsConfigured, p.driveTimeStatus, p.driveTimeZipCount)}
          error={p.driveTimeError}
          on={p.visibility.driveTimeTerritory}
          disabled={!p.orsConfigured}
          onRefresh={p.orsConfigured ? p.onRefreshDriveTime : undefined}
          onClick={() => p.setVisibility(v => ({ ...v, driveTimeTerritory: !v.driveTimeTerritory }))}
        />
        <ToggleRow
          label="Highway AADT"
          meta="SD DOT traffic counts"
          detail={`${pluralCount(aadtFeatureCount, 'road segment')} - static geojson`}
          status={aadtStatus}
          error={p.aadtGeoJson.error}
          on={p.visibility.aadt}
          onRefresh={() => p.aadtGeoJson.reload()}
          onClick={() => p.setVisibility(v => ({ ...v, aadt: !v.aadt }))}
        />
        <ToggleRow
          label={pinNounPlural}
          meta="OSM rooftop points"
          detail={`${pluralCount(dealerCount, p.vertical.pinNoun ?? 'pin')} - ${fetchedMeta(p.dealers.envelope, 'OSM')}`}
          status={dealerStatus}
          error={p.dealers.error}
          on={p.visibility.dealers}
          onRefresh={() => p.dealers.reload()}
          onClick={() => p.setVisibility(v => ({ ...v, dealers: !v.dealers }))}
        />
        <ToggleRow
          label="Rooftop density heat"
          meta="Kernel density from rooftops"
          detail={`${pluralCount(dealerCount, p.vertical.pinNoun ?? 'pin')} feeding heatmap`}
          status={p.visibility.rooftopHeat ? dealerDependentStatus : 'off'}
          error={p.dealers.error}
          on={p.visibility.rooftopHeat}
          onRefresh={() => p.dealers.reload()}
          onClick={() => p.setVisibility(v => ({ ...v, rooftopHeat: !v.rooftopHeat }))}
        />
        <ToggleRow
          label="Opportunity zones"
          meta="High HHI with low rooftop density"
          detail={`${pluralCount(censusRows, 'census row')} - ${pluralCount(dealerCount, p.vertical.pinNoun ?? 'pin')}`}
          status={opportunityStatus}
          error={p.census.error ?? p.zipsGeoJson.error ?? p.dealers.error}
          on={p.visibility.opportunity}
          onRefresh={() => {
            p.census.reload()
            p.zipsGeoJson.reload()
            p.dealers.reload()
          }}
          onClick={() => p.setVisibility(v => ({ ...v, opportunity: !v.opportunity }))}
        />
        <ToggleRow
          label="Foot-traffic hotspots"
          meta="OSM POI density proxy"
          detail={`${pluralCount(footTrafficCells, 'hotspot cell')} - ${pluralCount(sampledNodes, 'sampled POI', 'sampled POIs')} - ${fetchedMeta(p.footTraffic.envelope, 'Overpass')}`}
          status={footTrafficStatus}
          error={p.footTraffic.error}
          on={p.visibility.footTraffic}
          onRefresh={() => p.footTraffic.reload()}
          onClick={() => p.setVisibility(v => ({ ...v, footTraffic: !v.footTraffic }))}
        />
      </Section>

      <Section title="Telemetry">
        <Row label="ORS configured" value={p.orsConfigured ? 'yes' : 'no'} />
        <Row label="Census key" value={p.telemetryData?.censusKeyConfigured ? 'configured' : 'public quota'} />
        <Row
          label="ORS bucket"
          value={p.telemetryData?.orsBucket ? `${Math.floor(p.telemetryData.orsBucket.tokens)} / ${p.telemetryData.orsBucket.capacity}` : '—'}
        />
        <Row
          label="Cache rows"
          value={p.telemetryData?.cache?.totalEntries != null ? String(p.telemetryData.cache.totalEntries) : '—'}
        />
      </Section>

      <Section title={`Live events ${p.eventStream.status === 'open' ? '· wire hot' : `· ${p.eventStream.status}`}`}>
        <Row
          label="Stream"
          value={eventStreamValue(p.eventStream)}
        />
        <Row
          label="Last heartbeat"
          value={p.eventStream.lastHeartbeat ? `${Math.round((Date.now() - p.eventStream.lastHeartbeat) / 1000)}s ago` : '—'}
        />
        {p.eventStream.pulses.length === 0 ? (
          <Row label="Recent" value="no events yet" />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6, maxHeight: 220, overflowY: 'auto' }}>
            {p.eventStream.pulses.slice(0, 12).map(ev => (
              <div key={ev.id} style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontFamily: "'Space Grotesk', monospace",
                fontSize: 11,
                padding: '4px 0',
                borderBottom: '1px solid rgba(255,255,255,0.04)',
              }}>
                <span style={{
                  color: intelEventColor(ev.eventName),
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em',
                }}>{ev.eventName}{ev.city ? ` · ${ev.city}` : ''}</span>
                <span style={{ color: 'rgba(255,255,255,0.4)' }}>
                  {Math.max(0, Math.round((Date.now() - ev.receivedAt) / 1000))}s
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      {(p.dealers.error || p.census.error || p.zipsGeoJson.error || p.aadtGeoJson.error || p.driveTimeError || p.footTraffic.error || p.pinsState.error || p.eventStream.error || p.telemetryError) && (
        <Section title="Errors">
          {p.dealers.error && <Row label="dealers" value={p.dealers.error} red />}
          {p.census.error && <Row label="census" value={p.census.error} red />}
          {p.zipsGeoJson.error && <Row label="zips.geojson" value={p.zipsGeoJson.error} red />}
          {p.aadtGeoJson.error && <Row label="aadt.geojson" value={p.aadtGeoJson.error} red />}
          {p.driveTimeError && <Row label="ors-matrix" value={p.driveTimeError} red />}
          {p.footTraffic.error && <Row label="foot-traffic" value={p.footTraffic.error} red />}
          {p.pinsState.error && <Row label="pins" value={p.pinsState.error} red />}
          {p.eventStream.error && <Row label="event-stream" value={p.eventStream.error} red />}
          {p.telemetryError && <Row label="telemetry" value={p.telemetryError} red />}
        </Section>
      )}

      <p style={{ ...msgText, color: 'rgba(255,255,255,0.35)', fontSize: 11, marginTop: 24 }}>
        Click any dealer pin to drill into their territory.
      </p>
    </>
  )
}

function Shell({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children?: React.ReactNode
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'transparent', color: '#e8e8ed' }}>
      <header style={{
        padding: '20px 24px',
        borderBottom: '1px solid rgba(255,255,255,0.06)',
        display: 'flex', flexDirection: 'column', gap: 4,
      }}>
        <span style={titleEyebrow}>◆ INTEL // OPERATIONAL</span>
        <h1 style={titleH1}>{title}</h1>
        <span style={{ fontFamily: "'Space Grotesk', monospace", fontSize: 11, letterSpacing: '0.05em', color: 'rgba(255,255,255,0.45)' }}>
          {subtitle}
        </span>
      </header>
      <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>{children}</div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 20 }}>
      <h3 style={{
        fontFamily: "'Space Grotesk', monospace",
        fontSize: 10,
        fontWeight: 500,
        letterSpacing: '0.15em',
        textTransform: 'uppercase',
        color: 'rgba(255,255,255,0.45)',
        margin: '0 0 8px',
        paddingBottom: 6,
        borderBottom: '1px solid rgba(255,255,255,0.06)',
      }}>{title}</h3>
      {children}
    </div>
  )
}

function ToggleRow({
  label,
  meta,
  detail,
  status = 'idle',
  error,
  on,
  onClick,
  onRefresh,
  disabled = false,
}: {
  label: string
  meta: string
  detail?: string
  status?: LayerStatusTone
  error?: string | null
  on: boolean
  onClick: () => void
  onRefresh?: () => void
  disabled?: boolean
}) {
  const palette = LAYER_STATUS[status]
  const toggle = () => {
    if (!disabled) onClick()
  }
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '9px 0',
        borderBottom: '1px solid rgba(255,255,255,0.03)',
        opacity: disabled ? 0.62 : 1,
      }}
    >
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        onClick={toggle}
        onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !disabled) { e.preventDefault(); onClick() } }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flex: 1,
          minWidth: 0,
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <div style={{ fontSize: 13, color: '#e8e8ed', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</div>
            <span style={{
              flexShrink: 0,
              border: `1px solid ${palette.border}`,
              background: palette.bg,
              color: palette.fg,
              borderRadius: 2,
              padding: '1px 5px',
              fontFamily: "'Space Grotesk', monospace",
              fontSize: 8,
              fontWeight: 700,
              letterSpacing: '0.08em',
            }}>
              {palette.label}
            </span>
          </div>
          <div
            title={meta}
            style={{
              fontFamily: "'Space Grotesk', monospace",
              fontSize: 9,
              color: 'rgba(255,255,255,0.35)',
              letterSpacing: '0.05em',
              marginTop: 2,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {meta}
          </div>
          {(error || detail) && (
            <div
              title={error ?? detail}
              style={{
                fontSize: 10,
                color: error ? '#ef4444' : 'rgba(255,255,255,0.48)',
                marginTop: 3,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {error ?? detail}
            </div>
          )}
        </div>
        <div style={{
          position: 'relative',
          width: 32, height: 16, borderRadius: 16,
          background: on && !disabled ? 'rgba(52,211,153,0.3)' : 'rgba(255,255,255,0.05)',
          transition: 'background 120ms',
          flexShrink: 0,
        }}>
          <div style={{
            position: 'absolute',
            top: 2, left: on && !disabled ? 18 : 2,
            width: 12, height: 12, borderRadius: 12,
            background: on && !disabled ? '#34d399' : 'rgba(255,255,255,0.4)',
            transition: 'left 120ms, background 120ms',
          }} />
        </div>
      </div>
      {onRefresh && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onRefresh()
          }}
          disabled={status === 'loading'}
          title="Refresh this layer"
          style={{
            ...miniButton,
            opacity: status === 'loading' ? 0.45 : 1,
            cursor: status === 'loading' ? 'wait' : 'pointer',
          }}
        >
          refresh
        </button>
      )}
    </div>
  )
}

function Stat({
  label, value, sub, provenance, envelope,
}: {
  label: string
  value: string
  sub?: string
  provenance: 'real' | 'estimated' | 'simulated'
  envelope?: { provenance: string; source: string; fetchedAt: string; attribution: string } | null
}) {
  return (
    <div style={statBlock}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
        <span style={statLabel}>{label}</span>
        <DataLabel
          provenance={provenance}
          source={envelope?.source}
          fetchedAt={envelope?.fetchedAt}
          attribution={envelope?.attribution}
        />
      </div>
      <div style={statValue}>{value}</div>
      {sub && <div style={statSub}>{sub}</div>}
    </div>
  )
}

function Row({ label, value, red }: { label: string; value: string; red?: boolean }) {
  return (
    <div style={{
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      padding: '6px 0',
      borderBottom: '1px solid rgba(255,255,255,0.03)',
      fontSize: 12,
    }}>
      <span style={{ color: 'rgba(255,255,255,0.45)', fontFamily: "'Space Grotesk', monospace", letterSpacing: '0.05em', fontSize: 10, textTransform: 'uppercase' }}>{label}</span>
      <span style={{ color: red ? '#ef4444' : '#e8e8ed', fontWeight: 500, textAlign: 'right', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={value}>{value}</span>
    </div>
  )
}

const titleEyebrow: React.CSSProperties = {
  display: 'block',
  fontFamily: "'Space Grotesk', monospace",
  fontSize: 10,
  letterSpacing: '0.15em',
  textTransform: 'uppercase',
  color: 'rgba(255,255,255,0.35)',
  marginBottom: 4,
}

const titleH1: React.CSSProperties = {
  fontFamily: "'Space Grotesk', sans-serif",
  fontSize: 22,
  fontWeight: 600,
  margin: 0,
  letterSpacing: '-0.01em',
}

const msgText: React.CSSProperties = {
  fontSize: 13,
  color: '#e8e8ed',
  margin: 0,
}

const linkStyle: React.CSSProperties = {
  color: '#34d399',
  fontFamily: "'Space Grotesk', monospace",
  fontSize: 12,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
  textDecoration: 'none',
}

const miniButton: React.CSSProperties = {
  background: 'rgba(255,255,255,0.03)',
  border: '1px solid rgba(255,255,255,0.1)',
  color: 'rgba(255,255,255,0.68)',
  padding: '3px 7px',
  minWidth: 58,
  borderRadius: 3,
  fontFamily: "'Space Grotesk', monospace",
  fontSize: 9,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  cursor: 'pointer',
}

const statRow: React.CSSProperties = { display: 'flex', gap: 8, marginBottom: 8 }
const statBlock: React.CSSProperties = {
  flex: 1,
  padding: '10px 12px',
  background: 'rgba(255,255,255,0.02)',
  border: '1px solid rgba(255,255,255,0.06)',
  borderRadius: 4,
}
const statLabel: React.CSSProperties = {
  fontFamily: "'Space Grotesk', monospace",
  fontSize: 9,
  letterSpacing: '0.15em',
  textTransform: 'uppercase',
  color: 'rgba(255,255,255,0.45)',
}
const statValue: React.CSSProperties = {
  fontFamily: "'Space Grotesk', sans-serif",
  fontSize: 22,
  fontWeight: 600,
  color: '#e8e8ed',
  letterSpacing: '-0.02em',
}
const statSub: React.CSSProperties = {
  fontSize: 10,
  color: 'rgba(255,255,255,0.4)',
  marginTop: 2,
}

// ── Dealer drill stats ────────────────────────────────────────────

interface DealerStats {
  catchmentMiles: number
  catchmentAreaMi2: number
  population: number
  avgIncome: number
  competitorsInCatchment: number
  nearest: { name: string; distMi: number } | null
  addressableBuyersPerYear: number
  /** Sum of latest AADT for road segments whose midpoint falls inside the catchment buffer. SD DOT state-trunk only. */
  catchmentAadt: number
}

function latestAadt(props: Record<string, unknown>): number {
  // SD DOT feature columns: Adt01Nbr..Adt10Nbr (rolling last-10-year window).
  let max = 0
  for (let i = 1; i <= 10; i++) {
    const v = props[`Adt${String(i).padStart(2, '0')}Nbr`]
    if (typeof v === 'number' && v > max) max = v
  }
  return max
}

function computeDealerStats(args: {
  dealer: DealerPoint
  allDealers: DealerPoint[]
  zipsGeoJson: GeoJsonFC
  aadtGeoJson: GeoJsonFC | null
  census: Record<string, { income: number; population: number }>
  catchmentMiles: number
  buyerRatePerCapita: number
}): DealerStats {
  const { dealer, allDealers, zipsGeoJson, aadtGeoJson, census, catchmentMiles, buyerRatePerCapita } = args
  const dealerPt = turf.point([dealer.lng, dealer.lat])
  const buffer = turf.buffer(dealerPt, catchmentMiles, { units: 'miles' })
  const bufferAreaMi2 = buffer ? (turf.area(buffer) / 1e6) / 2.59 : 0

  let totalPop = 0
  let weightedIncome = 0
  if (buffer) {
    for (const feature of zipsGeoJson.features) {
      const zip = (feature.properties as { ZCTA5CE10?: string }).ZCTA5CE10
      if (!zip) continue
      const stats = census[zip]
      if (!stats) continue
      try {
        const intersect = turf.intersect(turf.featureCollection([buffer as never, feature as never]))
        if (!intersect) continue
        const fraction = turf.area(intersect) / turf.area(feature as never)
        totalPop += stats.population * fraction
        weightedIncome += stats.income * stats.population * fraction
      } catch { /* skip non-overlapping or invalid geometry */ }
    }
  }
  const avgIncome = totalPop > 0 ? weightedIncome / totalPop : 0

  let competitorsInCatchment = 0
  let nearest: { name: string; distMi: number } | null = null
  let nearestDist = Infinity
  for (const d of allDealers) {
    if (d.id === dealer.id) continue
    const dist = turf.distance(dealerPt, turf.point([d.lng, d.lat]), { units: 'miles' })
    if (dist <= catchmentMiles) competitorsInCatchment += 1
    if (dist < nearestDist) {
      nearestDist = dist
      nearest = { name: d.name, distMi: dist }
    }
  }

  let catchmentAadt = 0
  if (buffer && aadtGeoJson) {
    for (const f of aadtGeoJson.features) {
      const geom = f.geometry as { coordinates?: unknown[] } | undefined
      const coords = geom?.coordinates as number[][] | undefined
      if (!coords || !Array.isArray(coords[0])) continue
      const mid = coords[Math.floor(coords.length / 2)]
      if (!mid || mid.length < 2) continue
      try {
        if (turf.booleanPointInPolygon(turf.point([mid[0], mid[1]]), buffer as never)) {
          catchmentAadt += latestAadt(f.properties)
        }
      } catch { /* skip invalid geometry */ }
    }
  }

  return {
    catchmentMiles,
    catchmentAreaMi2: bufferAreaMi2,
    population: Math.round(totalPop),
    avgIncome: Math.round(avgIncome),
    competitorsInCatchment,
    nearest,
    addressableBuyersPerYear: Math.round(totalPop * buyerRatePerCapita),
    catchmentAadt: Math.round(catchmentAadt),
  }
}

const HUE_PALETTE = [12, 28, 48, 78, 110, 145, 180, 200, 220, 270, 300, 330]

function dealerHue(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i++) {
    h = ((h * 31) + name.charCodeAt(i)) | 0
  }
  return HUE_PALETTE[Math.abs(h) % HUE_PALETTE.length]
}

interface DrillPanelProps {
  dealer: DealerPoint
  stats: DealerStats
  isochroneStatus: 'idle' | 'loading' | 'error'
  orsConfigured: boolean
  buyerRatePerCapita: number
  buyerRateSource?: { label: string; url?: string; asOf?: string }
  ranges: number[]
  onClose: () => void
}

function DrillPanel({ dealer, stats, isochroneStatus, orsConfigured, buyerRatePerCapita, buyerRateSource, ranges, onClose }: DrillPanelProps) {
  const pitchLines: { tone: 'green' | 'red' | 'yellow' | 'blue'; text: string }[] = []
  if (stats.competitorsInCatchment >= 5) {
    pitchLines.push({ tone: 'red', text: `${stats.competitorsInCatchment} dealers within ${stats.catchmentMiles}mi — margin pressure is structural; differentiation must be operational.` })
  } else if (stats.competitorsInCatchment <= 2) {
    pitchLines.push({ tone: 'green', text: `Only ${stats.competitorsInCatchment} competitors within ${stats.catchmentMiles}mi. Capture rate is the lever, not market share.` })
  }
  if (stats.avgIncome > 80000) {
    pitchLines.push({ tone: 'green', text: `Premium catchment — $${stats.avgIncome.toLocaleString()} median HHI. Above-segment vehicles + service plans are the high-margin play.` })
  } else if (stats.avgIncome > 0 && stats.avgIncome < 60000) {
    pitchLines.push({ tone: 'yellow', text: `Value catchment — $${stats.avgIncome.toLocaleString()} median HHI. Subprime financing + certified pre-owned drives the math.` })
  }
  pitchLines.push({
    tone: 'blue',
    text: `Addressable demand: ${stats.addressableBuyersPerYear.toLocaleString()} purchases/yr (rate ${buyerRatePerCapita.toFixed(2)} per capita). At 1% capture, ${Math.round(stats.addressableBuyersPerYear * 0.01)} units/yr.`,
  })

  return (
    <>
      <button
        onClick={onClose}
        style={{
          background: 'transparent',
          border: 'none',
          color: '#34d399',
          cursor: 'pointer',
          fontFamily: "'Space Grotesk', monospace",
          fontSize: 10,
          letterSpacing: '0.1em',
          textTransform: 'uppercase',
          padding: 0,
          marginBottom: 12,
        }}
      >
        ← Back to overview
      </button>

      <div data-export="drill-panel" style={{
        padding: 16,
        background: 'rgba(52, 211, 153, 0.04)',
        border: '1px solid rgba(52, 211, 153, 0.3)',
        borderRadius: 4,
      }}>
        <h2 style={{ ...titleH1, fontSize: 18, marginBottom: 4 }}>{dealer.name}</h2>
        <div style={{
          fontFamily: "'Space Grotesk', monospace",
          fontSize: 10,
          letterSpacing: '0.15em',
          textTransform: 'uppercase',
          color: '#34d399',
          marginBottom: 12,
        }}>
          {dealer.brand ?? 'INDEPENDENT'}{dealer.addr ? ` · ${dealer.addr}` : ''}
        </div>

        <DrillStat label={`Catchment (${stats.catchmentMiles}mi geometric)`} value={`${stats.catchmentAreaMi2.toFixed(0)} mi²`} />
        <DrillStat label="Population" value={stats.population.toLocaleString()} />
        <DrillStat label="Median HHI" value={stats.avgIncome > 0 ? `$${stats.avgIncome.toLocaleString()}` : '—'} />
        <DrillStat
          label="Daily AADT in catchment"
          value={stats.catchmentAadt > 0 ? stats.catchmentAadt.toLocaleString() : '—'}
          tooltip="SD DOT 2024 state-trunk Annual Average Daily Traffic, summed for road segments whose midpoint falls inside the catchment buffer."
        />
        <DrillStat label={`Competitors within ${stats.catchmentMiles}mi`} value={String(stats.competitorsInCatchment)} />
        <DrillStat label="Nearest competitor" value={stats.nearest ? `${stats.nearest.name} · ${stats.nearest.distMi.toFixed(1)}mi` : '—'} />
        <DrillStat
          label="Addressable buyers / yr"
          value={stats.addressableBuyersPerYear.toLocaleString()}
          tooltip={
            buyerRateSource
              ? `${buyerRateSource.label}${buyerRateSource.asOf ? ` (${buyerRateSource.asOf})` : ''} · pop × ${buyerRatePerCapita.toFixed(3)} buyers/capita`
              : `Estimated · pop × ${buyerRatePerCapita.toFixed(2)} buyers/capita`
          }
        />
      </div>

      <Section title={`Drive-time isochrones (${ranges.map(r => Math.round(r / 60)).join('/')} min)`}>
        <Row
          label="ORS"
          value={isochroneLabel(orsConfigured, isochroneStatus)}
          red={isochroneStatus === 'error'}
        />
      </Section>

      <Section title="Pitch lines">
        {pitchLines.map((line, i) => (
          <div key={i} style={{
            padding: '8px 0',
            borderBottom: '1px solid rgba(255,255,255,0.04)',
            fontSize: 12,
            lineHeight: 1.5,
            color: '#e8e8ed',
          }}>
            <span style={{
              color: pitchTint(line.tone),
              marginRight: 6,
              fontWeight: 600,
            }}>◆</span>
            {line.text}
          </div>
        ))}
      </Section>
    </>
  )
}

function DrillStat({ label, value, tooltip }: { label: string; value: string; tooltip?: string }) {
  return (
    <div title={tooltip} style={{
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      padding: '8px 0',
      borderBottom: '1px solid rgba(255,255,255,0.04)',
      cursor: tooltip ? 'help' : 'default',
    }}>
      <span style={{
        fontFamily: "'Space Grotesk', monospace",
        fontSize: 10,
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        color: 'rgba(255,255,255,0.45)',
      }}>{label}</span>
      <span style={{
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: 14,
        fontWeight: 600,
        color: '#e8e8ed',
        textAlign: 'right',
      }}>{value}</span>
    </div>
  )
}

function pitchTint(tone: 'green' | 'red' | 'yellow' | 'blue'): string {
  if (tone === 'green') return '#34d399'
  if (tone === 'red') return '#ef4444'
  if (tone === 'yellow') return '#f59e0b'
  return '#a3c5e8'
}
