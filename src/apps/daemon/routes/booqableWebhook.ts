import { timingSafeEqual } from 'node:crypto'
import { loadBooqableConfig, getBooqableOrder, type BooqableOrderSummary } from '../../../core/integrations/booqable.js'
import {
  upsertLeadDisposition,
  type LeadDispositionInput,
  type LeadDispositionStatus,
} from '../../../core/storage/postgres/leadDispositions.js'
import { upsertCrmFromLeadDisposition } from '../../../core/storage/postgres/crm.js'
import { sendMetaCAPIEvent } from '../../../core/integrations/capi/meta.js'
import {
  upsertBookingFromBooqable,
  recordBookingEvent,
  scheduleBookingAutomation,
  cancelBookingAutomations,
  stampBookingCrmLinks,
  type BookingRow,
} from '../../../core/storage/postgres/bookings.js'
import {
  planBookingAutomations,
  automationDedupeKey,
  type BookingStatus,
} from '../../../core/bookings/bookingStatus.js'

// Inbound Booqable webhook receiver.
//
// Booqable v4 webhooks are UNSIGNED (no HMAC in the docs), so the receiver URL
// carries an unguessable per-workspace token:
//   POST /api/webhooks/booqable/{client}/{webhookToken}
// We constant-time-compare that token against the stored config, then — because
// the payload is unauthenticated — RE-FETCH the order through the API before
// trusting any of it.
//
// Fan-out per order (all workspace-scoped by `client`):
//   1. persist/advance the local booking (nxflo_bookings, system-of-record)
//   2. record the event (nxflo_booking_events) — the IDEMPOTENCY guard; a
//      redelivered webhook short-circuits here and runs no side effects twice
//   3. mirror into the first-party CRM (reusing the lead->CRM pipeline) and
//      stamp the deal/contact ids back onto the booking
//   4. fire a Meta CAPI Purchase exactly ONCE, on the first crossing into a
//      won state (deposit hold excluded from the value)
//   5. schedule the booking automations (confirmation / reminder / review /
//      deposit-release / owner-notify), or cancel them on a terminal event

const BOOQABLE_WEBHOOK_PREFIX = '/api/webhooks/booqable/'

// Events we act on. Field names are TODO(verify) against a live Booqable v4
// account; the status mapper degrades safely on anything unrecognized.
const PROCESSED_EVENTS = new Set([
  'order.reserved',
  'payment.completed',
  'order.started',
  'order.stopped',
  'order.cancelled',
  'order.canceled',
  'order.archived',
  'payment.refunded',
])

// Pre-purchase vs won states — used to fire the CAPI Purchase on the single
// crossing into "won" (monotonic status guarantees it happens once).
const PRE_PURCHASE: ReadonlySet<BookingStatus> = new Set<BookingStatus>(['draft', 'reserved'])
const WON: ReadonlySet<BookingStatus> = new Set<BookingStatus>(['confirmed', 'started', 'completed'])
const TERMINAL: ReadonlySet<BookingStatus> = new Set<BookingStatus>(['cancelled', 'refunded'])
const LIVE: ReadonlySet<BookingStatus> = new Set<BookingStatus>(['reserved', 'confirmed', 'started', 'completed'])

type LogLevel = 'info' | 'warn' | 'error'

