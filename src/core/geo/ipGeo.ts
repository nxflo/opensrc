// IP → city-level geo lookup using MaxMind GeoLite2 (bundled with geoip-lite).
// Used at CAPI write time so we never store the IP itself in nxflo_capi_events;
// only the resulting city-level lat/lng (~10km accuracy, k-anonymous).
import geoip from 'geoip-lite'

export interface IpGeoResult {
  lat: number
  lng: number
  city?: string
  region?: string
  country?: string
}

export function lookupIpGeo(ipAddress: string | null | undefined): IpGeoResult | null {
  if (!ipAddress) return null
  const trimmed = ipAddress.trim()
  if (!trimmed) return null
  // Reject private / loopback ranges — they geolocate to the data-center, not the user.
  if (trimmed.startsWith('127.') || trimmed.startsWith('10.') || trimmed.startsWith('192.168.') || trimmed === '::1') return null
  try {
    const r = geoip.lookup(trimmed)
    if (!r || !Array.isArray(r.ll) || r.ll.length !== 2) return null
    const [lat, lng] = r.ll
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    return {
      lat,
      lng,
      city: r.city || undefined,
      region: r.region || undefined,
      country: r.country || undefined,
    }
  } catch {
    return null
  }
}
