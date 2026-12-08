import { beforeEach, describe, expect, test } from 'bun:test'
import {
  upsertBookingFromBooqable,
  recordBookingEvent,
  scheduleBookingAutomation,
  claimDueBookingAutomations,
  cancelBookingAutomations,
  markBookingAutomation,
  getBookingByExternalId,
  __resetBookingMemory,
} from '../src/core/storage/postgres/bookings.js'
import type { BooqableOrderSummary } from '../src/core/integrations/booqable.js'

// These exercise the in-memory fallback (no PG env in the test runner), which
// mirrors the PG semantics that carry the safety story: webhook idempotency,
// automation dedupe, monotonic status, first-touch attribution, due-claim.

const CLIENT = 'rentco'

function order(over: Partial<BooqableOrderSummary> = {}): BooqableOrderSummary {
  return {
    orderId: 'o1',
    number: 'B-1001',
    status: 'reserved',
    currency: 'USD',
    grandTotalCents: 90000,
    depositCents: 25000,
    conversionValueCents: 65000,
    startsAt: '2026-07-10T23:00:00.000Z',
    stopsAt: '2026-07-11T03:00:00.000Z',
    customer: { email: 'guest@example.com', firstName: 'Sam', lastName: 'Rivera', name: 'Sam Rivera' },
    ...over,
  }
}

beforeEach(() => __resetBookingMemory())

describe('booking event idempotency', () => {
  test('a redelivered event id is not processed twice', async () => {
    const first = await recordBookingEvent(CLIENT, { bookingId: 'bkg_1', eventType: 'order.reserved', externalEventId: 'evt_9' })
    const second = await recordBookingEvent(CLIENT, { bookingId: 'bkg_1', eventType: 'order.reserved', externalEventId: 'evt_9' })
    expect(first.inserted).toBe(true)
    expect(second.inserted).toBe(false)
  })

  test('events with no external id are always recorded (no dedupe key)', async () => {
    const a = await recordBookingEvent(CLIENT, { bookingId: 'bkg_1', eventType: 'status_changed' })
    const b = await recordBookingEvent(CLIENT, { bookingId: 'bkg_1', eventType: 'status_changed' })
    expect(a.inserted).toBe(true)
    expect(b.inserted).toBe(true)
  })
})

describe('upsertBookingFromBooqable', () => {
  test('inserts a booking and derives status/payment', async () => {
    const res = await upsertBookingFromBooqable(CLIENT, order(), { event: 'order.reserved', source: 'storefront', packageSlug: 'sunset' })
    expect(res.inserted).toBe(true)
    expect(res.row.status).toBe('reserved')
    expect(res.row.paymentStatus).toBe('deposit_held')
    expect(res.row.conversionValueCents).toBe(65000)
    expect(res.row.reservedAt).not.toBeNull()
  })

  test('advances to confirmed on payment.completed and flags statusChanged', async () => {
    await upsertBookingFromBooqable(CLIENT, order(), { event: 'order.reserved' })
    const res = await upsertBookingFromBooqable(CLIENT, order(), { event: 'payment.completed' })
    expect(res.inserted).toBe(false)
    expect(res.prevStatus).toBe('reserved')
    expect(res.statusChanged).toBe(true)
    expect(res.row.status).toBe('confirmed')
    expect(res.row.paymentStatus).toBe('paid')
    expect(res.row.confirmedAt).not.toBeNull()
  })

  test('a late lower-ranked event never downgrades the status', async () => {
    await upsertBookingFromBooqable(CLIENT, order(), { event: 'payment.completed' })
    const res = await upsertBookingFromBooqable(CLIENT, order({ status: 'reserved' }), { event: 'order.reserved' })
    expect(res.row.status).toBe('confirmed')
    expect(res.statusChanged).toBe(false)
  })

  test('first-touch attribution is preserved across webhook updates', async () => {
    await upsertBookingFromBooqable(CLIENT, order(), { event: 'order.reserved', source: 'instagram', utm: { utm_campaign: 'sunset' } })
    // webhook update carries no attribution
    await upsertBookingFromBooqable(CLIENT, order(), { event: 'payment.completed' })
    const row = await getBookingByExternalId(CLIENT, 'o1')
    expect(row?.source).toBe('instagram')
    expect(row?.utm).toEqual({ utm_campaign: 'sunset' })
  })

  test('cancel is terminal even after completion', async () => {
    await upsertBookingFromBooqable(CLIENT, order({ status: 'stopped' }), { event: 'order.stopped' })
    const res = await upsertBookingFromBooqable(CLIENT, order({ status: 'cancelled' }), { event: 'order.cancelled' })
    expect(res.row.status).toBe('cancelled')
    expect(res.row.cancelledAt).not.toBeNull()
  })
})

describe('automation scheduling + claim', () => {
  test('dedupe_key prevents double-scheduling the same automation', async () => {
    const a = await scheduleBookingAutomation(CLIENT, { bookingId: 'bkg_1', kind: 'confirmation', runAt: new Date(0).toISOString(), dedupeKey: 'bkg_1:confirmation' })
    const b = await scheduleBookingAutomation(CLIENT, { bookingId: 'bkg_1', kind: 'confirmation', runAt: new Date(0).toISOString(), dedupeKey: 'bkg_1:confirmation' })
    expect(a.scheduled).toBe(true)
    expect(b.scheduled).toBe(false)
  })

  test('claim returns due rows once, then holds them behind a visibility timeout', async () => {
    await scheduleBookingAutomation(CLIENT, { bookingId: 'bkg_1', kind: 'confirmation', runAt: '2020-01-01T00:00:00.000Z', dedupeKey: 'bkg_1:confirmation' })
    const firstClaim = await claimDueBookingAutomations(new Date('2026-07-01T12:00:00.000Z'))
    expect(firstClaim).toHaveLength(1)
    // immediate re-claim → empty (run_at pushed +5min)
    const secondClaim = await claimDueBookingAutomations(new Date('2026-07-01T12:00:30.000Z'))
    expect(secondClaim).toHaveLength(0)
  })

  test('marking sent removes it from future claims', async () => {
    await scheduleBookingAutomation(CLIENT, { bookingId: 'bkg_1', kind: 'confirmation', runAt: '2020-01-01T00:00:00.000Z', dedupeKey: 'bkg_1:confirmation' })
    const [claimed] = await claimDueBookingAutomations(new Date('2026-07-01T12:00:00.000Z'))
    await markBookingAutomation(CLIENT, claimed.id, 'sent')
    // even far past the visibility timeout, a sent row never re-claims
    const later = await claimDueBookingAutomations(new Date('2026-07-01T12:10:00.000Z'))
    expect(later).toHaveLength(0)
  })

  test('cancelBookingAutomations cancels pending rows for a booking', async () => {
    await scheduleBookingAutomation(CLIENT, { bookingId: 'bkg_1', kind: 'reminder_24h', runAt: '2026-07-09T23:00:00.000Z', dedupeKey: 'bkg_1:reminder_24h' })
    const n = await cancelBookingAutomations(CLIENT, 'bkg_1')
    expect(n).toBe(1)
    const claim = await claimDueBookingAutomations(new Date('2026-08-01T00:00:00.000Z'))
    expect(claim).toHaveLength(0)
  })
})