export interface BooqableWebhookDeps {
  sendJson: (data: unknown, status?: number) => Response
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

function pickString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function dispositionFor(status: BookingStatus): LeadDispositionStatus {
  if (WON.has(status)) return 'won'
  if (status === 'cancelled') return 'lost'
  return 'open'
}

export async function handleBooqableWebhookRoute(
  pathname: string,
  req: Request,
  deps: BooqableWebhookDeps,
): Promise<Response | null> {
  if (!pathname.startsWith(BOOQABLE_WEBHOOK_PREFIX)) return null
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  // Path: /api/webhooks/booqable/{client}/{webhookToken}
  const [clientRaw = '', tokenRaw = ''] = pathname.slice(BOOQABLE_WEBHOOK_PREFIX.length).split('/')
  const client = decodeURIComponent(clientRaw)
  const token = decodeURIComponent(tokenRaw)
  if (!client || !token) return deps.sendJson({ error: 'Not found' }, 404)

  const config = await loadBooqableConfig(client)
  if (!config?.webhookToken || !safeEqual(config.webhookToken, token)) {
    deps.logEvent('warn', 'booqable_webhook_unauthorized', { client })
    return deps.sendJson({ error: 'Unauthorized' }, 401)
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    body = {}
  }

  const event = pickString(body.event) ?? ''
  const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {}
  const nested = data.order && typeof data.order === 'object' ? (data.order as Record<string, unknown>) : {}
  // Payment events may carry the order under data.order_id / data.order.id rather
  // than data.id — accept either so we always resolve the order to re-fetch.
  const orderId = pickString(data.id) ?? pickString(data.order_id) ?? pickString(nested.id) ?? ''
  // Best-effort delivery id for idempotency; falls back to the (event, order)
  // transition key, which still dedupes true redeliveries.
  const externalEventId = pickString(body.id) ?? pickString(body.event_id) ?? (event && orderId ? `${event}:${orderId}` : null)

  deps.logEvent('info', 'booqable_webhook_received', { client, event, hasOrderId: Boolean(orderId) })

  // Ack non-order / unhandled events fast so Booqable doesn't retry.
  if (!orderId || !PROCESSED_EVENTS.has(event)) {
    return deps.sendJson({ ok: true, ignored: true })
  }

  // Process in the background and ACK immediately — the re-fetch + persistence +
  // CRM + CAPI work must not hold the webhook response open.
  void processBooqableOrderEvent(client, orderId, event, externalEventId, deps).catch((err) => {
    deps.logEvent('error', 'booqable_webhook_process_error', {
      client,
      orderId,
      event,
      error: err instanceof Error ? err.message : String(err),
    })
  })

  return deps.sendJson({ ok: true })
}

async function processBooqableOrderEvent(
  client: string,
  orderId: string,
  event: string,
  externalEventId: string | null,
  deps: BooqableWebhookDeps,
): Promise<void> {
  // Re-fetch for authoritative data — never trust the unsigned webhook payload.
  const order = await getBooqableOrder(client, orderId)

  // (1) Persist / advance the local booking (idempotent upsert, monotonic status).
  const { row, statusChanged, prevStatus } = await upsertBookingFromBooqable(client, order, {
    event,
    booqablePaymentStatus: order.paymentStatus,
  })

  // (2) Idempotency guard — short-circuit side effects on a redelivered event.
  const { inserted } = await recordBookingEvent(client, {
    bookingId: row.id,
    eventType: event,
    externalEventId,
    payload: { orderId, status: order.status },
  })
  if (!inserted) {
    deps.logEvent('info', 'booqable_webhook_duplicate', { client, orderId, event })
    return
  }

  // (3) Mirror into the CRM and link the resulting deal/contact back to the booking.
  await mirrorOrderToCrm(client, row, order, event, deps)

  // (4) Fire the Meta CAPI Purchase exactly once: the first crossing into a won state.
  const becameWon = statusChanged && (prevStatus == null || PRE_PURCHASE.has(prevStatus)) && WON.has(row.status)
  if (becameWon) {
    await firePurchaseConversion(client, order, event, deps)
  }

  // (5) Schedule (or cancel) the booking automations on status changes.
  if (statusChanged) {
    if (LIVE.has(row.status)) {
      await scheduleAutomationsFor(client, row, deps)
    } else if (TERMINAL.has(row.status)) {
      const cancelled = await cancelBookingAutomations(client, row.id)
      deps.logEvent('info', 'booqable_automations_cancelled', { client, bookingId: row.id, cancelled })
    }
  }

  deps.logEvent('info', 'booqable_order_processed', {
    client,
    bookingId: row.id,
    orderId: order.orderId,
    status: row.status,
    statusChanged,
    valueCents: order.conversionValueCents,
  })
}

async function mirrorOrderToCrm(
  client: string,
  booking: BookingRow,
  order: BooqableOrderSummary,
  event: string,
  deps: BooqableWebhookDeps,
): Promise<void> {
  const input: LeadDispositionInput = {
    client,
    source: 'booqable',
    sourceId: `booqable:${order.orderId}`,
    contactName: order.customer.name ?? null,
    firstName: order.customer.firstName ?? null,
    lastName: order.customer.lastName ?? null,
    email: order.customer.email ?? null,
    phone: order.customer.phone ?? null,
    service: 'Boat charter',
    disposition: dispositionFor(booking.status),
    dealValue: order.conversionValueCents != null ? order.conversionValueCents / 100 : null,
    currency: order.currency ?? null,
    notes: order.number ? `Booqable order ${order.number}` : null,
    raw: {
      orderId: order.orderId,
      number: order.number,
      status: order.status,
      bookingStatus: booking.status,
      startsAt: order.startsAt,
      stopsAt: order.stopsAt,
      grandTotalCents: order.grandTotalCents,
      depositCents: order.depositCents,
      event,
    },
    metadata: { intake: 'booqable_webhook', event, bookingId: booking.id },
  }

  const row = await upsertLeadDisposition(input)
  if (!row) return
  const result = await upsertCrmFromLeadDisposition(row)
  await stampBookingCrmLinks(client, booking.id, {
    dealId: result.deal?.id ?? null,
    contactId: result.contact?.id ?? null,
  })
}

async function scheduleAutomationsFor(client: string, booking: BookingRow, deps: BooqableWebhookDeps): Promise<void> {
  const plan = planBookingAutomations(
    { startsAt: booking.startsAt, stopsAt: booking.stopsAt },
    { hasDeposit: (booking.depositCents ?? 0) > 0 },
  )
  let scheduled = 0
  for (const item of plan) {
    const res = await scheduleBookingAutomation(client, {
      bookingId: booking.id,
      kind: item.kind,
      channel: item.channel,
      runAt: item.runAt,
      dedupeKey: automationDedupeKey(booking.id, item.kind),
      payload: { orderNumber: booking.orderNumber },
    })
    if (res.scheduled) scheduled++
  }
  if (scheduled > 0) {
    deps.logEvent('info', 'booqable_automations_scheduled', { client, bookingId: booking.id, scheduled })
  }
}

async function firePurchaseConversion(
  client: string,
  order: BooqableOrderSummary,
  event: string,
  deps: BooqableWebhookDeps,
): Promise<void> {
  if (order.conversionValueCents == null) return

  // sendMetaCAPIEvent no-ops gracefully (returns {success:false}) when the
  // workspace has no Meta CAPI configured, and logs the attempt internally.
  const result = await sendMetaCAPIEvent(client, {
    eventName: 'Purchase',
    actionSource: 'website',
    eventId: order.orderId, // dedupe key against the browser-side pixel event
    value: order.conversionValueCents / 100,
    currency: order.currency ?? 'USD',
    orderId: order.orderId,
    userData: {
      email: order.customer.email,
      phone: order.customer.phone,
      firstName: order.customer.firstName,
      lastName: order.customer.lastName,
    },
    customData: {
      booking_number: order.number,
      booking_status: order.status,
      trigger_event: event,
    },
  })

  if (!result.success) {
    deps.logEvent('warn', 'booqable_capi_purchase_failed', {
      client,
      orderId: order.orderId,
      error: result.error,
    })
  }
}
