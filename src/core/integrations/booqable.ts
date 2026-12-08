import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import { invalidateManifestCache } from './manifest.js'

// Booqable headless rental integration.
//
// Booqable is a per-workspace rental platform (REST API v4, JSON:API). Unlike the
// ad platforms, there is no app-level OAuth: the workspace owner generates an
// account access token in Booqable (account -> employees/current -> new auth
// method) and we store it per-client alongside the company slug. All calls are
// Bearer-authed against the tenant subdomain:
//   https://{companySlug}.booqable.com/api/4/
//
// Booqable webhooks are UNSIGNED (no HMAC in the v4 docs). We disambiguate which
// workspace an inbound webhook belongs to via an unguessable per-client
// `webhookToken` carried in the receiver URL path, and we always re-fetch the
// order through the API before trusting any webhook payload.
//
// Field paths in summarizeBooqableOrder are VERIFIED against live v4 responses
// (2026-06-12): grand_total_with_tax_in_cents,
// grand_total_in_cents, total_in_cents, deposit_in_cents, payment_status,
// starts_at/stops_at all confirmed. Other live-learned behaviors:
//  - 'new'-status orders are HIDDEN from the default orders list; query with
//    `filter[statuses][]=new` to see them.
//  - Headless order creation is two-step: POST orders, then POST
//    order_fulfillments (book_product + mode=create_new). See bookBooqableProduct.
//  - Customers: POST customers, then PATCH orders/:id {customer_id}.

const BOOQABLE_TOKEN_PLATFORM = 'booqable'
const BOOQABLE_TOKEN_FILE = 'booqable.json'
const REQUEST_TIMEOUT_MS = 15_000
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

export interface BooqableConfig {
  apiToken: string
  companySlug: string
  // Unguessable token embedded in the webhook receiver URL so an inbound
  // (unsigned) webhook can be mapped back to this workspace.
  webhookToken: string
  connectedAt: string
  updatedAt: string
}

export interface BooqableConnectionStatus {
  connected: boolean
  companySlug?: string
  webhookToken?: string
  connectedAt?: string
  updatedAt?: string
}

export interface BooqableCustomerSummary {
  id?: string
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  name?: string
}

export interface BooqableOrderSummary {
  orderId: string
  number?: string
  status?: string
  // Booqable's own payment_status (verified live 2026-06-12). Caveat: a 0-total
  // order reports 'paid' vacuously — only trust it when grand total > 0.
  paymentStatus?: string
  currency?: string
  grandTotalCents?: number
  depositCents?: number
  // grandTotal minus the refundable security deposit — the value we report as
  // the Meta CAPI Purchase (a deposit hold is not revenue).
  conversionValueCents?: number
  startsAt?: string
  stopsAt?: string
  customer: BooqableCustomerSummary
}

export interface BooqableAvailabilityQuery {
  subjectType?: string // default 'item'
  subjectId: string
  year: number
  month: number
  day?: number
  startsAt?: string
  durationPeriod?: number
  interval?: number
  locationId?: string
}

// ---------------------------------------------------------------------------
// Config persistence (PG-first, filesystem fallback) — mirrors metaAds.ts
// ---------------------------------------------------------------------------

function getIntegrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

function tokenPath(client: string): string {
  return join(getIntegrationsDir(client), BOOQABLE_TOKEN_FILE)
}

export async function loadBooqableConfig(client: string): Promise<BooqableConfig | null> {
  if (isPostgresStorageEnabled()) {
    const dbOutcome = await withStorageFallback<BooqableConfig | null>({
      op: 'booqableTokenLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, BOOQABLE_TOKEN_PLATFORM)
        return record ? (record as BooqableConfig) : null
      },
    })
    if (dbOutcome.ok && dbOutcome.value) return dbOutcome.value
  }

  const fsOutcome = await withStorageFallback<BooqableConfig | null>({
    op: 'booqableTokenLoad',
    opType: 'read',
    client,
    filesystem: async () => {
      try {
        const raw = await readFile(tokenPath(client), 'utf-8')
        return JSON.parse(raw) as BooqableConfig
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return null
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) return fsOutcome.value
  return null
}

async function saveBooqableConfig(client: string, config: BooqableConfig): Promise<void> {
  const fsOutcome = await withStorageFallback<void>({
    op: 'booqableTokenSave',
    opType: 'write',
    client,
    filesystem: async () => {
      const dir = getIntegrationsDir(client)
      await mkdir(dir, { recursive: true })
      await writeFile(tokenPath(client), JSON.stringify(config, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      return
    },
  })

  if (!fsOutcome.ok && !isPostgresStorageEnabled()) return

  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'booqableTokenSave',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, BOOQABLE_TOKEN_PLATFORM, config)
        return
      },
    })
  }
  invalidateManifestCache(client)
}

