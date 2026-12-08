import { existsSync } from 'fs'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { getClientDir } from '../memory/clientMemory.js'
import { isPostgresStorageEnabled, saveWebhookInDb, loadWebhooksFromDb, deleteWebhookFromDb } from '../storage/postgresStorage.js'

export interface WebhookConfig {
  id: string
  name: string
  description: string
  /** 'inbound' = external services POST to nxflo, 'outbound' = nxflo POSTs to external URL */
  direction: 'inbound' | 'outbound'
  /** For outbound: the URL to POST to */
  targetUrl?: string
  /** For outbound: optional headers */
  headers?: Record<string, string>
  /** For outbound: event names this webhook subscribes to (e.g. ['deal.won']).
   *  Empty/undefined = never auto-fired by an event — manual fireOutboundWebhook
   *  only. fireOutboundWebhooksForEvent only fires webhooks that opt in here. */
  events?: string[]
  /** For inbound: auto-generated secret for verification */
  secret: string
  createdAt: string
  lastTriggeredAt?: string
  triggerCount: number
  enabled: boolean
}

interface WebhookStore {
  webhooks: WebhookConfig[]
}

function webhookPath(client: string): string {
  return join(getClientDir(client), 'integrations', 'webhooks.json')
}

async function loadStore(client: string): Promise<WebhookStore> {
  // Try DB first
  if (isPostgresStorageEnabled()) {
    try {
      const dbRows = await loadWebhooksFromDb(client)
      if (dbRows.length > 0) {
        return { webhooks: dbRows.map(r => r.config as WebhookConfig) }
      }
    } catch {
      // Fallback to filesystem if Postgres is unavailable.
    }
  }
  const path = webhookPath(client)
  if (!existsSync(path)) return { webhooks: [] }
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as WebhookStore
  } catch {
    return { webhooks: [] }
  }
}

async function saveStore(client: string, store: WebhookStore): Promise<void> {
  const dir = join(getClientDir(client), 'integrations')
  await mkdir(dir, { recursive: true })
  await writeFile(webhookPath(client), JSON.stringify(store, null, 2), { mode: 0o600 })
  if (isPostgresStorageEnabled()) {
    try {
      for (const wh of store.webhooks) {
        await saveWebhookInDb(client, wh.id, wh)
      }
    } catch {
      // Keep filesystem as source of truth if Postgres is unavailable.
    }
  }
}

// ── Public API ──────────────────────────────────────────────────────

export async function createWebhook(
  client: string,
  opts: { name: string; description: string; direction: 'inbound' | 'outbound'; targetUrl?: string; headers?: Record<string, string>; events?: string[] },
): Promise<WebhookConfig> {
  const store = await loadStore(client)

  if (opts.direction === 'outbound' && !opts.targetUrl?.trim()) {
    throw new Error('Outbound webhooks require a target URL.')
  }

  const webhook: WebhookConfig = {
    id: randomUUID().slice(0, 12),
    name: opts.name,
    description: opts.description,
    direction: opts.direction,
    targetUrl: opts.targetUrl?.trim(),
    headers: opts.headers,
    events: opts.events?.length ? opts.events : undefined,
    secret: randomUUID(),
    createdAt: new Date().toISOString(),
    triggerCount: 0,
    enabled: true,
  }

  store.webhooks.push(webhook)
  await saveStore(client, store)
  return webhook
}

export async function listWebhooks(client: string): Promise<WebhookConfig[]> {
  const store = await loadStore(client)
  return store.webhooks
}

export async function getWebhook(client: string, webhookId: string): Promise<WebhookConfig | null> {
  const store = await loadStore(client)
  return store.webhooks.find(w => w.id === webhookId) ?? null
}

export async function deleteWebhook(client: string, webhookId: string): Promise<boolean> {
  const store = await loadStore(client)
  const idx = store.webhooks.findIndex(w => w.id === webhookId)
  if (idx === -1) return false
  store.webhooks.splice(idx, 1)
  await saveStore(client, store)
  if (isPostgresStorageEnabled()) {
    try { await deleteWebhookFromDb(client, webhookId) } catch { /* FS is source of truth */ }
  }
  return true
}

export async function toggleWebhook(client: string, webhookId: string, enabled: boolean): Promise<boolean> {
  const store = await loadStore(client)
  const webhook = store.webhooks.find(w => w.id === webhookId)
  if (!webhook) return false
  webhook.enabled = enabled
  await saveStore(client, store)
  return true
}

/** Fire an outbound webhook — POST the payload to the target URL */
export async function fireOutboundWebhook(
  client: string,
  webhookId: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; body: string }> {
  const store = await loadStore(client)
  const webhook = store.webhooks.find(w => w.id === webhookId)
  if (!webhook) throw new Error(`Webhook ${webhookId} not found.`)
  if (!webhook.enabled) throw new Error(`Webhook "${webhook.name}" is disabled.`)
  if (webhook.direction !== 'outbound') throw new Error(`Webhook "${webhook.name}" is inbound, not outbound.`)
  if (!webhook.targetUrl) throw new Error(`Webhook "${webhook.name}" has no target URL.`)

  await assertPublicWebhookTarget(webhook.targetUrl)

  const res = await fetch(webhook.targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Id': webhook.id,
      'X-Webhook-Secret': webhook.secret,
      ...(webhook.headers ?? {}),
    },
    body: JSON.stringify({
      event: 'webhook.fired',
      webhookId: webhook.id,
      webhookName: webhook.name,
      timestamp: new Date().toISOString(),
      data: payload,
    }),
    signal: AbortSignal.timeout(10_000),
  })

  const body = await res.text()

  // Update trigger stats
  webhook.lastTriggeredAt = new Date().toISOString()
  webhook.triggerCount++
  await saveStore(client, store)

  return { ok: res.ok, status: res.status, body: body.slice(0, 500) }
}

