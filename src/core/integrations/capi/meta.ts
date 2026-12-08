import {
  EventRequest,
  ServerEvent,
  UserData,
  CustomData,
} from 'facebook-nodejs-business-sdk'
import { createHash } from 'crypto'
import { loadToken, saveToken, deleteToken } from '../adPlatformBase.js'
import { invalidateManifestCache } from '../manifest.js'
import { isPostgresStorageEnabled, logCAPIEvent } from '../../storage/postgresStorage.js'
import { lookupIpGeo } from '../../geo/ipGeo.js'
import type { CAPIConfig, CAPIEventParams, CAPISendResult } from './types.js'

const PLATFORM = 'meta_capi'

// ── Config persistence ────────────────────────────────────────────────

export async function saveMetaCAPIConfig(client: string, config: CAPIConfig): Promise<void> {
  await saveToken(client, PLATFORM, {
    accessToken: config.accessToken,
    connectedAt: config.connectedAt,
    updatedAt: config.updatedAt,
    extra: {
      pixelId: config.pixelId,
      testEventCode: config.testEventCode,
    },
  })
  invalidateManifestCache(client)
}

export async function loadMetaCAPIConfig(client: string): Promise<CAPIConfig | null> {
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return null
  const extra = (record.extra ?? {}) as Record<string, unknown>
  return {
    pixelId: String(extra.pixelId ?? ''),
    accessToken: record.accessToken,
    testEventCode: extra.testEventCode as string | undefined,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function disconnectMetaCAPI(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function getMetaCAPIStatus(client: string): Promise<{ connected: boolean; pixelId?: string }> {
  const config = await loadMetaCAPIConfig(client)
  if (!config?.pixelId || !config?.accessToken) return { connected: false }
  return { connected: true, pixelId: config.pixelId }
}

// ── Build event ───────────────────────────────────────────────────────

function buildUserData(params: CAPIEventParams['userData']): UserData {
  const ud = new UserData()

  // SDK handles SHA256 hashing for these fields
  if (params.email) ud.setEmail(params.email)
  if (params.phone) ud.setPhone(params.phone)
  if (params.firstName) ud.setFirstName(params.firstName)
  if (params.lastName) ud.setLastName(params.lastName)
  if (params.city) ud.setCity(params.city)
  if (params.state) ud.setState(params.state)
  if (params.zip) ud.setZip(params.zip)
  if (params.country) ud.setCountry(params.country)
  if (params.externalId) ud.setExternalId(params.externalId)

  // These are NOT hashed
  if (params.clientIpAddress) ud.setClientIpAddress(params.clientIpAddress)
  if (params.clientUserAgent) ud.setClientUserAgent(params.clientUserAgent)
  if (params.fbc) ud.setFbc(params.fbc)
  if (params.fbp) ud.setFbp(params.fbp)

  return ud
}

function buildCustomData(params: CAPIEventParams): CustomData {
  const cd = new CustomData()

  if (params.value !== undefined) cd.setValue(params.value)
  if (params.currency) cd.setCurrency(params.currency)
  if (params.contentType) cd.setContentType(params.contentType)
  if (params.contentIds) cd.setContentIds(params.contentIds)
  if (params.orderId) cd.setOrderId(params.orderId)

  if (params.customData && Object.keys(params.customData).length > 0) {
    cd.setCustomProperties(params.customData)
  }

  return cd
}

function buildServerEvent(params: CAPIEventParams): ServerEvent {
  const event = new ServerEvent()
    .setEventName(params.eventName)
    .setEventTime(Math.floor(Date.now() / 1000))
    .setActionSource(params.actionSource ?? 'website')
    .setUserData(buildUserData(params.userData))
    .setCustomData(buildCustomData(params))

  if (params.eventSourceUrl) event.setEventSourceUrl(params.eventSourceUrl)
  if (params.eventId) event.setEventId(params.eventId)

  return event
}

function hashValue(raw: string, normalize: 'lower' | 'phone' | 'none' = 'none'): string | undefined {
  let value = raw.trim()
  if (!value) return undefined
  if (normalize === 'lower') value = value.toLowerCase()
  if (normalize === 'phone') value = value.replace(/\D+/g, '')
  if (!value) return undefined
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function sanitizeUserDataForLog(
  userData: CAPIEventParams['userData'],
): Record<string, unknown> {
  const safe: Record<string, unknown> = {}

  const emailHash = userData.email ? hashValue(userData.email, 'lower') : undefined
  if (emailHash) safe.emailSha256 = emailHash

  const phoneHash = userData.phone ? hashValue(userData.phone, 'phone') : undefined
  if (phoneHash) safe.phoneSha256 = phoneHash

  const externalIdHash = userData.externalId ? hashValue(userData.externalId, 'none') : undefined
  if (externalIdHash) safe.externalIdSha256 = externalIdHash

  if (userData.fbc) safe.hasFbc = true
  if (userData.fbp) safe.hasFbp = true
  if (userData.clientIpAddress) {
    safe.hasClientIpAddress = true
    // Geo-enrich at write time. We never store the IP itself — only the
    // city-level lat/lng (~10km accuracy = k-anonymous; one cell ≈ 10K
    // households). Powers Intel pulse layer + ticker without leaking PII.
    const geo = lookupIpGeo(userData.clientIpAddress)
    if (geo) {
      safe.geoLat = geo.lat
      safe.geoLng = geo.lng
      if (geo.city) safe.geoCity = geo.city
      if (geo.region) safe.geoRegion = geo.region
      if (geo.country) safe.geoCountry = geo.country
    }
  }
  if (userData.clientUserAgent) safe.hasClientUserAgent = true

  return safe
}

function sanitizeEventDataForLog(
  eventSourceUrl?: string,
  eventId?: string,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {}
  if (eventId?.trim()) safe.eventIdPresent = true

  if (eventSourceUrl?.trim()) {
    try {
      const parsed = new URL(eventSourceUrl)
      safe.sourceHost = parsed.host
      safe.sourcePath = parsed.pathname
    } catch {
      safe.sourceHost = 'invalid_url'
    }
  }
  return safe
}

function sanitizeCustomDataForLog(params: CAPIEventParams): Record<string, unknown> {
  const safe: Record<string, unknown> = {}

  if (typeof params.value === 'number' && Number.isFinite(params.value)) safe.value = params.value
  if (typeof params.currency === 'string' && params.currency.trim()) safe.currency = params.currency.trim().toUpperCase()
  if (typeof params.contentType === 'string' && params.contentType.trim()) safe.contentType = params.contentType.trim()
  if (Array.isArray(params.contentIds)) safe.contentIdsCount = params.contentIds.length

  if (typeof params.orderId === 'string' && params.orderId.trim()) {
    const orderIdHash = hashValue(params.orderId, 'none')
    if (orderIdHash) safe.orderIdSha256 = orderIdHash
  }

  if (params.customData && typeof params.customData === 'object') {
    safe.customKeys = Object.keys(params.customData).slice(0, 50)
  }

  return safe
}

// ── Send ──────────────────────────────────────────────────────────────

export async function sendMetaCAPIEvent(
  client: string,
  params: CAPIEventParams,
): Promise<CAPISendResult> {
  const config = await loadMetaCAPIConfig(client)
  if (!config?.pixelId || !config?.accessToken) {
    return { success: false, error: 'Meta CAPI not configured. Set pixel ID and access token.' }
  }

  const event = buildServerEvent(params)
  const request = new EventRequest(config.accessToken, config.pixelId)
    .setEvents([event])

  if (config.testEventCode) {
    request.setTestEventCode(config.testEventCode)
  }

  try {
    const response = await request.execute()
    const result: CAPISendResult = {
      success: true,
      eventsReceived: response.events_received,
      messages: response.messages,
      fbTraceId: response.fbtrace_id,
    }
    void logCAPIEventSafe(client, params, result)
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown CAPI error'
    const result: CAPISendResult = { success: false, error: message }
    void logCAPIEventSafe(client, params, result)
    return result
  }
}

// ── Batch send ────────────────────────────────────────────────────────

export async function sendMetaCAPIEvents(
  client: string,
  events: CAPIEventParams[],
): Promise<CAPISendResult> {
  const config = await loadMetaCAPIConfig(client)
  if (!config?.pixelId || !config?.accessToken) {
    return { success: false, error: 'Meta CAPI not configured.' }
  }

  const serverEvents = events.map(buildServerEvent)
  const request = new EventRequest(config.accessToken, config.pixelId)
    .setEvents(serverEvents)

  if (config.testEventCode) {
    request.setTestEventCode(config.testEventCode)
  }

  try {
    const response = await request.execute()
    const result: CAPISendResult = {
      success: true,
      eventsReceived: response.events_received,
      messages: response.messages,
      fbTraceId: response.fbtrace_id,
    }
    // Fire-and-forget audit logging to avoid blocking conversion delivery.
    void Promise.allSettled(events.map(params => logCAPIEventSafe(client, params, result)))
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown CAPI error'
    const result: CAPISendResult = { success: false, error: message }
    void Promise.allSettled(events.map(params => logCAPIEventSafe(client, params, result)))
    return result
  }
}

// ── Event logging (fire-and-forget, never blocks sends) ──────────────

async function logCAPIEventSafe(
  client: string,
  params: CAPIEventParams,
  result: CAPISendResult,
): Promise<void> {
  if (!isPostgresStorageEnabled()) return
  try {
    await logCAPIEvent({
      client,
      platform: 'meta',
      eventName: params.eventName,
      actionSource: params.actionSource ?? 'website',
      eventData: sanitizeEventDataForLog(params.eventSourceUrl, params.eventId),
      userData: sanitizeUserDataForLog(params.userData),
      customData: sanitizeCustomDataForLog(params),
      fbTraceId: result.fbTraceId,
      success: result.success,
      error: result.error,
      // Phase 2 intel: store ZIP plaintext separately so the map can bucket
      // events by geography. Sanitized userData still hashes everything.
      userZip: params.userData.zip,
    })
  } catch {
    // Never let logging failure break CAPI sends.
    console.warn('[meta_capi] Failed to persist CAPI audit event')
  }
}
