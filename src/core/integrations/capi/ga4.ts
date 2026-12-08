import { loadToken, saveToken, deleteToken } from '../adPlatformBase.js'
import { invalidateManifestCache } from '../manifest.js'

const PLATFORM = 'ga4_mp'
const GA4_MP_ENDPOINT = 'https://www.google-analytics.com/mp/collect'

// ── Types ─────────────────────────────────────────────────────────────

export interface GA4Config {
  measurementId: string
  apiSecret: string
  connectedAt: string
  updatedAt: string
}

export interface GA4Event {
  name: string
  params?: Record<string, string | number | boolean>
}

export interface GA4SendParams {
  clientId: string
  userId?: string
  events: GA4Event[]
}

export interface GA4SendResult {
  success: boolean
  error?: string
}

// ── Config persistence ────────────────────────────────────────────────

export async function saveGA4Config(client: string, config: GA4Config): Promise<void> {
  await saveToken(client, PLATFORM, {
    accessToken: config.apiSecret,
    connectedAt: config.connectedAt,
    updatedAt: config.updatedAt,
    extra: {
      measurementId: config.measurementId,
    },
  })
  invalidateManifestCache(client)
}

export async function loadGA4Config(client: string): Promise<GA4Config | null> {
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return null
  const extra = (record.extra ?? {}) as Record<string, unknown>
  return {
    measurementId: String(extra.measurementId ?? ''),
    apiSecret: record.accessToken,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function disconnectGA4(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function getGA4Status(client: string): Promise<{ connected: boolean; measurementId?: string }> {
  const config = await loadGA4Config(client)
  if (!config?.measurementId || !config?.apiSecret) return { connected: false }
  return { connected: true, measurementId: config.measurementId }
}

// ── Send events ───────────────────────────────────────────────────────

export async function sendGA4Event(
  client: string,
  params: GA4SendParams,
): Promise<GA4SendResult> {
  const config = await loadGA4Config(client)
  if (!config?.measurementId || !config?.apiSecret) {
    return { success: false, error: 'GA4 Measurement Protocol not configured. Set measurement ID and API secret.' }
  }

  const url = `${GA4_MP_ENDPOINT}?measurement_id=${encodeURIComponent(config.measurementId)}&api_secret=${encodeURIComponent(config.apiSecret)}`

  const body = {
    client_id: params.clientId,
    ...(params.userId ? { user_id: params.userId } : {}),
    events: params.events.map(e => ({
      name: e.name,
      params: e.params ?? {},
    })),
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })

    // GA4 MP returns 204 on success with no body
    // It returns 200 with validation errors on the debug endpoint
    if (res.status === 204 || res.status === 200) {
      return { success: true }
    }

    const text = await res.text().catch(() => '')
    return { success: false, error: `GA4 MP error: HTTP ${res.status} ${text}` }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown GA4 MP error'
    return { success: false, error: message }
  }
}

// ── Validation endpoint (for testing) ─────────────────────────────────

export async function validateGA4Event(
  client: string,
  params: GA4SendParams,
): Promise<{ valid: boolean; messages: string[] }> {
  const config = await loadGA4Config(client)
  if (!config?.measurementId || !config?.apiSecret) {
    return { valid: false, messages: ['GA4 MP not configured.'] }
  }

  const url = `https://www.google-analytics.com/debug/mp/collect?measurement_id=${encodeURIComponent(config.measurementId)}&api_secret=${encodeURIComponent(config.apiSecret)}`

  const body = {
    client_id: params.clientId,
    ...(params.userId ? { user_id: params.userId } : {}),
    events: params.events.map(e => ({
      name: e.name,
      params: e.params ?? {},
    })),
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })

    const data = await res.json() as { validationMessages?: Array<{ description: string }> }
    const messages = (data.validationMessages ?? []).map(m => m.description)
    return { valid: messages.length === 0, messages }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Validation request failed'
    return { valid: false, messages: [message] }
  }
}
