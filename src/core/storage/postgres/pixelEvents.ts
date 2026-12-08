import { createHash } from 'node:crypto'
import { lookupIpGeo } from '../../geo/ipGeo.js'
import { isPostgresStorageEnabled, withDbClient, normalizeClientKey } from './connection.js'

// One row per behavioral event from the first-party pixel (nxflo-pixel.js).
// The browser sends camelCase fields; this module owns normalization, caps,
// and the server-side enrichment (ip, ip_sha256, received_at). Inserts are
// fire-and-forget at the route layer — a pixel write must never block or
// fail a page.

const SHA256_RE = /^[0-9a-f]{64}$/
const MAX_TEXT = 2048
const MAX_SHORT = 256

export interface PixelEventInsert {
  eventId: string
  client: string
  site: string | null
  visitorId: string
  sessionId: string
  pageViewId: string | null
  seq: number | null
  occurredAt: string
  eventType: string
  eventName: string | null
  eventValue: number | null
  eventProps: Record<string, unknown>
  pageUrl: string | null
  pagePath: string | null
  pageTitle: string | null
  pageHostname: string | null
  referrer: string | null
  referrerHostname: string | null
  landingPage: string | null
  gatheredFrom: string | null
  utmSource: string | null
  utmMedium: string | null
  utmCampaign: string | null
  utmContent: string | null
  utmTerm: string | null
  gclid: string | null
  gbraid: string | null
  wbraid: string | null
  fbclid: string | null
  msclkid: string | null
  ttclid: string | null
  liFatId: string | null
  firstTouch: Record<string, unknown> | null
  ip: string | null
  ipSha256: string | null
  emailSha256: string | null
  phoneSha256: string | null
  externalId: string | null
  userAgent: string | null
  platform: string | null
  os: string | null
  osVersion: string | null
  browser: string | null
  browserVersion: string | null
  deviceType: string | null
  screenW: number | null
  screenH: number | null
  viewportW: number | null
  viewportH: number | null
  pixelRatio: number | null
  touchSupport: boolean | null
  language: string | null
  languages: string | null
  timezone: string | null
  connectionType: string | null
  deviceMemory: number | null
  hardwareConcurrency: number | null
  timeOnPageMs: number | null
  activeTimeMs: number | null
  scrollDepthPct: number | null
  maxScrollPx: number | null
  clicksCount: number | null
  rageClicks: number | null
  formStarts: number | null
  formFieldFocuses: number | null
  formSubmits: number | null
  copyEvents: number | null
  visibilityChanges: number | null
  exitIntent: boolean | null
  ttfbMs: number | null
  domReadyMs: number | null
  loadMs: number | null
  fcpMs: number | null
  lcpMs: number | null
  cls: number | null
  inpMs: number | null
  consentState: string | null
  doNotTrack: boolean | null
  botSuspect: boolean | null
  sdkVersion: string | null
  contactName: string | null
  contactPhone: string | null
  geoCountry: string | null
  geoRegion: string | null
  geoCity: string | null
  geoLat: number | null
  geoLng: number | null
}

