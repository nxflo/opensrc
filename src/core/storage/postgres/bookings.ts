import { randomUUID } from 'crypto'
import { withDbClient, withDbSession, isPostgresStorageEnabled, normalizeClientKey } from './connection.js'
import type { BooqableOrderSummary } from '../../integrations/booqable.js'
import {
  deriveBookingStatus,
  deriveBookingPaymentStatus,
  stampColumnForStatus,
  type BookingStatus,
  type BookingPaymentStatus,
  type BookingAutomationKind,
} from '../../bookings/bookingStatus.js'

// Booking system-of-record storage. nxflo owns the booking customer journey;
// Booqable owns inventory + money (see migration 0018 / BOOKING_FOUNDATION_SQL).
// Every function is workspace-scoped via `client` (normalized lower/trim).
//
// A memory fallback mirrors the PG semantics that matter (event idempotency,
// automation dedupe, due-claim) so the local PG-less dev daemon doesn't crash
// and the idempotency tests run without a database.

export type BookingAutomationStatus = 'scheduled' | 'sent' | 'skipped' | 'failed' | 'cancelled'

export interface BookingRow {
  id: string
  client: string
  provider: string
  externalId: string | null
  orderNumber: string | null
  status: BookingStatus
  paymentStatus: BookingPaymentStatus
  customerEmail: string | null
  customerPhone: string | null
  customerFirstName: string | null
  customerLastName: string | null
  customerName: string | null
  productId: string | null
  packageSlug: string | null
  captain: string | null
  guestCount: number | null
  startsAt: string | null
  stopsAt: string | null
  currency: string | null
  grandTotalCents: number | null
  depositCents: number | null
  conversionValueCents: number | null
  amountPaidCents: number
  amountRefundedCents: number
  stripePaymentIntentId: string | null
  stripeChargeId: string | null
  crmDealId: string | null
  crmContactId: string | null
  source: string | null
  landingPage: string | null
  utm: Record<string, unknown>
  reservedAt: string | null
  confirmedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  raw: Record<string, unknown>
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface BookingAutomationRow {
  id: string
  client: string
  bookingId: string
  kind: BookingAutomationKind
  channel: 'email' | 'sms'
  status: BookingAutomationStatus
  runAt: string
  attempts: number
  lastError: string | null
  sentAt: string | null
  dedupeKey: string
  payload: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface UpsertFromBooqableOpts {
  /** The inbound webhook event name (drives status/payment derivation). */
  event?: string | null
  /** Attribution + trip detail the webhook can't know but a draft-create can.
   *  Used on INSERT and to fill nulls; never clobbers an existing value. */
  productId?: string | null
  packageSlug?: string | null
  captain?: string | null
  guestCount?: number | null
  source?: string | null
  landingPage?: string | null
  utm?: Record<string, unknown> | null
  /** Optional explicit money override (e.g. from the storefront draft). */
  amountPaidCents?: number | null
  amountRefundedCents?: number | null
  booqablePaymentStatus?: string | null
}

export interface UpsertBookingResult {
  row: BookingRow
  inserted: boolean
  statusChanged: boolean
  prevStatus: BookingStatus | null
}

const PROGRESSION: BookingStatus[] = ['draft', 'reserved', 'confirmed', 'started', 'completed']

/** Never let a delayed/out-of-order webhook downgrade the journey. Terminal wins. */
function mostAdvancedStatus(prev: BookingStatus | null, next: BookingStatus): BookingStatus {
  if (next === 'cancelled' || next === 'refunded') return next
  if (!prev) return next
  if (prev === 'cancelled' || prev === 'refunded') return prev
  return PROGRESSION.indexOf(next) >= PROGRESSION.indexOf(prev) ? next : prev
}

// ───────────────────────────── memory fallback ──────────────────────────────

const memBookings = new Map<string, BookingRow>() // key: `${client}:${id}`
const memEventKeys = new Set<string>() // `${client}:${provider}:${externalEventId}`
const memAutomations = new Map<string, BookingAutomationRow>() // key: `${client}:${dedupeKey}`

function nowIso(): string {
  return new Date().toISOString()
}

// ───────────────────────────── reads ──────────────────────────────

export async function getBooking(client: string, id: string): Promise<BookingRow | null> {
  const c = normalizeClientKey(client)
  if (!isPostgresStorageEnabled()) return memBookings.get(`${c}:${id}`) ?? null
  return withDbClient(async (db) => {
    const r = await db.query<Record<string, unknown>>(`SELECT * FROM nxflo_bookings WHERE client = $1 AND id = $2`, [c, id])
    return r.rows[0] ? rowToBooking(r.rows[0]) : null
  })
}

export async function getBookingByExternalId(
  client: string,
  externalId: string,
  provider = 'booqable',
): Promise<BookingRow | null> {
  const c = normalizeClientKey(client)
  if (!isPostgresStorageEnabled()) {
    for (const row of memBookings.values()) {
      if (row.client === c && row.provider === provider && row.externalId === externalId) return row
    }
    return null
  }
  return withDbClient(async (db) => {
    const r = await db.query<Record<string, unknown>>(
      `SELECT * FROM nxflo_bookings WHERE client = $1 AND provider = $2 AND external_id = $3`,
      [c, provider, externalId],
    )
    return r.rows[0] ? rowToBooking(r.rows[0]) : null
  })
}

export async function listBookings(
  client: string,
  opts: { status?: BookingStatus; from?: string; to?: string; limit?: number } = {},
): Promise<BookingRow[]> {
  const c = normalizeClientKey(client)
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500)
  if (!isPostgresStorageEnabled()) {
    return [...memBookings.values()]
      .filter((b) => b.client === c)
      .filter((b) => (opts.status ? b.status === opts.status : true))
      .filter((b) => (opts.from && b.startsAt ? b.startsAt >= opts.from : true))
      .filter((b) => (opts.to && b.startsAt ? b.startsAt <= opts.to : true))
      .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''))
      .slice(0, limit)
  }
  return withDbClient(async (db) => {
    const where: string[] = ['client = $1']
    const params: unknown[] = [c]
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`) }
    if (opts.from) { params.push(opts.from); where.push(`starts_at >= $${params.length}`) }
    if (opts.to) { params.push(opts.to); where.push(`starts_at <= $${params.length}`) }
    params.push(limit)
    const r = await db.query<Record<string, unknown>>(
      `SELECT * FROM nxflo_bookings WHERE ${where.join(' AND ')} ORDER BY starts_at ASC NULLS LAST LIMIT $${params.length}`,
      params,
    )
    return r.rows.map(rowToBooking)
  })
}

// ───────────────────────────── upsert from Booqable ──────────────────────────────

export async function upsertBookingFromBooqable(
  client: string,
  order: BooqableOrderSummary,
  opts: UpsertFromBooqableOpts = {},
): Promise<UpsertBookingResult> {
  const c = normalizeClientKey(client)
  const existing = order.orderId ? await getBookingByExternalId(c, order.orderId) : null

  const derived = deriveBookingStatus(order.status, opts.event)
  const status = mostAdvancedStatus(existing?.status ?? null, derived)
  const paymentStatus = deriveBookingPaymentStatus({
    event: opts.event,
    grandTotalCents: order.grandTotalCents,
    depositCents: order.depositCents,
    amountPaidCents: opts.amountPaidCents ?? existing?.amountPaidCents,
    amountRefundedCents: opts.amountRefundedCents ?? existing?.amountRefundedCents,
    booqablePaymentStatus: opts.booqablePaymentStatus,
  })

  const ts = nowIso()
  // Set-once lifecycle stamp for the status we're entering.
  const stampCol = stampColumnForStatus(status)
  const stamps: Record<string, string | null> = {
    reserved_at: existing?.reservedAt ?? null,
    confirmed_at: existing?.confirmedAt ?? null,
    completed_at: existing?.completedAt ?? null,
    cancelled_at: existing?.cancelledAt ?? null,
  }
  if (stampCol && !stamps[stampCol]) stamps[stampCol] = ts

  const write: BookingWriteInput = {
    id: existing?.id ?? `bkg_${randomUUID()}`,
    client: c,
    provider: 'booqable',
    externalId: order.orderId || null,
    orderNumber: order.number ?? existing?.orderNumber ?? null,
    status,
    paymentStatus,
    customerEmail: order.customer.email ?? existing?.customerEmail ?? null,
    customerPhone: order.customer.phone ?? existing?.customerPhone ?? null,
    customerFirstName: order.customer.firstName ?? existing?.customerFirstName ?? null,
    customerLastName: order.customer.lastName ?? existing?.customerLastName ?? null,
    customerName: order.customer.name ?? existing?.customerName ?? null,
    productId: opts.productId ?? existing?.productId ?? null,
    packageSlug: opts.packageSlug ?? existing?.packageSlug ?? null,
    captain: opts.captain ?? existing?.captain ?? null,
    guestCount: opts.guestCount ?? existing?.guestCount ?? null,
    startsAt: order.startsAt ?? existing?.startsAt ?? null,
    stopsAt: order.stopsAt ?? existing?.stopsAt ?? null,
    currency: order.currency ?? existing?.currency ?? null,
    grandTotalCents: order.grandTotalCents ?? existing?.grandTotalCents ?? null,
    depositCents: order.depositCents ?? existing?.depositCents ?? null,
    conversionValueCents: order.conversionValueCents ?? existing?.conversionValueCents ?? null,
    amountPaidCents: opts.amountPaidCents ?? existing?.amountPaidCents ?? 0,
    amountRefundedCents: opts.amountRefundedCents ?? existing?.amountRefundedCents ?? 0,
    // First-touch attribution wins — keep the draft's source/utm over webhook nulls.
    source: existing?.source ?? opts.source ?? null,
    landingPage: existing?.landingPage ?? opts.landingPage ?? null,
    utm: existing && Object.keys(existing.utm).length ? existing.utm : (opts.utm ?? {}),
    reservedAt: stamps.reserved_at,
    confirmedAt: stamps.confirmed_at,
    completedAt: stamps.completed_at,
    cancelledAt: stamps.cancelled_at,
    raw: { ...(existing?.raw ?? {}), ...orderRaw(order, opts.event) },
    metadata: { ...(existing?.metadata ?? {}) },
    createdAt: existing?.createdAt ?? ts,
  }

  const row = await writeBooking(write)
  return {
    row,
    inserted: !existing,
    statusChanged: (existing?.status ?? null) !== status,
    prevStatus: existing?.status ?? null,
  }
}

/** Stamp the CRM deal/contact ids back onto a booking after the CRM mirror runs. */
export async function stampBookingCrmLinks(
  client: string,
  bookingId: string,
  links: { dealId?: string | null; contactId?: string | null },
): Promise<void> {
  const c = normalizeClientKey(client)
  if (!isPostgresStorageEnabled()) {
    const b = memBookings.get(`${c}:${bookingId}`)
    if (b) {
      if (links.dealId) b.crmDealId = links.dealId
      if (links.contactId) b.crmContactId = links.contactId
      b.updatedAt = nowIso()
    }
    return
  }
  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_bookings
       SET crm_deal_id = COALESCE($3, crm_deal_id),
           crm_contact_id = COALESCE($4, crm_contact_id),
           updated_at = NOW()
       WHERE client = $1 AND id = $2`,
      [c, bookingId, links.dealId ?? null, links.contactId ?? null],
    )
  })
}