export async function disconnectBooqable(client: string): Promise<boolean> {
  let removed = false
  await withStorageFallback<void>({
    op: 'booqableTokenDelete',
    opType: 'write',
    client,
    filesystem: async () => {
      try {
        await unlink(tokenPath(client))
        removed = true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code !== 'ENOENT') throw error
      }
      return
    },
  })
  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'booqableTokenDelete',
      opType: 'write',
      client,
      postgres: async () => {
        const deleted = await deleteTokenFromDb(client, BOOQABLE_TOKEN_PLATFORM)
        removed = removed || deleted
        return
      },
    })
  }
  invalidateManifestCache(client)
  return removed
}

export async function getBooqableConnectionStatus(client: string): Promise<BooqableConnectionStatus> {
  const config = await loadBooqableConfig(client)
  if (!config) return { connected: false }
  return {
    connected: true,
    companySlug: config.companySlug,
    webhookToken: config.webhookToken,
    connectedAt: config.connectedAt,
    updatedAt: config.updatedAt,
  }
}

// ---------------------------------------------------------------------------
// Connect / validate
// ---------------------------------------------------------------------------

function normalizeSlug(input: string): string {
  // Accept either a bare slug ("acme") or a full subdomain/URL and reduce to slug.
  const trimmed = input.trim().toLowerCase()
  const host = trimmed.replace(/^https?:\/\//, '').split('/')[0] ?? trimmed
  const slug = host.replace(/\.booqable\.com$/, '').split('.')[0] ?? host
  return slug
}

export async function connectBooqable(
  client: string,
  input: { apiToken: string; companySlug: string },
): Promise<BooqableConnectionStatus> {
  const apiToken = input.apiToken.trim()
  const companySlug = normalizeSlug(input.companySlug)
  if (!apiToken) throw new Error('Booqable API token is required.')
  if (!SLUG_RE.test(companySlug)) throw new Error(`Invalid Booqable company slug: "${input.companySlug}".`)

  // Validate the credentials with a cheap authed read before persisting.
  const existing = await loadBooqableConfig(client)
  const probe: BooqableConfig = {
    apiToken,
    companySlug,
    webhookToken: existing?.webhookToken ?? randomBytes(24).toString('hex'),
    connectedAt: existing?.connectedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  await booqableFetch(probe, 'orders?page[size]=1', { method: 'GET' })

  await saveBooqableConfig(client, probe)
  return {
    connected: true,
    companySlug: probe.companySlug,
    webhookToken: probe.webhookToken,
    connectedAt: probe.connectedAt,
    updatedAt: probe.updatedAt,
  }
}

// ---------------------------------------------------------------------------
// REST client
// ---------------------------------------------------------------------------

function apiBase(config: BooqableConfig): string {
  return `https://${config.companySlug}.booqable.com/api/4`
}

async function booqableFetch(
  config: BooqableConfig,
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  const url = `${apiBase(config)}/${path.replace(/^\/+/, '')}`
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Booqable API ${res.status} on ${init.method ?? 'GET'} ${path}: ${text.slice(0, 500)}`)
  }
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`Booqable API returned non-JSON on ${path}: ${text.slice(0, 200)}`)
  }
}

async function configOrThrow(client: string): Promise<BooqableConfig> {
  const config = await loadBooqableConfig(client)
  if (!config) throw new Error(`Booqable is not connected for workspace "${client}".`)
  return config
}

export async function getBooqableOrder(client: string, orderId: string): Promise<BooqableOrderSummary> {
  const config = await configOrThrow(client)
  const json = await booqableFetch(config, `orders/${encodeURIComponent(orderId)}?include=customer`, { method: 'GET' })
  return summarizeBooqableOrder(json)
}

export async function listBooqableAvailability(
  client: string,
  query: BooqableAvailabilityQuery,
): Promise<Record<string, unknown>> {
  const config = await configOrThrow(client)
  const params = new URLSearchParams({
    'filter[subject_type]': query.subjectType ?? 'item',
    'filter[subject_id]': query.subjectId,
    'filter[year]': String(query.year),
    'filter[month]': String(query.month),
  })
  if (query.day != null) params.set('filter[day]', String(query.day))
  if (query.startsAt) params.set('filter[starts_at]', query.startsAt)
  if (query.durationPeriod != null) params.set('filter[duration_period]', String(query.durationPeriod))
  if (query.interval != null) params.set('filter[interval]', String(query.interval))
  if (query.locationId) params.set('filter[location_id]', query.locationId)
  return booqableFetch(config, `availabilities?${params.toString()}`, { method: 'GET' })
}

export async function createBooqableOrder(
  client: string,
  attributes: Record<string, unknown>,
): Promise<BooqableOrderSummary> {
  const config = await configOrThrow(client)
  const json = await booqableFetch(config, 'orders', {
    method: 'POST',
    body: JSON.stringify({ data: { type: 'orders', attributes } }),
  })
  return summarizeBooqableOrder(json)
}

/** Create a customer record (verified live 2026-06-12: POST /api/4/customers). */
export async function createBooqableCustomer(
  client: string,
  input: { name?: string; email: string; phone?: string },
): Promise<string | null> {
  const config = await configOrThrow(client)
  const json = await booqableFetch(config, 'customers', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'customers',
        attributes: {
          name: input.name ?? input.email,
          email: input.email,
          ...(input.phone ? { phone: input.phone } : {}),
        },
      },
    }),
  })
  const data = asRecord(json.data)
  const id = data && typeof data.id === 'string' ? data.id : null
  return id
}

/** Attach a customer to an order (verified live 2026-06-12: PATCH /api/4/orders/:id). */
export async function assignBooqableOrderCustomer(
  client: string,
  orderId: string,
  customerId: string,
): Promise<BooqableOrderSummary> {
  const config = await configOrThrow(client)
  const json = await booqableFetch(config, `orders/${encodeURIComponent(orderId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: { type: 'orders', id: orderId, attributes: { customer_id: customerId } },
    }),
  })
  return summarizeBooqableOrder(json)
}

