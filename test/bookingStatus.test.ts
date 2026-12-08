import { describe, expect, test } from 'bun:test'
import {
  deriveBookingStatus,
  deriveBookingPaymentStatus,
  planBookingAutomations,
  automationDedupeKey,
  stampColumnForStatus,
} from '../src/core/bookings/bookingStatus.js'

describe('deriveBookingStatus', () => {
  test('maps Booqable order statuses to the journey lifecycle', () => {
    expect(deriveBookingStatus('new')).toBe('draft')
    expect(deriveBookingStatus('concept')).toBe('draft')
    expect(deriveBookingStatus('reserved')).toBe('reserved')
    expect(deriveBookingStatus('started')).toBe('started')
    expect(deriveBookingStatus('stopped')).toBe('completed')
    expect(deriveBookingStatus('archived')).toBe('completed')
  })

  test('payment.completed advances a reserved order to confirmed', () => {
    expect(deriveBookingStatus('reserved', 'payment.completed')).toBe('confirmed')
  })

  test('never downgrades when the event is less advanced than the status', () => {
    // started order, a late order.reserved event → stays started
    expect(deriveBookingStatus('started', 'order.reserved')).toBe('started')
  })

  test('terminal states win outright', () => {
    expect(deriveBookingStatus('reserved', 'order.cancelled')).toBe('cancelled')
    expect(deriveBookingStatus('stopped', 'payment.refunded')).toBe('refunded')
    expect(deriveBookingStatus('cancelled')).toBe('cancelled')
  })

  test('unknown but money-bearing status defaults to at-least-reserved', () => {
    expect(deriveBookingStatus('some_future_status')).toBe('reserved')
  })

  test('empty status with a payment event still resolves', () => {
    expect(deriveBookingStatus('', 'payment.completed')).toBe('confirmed')
    expect(deriveBookingStatus(null, null)).toBe('draft')
  })
})

describe('deriveBookingPaymentStatus', () => {
  test('deposit-only hold', () => {
    expect(deriveBookingPaymentStatus({ depositCents: 25000 })).toBe('deposit_held')
  })

  test('payment.completed → paid', () => {
    expect(deriveBookingPaymentStatus({ event: 'payment.completed', depositCents: 25000 })).toBe('paid')
  })

  test('paid when amount paid covers the grand total', () => {
    expect(deriveBookingPaymentStatus({ grandTotalCents: 90000, amountPaidCents: 90000 })).toBe('paid')
  })

  test('full refund vs partial refund', () => {
    expect(deriveBookingPaymentStatus({ grandTotalCents: 90000, amountRefundedCents: 90000 })).toBe('refunded')
    expect(deriveBookingPaymentStatus({ grandTotalCents: 90000, amountRefundedCents: 25000 })).toBe('partially_refunded')
  })

  test('deposit released at trip end', () => {
    expect(deriveBookingPaymentStatus({ event: 'order.stopped', depositCents: 25000 })).toBe('deposit_released')
  })

  test('nothing known → none', () => {
    expect(deriveBookingPaymentStatus({})).toBe('none')
  })

  test("Booqable's vacuous paid on a 0-total order is NOT trusted", () => {
    // verified live 2026-06-12: a fresh order with no priced lines reports payment_status='paid'
    expect(deriveBookingPaymentStatus({ booqablePaymentStatus: 'paid', grandTotalCents: 0 })).toBe('none')
    expect(deriveBookingPaymentStatus({ booqablePaymentStatus: 'paid' })).toBe('none')
    // …but with a real total it IS paid
    expect(deriveBookingPaymentStatus({ booqablePaymentStatus: 'paid', grandTotalCents: 90000 })).toBe('paid')
  })
})

describe('planBookingAutomations', () => {
  const now = new Date('2026-07-01T12:00:00.000Z')

  test('schedules the full fan-out for a future trip with a deposit', () => {
    const plan = planBookingAutomations(
      { startsAt: '2026-07-10T23:00:00.000Z', stopsAt: '2026-07-11T03:00:00.000Z' },
      { now, hasDeposit: true },
    )
    const byKind = Object.fromEntries(plan.map((p) => [p.kind, p.runAt]))
    expect(plan).toHaveLength(5)
    expect(byKind.confirmation).toBe(now.toISOString())
    expect(byKind.owner_notification).toBe(now.toISOString())
    expect(byKind.reminder_24h).toBe('2026-07-09T23:00:00.000Z')
    expect(byKind.review_request).toBe('2026-07-11T05:00:00.000Z')
    expect(byKind.deposit_release_reminder).toBe('2026-07-12T03:00:00.000Z')
  })

  test('skips the 24h reminder for a same-day booking', () => {
    const plan = planBookingAutomations(
      { startsAt: '2026-07-01T20:00:00.000Z', stopsAt: '2026-07-02T00:00:00.000Z' },
      { now, hasDeposit: true },
    )
    expect(plan.find((p) => p.kind === 'reminder_24h')).toBeUndefined()
  })

  test('skips the deposit-release reminder when there is no deposit', () => {
    const plan = planBookingAutomations(
      { startsAt: '2026-07-10T23:00:00.000Z', stopsAt: '2026-07-11T03:00:00.000Z' },
      { now, hasDeposit: false },
    )
    expect(plan.find((p) => p.kind === 'deposit_release_reminder')).toBeUndefined()
  })

  test('still confirms + notifies owner when trip times are missing', () => {
    const plan = planBookingAutomations({}, { now })
    expect(plan.map((p) => p.kind).sort()).toEqual(['confirmation', 'owner_notification'])
  })
})

describe('helpers', () => {
  test('automationDedupeKey', () => {
    expect(automationDedupeKey('bkg_1', 'reminder_24h')).toBe('bkg_1:reminder_24h')
  })

  test('stampColumnForStatus', () => {
    expect(stampColumnForStatus('reserved')).toBe('reserved_at')
    expect(stampColumnForStatus('confirmed')).toBe('confirmed_at')
    expect(stampColumnForStatus('completed')).toBe('completed_at')
    expect(stampColumnForStatus('cancelled')).toBe('cancelled_at')
    expect(stampColumnForStatus('refunded')).toBe('cancelled_at')
    expect(stampColumnForStatus('draft')).toBeNull()
  })
})