interface BookingWriteInput {
  id: string
  client: string
  provider: string
  externalId: string | null
  orderNumber: string | null
  status: BookingStatus
  paymentStatus: BookingPaymentStatus
  customerEmail: string | null
  customerPhone: string | null
  customerFirstName: string | null
  customerLastName: string | null
  customerName: string | null
  productId: string | null
  packageSlug: string | null
  captain: string | null
  guestCount: number | null
  startsAt: string | null
  stopsAt: string | null
  currency: string | null
  grandTotalCents: number | null
  depositCents: number | null
  conversionValueCents: number | null
  amountPaidCents: number
  amountRefundedCents: number
  source: string | null
  landingPage: string | null
  utm: Record<string, unknown>
  reservedAt: string | null
  confirmedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  raw: Record<string, unknown>
  metadata: Record<string, unknown>
  createdAt: string
}

async function writeBooking(w: BookingWriteInput): Promise<BookingRow> {
  if (!isPostgresStorageEnabled()) {
    const row: BookingRow = {
      ...w,
      stripePaymentIntentId: memBookings.get(`${w.client}:${w.id}`)?.stripePaymentIntentId ?? null,
      stripeChargeId: memBookings.get(`${w.client}:${w.id}`)?.stripeChargeId ?? null,
      crmDealId: memBookings.get(`${w.client}:${w.id}`)?.crmDealId ?? null,
      crmContactId: memBookings.get(`${w.client}:${w.id}`)?.crmContactId ?? null,
      updatedAt: nowIso(),
    }
    memBookings.set(`${w.client}:${w.id}`, row)
    return row
  }
  return withDbClient(async (db) => {
    const r = await db.query<Record<string, unknown>>(
      `INSERT INTO nxflo_bookings (
         id, client, provider, external_id, order_number, status, payment_status,
         customer_email, customer_phone, customer_first_name, customer_last_name, customer_name,
         product_id, package_slug, captain, guest_count, starts_at, stops_at, currency,
         grand_total_cents, deposit_cents, conversion_value_cents, amount_paid_cents, amount_refunded_cents,
         source, landing_page, utm, reserved_at, confirmed_at, completed_at, cancelled_at,
         raw, metadata, created_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
         $25,$26,$27::jsonb,$28,$29,$30,$31,$32::jsonb,$33::jsonb,$34
       )
       ON CONFLICT (client, provider, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
         order_number = COALESCE(EXCLUDED.order_number, nxflo_bookings.order_number),
         status = EXCLUDED.status,
         payment_status = EXCLUDED.payment_status,
         customer_email = COALESCE(EXCLUDED.customer_email, nxflo_bookings.customer_email),
         customer_phone = COALESCE(EXCLUDED.customer_phone, nxflo_bookings.customer_phone),
         customer_first_name = COALESCE(EXCLUDED.customer_first_name, nxflo_bookings.customer_first_name),
         customer_last_name = COALESCE(EXCLUDED.customer_last_name, nxflo_bookings.customer_last_name),
         customer_name = COALESCE(EXCLUDED.customer_name, nxflo_bookings.customer_name),
         product_id = COALESCE(EXCLUDED.product_id, nxflo_bookings.product_id),
         package_slug = COALESCE(EXCLUDED.package_slug, nxflo_bookings.package_slug),
         captain = COALESCE(EXCLUDED.captain, nxflo_bookings.captain),
         guest_count = COALESCE(EXCLUDED.guest_count, nxflo_bookings.guest_count),
         starts_at = COALESCE(EXCLUDED.starts_at, nxflo_bookings.starts_at),
         stops_at = COALESCE(EXCLUDED.stops_at, nxflo_bookings.stops_at),
         currency = COALESCE(EXCLUDED.currency, nxflo_bookings.currency),
         grand_total_cents = COALESCE(EXCLUDED.grand_total_cents, nxflo_bookings.grand_total_cents),
         deposit_cents = COALESCE(EXCLUDED.deposit_cents, nxflo_bookings.deposit_cents),
         conversion_value_cents = COALESCE(EXCLUDED.conversion_value_cents, nxflo_bookings.conversion_value_cents),
         amount_paid_cents = EXCLUDED.amount_paid_cents,
         amount_refunded_cents = EXCLUDED.amount_refunded_cents,
         -- attribution is first-touch: keep what's already there
         source = COALESCE(nxflo_bookings.source, EXCLUDED.source),
         landing_page = COALESCE(nxflo_bookings.landing_page, EXCLUDED.landing_page),
         utm = CASE WHEN nxflo_bookings.utm = '{}'::jsonb THEN EXCLUDED.utm ELSE nxflo_bookings.utm END,
         -- lifecycle stamps are set-once
         reserved_at = COALESCE(nxflo_bookings.reserved_at, EXCLUDED.reserved_at),
         confirmed_at = COALESCE(nxflo_bookings.confirmed_at, EXCLUDED.confirmed_at),
         completed_at = COALESCE(nxflo_bookings.completed_at, EXCLUDED.completed_at),
         cancelled_at = COALESCE(nxflo_bookings.cancelled_at, EXCLUDED.cancelled_at),
         raw = EXCLUDED.raw,
         metadata = nxflo_bookings.metadata || EXCLUDED.metadata,
         updated_at = NOW()
       RETURNING *`,
      [
        w.id, w.client, w.provider, w.externalId, w.orderNumber, w.status, w.paymentStatus,
        w.customerEmail, w.customerPhone, w.customerFirstName, w.customerLastName, w.customerName,
        w.productId, w.packageSlug, w.captain, w.guestCount, w.startsAt, w.stopsAt, w.currency,
        w.grandTotalCents, w.depositCents, w.conversionValueCents, w.amountPaidCents, w.amountRefundedCents,
        w.source, w.landingPage, JSON.stringify(w.utm ?? {}), w.reservedAt, w.confirmedAt, w.completedAt, w.cancelledAt,
        JSON.stringify(w.raw ?? {}), JSON.stringify(w.metadata ?? {}), w.createdAt,
      ],
    )
    return rowToBooking(r.rows[0])
  })
}

