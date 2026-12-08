import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

// End-to-end contract test for the PUBLIC widget booking route (POST /api/widget/booking).
// Drives the REAL handleWidgetBookingRoute with the LLM + workspace + CRM/CAPI/email
// layers mocked, so the security-critical paths (toolMode 'none', collapsed 404,
// budget 503, strict window/date validation, degrade-don't-block on brief failure)
// are proven deterministically with zero API cost.
//
// mock.module is PROCESS-GLOBAL (see widgetChatRoute.test.ts): spread the real
// module, gate on `intercept`, restore in afterAll. resolveWorkspaceInfo (in
// widgetChat) caches per-client for 60s and is shared with this route, so every
// test uses a UNIQUE client slug to avoid cross-test cache bleed.

const actualRunner = { ...(await import('../src/core/agents/runner.js')) }
const actualAnthropic = { ...(await import('../src/core/workflows/anthropicProvider.js')) }
const actualBudget = { ...(await import('../src/core/session/budget.js')) }
const actualCosts = { ...(await import('../src/core/storage/postgres/workflowCosts.js')) }
const actualWorkspaces = { ...(await import('../src/core/auth/workspaces.js')) }
const actualMemory = { ...(await import('../src/core/memory/clientMemory.js')) }

type Outcome = Awaited<ReturnType<typeof actualRunner.runAgent>>
type WorkspaceList = Awaited<ReturnType<typeof actualWorkspaces.listWorkspaces>>
type WsFixture = {
  active: boolean
  client: string
  widget?: { enabled: boolean; booking?: { enabled: boolean; mode?: 'dropoff' | 'onsite'; days?: number; windows?: string[]; dropoffLocation?: string; notifyEmail?: string; instructions?: string } }
}

let intercept = true
let runAgentCalls = 0
let widgetCost = 0
let lastRunAgentOpts: { toolMode?: string } | null = null
let workspaceFixture: WsFixture[] = []
const BRIEF = 'Device: MacBook Pro\nReported problem: liquid spill\nWhat to expect: inspect board\nUrgency: high'
let respond: () => Outcome = () => ({ status: 'final', text: `## Drop-off intake brief\n\n${BRIEF}` })

mock.module('../src/core/agents/runner.js', () => ({
  ...actualRunner,
  runAgent: async (client: unknown, opts: { toolMode?: string }) => {
    if (!intercept) return actualRunner.runAgent(client as never, opts as never)
    runAgentCalls++
    lastRunAgentOpts = opts
    return respond()
  },
}))
mock.module('../src/core/workflows/anthropicProvider.js', () => ({
  ...actualAnthropic,
  getInteractiveAnthropic: async () =>
    intercept ? { client: {}, provider: 'test' } : actualAnthropic.getInteractiveAnthropic(),
}))
mock.module('../src/core/session/budget.js', () => ({
  ...actualBudget,
  monthlyWidgetCostForClient: async (client: string) =>
    intercept ? widgetCost : actualBudget.monthlyWidgetCostForClient(client),
}))
mock.module('../src/core/storage/postgres/workflowCosts.js', () => ({
  ...actualCosts,
  recordWorkflowCostEntry: async (entry: Parameters<typeof actualCosts.recordWorkflowCostEntry>[0]) => {
    if (!intercept) return actualCosts.recordWorkflowCostEntry(entry)
  },
}))
mock.module('../src/core/auth/workspaces.js', () => ({
  ...actualWorkspaces,
  listWorkspaces: async () =>
    intercept ? (workspaceFixture as unknown as WorkspaceList) : actualWorkspaces.listWorkspaces(),
}))
mock.module('../src/core/memory/clientMemory.js', () => ({
  ...actualMemory,
  loadClientMemory: async (client: string) =>
    intercept ? 'Test shop brand voice.' : actualMemory.loadClientMemory(client),
}))

const { handleWidgetBookingRoute } = await import('../src/apps/daemon/routes/widgetBooking.js')

afterAll(() => {
  intercept = false
  mock.module('../src/core/agents/runner.js', () => actualRunner)
  mock.module('../src/core/workflows/anthropicProvider.js', () => actualAnthropic)
  mock.module('../src/core/session/budget.js', () => actualBudget)
  mock.module('../src/core/storage/postgres/workflowCosts.js', () => actualCosts)
  mock.module('../src/core/auth/workspaces.js', () => actualWorkspaces)
  mock.module('../src/core/memory/clientMemory.js', () => actualMemory)
})