/**
 * Fire every enabled outbound webhook that has opted into `event` (via its
 * `events` array) for a client. Best-effort and isolated: each fire is wrapped
 * so one bad target (SSRF-blocked, timeout, non-2xx) never throws to the caller
 * and never blocks the others. A webhook with no `events` is never auto-fired.
 * Returns how many matched and how many POSTed OK. Callers should treat this as
 * fire-and-forget (`void ...catch(()=>{})`) — it must never block a CRM write.
 */
export async function fireOutboundWebhooksForEvent(
  client: string,
  event: string,
  payload: Record<string, unknown>,
): Promise<{ matched: number; ok: number }> {
  const store = await loadStore(client)
  const targets = store.webhooks.filter(
    w => w.enabled && w.direction === 'outbound' && Array.isArray(w.events) && w.events.includes(event),
  )
  let ok = 0
  for (const target of targets) {
    try {
      const res = await fireOutboundWebhook(client, target.id, { event, ...payload })
      if (res.ok) ok++
    } catch {
      // Best-effort: a bad target must not affect the others or the caller.
    }
  }
  return { matched: targets.length, ok }
}

/** Validate an inbound webhook request */
export async function validateInboundWebhook(
  client: string,
  webhookId: string,
  providedSecret: string,
): Promise<WebhookConfig | null> {
  const store = await loadStore(client)
  const webhook = store.webhooks.find(w => w.id === webhookId)
  if (!webhook) return null
  if (!webhook.enabled) return null
  if (webhook.direction !== 'inbound') return null
  if (webhook.secret !== providedSecret) return null

  // Update trigger stats
  webhook.lastTriggeredAt = new Date().toISOString()
  webhook.triggerCount++
  await saveStore(client, store)

  return webhook
}

/** Check if an IP address is private/internal */
export function isPrivateIp(ip: string): boolean {
  // Normalize for case-insensitive IPv6 matching. Most paths pass already
  // lowercased hostnames (URL parsing canonicalizes IPv6), but defensive
  // normalization closes any caller-provided source.
  const lower = ip.toLowerCase()

  // IPv4-mapped IPv6 (::ffff:a.b.c.d). Without this, an attacker-controlled
  // DNS record (or raw bracketed URL) resolving to ::ffff:169.254.169.254
  // bypasses the IPv4 prefix checks below and reaches the GCP metadata
  // server. Strip the prefix and re-evaluate against the embedded IPv4.
  if (lower.startsWith('::ffff:')) {
    const embedded = lower.slice('::ffff:'.length)
    if (embedded.includes('.')) return isPrivateIp(embedded)
    // Hex-pair form: ::ffff:a9fe:a9fe == ::ffff:169.254.169.254. WHATWG URL
    // parsing compresses leading zeros, so 127.0.0.1 may arrive as
    // ::ffff:7f00:1 (not ::ffff:7f00:0001) — parse each half as a 16-bit int
    // rather than assuming fixed width.
    const parts = embedded.split(':')
    if (parts.length === 2) {
      const high = parseInt(parts[0], 16)
      const low = parseInt(parts[1], 16)
      if (
        !Number.isNaN(high) && !Number.isNaN(low)
        && high >= 0 && high <= 0xFFFF
        && low >= 0 && low <= 0xFFFF
      ) {
        const octets = [(high >> 8) & 0xFF, high & 0xFF, (low >> 8) & 0xFF, low & 0xFF]
        return isPrivateIp(octets.join('.'))
      }
    }
  }

  // IPv4 private + special ranges
  if (lower.startsWith('10.') || lower.startsWith('127.') || lower === '0.0.0.0') return true
  if (lower.startsWith('172.')) {
    const second = parseInt(lower.split('.')[1] ?? '', 10)
    if (second >= 16 && second <= 31) return true
  }
  if (lower.startsWith('192.168.')) return true
  // Link-local (GCP metadata server lives at 169.254.169.254)
  if (lower.startsWith('169.254.')) return true
  // IPv6 loopback, unspecified, ULA, link-local
  if (lower === '::1' || lower === '::' || lower === '::0') return true
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true
  return false
}

function normalizeHostname(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1)
  }
  return hostname
}

export async function assertPublicWebhookTarget(url: string): Promise<void> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Webhook URLs must start with http:// or https://.')
  }
  const hostname = normalizeHostname(parsed.hostname)
  if (hostname === 'localhost' || hostname === '0.0.0.0' || hostname === '::1') {
    throw new Error('Webhook URLs cannot target localhost or loopback addresses.')
  }
  if (isPrivateIp(hostname)) {
    throw new Error('Webhook URLs cannot target private or internal IP addresses.')
  }
  try {
    const { resolve4, resolve6 } = await import('dns/promises')
    const addrs = await resolve4(hostname).catch(() => [] as string[])
    const addrs6 = await resolve6(hostname).catch(() => [] as string[])
    for (const addr of [...addrs, ...addrs6]) {
      if (isPrivateIp(addr)) {
        throw new Error('Webhook URLs cannot target private or internal IP addresses.')
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('private or internal')) throw err
    // DNS resolution failure — allow raw public IPs through
  }
}

/** Send a simple HTTP POST to any URL (no saved webhook needed) */
export async function sendWebhook(
  url: string,
  payload: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ ok: boolean; status: number; body: string }> {
  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    throw new Error('Webhook URL must start with http:// or https://')
  }

  await assertPublicWebhookTarget(url)

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })

  const body = await res.text()
  return { ok: res.ok, status: res.status, body: body.slice(0, 500) }
}