// ───────────────────────────── event idempotency ──────────────────────────────

/**
 * Record an inbound event. Returns `{ inserted: false }` if this exact
 * (client, provider, external_event_id) was already recorded — the caller MUST
 * short-circuit on false so a redelivered webhook never double-processes.
 */
export async function recordBookingEvent(
  client: string,
  input: {
    bookingId: string
    provider?: string
    eventType: string
    externalEventId?: string | null
    payload?: Record<string, unknown>
  },
): Promise<{ inserted: boolean }> {
  const c = normalizeClientKey(client)
  const provider = input.provider ?? 'booqable'
  if (!isPostgresStorageEnabled()) {
    if (input.externalEventId) {
      const key = `${c}:${provider}:${input.externalEventId}`
      if (memEventKeys.has(key)) return { inserted: false }
      memEventKeys.add(key)
    }
    return { inserted: true }
  }
  return withDbClient(async (db) => {
    if (input.externalEventId) {
      const r = await db.query(
        `INSERT INTO nxflo_booking_events (client, booking_id, provider, event_type, external_event_id, payload)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (client, provider, external_event_id) WHERE external_event_id IS NOT NULL DO NOTHING
         RETURNING id`,
        [c, input.bookingId, provider, input.eventType, input.externalEventId, JSON.stringify(input.payload ?? {})],
      )
      return { inserted: r.rowCount === 1 }
    }
    await db.query(
      `INSERT INTO nxflo_booking_events (client, booking_id, provider, event_type, external_event_id, payload)
       VALUES ($1,$2,$3,$4,NULL,$5::jsonb)`,
      [c, input.bookingId, provider, input.eventType, JSON.stringify(input.payload ?? {})],
    )
    return { inserted: true }
  })
}

