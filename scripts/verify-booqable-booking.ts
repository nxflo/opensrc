#!/usr/bin/env bun
/**
 * Booqable booking pipeline verification.
 *
 *   --simulate   (default) Drive a synthetic order through the REAL storage
 *                layer (PG if configured, else memory fallback) and assert the
 *                booking persists, status advances monotonically, the webhook
 *                idempotency guard holds, and automations get scheduled. Needs
 *                NO Booqable credentials — runnable today.
 *
 *   --live       Exercise the live Booqable API for `--client` (connection +
 *                availability). Requires the client's Booqable Scale token to be
 *                connected. The full order-create + webhook E2E is deferred until
 *                a Scale account + connected Stripe land (see plan).
 *
 * Usage:
 *   bun run ops:verify:booqable -- --simulate [--client <c>]
 *   bun run ops:verify:booqable -- --live --client <workspace-client> --product-id <id>
 */
import {
  getBooqableConnectionStatus,
  listBooqableAvailability,
  type BooqableOrderSummary,
} from '../src/core/integrations/booqable.js'
import {
  upsertBookingFromBooqable,
  recordBookingEvent,
  scheduleBookingAutomation,
  getBooking,
} from '../src/core/storage/postgres/bookings.js'
import { planBookingAutomations, automationDedupeKey } from '../src/core/bookings/bookingStatus.js'

interface Check {
  name: string
  ok: boolean
  detail?: string
}

const checks: Check[] = []
function assert(name: string, ok: boolean, detail?: string): void {
  checks.push({ name, ok, detail })
  const mark = ok ? '✓' : '✗'
  console.log(`  ${mark} ${name}${detail ? ` — ${detail}` : ''}`)
}

function arg(flag: string): string | null {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] ?? null : null
}
function has(flag: string): boolean {
  return process.argv.includes(flag)
}

function syntheticOrder(orderId: string, status: string): BooqableOrderSummary {
  return {
    orderId,
    number: 'VERIFY-1',
    status,
    currency: 'USD',
    grandTotalCents: 90000,
    depositCents: 25000,
    conversionValueCents: 65000,
    startsAt: '2099-07-10T23:00:00.000Z',
    stopsAt: '2099-07-11T03:00:00.000Z',
    customer: { email: 'verify@example.com', firstName: 'Verify', lastName: 'Bot', name: 'Verify Bot' },
  }
}

async function runSimulate(client: string): Promise<void> {
  console.log(`\nSimulate: booking pipeline for client="${client}" (no Booqable creds needed)\n`)
  const orderId = `verify_${Date.now()}`

  // 1. draft/reserve
  const r1 = await upsertBookingFromBooqable(client, syntheticOrder(orderId, 'reserved'), {
    event: 'order.reserved',
    source: 'verify',
    packageSlug: 'sunset',
    utm: { utm_source: 'verify' },
  })
  assert('booking inserted on first event', r1.inserted, `status=${r1.row.status}`)
  assert('status derived reserved', r1.row.status === 'reserved')
  assert('payment derived deposit_held', r1.row.paymentStatus === 'deposit_held')
  assert('reserved_at stamped', Boolean(r1.row.reservedAt))

  // 2. event idempotency
  const e1 = await recordBookingEvent(client, { bookingId: r1.row.id, eventType: 'order.reserved', externalEventId: `${orderId}:reserved` })
  const e2 = await recordBookingEvent(client, { bookingId: r1.row.id, eventType: 'order.reserved', externalEventId: `${orderId}:reserved` })
  assert('first event recorded', e1.inserted)
  assert('redelivered event deduped', !e2.inserted)

  // 3. automations scheduled (+ dedupe)
  const plan = planBookingAutomations({ startsAt: r1.row.startsAt, stopsAt: r1.row.stopsAt }, { hasDeposit: true })
  let scheduled = 0
  for (const p of plan) {
    const s = await scheduleBookingAutomation(client, {
      bookingId: r1.row.id, kind: p.kind, channel: p.channel, runAt: p.runAt, dedupeKey: automationDedupeKey(r1.row.id, p.kind),
    })
    if (s.scheduled) scheduled++
  }
  // re-schedule should all dedupe to 0
  let reSched = 0
  for (const p of plan) {
    const s = await scheduleBookingAutomation(client, {
      bookingId: r1.row.id, kind: p.kind, channel: p.channel, runAt: p.runAt, dedupeKey: automationDedupeKey(r1.row.id, p.kind),
    })
    if (s.scheduled) reSched++
  }
  assert('automations scheduled', scheduled === plan.length, `${scheduled}/${plan.length}`)
  assert('automation dedupe holds', reSched === 0)

  // 4. payment advances to confirmed, attribution preserved
  const r2 = await upsertBookingFromBooqable(client, syntheticOrder(orderId, 'reserved'), { event: 'payment.completed' })
  assert('advanced to confirmed', r2.row.status === 'confirmed', `prev=${r2.prevStatus}`)
  assert('statusChanged flagged', r2.statusChanged)
  assert('paid', r2.row.paymentStatus === 'paid')

  const fresh = await getBooking(client, r1.row.id)
  assert('first-touch attribution preserved', fresh?.source === 'verify' && (fresh?.utm as Record<string, unknown>)?.utm_source === 'verify')
}

async function runLive(client: string): Promise<void> {
  console.log(`\nLive: Booqable API for client="${client}"\n`)
  const status = await getBooqableConnectionStatus(client)
  if (!status.connected) {
    console.log('  ⚠ Booqable is not connected for this workspace.')
    console.log('    Connect a Booqable Scale account token first (via the app / connectBooqable).')
    console.log('    Live verification is DEFERRED until the Scale account + connected Stripe land.')
    process.exit(2)
  }
  assert('booqable connected', true, `${status.companySlug}.booqable.com`)

  const productId = arg('--product-id')
  if (productId) {
    const now = new Date()
    const json = await listBooqableAvailability(client, { subjectId: productId, year: now.getFullYear(), month: now.getMonth() + 1 })
    assert('availability fetched', Boolean(json), Array.isArray((json as { data?: unknown[] }).data) ? `${((json as { data?: unknown[] }).data ?? []).length} rows` : 'no data array')
  } else {
    console.log('  (pass --product-id <id> to also smoke availability)')
  }
  console.log('\n  NOTE: order-create + webhook E2E is deferred — finalize the v4 create-order')
  console.log('  payload + headless checkout handle against the live account first.')
}

async function main(): Promise<void> {
  const client = (arg('--client') ?? process.env.NXFLO_WORKSPACE_CLIENT ?? 'verify-booqable').trim()
  const live = has('--live')

  if (live) {
    await runLive(client)
  } else {
    await runSimulate(client)
  }

  const failed = checks.filter((c) => !c.ok)
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} — ${checks.length - failed.length}/${checks.length} checks passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error('verify-booqable-booking error:', err)
  process.exit(1)
})
