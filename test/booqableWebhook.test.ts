import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { __resetBookingMemory } from '../src/core/storage/postgres/bookings.js'

// bun's mock.module is PROCESS-GLOBAL and survives this file — without care it
// poisons every later test file that imports these modules (crmStorage.test.ts
// broke exactly this way: its SUT destructures crm.js at module load, while our
// mock is still active). Three defenses, all required:
//   1. spread the real module into every mock so the export surface stays full
//      (a partial mock turns later imports into missing-export SyntaxErrors),
//   2. overridden functions DELEGATE to the real impl once `intercept` flips
//      off (load-time destructured refs can't be re-pointed by a registry
//      restore — the wrapper has to do the routing),
//   3. afterAll restores the registry for modules not yet evaluated.
const actualBooqable = { ...(await import('../src/core/integrations/booqable.js')) }
const actualLeadDispositions = { ...(await import('../src/core/storage/postgres/leadDispositions.js')) }
const actualCrm = { ...(await import('../src/core/storage/postgres/crm.js')) }
const actualCapiMeta = { ...(await import('../src/core/integrations/capi/meta.js')) }

let intercept = true

afterAll(() => {
  intercept = false
  mock.module('../src/core/integrations/booqable.js', () => actualBooqable)
  mock.module('../src/core/storage/postgres/leadDispositions.js', () => actualLeadDispositions)
  mock.module('../src/core/storage/postgres/crm.js', () => actualCrm)
  mock.module('../src/core/integrations/capi/meta.js', () => actualCapiMeta)
})

// Mutable order state the mocked getBooqableOrder reflects, so a test can change
// the order between webhook deliveries.
let orderStatus = 'reserved'
const counts = { crm: 0, capi: 0, lead: 0 }

mock.module('../src/core/integrations/booqable.js', () => ({
  ...actualBooqable,
  loadBooqableConfig: async (_client: string) => ({
    apiToken: 'x',
    companySlug: 'rentco',
    webhookToken: 'tok123',
    connectedAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  }),
  getBooqableOrder: async (_client: string, orderId: string) => ({
    orderId,
    number: 'B-1001',
    status: orderStatus,
    currency: 'USD',
    grandTotalCents: 90000,
    depositCents: 25000,
    conversionValueCents: 65000,
    startsAt: '2026-07-10T23:00:00.000Z',
    stopsAt: '2026-07-11T03:00:00.000Z',
    customer: { email: 'guest@example.com', firstName: 'Sam', lastName: 'Rivera', name: 'Sam Rivera' },
  }),
}))

mock.module('../src/core/storage/postgres/leadDispositions.js', () => ({
  ...actualLeadDispositions,
  upsertLeadDisposition: async (input: Parameters<typeof actualLeadDispositions.upsertLeadDisposition>[0]) => {
    if (!intercept) return actualLeadDispositions.upsertLeadDisposition(input)
    counts.lead++
    return { id: 1, ...input } as Awaited<ReturnType<typeof actualLeadDispositions.upsertLeadDisposition>>
  },
}))

mock.module('../src/core/storage/postgres/crm.js', () => ({
  ...actualCrm,
  upsertCrmFromLeadDisposition: async (row: Parameters<typeof actualCrm.upsertCrmFromLeadDisposition>[0]) => {
    if (!intercept) return actualCrm.upsertCrmFromLeadDisposition(row)
    counts.crm++
    return { company: null, contact: { id: 'contact_1' }, deal: { id: 'deal_1' } } as Awaited<ReturnType<typeof actualCrm.upsertCrmFromLeadDisposition>>
  },
}))

mock.module('../src/core/integrations/capi/meta.js', () => ({
  ...actualCapiMeta,
  sendMetaCAPIEvent: async (client: string, params: Parameters<typeof actualCapiMeta.sendMetaCAPIEvent>[1]) => {
    if (!intercept) return actualCapiMeta.sendMetaCAPIEvent(client, params)
    counts.capi++
    return { success: true }
  },
}))

const { handleBooqableWebhookRoute } = await import('../src/apps/daemon/routes/booqableWebhook.js')

const deps = {
  sendJson: (data: unknown, status = 200) => new Response(JSON.stringify(data), { status }),
  logEvent: () => {},
}

function webhook(event: string, eventId: string, orderId = 'o1'): Request {
  return new Request(`https://app.nxflo.io/api/webhooks/booqable/rentco/tok123`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: eventId, event, resource_type: 'orders', data: { id: orderId } }),
  })
}

// Let the fire-and-forget background processing settle.
const flush = () => new Promise((r) => setTimeout(r, 40))

beforeEach(() => {
  __resetBookingMemory()
  counts.crm = 0
  counts.capi = 0
  counts.lead = 0
  orderStatus = 'reserved'
})

describe('Booqable webhook fan-out', () => {
  test('rejects a bad webhook token', async () => {
    const req = new Request('https://app.nxflo.io/api/webhooks/booqable/rentco/WRONG', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'e1', event: 'order.reserved', data: { id: 'o1' } }),
    })
    const res = await handleBooqableWebhookRoute('/api/webhooks/booqable/rentco/WRONG', req, deps)
    expect(res?.status).toBe(401)
  })

  test('a redelivered event is processed exactly once', async () => {
    const path = '/api/webhooks/booqable/rentco/tok123'
    await handleBooqableWebhookRoute(path, webhook('order.reserved', 'evt_1'), deps)
    await flush()
    await handleBooqableWebhookRoute(path, webhook('order.reserved', 'evt_1'), deps)
    await flush()

    // CRM mirror ran once; the duplicate short-circuited at the idempotency guard.
    expect(counts.crm).toBe(1)
    // order.reserved is pre-purchase → no Purchase yet.
    expect(counts.capi).toBe(0)
  })

  test('Purchase fires exactly once across the reserved→paid lifecycle', async () => {
    const path = '/api/webhooks/booqable/rentco/tok123'

    await handleBooqableWebhookRoute(path, webhook('order.reserved', 'evt_1'), deps)
    await flush()
    expect(counts.capi).toBe(0)

    orderStatus = 'reserved' // payment.completed advances status to confirmed via the event
    await handleBooqableWebhookRoute(path, webhook('payment.completed', 'evt_2'), deps)
    await flush()
    expect(counts.capi).toBe(1) // won crossing → one Purchase

    // A later trip-start event must NOT fire a second Purchase.
    orderStatus = 'started'
    await handleBooqableWebhookRoute(path, webhook('order.started', 'evt_3'), deps)
    await flush()
    expect(counts.capi).toBe(1)
  })

  test('ignores unhandled events fast without side effects', async () => {
    const req = new Request('https://app.nxflo.io/api/webhooks/booqable/rentco/tok123', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'e9', event: 'customer.updated', data: { id: 'c1' } }),
    })
    const res = await handleBooqableWebhookRoute('/api/webhooks/booqable/rentco/tok123', req, deps)
    await flush()
    expect(res?.status).toBe(200)
    expect(counts.crm).toBe(0)
    expect(counts.capi).toBe(0)
  })
})