// ───────────────────────────── automations ──────────────────────────────

export async function scheduleBookingAutomation(
  client: string,
  input: {
    bookingId: string
    kind: BookingAutomationKind
    channel?: 'email' | 'sms'
    runAt: string
    dedupeKey: string
    payload?: Record<string, unknown>
  },
): Promise<{ scheduled: boolean }> {
  const c = normalizeClientKey(client)
  const channel = input.channel ?? 'email'
  if (!isPostgresStorageEnabled()) {
    const key = `${c}:${input.dedupeKey}`
    if (memAutomations.has(key)) return { scheduled: false }
    const ts = nowIso()
    memAutomations.set(key, {
      id: `bka_${randomUUID()}`,
      client: c,
      bookingId: input.bookingId,
      kind: input.kind,
      channel,
      status: 'scheduled',
      runAt: input.runAt,
      attempts: 0,
      lastError: null,
      sentAt: null,
      dedupeKey: input.dedupeKey,
      payload: input.payload ?? {},
      createdAt: ts,
      updatedAt: ts,
    })
    return { scheduled: true }
  }
  return withDbClient(async (db) => {
    const r = await db.query(
      `INSERT INTO nxflo_booking_automations (client, booking_id, kind, channel, run_at, dedupe_key, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT (client, dedupe_key) DO NOTHING
       RETURNING id`,
      [c, input.bookingId, input.kind, channel, input.runAt, input.dedupeKey, JSON.stringify(input.payload ?? {})],
    )
    return { scheduled: r.rowCount === 1 }
  })
}

