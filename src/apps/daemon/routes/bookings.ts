import {
  listBooqableAvailability,
  createBooqableOrder,
  createBooqableCustomer,
  assignBooqableOrderCustomer,
  bookBooqableProduct,
  createBooqableDepositHold,
  getBooqableOrder,
  type BooqableOrderSummary,
} from '../../../core/integrations/booqable.js'
import { upsertBookingFromBooqable } from '../../../core/storage/postgres/bookings.js'

// Public, CORS-enabled booking API consumed by the client storefront microsite
// (e.g. a client's book.<domain>.com). The browser NEVER holds the Booqable token — every
// call proxies through here, scoped by `client`. Mirrors the public-route shape
// of routes/demo.ts (CORS + per-IP rate limit).
//
//   GET  /api/bookings/availability?client=&productId=&from=YYYY-MM-DD&to=YYYY-MM-DD
//   POST /api/bookings/order      { client, productId, startsAt, stopsAt, customer{...}, quantity?, depositCents? }
//   GET  /api/bookings/order/:id?client=

type JsonResponse = (data: unknown, status?: number) => Response
type CorsJsonResponse = (req: Request, data: unknown, status?: number) => Response
type LogLevel = 'info' | 'warn' | 'error'

export interface BookingsRouteDeps {
  sendJson: JsonResponse
  sendCorsJson: CorsJsonResponse
  corsPreflight: (req: Request) => Response
  requestIp: (req: Request) => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
}

const AVAILABILITY_ROUTE = '/api/bookings/availability'
const ORDER_ROUTE = '/api/bookings/order'
const ORDER_ID_RE = /^\/api\/bookings\/order\/([^/]+)$/
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i
const BOOKINGS_RATE_MAX = 30
const MAX_MONTHS = 12

export function isBookingsRoute(pathname: string): boolean {
  return pathname === AVAILABILITY_ROUTE || pathname === ORDER_ROUTE || ORDER_ID_RE.test(pathname)
}

export async function handleBookingsRoute(
  pathname: string,
  req: Request,
  deps: BookingsRouteDeps,
): Promise<Response | null> {
  if (!isBookingsRoute(pathname)) return null
  if (req.method === 'OPTIONS') return deps.corsPreflight(req)

  const ip = deps.requestIp(req)
  if (deps.isRateLimited(`bookings:${ip}`, BOOKINGS_RATE_MAX)) {
    return deps.sendCorsJson(req, { error: 'Too many requests. Try again shortly.' }, 429)
  }

  try {
    if (pathname === AVAILABILITY_ROUTE && req.method === 'GET') {
      return await handleAvailability(req, deps)
    }
    if (pathname === ORDER_ROUTE && req.method === 'POST') {
      return await handleCreateOrder(req, deps)
    }
    const idMatch = pathname.match(ORDER_ID_RE)
    if (idMatch && req.method === 'GET') {
      return await handleOrderStatus(req, decodeURIComponent(idMatch[1] ?? ''), deps)
    }
    return deps.sendCorsJson(req, { error: 'Method not allowed' }, 405)
  } catch (err) {
    // Never leak Booqable internals to the public storefront; log + generic 502.
    deps.logEvent('error', 'bookings_route_error', {
      pathname,
      error: err instanceof Error ? err.message : String(err),
    })
    const notConnected = err instanceof Error && /not connected/i.test(err.message)
    return deps.sendCorsJson(
      req,
      { error: notConnected ? 'Booking is not available yet.' : 'Booking service error.' },
      notConnected ? 503 : 502,
    )
  }
}

// ── GET /availability ─────────────────────────────────────────────────────