const DEFAULT_WINDOWS = ['Morning (9am–12pm)', 'Afternoon (12pm–3pm)', 'Late afternoon (3pm–6pm)']

// Spies for the injected CRM/CAPI/email deps.
let lastDisposition: { disposition?: string; notes?: string | null } | null = null
let lastActivity: { type?: string | null; dueAt?: string | null; subject?: string } | null = null
let capiConnected = false
let capiCalls = 0
let emailEnabled = false
let emailCalls = 0
let rateLimited = false
let currentIp = '1.1.1.1'

const deps = {
  sendCorsJson: (_req: Request, data: unknown, status = 200) => Response.json(data, { status }),
  corsPreflight: (_req: Request) => new Response(null, { status: 204 }),
  requestIp: (_req: Request) => currentIp,
  isRateLimited: () => rateLimited,
  logEvent: () => {},
  getMetaCAPIStatus: async () => ({ connected: capiConnected }),
  sendMetaCAPIEvent: async () => {
    capiCalls++
    return { success: true } as never
  },
  isEmailEnabled: () => emailEnabled,
  sendEmail: async () => {
    emailCalls++
    return { ok: true } as never
  },
  upsertLeadDisposition: async (input: { disposition?: string; notes?: string | null }) => {
    lastDisposition = input
    return { id: 1 } as never
  },
  upsertCrmFromLeadDisposition: async () => ({ deal: { id: 'deal-1' }, contact: { id: 'contact-1' }, company: { id: 'co-1' } }) as never,
  createCrmActivity: async (_client: string, input: { type?: string | null; dueAt?: string | null; subject?: string }) => {
    lastActivity = input
    return { id: 1 } as never
  },
  notificationRecipient: 'shop@test.dev',
}

function futureDate(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10)
}

async function rawCall(opts: { method?: string; bodyText?: string; ip?: string }) {
  currentIp = opts.ip ?? '1.1.1.1'
  const init: RequestInit = { method: opts.method ?? 'POST', headers: { 'content-type': 'application/json' } }
  if (opts.bodyText !== undefined && (opts.method ?? 'POST') !== 'GET') init.body = opts.bodyText
  const req = new Request('http://test/api/widget/booking', init)
  const res = await handleWidgetBookingRoute('/api/widget/booking', req, deps as never)
  if (!res) throw new Error('route returned null')
  const body = (await res.json().catch(() => ({}))) as { reply?: string; error?: string; ok?: boolean }
  return { status: res.status, body }
}

function book(opts: { client: string; overrides?: Record<string, unknown>; ip?: string }) {
  const payload = {
    client: opts.client,
    name: 'Sam Visitor',
    email: 'sam@example.com',
    device: 'MacBook Pro',
    issue: 'It got a liquid spill and now the screen is black.',
    dropoffDate: futureDate(2),
    timeWindow: DEFAULT_WINDOWS[0],
    ...opts.overrides,
  }
  return rawCall({ method: 'POST', ip: opts.ip, bodyText: JSON.stringify(payload) })
}

function enabledWs(client: string): WsFixture {
  return { active: true, client, widget: { enabled: true, booking: { enabled: true, days: 14, windows: DEFAULT_WINDOWS } } }
}

function onsiteWs(client: string): WsFixture {
  return { active: true, client, widget: { enabled: true, booking: { enabled: true, mode: 'onsite', days: 14, windows: DEFAULT_WINDOWS } } }
}

