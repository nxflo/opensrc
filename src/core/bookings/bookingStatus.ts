// Pure booking mappers — no DB, no network, no creds. Unit-testable in isolation.
//
// Two jobs:
//  1. Derive the local booking lifecycle (status + payment_status) from a
//     Booqable order status + the inbound webhook event. nxflo owns this
//     journey model; Booqable's own status vocabulary is mapped in here.
//  2. Plan the time-relative automation fan-out (confirmation / reminder /
//     review / deposit-release / owner-notify) from the trip times.
//
// Booqable v4 order lifecycle (per docs): new/concept -> reserved -> started ->
// stopped -> archived, plus cancelled. Field names are TODO(verify) against a
// live response; everything here degrades safely on unknown input.

export type BookingStatus =
  | 'draft'
  | 'reserved'
  | 'confirmed'
  | 'started'
  | 'completed'
  | 'cancelled'
  | 'refunded'

export type BookingPaymentStatus =
  | 'none'
  | 'deposit_held'
  | 'deposit_released'
  | 'paid'
  | 'partially_refunded'
  | 'refunded'
  | 'failed'

export type BookingAutomationKind =
  | 'confirmation'
  | 'reminder_24h'
  | 'review_request'
  | 'deposit_release_reminder'
  | 'owner_notification'

const HOUR_MS = 3_600_000

// Linear progression for picking the most-advanced of several signals. Terminal
// states (cancelled/refunded) are handled separately and override.
const PROGRESSION: BookingStatus[] = ['draft', 'reserved', 'confirmed', 'started', 'completed']

/**
 * Map a Booqable order status + webhook event onto the local booking status.
 * Returns the most-advanced state implied by either signal; terminal
 * (cancelled/refunded) signals win outright.
 */
export function deriveBookingStatus(
  orderStatus?: string | null,
  event?: string | null,
): BookingStatus {
  const s = (orderStatus ?? '').trim().toLowerCase()
  const e = (event ?? '').trim().toLowerCase()

  if (s === 'cancelled' || s === 'canceled' || e === 'order.cancelled' || e === 'order.canceled') {
    return 'cancelled'
  }
  if (s === 'refunded' || e === 'order.refunded' || e === 'payment.refunded') {
    return 'refunded'
  }

  const candidates: BookingStatus[] = []

  // From the order's own status.
  if (s === '' || s === 'new' || s === 'concept' || s === 'draft') candidates.push('draft')
  else if (s === 'reserved') candidates.push('reserved')
  else if (s === 'started') candidates.push('started')
  else if (s === 'stopped' || s === 'archived' || s === 'completed') candidates.push('completed')
  else candidates.push('reserved') // unknown but money-bearing → at least reserved

  // From the webhook event.
  if (e === 'order.reserved') candidates.push('reserved')
  else if (e === 'payment.completed') candidates.push('confirmed')
  else if (e === 'order.started') candidates.push('started')
  else if (e === 'order.stopped') candidates.push('completed')

  let best: BookingStatus = 'draft'
  for (const c of candidates) {
    if (PROGRESSION.indexOf(c) > PROGRESSION.indexOf(best)) best = c
  }
  return best
}

/**
 * Derive payment_status from the money signals we actually have. Conservative:
 * only asserts a state an explicit signal supports, otherwise falls back to
 * deposit_held (a hold exists) or none.
 */
export function deriveBookingPaymentStatus(opts: {
  event?: string | null
  grandTotalCents?: number | null
  depositCents?: number | null
  amountPaidCents?: number | null
  amountRefundedCents?: number | null
  booqablePaymentStatus?: string | null
}): BookingPaymentStatus {
  const e = (opts.event ?? '').trim().toLowerCase()
  const bp = (opts.booqablePaymentStatus ?? '').trim().toLowerCase()
  const grand = nonNeg(opts.grandTotalCents)
  const deposit = nonNeg(opts.depositCents)
  const paid = nonNeg(opts.amountPaidCents)
  const refunded = nonNeg(opts.amountRefundedCents)

  if (e === 'payment.refunded' || (grand > 0 && refunded >= grand)) return 'refunded'
  if (refunded > 0) return 'partially_refunded'
  if (e === 'payment.failed' || bp === 'failed') return 'failed'
  // Booqable reports payment_status='paid' VACUOUSLY on a 0-total order
  // (verified live 2026-06-12) — only trust it when real money is due.
  if (e === 'payment.completed' || ((bp === 'paid' || bp === 'overpaid') && grand > 0) || (grand > 0 && paid >= grand)) {
    return 'paid'
  }
  // Trip ended and a deposit was held → assume the hold is released at trip end.
  if (e === 'order.stopped' && deposit > 0) return 'deposit_released'
  if (deposit > 0) return 'deposit_held'
  return 'none'
}

export interface PlannedAutomation {
  kind: BookingAutomationKind
  channel: 'email'
  runAt: string // ISO
}

/**
 * Plan the booking automation fan-out from trip times. Pure: `now` is injected
 * so the schedule is deterministic in tests. Skips a 24h reminder that would
 * land in the past (same-day/late booking) and skips the deposit-release
 * reminder when there's no deposit.
 */
export function planBookingAutomations(
  times: { startsAt?: string | null; stopsAt?: string | null },
  opts: { now?: Date; hasDeposit?: boolean } = {},
): PlannedAutomation[] {
  const now = opts.now ?? new Date()
  const starts = parseDate(times.startsAt)
  const stops = parseDate(times.stopsAt)
  const out: PlannedAutomation[] = []

  // Immediate: customer confirmation + owner heads-up.
  out.push({ kind: 'confirmation', channel: 'email', runAt: now.toISOString() })
  out.push({ kind: 'owner_notification', channel: 'email', runAt: now.toISOString() })

  // 24h-before reminder — only when it lands at least an hour out, so we never
  // schedule a "reminder" in the past for a same-day or already-started trip.
  if (starts) {
    const remindAt = new Date(starts.getTime() - 24 * HOUR_MS)
    if (remindAt.getTime() > now.getTime() + HOUR_MS) {
      out.push({ kind: 'reminder_24h', channel: 'email', runAt: remindAt.toISOString() })
    }
  }

  // Post-trip: review request (+2h) and, if a deposit was held, a release note (+24h).
  if (stops) {
    out.push({ kind: 'review_request', channel: 'email', runAt: new Date(stops.getTime() + 2 * HOUR_MS).toISOString() })
    if (opts.hasDeposit) {
      out.push({
        kind: 'deposit_release_reminder',
        channel: 'email',
        runAt: new Date(stops.getTime() + 24 * HOUR_MS).toISOString(),
      })
    }
  }

  return out
}

/** Stable per-(booking,kind) key so duplicate webhooks never double-schedule. */
export function automationDedupeKey(bookingId: string, kind: BookingAutomationKind): string {
  return `${bookingId}:${kind}`
}

/** Lifecycle stamp column to set when a booking first enters a given status. */
export function stampColumnForStatus(status: BookingStatus): string | null {
  switch (status) {
    case 'reserved':
      return 'reserved_at'
    case 'confirmed':
      return 'confirmed_at'
    case 'completed':
      return 'completed_at'
    case 'cancelled':
    case 'refunded':
      return 'cancelled_at'
    default:
      return null
  }
}

function nonNeg(value?: number | null): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function parseDate(value?: string | null): Date | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}