function str(value: unknown, max = MAX_SHORT): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function int(value: unknown): number | null {
  const n = num(value)
  return n === null ? null : Math.trunc(n)
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function sha(value: unknown): string | null {
  const s = str(value, 64)?.toLowerCase() ?? null
  return s && SHA256_RE.test(s) ? s : null
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function hostnameOf(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** UA-string OS fallback for browsers without navigator.userAgentData
 *  (all of iOS/Safari/Firefox — exactly the ones that used to land as null). */
export function osFromUserAgent(ua: string | null): string | null {
  if (!ua) return null
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS'
  if (/Android/i.test(ua)) return 'Android'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/CrOS/i.test(ua)) return 'ChromeOS'
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS'
  if (/Linux/i.test(ua)) return 'Linux'
  return null
}

/** Plaintext phone from a form submit: keep only digits and a leading +,
 *  require at least 7 digits so field noise ("n/a", extensions) is dropped. */
function contactPhoneOf(value: unknown): string | null {
  const raw = str(value, 64)
  if (!raw) return null
  const cleaned = raw.replace(/[^\d+]/g, '')
  const digits = cleaned.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15 ? cleaned.slice(0, 20) : null
}

export const PIXEL_EVENT_TYPES = new Set([
  'pageview',
  'engagement',
  'click',
  'scroll',
  'form',
  'lead',
  'identify',
  'performance',
  'custom',
])

/** Normalize one raw browser payload into an insert row, or null if it is
 *  structurally unusable. Pure — server enrichment happens in the caller. */
export function normalizePixelEvent(
  raw: unknown,
  server: { client: string; ip: string | null; userAgent: string | null },
): PixelEventInsert | null {
  const b = obj(raw)
  const eventId = str(b.eventId ?? b.event_id, 64)
  const visitorId = str(b.visitorId, 64)
  const sessionId = str(b.sessionId, 64)
  const occurredAt = str(b.occurredAt, 40)
  const eventTypeRaw = str(b.eventType, 32)?.toLowerCase() ?? null
  if (!eventId || !visitorId || !sessionId || !occurredAt) return null
  if (!eventTypeRaw || !PIXEL_EVENT_TYPES.has(eventTypeRaw)) return null
  if (Number.isNaN(Date.parse(occurredAt))) return null

  const pageUrl = str(b.pageUrl, MAX_TEXT)
  const referrer = str(b.referrer, MAX_TEXT)
  const ip = server.ip && server.ip !== 'unknown' ? server.ip : null
  const geo = lookupIpGeo(ip)
  const contactPhone = contactPhoneOf(b.contactPhone)

  return {
    eventId,
    client: normalizeClientKey(server.client),
    site: str(b.site),
    visitorId,
    sessionId,
    pageViewId: str(b.pageViewId, 64),
    seq: int(b.seq),
    occurredAt,
    eventType: eventTypeRaw,
    eventName: str(b.eventName, MAX_SHORT),
    eventValue: num(b.eventValue),
    eventProps: obj(b.props),
    pageUrl,
    pagePath: str(b.pagePath, MAX_TEXT),
    pageTitle: str(b.pageTitle, MAX_SHORT),
    pageHostname: hostnameOf(pageUrl),
    referrer,
    referrerHostname: hostnameOf(referrer),
    landingPage: str(b.landingPage, MAX_TEXT),
    gatheredFrom: str(b.gatheredFrom, MAX_TEXT),
    utmSource: str(b.utmSource),
    utmMedium: str(b.utmMedium),
    utmCampaign: str(b.utmCampaign),
    utmContent: str(b.utmContent),
    utmTerm: str(b.utmTerm),
    gclid: str(b.gclid, MAX_SHORT),
    gbraid: str(b.gbraid, MAX_SHORT),
    wbraid: str(b.wbraid, MAX_SHORT),
    fbclid: str(b.fbclid, MAX_SHORT),
    msclkid: str(b.msclkid, MAX_SHORT),
    ttclid: str(b.ttclid, MAX_SHORT),
    liFatId: str(b.liFatId, MAX_SHORT),
    firstTouch: b.firstTouch ? obj(b.firstTouch) : null,
    ip,
    ipSha256: ip ? sha256Hex(ip) : null,
    emailSha256: sha(b.emailSha256),
    // Browser hashes digits-only phone; when the async hash lost the race to
    // page unload, recompute here so match keys never go missing.
    phoneSha256: sha(b.phoneSha256) ?? (contactPhone ? sha256Hex(contactPhone.replace(/[^\d+]/g, '')) : null),
    externalId: str(b.externalId),
    userAgent: server.userAgent ? server.userAgent.slice(0, MAX_TEXT) : null,
    platform: str(b.platform),
    os: str(b.os) ?? osFromUserAgent(server.userAgent),
    osVersion: str(b.osVersion, 64),
    browser: str(b.browser),
    browserVersion: str(b.browserVersion, 64),
    deviceType: str(b.deviceType, 32),
    screenW: int(b.screenW),
    screenH: int(b.screenH),
    viewportW: int(b.viewportW),
    viewportH: int(b.viewportH),
    pixelRatio: num(b.pixelRatio),
    touchSupport: bool(b.touchSupport),
    language: str(b.language, 64),
    languages: str(b.languages),
    timezone: str(b.timezone, 64),
    connectionType: str(b.connectionType, 32),
    deviceMemory: num(b.deviceMemory),
    hardwareConcurrency: int(b.hardwareConcurrency),
    timeOnPageMs: int(b.timeOnPageMs),
    activeTimeMs: int(b.activeTimeMs),
    scrollDepthPct: int(b.scrollDepthPct),
    maxScrollPx: int(b.maxScrollPx),
    clicksCount: int(b.clicksCount),
    rageClicks: int(b.rageClicks),
    formStarts: int(b.formStarts),
    formFieldFocuses: int(b.formFieldFocuses),
    formSubmits: int(b.formSubmits),
    copyEvents: int(b.copyEvents),
    visibilityChanges: int(b.visibilityChanges),
    exitIntent: bool(b.exitIntent),
    ttfbMs: int(b.ttfbMs),
    domReadyMs: int(b.domReadyMs),
    loadMs: int(b.loadMs),
    fcpMs: int(b.fcpMs),
    lcpMs: int(b.lcpMs),
    cls: num(b.cls),
    inpMs: int(b.inpMs),
    consentState: str(b.consentState, 32),
    doNotTrack: bool(b.doNotTrack),
    botSuspect: bool(b.botSuspect),
    sdkVersion: str(b.sdkVersion, 32),
    contactName: str(b.contactName, 120),
    contactPhone,
    geoCountry: geo?.country ?? null,
    geoRegion: geo?.region ?? null,
    geoCity: geo?.city ?? null,
    geoLat: geo?.lat ?? null,
    geoLng: geo?.lng ?? null,
  }
}

const COLUMNS = [
  'event_id', 'client', 'site', 'visitor_id', 'session_id', 'page_view_id', 'seq',
  'occurred_at', 'event_type', 'event_name', 'event_value', 'event_props',
  'page_url', 'page_path', 'page_title', 'page_hostname', 'referrer',
  'referrer_hostname', 'landing_page', 'gathered_from',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id',
  'first_touch', 'ip', 'ip_sha256', 'email_sha256', 'phone_sha256',
  'external_id', 'user_agent', 'platform', 'os', 'os_version', 'browser',
  'browser_version', 'device_type', 'screen_w', 'screen_h', 'viewport_w',
  'viewport_h', 'pixel_ratio', 'touch_support', 'language', 'languages',
  'timezone', 'connection_type', 'device_memory', 'hardware_concurrency',
  'time_on_page_ms', 'active_time_ms', 'scroll_depth_pct', 'max_scroll_px',
  'clicks_count', 'rage_clicks', 'form_starts', 'form_field_focuses',
  'form_submits', 'copy_events', 'visibility_changes', 'exit_intent',
  'ttfb_ms', 'dom_ready_ms', 'load_ms', 'fcp_ms', 'lcp_ms', 'cls', 'inp_ms',
  'consent_state', 'do_not_track', 'bot_suspect', 'sdk_version',
  'contact_name', 'contact_phone', 'geo_country', 'geo_region', 'geo_city',
  'geo_lat', 'geo_lng',
] as const

function rowValues(row: PixelEventInsert): unknown[] {
  return [
    row.eventId, row.client, row.site, row.visitorId, row.sessionId,
    row.pageViewId, row.seq, row.occurredAt, row.eventType, row.eventName,
    row.eventValue, JSON.stringify(row.eventProps), row.pageUrl, row.pagePath,
    row.pageTitle, row.pageHostname, row.referrer, row.referrerHostname,
    row.landingPage, row.gatheredFrom, row.utmSource, row.utmMedium,
    row.utmCampaign, row.utmContent, row.utmTerm, row.gclid, row.gbraid,
    row.wbraid, row.fbclid, row.msclkid, row.ttclid, row.liFatId,
    row.firstTouch ? JSON.stringify(row.firstTouch) : null, row.ip,
    row.ipSha256, row.emailSha256, row.phoneSha256, row.externalId,
    row.userAgent, row.platform, row.os, row.osVersion, row.browser,
    row.browserVersion, row.deviceType, row.screenW, row.screenH,
    row.viewportW, row.viewportH, row.pixelRatio, row.touchSupport,
    row.language, row.languages, row.timezone, row.connectionType,
    row.deviceMemory, row.hardwareConcurrency, row.timeOnPageMs,
    row.activeTimeMs, row.scrollDepthPct, row.maxScrollPx, row.clicksCount,
    row.rageClicks, row.formStarts, row.formFieldFocuses, row.formSubmits,
    row.copyEvents, row.visibilityChanges, row.exitIntent, row.ttfbMs,
    row.domReadyMs, row.loadMs, row.fcpMs, row.lcpMs, row.cls, row.inpMs,
    row.consentState, row.doNotTrack, row.botSuspect, row.sdkVersion,
    row.contactName, row.contactPhone, row.geoCountry, row.geoRegion,
    row.geoCity, row.geoLat, row.geoLng,
  ]
}

export interface PixelClientStatus {
  lastEventAt: string | null
  events24h: number
  visitors24h: number
  formSubmits24h: number
}

/** Receiving-health rollup for the Settings → Tracking panel: proves the
 *  snippet is installed and events are flowing, without exposing row data. */
export async function pixelStatusForClient(client: string): Promise<PixelClientStatus> {
  const key = normalizeClientKey(client)
  const status: PixelClientStatus = { lastEventAt: null, events24h: 0, visitors24h: 0, formSubmits24h: 0 }
  await withDbClient(async (db) => {
    const result = await db.query(
      `SELECT max(occurred_at) AS last_event_at,
              count(*) FILTER (WHERE occurred_at > NOW() - INTERVAL '24 hours') AS events_24h,
              count(DISTINCT visitor_id) FILTER (WHERE occurred_at > NOW() - INTERVAL '24 hours') AS visitors_24h,
              count(*) FILTER (WHERE event_name = 'form_submit' AND occurred_at > NOW() - INTERVAL '24 hours') AS form_submits_24h
       FROM nxflo_pixel_events
       WHERE client = $1`,
      [key],
    )
    const row = result.rows[0] as Record<string, unknown> | undefined
    if (!row) return
    status.lastEventAt = row.last_event_at instanceof Date
      ? row.last_event_at.toISOString()
      : (row.last_event_at as string | null)
    status.events24h = Number(row.events_24h ?? 0)
    status.visitors24h = Number(row.visitors_24h ?? 0)
    status.formSubmits24h = Number(row.form_submits_24h ?? 0)
  })
  return status
}

/** Batch insert. ON CONFLICT (client, event_id) DO NOTHING makes browser
 *  retries (sendBeacon + fetch fallback both firing) idempotent. */
/**
 * Pixel events are kept in Postgres only; there is no file store for them.
 * Without Postgres an instance has nowhere to put a batch.
 */
export function pixelEventStoreAvailable(): boolean {
  return isPostgresStorageEnabled()
}

export async function savePixelEvents(rows: PixelEventInsert[]): Promise<number> {
  if (rows.length === 0) return 0
  const width = COLUMNS.length
  const placeholders = rows
    .map((_, r) => `(${COLUMNS.map((_, c) => `$${r * width + c + 1}`).join(', ')})`)
    .join(', ')
  const values = rows.flatMap((row) => rowValues(row))
  let inserted = 0
  await withDbClient(async (db) => {
    const result = await db.query(
      `INSERT INTO nxflo_pixel_events (${COLUMNS.join(', ')})
       VALUES ${placeholders}
       ON CONFLICT (client, event_id) DO NOTHING`,
      values,
    )
    inserted = result.rowCount ?? 0
  })
  return inserted
}