export async function cancelBookingAutomations(
  client: string,
  bookingId: string,
  kinds?: BookingAutomationKind[],
): Promise<number> {
  const c = normalizeClientKey(client)
  if (!isPostgresStorageEnabled()) {
    let n = 0
    for (const a of memAutomations.values()) {
      if (a.client === c && a.bookingId === bookingId && a.status === 'scheduled' && (!kinds || kinds.includes(a.kind))) {
        a.status = 'cancelled'
        a.updatedAt = nowIso()
        n++
      }
    }
    return n
  }
  return withDbClient(async (db) => {
    const params: unknown[] = [c, bookingId]
    let kindClause = ''
    if (kinds?.length) {
      params.push(kinds)
      kindClause = ` AND kind = ANY($3)`
    }
    const r = await db.query(
      `UPDATE nxflo_booking_automations SET status = 'cancelled', updated_at = NOW()
       WHERE client = $1 AND booking_id = $2 AND status = 'scheduled'${kindClause}`,
      params,
    )
    return r.rowCount ?? 0
  })
}

/**
 * Atomically claim due automations with a 5-minute visibility timeout: pushes
 * run_at forward + increments attempts under FOR UPDATE SKIP LOCKED, so two
 * Cloud Run instances never grab the same row. The caller dispatches then calls
 * markBookingAutomation. If the process dies mid-send, the row reappears after
 * the timeout for retry (bounded by attempts in the runner).
 */