/**
 * Book a product onto an order — the missing half of headless order creation.
 * Verified live 2026-06-12: POST /api/4/order_fulfillments with
 * `actions: [{action: 'book_product', mode: 'create_new', product_id, quantity}]`.
 * (`order_bookings` does NOT exist in v4; fulfillments require the `mode` key.)
 */
export async function bookBooqableProduct(
  client: string,
  orderId: string,
  productId: string,
  quantity = 1,
): Promise<Record<string, unknown>> {
  const config = await configOrThrow(client)
  return booqableFetch(config, 'order_fulfillments', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'order_fulfillments',
        attributes: {
          order_id: orderId,
          actions: [{ action: 'book_product', mode: 'create_new', product_id: productId, quantity }],
        },
      },
    }),
  })
}

export async function createBooqableDepositHold(
  client: string,
  orderId: string,
  amountCents: number,
  reason = 'Security deposit',
): Promise<Record<string, unknown>> {
  const config = await configOrThrow(client)
  return booqableFetch(config, 'deposit_holds', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'deposit_holds',
        attributes: { order_id: orderId, amount_in_cents: amountCents, reason },
      },
    }),
  })
}

export async function subscribeBooqableWebhook(
  client: string,
  url: string,
  events: string[],
): Promise<Record<string, unknown>> {
  const config = await configOrThrow(client)
  return booqableFetch(config, 'webhook_endpoints', {
    method: 'POST',
    body: JSON.stringify({
      data: { type: 'webhook_endpoints', attributes: { url, version: 4, events } },
    }),
  })
}

// ---------------------------------------------------------------------------
// JSON:API parsing helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

// Parse a Booqable v4 JSON:API order response (GET/POST /orders) into the
// minimal shape we mirror to CRM + Meta CAPI. Defensive: Booqable nests money
// as *_in_cents integers and the customer in `included`.
export function summarizeBooqableOrder(json: Record<string, unknown>): BooqableOrderSummary {
  const data = asRecord(json.data) ?? json
  const attrs = asRecord(data.attributes) ?? {}
  const orderId = asString(data.id) ?? asString(attrs.id) ?? ''

  const grandTotalCents =
    asNumber(attrs.grand_total_with_tax_in_cents) ??
    asNumber(attrs.grand_total_in_cents) ??
    asNumber(attrs.total_in_cents)
  const depositCents = asNumber(attrs.deposit_in_cents)
  const conversionValueCents =
    grandTotalCents != null ? Math.max(0, grandTotalCents - (depositCents ?? 0)) : undefined

  return {
    orderId,
    number: asString(attrs.number),
    status: asString(attrs.status),
    paymentStatus: asString(attrs.payment_status),
    currency: asString(attrs.currency),
    grandTotalCents,
    depositCents,
    conversionValueCents,
    startsAt: asString(attrs.starts_at),
    stopsAt: asString(attrs.stops_at),
    customer: extractCustomer(data, json),
  }
}

function extractCustomer(orderData: Record<string, unknown>, json: Record<string, unknown>): BooqableCustomerSummary {
  // Resolve the customer id from relationships, then find it in `included`.
  const relationships = asRecord(orderData.relationships)
  const custRel = asRecord(asRecord(relationships?.customer)?.data)
  const customerId = asString(custRel?.id)

  const included = Array.isArray(json.included) ? (json.included as unknown[]) : []
  const custNode = included
    .map(asRecord)
    .find((node) => node?.type === 'customers' && (customerId ? asString(node.id) === customerId : true))
  const cattrs = asRecord(custNode?.attributes) ?? {}

  return {
    id: customerId,
    email: asString(cattrs.email),
    phone: asString(cattrs.phone) ?? asString(cattrs.phone_number),
    firstName: asString(cattrs.first_name),
    lastName: asString(cattrs.last_name),
    name: asString(cattrs.name),
  }
}