describe('widget booking route — contract (mocked LLM + workspace + CRM)', () => {
  beforeEach(() => {
    widgetCost = 0
    rateLimited = false
    lastRunAgentOpts = null
    lastDisposition = null
    lastActivity = null
    capiConnected = false
    capiCalls = 0
    emailEnabled = false
    emailCalls = 0
  })

  test('the intake-brief LLM call uses toolMode "none" (no tools reachable)', async () => {
    workspaceFixture = [enabledWs('bk-tool')]
    await book({ client: 'bk-tool', ip: '10.5.0.1' })
    expect(lastRunAgentOpts?.toolMode).toBe('none')
  })

  test('happy path → 200, server-composed confirmation, brief stored as deal note + appointment activity', async () => {
    workspaceFixture = [enabledWs('bk-ok')]
    const { status, body } = await book({ client: 'bk-ok', ip: '10.5.0.2' })
    expect(status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.reply).toContain('MacBook Pro')
    expect(body.reply).toContain(DEFAULT_WINDOWS[0])
    expect(body.reply).not.toContain('##')
    expect(lastDisposition?.disposition).toBe('estimate_scheduled')
    expect(lastDisposition?.notes).toBe(BRIEF)
    expect(lastActivity?.type).toBe('appointment')
    expect(lastActivity?.dueAt).toContain(futureDate(2))
    // eventId is echoed so the browser dataLayer event dedups against the server CAPI
    expect((body as { eventId?: string }).eventId).toBeTruthy()
  })

  test('unknown / widget-off / booking-off all return the byte-identical 404 (no enumeration oracle), no LLM', async () => {
    workspaceFixture = [
      { active: true, client: 'bk-widgetoff', widget: { enabled: false } },
      { active: true, client: 'bk-bookingoff', widget: { enabled: true, booking: { enabled: false } } },
    ]
    const before = runAgentCalls
    const unknown = await book({ client: 'bk-ghost', ip: '10.5.1.1' })
    const widgetOff = await book({ client: 'bk-widgetoff', ip: '10.5.1.2' })
    const bookingOff = await book({ client: 'bk-bookingoff', ip: '10.5.1.3' })
    expect(unknown.status).toBe(404)
    expect(widgetOff.status).toBe(404)
    expect(bookingOff.status).toBe(404)
    expect(unknown.body).toEqual(widgetOff.body)
    expect(widgetOff.body).toEqual(bookingOff.body)
    expect(runAgentCalls).toBe(before)
  })

  test('widget budget over its own cap → 503, no LLM, no dollar/budget leak', async () => {
    workspaceFixture = [enabledWs('bk-broke')]
    widgetCost = 1_000_000
    const before = runAgentCalls
    const { status, body } = await book({ client: 'bk-broke', ip: '10.5.2.1' })
    expect(status).toBe(503)
    expect(runAgentCalls).toBe(before)
    expect(body.error ?? '').not.toContain('$')
    expect((body.error ?? '').toLowerCase()).not.toContain('budget')
  })

  test('invalid time window → 400 (window not in the tenant set), no LLM', async () => {
    workspaceFixture = [enabledWs('bk-badwin')]
    const before = runAgentCalls
    const { status } = await book({ client: 'bk-badwin', overrides: { timeWindow: 'Midnight' }, ip: '10.5.3.1' })
    expect(status).toBe(400)
    expect(runAgentCalls).toBe(before)
  })

  test('past drop-off date → 400, no LLM', async () => {
    workspaceFixture = [enabledWs('bk-past')]
    const before = runAgentCalls
    const { status } = await book({ client: 'bk-past', overrides: { dropoffDate: '2000-01-01' }, ip: '10.5.3.2' })
    expect(status).toBe(400)
    expect(runAgentCalls).toBe(before)
  })

  test('out-of-range drop-off date (beyond days window) → 400', async () => {
    workspaceFixture = [enabledWs('bk-far')]
    const { status } = await book({ client: 'bk-far', overrides: { dropoffDate: futureDate(120) }, ip: '10.5.3.3' })
    expect(status).toBe(400)
  })

  test('missing device / issue / contact → 400', async () => {
    workspaceFixture = [enabledWs('bk-missing')]
    expect((await book({ client: 'bk-missing', overrides: { device: '' }, ip: '10.5.4.1' })).status).toBe(400)
    expect((await book({ client: 'bk-missing', overrides: { issue: '' }, ip: '10.5.4.2' })).status).toBe(400)
    expect((await book({ client: 'bk-missing', overrides: { email: '', phone: '' }, ip: '10.5.4.3' })).status).toBe(400)
  })

  test('onsite mode: missing service address → 400, no LLM', async () => {
    workspaceFixture = [onsiteWs('bk-onsite-addr')]
    const before = runAgentCalls
    const { status } = await book({ client: 'bk-onsite-addr', overrides: { device: 'water heater swap, 50 gal' }, ip: '10.5.9.1' })
    expect(status).toBe(400)
    expect(runAgentCalls).toBe(before)
  })

  test('onsite happy path → 200; confirmation names the address (in-home), appointment is an in-home estimate, note carries the address', async () => {
    workspaceFixture = [onsiteWs('bk-onsite-ok')]
    const { status, body } = await book({
      client: 'bk-onsite-ok',
      overrides: { device: 'water heater swap, 50 gal', address: '123 Main St, Springfield', issue: 'Replacing a leaking water heater in the garage.' },
      ip: '10.5.9.2',
    })
    expect(status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.reply).toContain('123 Main St, Springfield')
    expect(body.reply?.toLowerCase()).toContain('in-home')
    expect(body.reply).not.toContain('Bring your')
    expect(lastDisposition?.disposition).toBe('estimate_scheduled')
    expect(lastActivity?.subject).toContain('In-home estimate')
    // the service address is folded into the stored note even though the brief omits it
    expect(lastDisposition?.notes).toContain('123 Main St, Springfield')
  })

  test('onsite mode is SERVER-authoritative — a dropoff-config tenant ignores a body mode:"onsite" (no address required)', async () => {
    workspaceFixture = [enabledWs('bk-mode-spoof')]
    // visitor lies that it's onsite + omits address; the dropoff tenant config wins,
    // so address is NOT required and the booking still succeeds.
    const { status } = await book({ client: 'bk-mode-spoof', overrides: { mode: 'onsite' }, ip: '10.5.9.3' })
    expect(status).toBe(200)
  })

  test('CAPI skipped when not connected — booking still 200', async () => {
    workspaceFixture = [enabledWs('bk-nocapi')]
    capiConnected = false
    const { status } = await book({ client: 'bk-nocapi', ip: '10.5.5.1' })
    expect(status).toBe(200)
    expect(capiCalls).toBe(0)
  })

  test('CAPI fires when connected', async () => {
    workspaceFixture = [enabledWs('bk-capi')]
    capiConnected = true
    const { status } = await book({ client: 'bk-capi', ip: '10.5.5.2' })
    expect(status).toBe(200)
    expect(capiCalls).toBe(1)
  })

  test('email sent when enabled; skipped when disabled — booking 200 either way', async () => {
    workspaceFixture = [enabledWs('bk-email')]
    emailEnabled = true
    expect((await book({ client: 'bk-email', ip: '10.5.6.1' })).status).toBe(200)
    expect(emailCalls).toBe(1)
    emailEnabled = false
    emailCalls = 0
    expect((await book({ client: 'bk-email', ip: '10.5.6.2' })).status).toBe(200)
    expect(emailCalls).toBe(0)
  })

  test('brief generation failure → still 200 (degrade), appointment still lands with fallback note', async () => {
    workspaceFixture = [enabledWs('bk-degrade')]
    respond = () => {
      throw new Error('model boom')
    }
    const { status } = await book({ client: 'bk-degrade', ip: '10.5.7.1' })
    expect(status).toBe(200)
    expect(lastDisposition?.disposition).toBe('estimate_scheduled')
    // fallback note is device + issue when the brief is unavailable
    expect(lastDisposition?.notes).toContain('MacBook Pro')
    respond = () => ({ status: 'final', text: `## Drop-off intake brief\n\n${BRIEF}` })
  })

  test('AgentBudgetExceededError → 503', async () => {
    workspaceFixture = [enabledWs('bk-ceiling')]
    respond = () => {
      const err = new Error('ceiling')
      err.name = 'AgentBudgetExceededError'
      throw err
    }
    const { status } = await book({ client: 'bk-ceiling', ip: '10.5.7.2' })
    expect(status).toBe(503)
    respond = () => ({ status: 'final', text: `## Drop-off intake brief\n\n${BRIEF}` })
  })

  test('GET → 405; malformed JSON → 400; missing client → 400; oversized → 413; rate-limited → 429', async () => {
    workspaceFixture = [enabledWs('bk-edge')]
    expect((await rawCall({ method: 'GET', ip: '10.5.8.1' })).status).toBe(405)
    expect((await rawCall({ method: 'POST', bodyText: '{nope', ip: '10.5.8.2' })).status).toBe(400)
    expect((await rawCall({ method: 'POST', bodyText: JSON.stringify({ device: 'x' }), ip: '10.5.8.3' })).status).toBe(400)
    const huge = 'x'.repeat(20 * 1024)
    expect((await book({ client: 'bk-edge', overrides: { issue: huge }, ip: '10.5.8.4' })).status).toBe(413)
    rateLimited = true
    expect((await book({ client: 'bk-edge', ip: '10.5.8.5' })).status).toBe(429)
    rateLimited = false
  })
})