export async function claimDueBookingAutomations(
  now: Date = new Date(),
  limit = 25,
): Promise<BookingAutomationRow[]> {
  if (!isPostgresStorageEnabled()) {
    const due = [...memAutomations.values()]
      .filter((a) => a.status === 'scheduled' && a.runAt <= now.toISOString())
      .sort((a, b) => a.runAt.localeCompare(b.runAt))
      .slice(0, limit)
    const bumped = new Date(now.getTime() + 5 * 60_000).toISOString()
    for (const a of due) { a.attempts += 1; a.runAt = bumped; a.updatedAt = nowIso() }
    return due.map((a) => ({ ...a }))
  }
  return withDbSession(async (db) => {
    await db.query('BEGIN')
    try {
      const r = await db.query<Record<string, unknown>>(
        `UPDATE nxflo_booking_automations
         SET attempts = attempts + 1, run_at = NOW() + INTERVAL '5 minutes', updated_at = NOW()
         WHERE id IN (
           SELECT id FROM nxflo_booking_automations
           WHERE status = 'scheduled' AND run_at <= $1
           ORDER BY run_at ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         RETURNING *`,
        [now.toISOString(), limit],
      )
      await db.query('COMMIT')
      return r.rows.map(rowToAutomation)
    } catch (err) {
      await db.query('ROLLBACK').catch(() => undefined)
      throw err
    }
  })
}

/**
 * Finalize a claimed automation. `sent`/`skipped`/`failed` are terminal;
 * `retry` keeps it scheduled (it re-fires at the visibility-timeout run_at).
 */
export async function markBookingAutomation(
  client: string,
  id: string,
  outcome: 'sent' | 'skipped' | 'failed' | 'retry',
  error?: string,
): Promise<void> {
  const c = normalizeClientKey(client)
  if (!isPostgresStorageEnabled()) {
    for (const a of memAutomations.values()) {
      if (a.client === c && a.id === id) {
        if (outcome === 'retry') { a.lastError = error ?? a.lastError }
        else { a.status = outcome; a.sentAt = outcome === 'sent' ? nowIso() : a.sentAt; a.lastError = error ?? null }
        a.updatedAt = nowIso()
      }
    }
    return
  }
  await withDbClient(async (db) => {
    if (outcome === 'retry') {
      await db.query(
        `UPDATE nxflo_booking_automations SET last_error = $3, updated_at = NOW() WHERE client = $1 AND id = $2`,
        [c, id, error ?? null],
      )
      return
    }
    await db.query(
      `UPDATE nxflo_booking_automations
       SET status = $3, last_error = $4, sent_at = CASE WHEN $3 = 'sent' THEN NOW() ELSE sent_at END, updated_at = NOW()
       WHERE client = $1 AND id = $2`,
      [c, id, outcome, error ?? null],
    )
  })
}