async function handleAvailability(req: Request, deps: BookingsRouteDeps): Promise<Response> {
  const url = new URL(req.url)
  const client = (url.searchParams.get('client') ?? '').trim()
  const productId = (url.searchParams.get('productId') ?? '').trim()
  const from = (url.searchParams.get('from') ?? '').trim()
  const to = (url.searchParams.get('to') ?? '').trim()

  if (!isValidClient(client) || !productId) {
    return deps.sendCorsJson(req, { error: 'client and productId are required.' }, 400)
  }
  const months = monthsBetween(from, to)
  if (!months.length) {
    return deps.sendCorsJson(req, { error: 'A valid from date (YYYY-MM-DD) is required.' }, 400)
  }

  const availability: Array<Record<string, unknown>> = []
  for (const { year, month } of months) {
    const json = await listBooqableAvailability(client, { subjectId: productId, year, month })
    availability.push(...normalizeAvailability(json))
  }

  return deps.sendCorsJson(req, { productId, availability })
}

// ── POST /order ─────────────────────────────────────────────────────────────

async function handleCreateOrder(req: Request, deps: BookingsRouteDeps): Promise<Response> {
  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return deps.sendCorsJson(req, { error: 'Invalid request body.' }, 400)
  }

  const client = String(body.client ?? '').trim()
  const productId = String(body.productId ?? '').trim()
  const startsAt = String(body.startsAt ?? '').trim()
  const stopsAt = String(body.stopsAt ?? '').trim()
  const customer = (body.customer && typeof body.customer === 'object' ? body.customer : {}) as Record<string, unknown>
  const email = String(customer.email ?? '').trim()

  if (!isValidClient(client) || !productId || !startsAt || !stopsAt) {
    return deps.sendCorsJson(req, { error: 'client, productId, startsAt and stopsAt are required.' }, 400)
  }
  if (!email) {
    return deps.sendCorsJson(req, { error: 'A customer email is required.' }, 400)
  }

  // Headless create-order chain — VERIFIED live 2026-06-12 against v4:
  //   1. POST customers                 → customer id
  //   2. POST orders {starts_at,stops_at}
  //   3. PATCH orders/:id {customer_id}
  //   4. POST order_fulfillments {book_product, mode: create_new}
  // Steps 3/4 are best-effort: a failure leaves a valid order shell that the
  // operator can finish in Booqable, and the webhook still mirrors it.
  // TODO(integration): the Stripe-backed checkout/payment handle — gated on
  // Booqable Payments being connected to the client's Stripe. Until then
  // `paymentHandle` stays null and the storefront renders a "pending" state.
  const firstName = String(customer.firstName ?? '').trim()
  const lastName = String(customer.lastName ?? '').trim()
  const fullName = [firstName, lastName].filter(Boolean).join(' ') || email
  let customerId: string | null = null
  try {
    customerId = await createBooqableCustomer(client, {
      name: fullName,
      email,
      phone: String(customer.phone ?? '').trim() || undefined,
    })
  } catch (err) {
    deps.logEvent('warn', 'bookings_customer_create_failed', {
      client,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  let order = await createBooqableOrder(client, { starts_at: startsAt, stops_at: stopsAt })

  if (order.orderId && customerId) {
    try {
      order = await assignBooqableOrderCustomer(client, order.orderId, customerId)
    } catch (err) {
      deps.logEvent('warn', 'bookings_customer_attach_failed', {
        client,
        orderId: order.orderId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (order.orderId) {
    try {
      await bookBooqableProduct(client, order.orderId, productId)
      // re-fetch so totals reflect the booked product line
      order = await getBooqableOrder(client, order.orderId)
    } catch (err) {
      deps.logEvent('warn', 'bookings_product_book_failed', {
        client,
        orderId: order.orderId,
        productId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const depositCents = toCents(body.depositCents)
  if (order.orderId && depositCents != null && depositCents > 0) {
    try {
      await createBooqableDepositHold(client, order.orderId, depositCents)
    } catch (err) {
      deps.logEvent('warn', 'bookings_deposit_hold_failed', {
        client,
        orderId: order.orderId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // Persist a draft booking up front (nxflo system-of-record) carrying first-touch
  // attribution, so the customer journey exists before the webhook confirms it.
  // Best-effort: a persistence failure must not break the storefront response.
  if (order.orderId) {
    try {
      await upsertBookingFromBooqable(client, order, {
        event: null,
        booqablePaymentStatus: order.paymentStatus,
        productId,
        packageSlug: optStr(body.packageSlug),
        captain: optStr(body.captain),
        guestCount: optNum(body.guestCount),
        source: optStr(body.source) ?? 'storefront',
        landingPage: optStr(body.landingPage),
        utm: optObj(body.utm),
      })
    } catch (err) {
      deps.logEvent('warn', 'bookings_persist_failed', {
        client,
        orderId: order.orderId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  deps.logEvent('info', 'bookings_order_created', { client, orderId: order.orderId, status: order.status })
  return deps.sendCorsJson(req, {
    orderId: order.orderId,
    number: order.number,
    status: order.status,
    currency: order.currency,
    totalCents: order.grandTotalCents,
    depositCents: order.depositCents,
    paymentHandle: null, // see TODO above — finalized during live integration
  })
}

// ── GET /order/:id ────────────────────────────────────────────────────────

async function handleOrderStatus(req: Request, orderId: string, deps: BookingsRouteDeps): Promise<Response> {
  const url = new URL(req.url)
  const client = (url.searchParams.get('client') ?? '').trim()
  if (!isValidClient(client) || !orderId) {
    return deps.sendCorsJson(req, { error: 'client and order id are required.' }, 400)
  }
  const order = await getBooqableOrder(client, orderId)
  return deps.sendCorsJson(req, publicOrderView(order))
}

// ── helpers ─────────────────────────────────────────────────────────────────

function isValidClient(client: string): boolean {
  return SLUG_RE.test(client) && client.length <= 80
}

function toCents(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.round(Number(value))
  return null
}

function optStr(value: unknown): string | null {
  const s = typeof value === 'string' ? value.trim() : ''
  return s ? s.slice(0, 240) : null
}

function optNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.round(Number(value))
  return null
}

// Bounded UTM/attribution object — scalar values only, capped, never nested.
function optObj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k.slice(0, 60)] = v.slice(0, 240)
    else if (typeof v === 'number' || typeof v === 'boolean') out[k.slice(0, 60)] = v
    if (Object.keys(out).length >= 20) break
  }
  return out
}

// Returns the ordered list of {year, month} from `from`..`to` (inclusive),
// capped at MAX_MONTHS. If `to` is missing, just the month of `from`.
function monthsBetween(from: string, to: string): Array<{ year: number; month: number }> {
  const start = parseYearMonth(from)
  if (!start) return []
  const end = parseYearMonth(to) ?? start
  const out: Array<{ year: number; month: number }> = []
  let y = start.year
  let m = start.month
  while (out.length < MAX_MONTHS) {
    out.push({ year: y, month: m })
    if (y === end.year && m === end.month) break
    if (y > end.year || (y === end.year && m >= end.month)) break
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out
}

function parseYearMonth(date: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(date)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (!Number.isFinite(year) || month < 1 || month > 12) return null
  return { year, month }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

// Booqable v4 availabilities come back JSON:API-shaped. Normalize defensively to
// the minimal calendar shape the storefront needs; verify field names live.
function normalizeAvailability(json: Record<string, unknown>): Array<Record<string, unknown>> {
  const data = Array.isArray(json.data) ? (json.data as unknown[]) : []
  return data
    .map(asRecord)
    .filter((node): node is Record<string, unknown> => Boolean(node))
    .map((node) => {
      const attrs = asRecord(node.attributes) ?? node
      return {
        date: attrs.date ?? null,
        status: attrs.status ?? null,
        available: attrs.available ?? null,
        ...(attrs.hour != null ? { hour: attrs.hour } : {}),
        ...(attrs.minute != null ? { minute: attrs.minute } : {}),
      }
    })
}

function publicOrderView(order: BooqableOrderSummary): Record<string, unknown> {
  return {
    orderId: order.orderId,
    number: order.number,
    status: order.status,
    currency: order.currency,
    totalCents: order.grandTotalCents,
    depositCents: order.depositCents,
    startsAt: order.startsAt,
    stopsAt: order.stopsAt,
  }
}