// ───────────────────────────── row mappers ──────────────────────────────

function num(v: unknown): number | null {
  if (v == null) return null
  const n = typeof v === 'string' ? Number(v) : (v as number)
  return Number.isFinite(n) ? n : null
}

function obj(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return {} } }
  return {}
}

function iso(v: unknown): string | null {
  if (!v) return null
  if (v instanceof Date) return v.toISOString()
  return String(v)
}

function rowToBooking(r: Record<string, unknown>): BookingRow {
  return {
    id: String(r.id),
    client: String(r.client),
    provider: String(r.provider),
    externalId: (r.external_id as string) ?? null,
    orderNumber: (r.order_number as string) ?? null,
    status: r.status as BookingStatus,
    paymentStatus: r.payment_status as BookingPaymentStatus,
    customerEmail: (r.customer_email as string) ?? null,
    customerPhone: (r.customer_phone as string) ?? null,
    customerFirstName: (r.customer_first_name as string) ?? null,
    customerLastName: (r.customer_last_name as string) ?? null,
    customerName: (r.customer_name as string) ?? null,
    productId: (r.product_id as string) ?? null,
    packageSlug: (r.package_slug as string) ?? null,
    captain: (r.captain as string) ?? null,
    guestCount: num(r.guest_count),
    startsAt: iso(r.starts_at),
    stopsAt: iso(r.stops_at),
    currency: (r.currency as string) ?? null,
    grandTotalCents: num(r.grand_total_cents),
    depositCents: num(r.deposit_cents),
    conversionValueCents: num(r.conversion_value_cents),
    amountPaidCents: num(r.amount_paid_cents) ?? 0,
    amountRefundedCents: num(r.amount_refunded_cents) ?? 0,
    stripePaymentIntentId: (r.stripe_payment_intent_id as string) ?? null,
    stripeChargeId: (r.stripe_charge_id as string) ?? null,
    crmDealId: (r.crm_deal_id as string) ?? null,
    crmContactId: (r.crm_contact_id as string) ?? null,
    source: (r.source as string) ?? null,
    landingPage: (r.landing_page as string) ?? null,
    utm: obj(r.utm),
    reservedAt: iso(r.reserved_at),
    confirmedAt: iso(r.confirmed_at),
    completedAt: iso(r.completed_at),
    cancelledAt: iso(r.cancelled_at),
    raw: obj(r.raw),
    metadata: obj(r.metadata),
    createdAt: iso(r.created_at) ?? nowIso(),
    updatedAt: iso(r.updated_at) ?? nowIso(),
  }
}

function rowToAutomation(r: Record<string, unknown>): BookingAutomationRow {
  return {
    id: String(r.id),
    client: String(r.client),
    bookingId: String(r.booking_id),
    kind: r.kind as BookingAutomationKind,
    channel: r.channel as 'email' | 'sms',
    status: r.status as BookingAutomationStatus,
    runAt: iso(r.run_at) ?? nowIso(),
    attempts: num(r.attempts) ?? 0,
    lastError: (r.last_error as string) ?? null,
    sentAt: iso(r.sent_at),
    dedupeKey: String(r.dedupe_key),
    payload: obj(r.payload),
    createdAt: iso(r.created_at) ?? nowIso(),
    updatedAt: iso(r.updated_at) ?? nowIso(),
  }
}

function orderRaw(order: BooqableOrderSummary, event?: string | null): Record<string, unknown> {
  return {
    orderId: order.orderId,
    number: order.number,
    status: order.status,
    startsAt: order.startsAt,
    stopsAt: order.stopsAt,
    grandTotalCents: order.grandTotalCents,
    depositCents: order.depositCents,
    conversionValueCents: order.conversionValueCents,
    ...(event ? { lastEvent: event } : {}),
  }
}

/** Test-only: clear the in-memory fallback stores between cases. */
export function __resetBookingMemory(): void {
  memBookings.clear()
  memEventKeys.clear()
  memAutomations.clear()
}
