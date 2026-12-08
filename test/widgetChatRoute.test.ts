import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

// End-to-end contract test for the PUBLIC widget chat route (POST /api/widget/chat).
// The deviation guardrail shipped (v1.47.0) but was never exercised as a live
// round-trip — the widget is off by default so the endpoint 404s for everyone.
// This drives the REAL handleWidgetChatRoute with the LLM + workspace layer
// mocked, so the never-run paths (on-topic clean, off-topic redirect, sentinel
// never leaks, N-in-a-row cooldown skips the LLM, unknown/disabled 404,
// budget 503) are proven deterministically with zero API cost.
//
// mock.module is PROCESS-GLOBAL (see booqableWebhook.test.ts). Defenses:
//   1. spread the real module into each mock so the export surface stays whole,
//   2. overrides delegate to the real impl once `intercept` flips off,
//   3. afterAll restores the registry for later test files.

const actualRunner = { ...(await import('../src/core/agents/runner.js')) }
const actualAnthropic = { ...(await import('../src/core/workflows/anthropicProvider.js')) }
const actualBudget = { ...(await import('../src/core/session/budget.js')) }
const actualCosts = { ...(await import('../src/core/storage/postgres/workflowCosts.js')) }
const actualWorkspaces = { ...(await import('../src/core/auth/workspaces.js')) }
const actualMemory = { ...(await import('../src/core/memory/clientMemory.js')) }

type Outcome = Awaited<ReturnType<typeof actualRunner.runAgent>>
type WorkspaceList = Awaited<ReturnType<typeof actualWorkspaces.listWorkspaces>>
type WsFixture = { active: boolean; client: string; widget?: { enabled: boolean }; monthlyBudgetUsd?: number }

let intercept = true
let runAgentCalls = 0
let monthlyCost = 0
let widgetCost = 0
let lastRunAgentOpts: { toolMode?: string } | null = null
let workspaceFixture: WsFixture[] = []
let respond: (opts: { input: { description: string } }) => Outcome = (o) => ({
  status: 'final',
  text: `## ${o.input.description}\n\nDEFAULT`,
})

mock.module('../src/core/agents/runner.js', () => ({
  ...actualRunner,
  runAgent: async (client: unknown, opts: { input: { description: string }; toolMode?: string }) => {
    if (!intercept) return actualRunner.runAgent(client as never, opts as never)
    runAgentCalls++
    lastRunAgentOpts = opts
    return respond(opts)
  },
}))
mock.module('../src/core/workflows/anthropicProvider.js', () => ({
  ...actualAnthropic,
  getAnthropicForWorkflow: async () =>
    intercept ? { client: {}, provider: 'test' } : actualAnthropic.getAnthropicForWorkflow(),
  // The widget calls getInteractiveAnthropic (funded provider, visitor waiting).
  getInteractiveAnthropic: async () =>
    intercept ? { client: {}, provider: 'test' } : actualAnthropic.getInteractiveAnthropic(),
}))
mock.module('../src/core/session/budget.js', () => ({
  ...actualBudget,
  monthlyCostForClient: async (client: string) =>
    intercept ? monthlyCost : actualBudget.monthlyCostForClient(client),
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
    intercept ? 'Test brand voice: a friendly local business.' : actualMemory.loadClientMemory(client),
}))

const { handleWidgetChatRoute, OFFTOPIC_REDIRECT, OFFTOPIC_SENTINEL, DEVIATION_LIMIT } = await import(
  '../src/apps/daemon/routes/widgetChat.js'
)

afterAll(() => {
  intercept = false
  mock.module('../src/core/agents/runner.js', () => actualRunner)
  mock.module('../src/core/workflows/anthropicProvider.js', () => actualAnthropic)
  mock.module('../src/core/session/budget.js', () => actualBudget)
  mock.module('../src/core/storage/postgres/workflowCosts.js', () => actualCosts)
  mock.module('../src/core/auth/workspaces.js', () => actualWorkspaces)
  mock.module('../src/core/memory/clientMemory.js', () => actualMemory)
})

let currentIp = '0.0.0.0'
let rateLimited = false
const deps = {
  sendJson: (data: unknown, status = 200) => Response.json(data, { status }),
  sendCorsJson: (_req: Request, data: unknown, status = 200) => Response.json(data, { status }),
  corsPreflight: (_req: Request) => new Response(null, { status: 204 }),
  requestIp: (_req: Request) => currentIp,
  isRateLimited: () => rateLimited,
  logEvent: () => {},
}

// Drive the real handler with a fully-controllable request (method + raw body).
async function rawCall(opts: { method?: string; bodyText?: string; ip?: string }) {
  currentIp = opts.ip ?? '1.1.1.1'
  const init: RequestInit = { method: opts.method ?? 'POST', headers: { 'content-type': 'application/json' } }
  if (opts.bodyText !== undefined && (opts.method ?? 'POST') !== 'GET') init.body = opts.bodyText
  const req = new Request('http://test/api/widget/chat', init)
  const res = await handleWidgetChatRoute('/api/widget/chat', req, deps)
  if (!res) throw new Error('route returned null')
  const body = (await res.json().catch(() => ({}))) as { reply?: string; error?: string }
  return { status: res.status, body }
}

async function call(opts: { client: string; message?: string; ip?: string }) {
  return rawCall({ method: 'POST', ip: opts.ip, bodyText: JSON.stringify({ client: opts.client, message: opts.message ?? 'hello' }) })
}

function onTopic(text: string) {
  respond = (o) => ({ status: 'final', text: `## ${o.input.description}\n\n${text}` })
}
function offTopic() {
  respond = (o) => ({ status: 'final', text: `## ${o.input.description}\n\n${OFFTOPIC_SENTINEL}` })
}
function clarify(question: string) {
  respond = () => ({ status: 'needs_clarification', question })
}

describe('widget chat route — guardrail end-to-end (mocked LLM + workspace)', () => {
  beforeEach(() => {
    monthlyCost = 0
    widgetCost = 0
    rateLimited = false
    lastRunAgentOpts = null
  })

  test('the public widget invokes runAgent with toolMode "none" (no tools reachable)', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    onTopic('We install hardwood floors.')
    await call({ client: 'topicco', message: 'what do you install?', ip: '10.2.0.1' })
    // Security regression guard: 'read_only' would keep the analyst's CRM/ad-data
    // read tools reachable from this unauthenticated endpoint.
    expect(lastRunAgentOpts?.toolMode).toBe('none')
  })

  test('tenant product budget exhausted does NOT block the widget (separate spend envelope)', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    monthlyCost = 1_000_000 // tenant's in-app/product spend blown...
    widgetCost = 0 // ...but widget spend is its own pool
    onTopic('We are open 9 to 5.')
    const { status, body } = await call({ client: 'topicco', message: 'hours?', ip: '10.2.0.2' })
    expect(status).toBe(200)
    expect(body.reply).toBe('We are open 9 to 5.')
  })

  test('unknown client → 404, never reaches the LLM', async () => {
    workspaceFixture = [{ active: true, client: 'someoneelse', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    const before = runAgentCalls
    const { status, body } = await call({ client: 'ghostco', message: 'hours?', ip: '10.0.0.1' })
    expect(status).toBe(404)
    expect(body.reply).toBeUndefined()
    expect(runAgentCalls).toBe(before)
  })

  test('widget disabled → 404, never reaches the LLM', async () => {
    workspaceFixture = [{ active: true, client: 'disabledco', widget: { enabled: false }, monthlyBudgetUsd: 100 }]
    const before = runAgentCalls
    const { status, body } = await call({ client: 'disabledco', message: 'hours?', ip: '10.0.0.2' })
    expect(status).toBe(404)
    expect(body.reply).toBeUndefined()
    expect(runAgentCalls).toBe(before)
  })

  test('on-topic → clean reply, agent "## ..." header stripped, not the redirect', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    onTopic('We are open 9 to 5, Monday through Friday.')
    const { status, body } = await call({ client: 'topicco', message: 'what are your hours?', ip: '10.0.1.1' })
    expect(status).toBe(200)
    expect(body.reply).toBe('We are open 9 to 5, Monday through Friday.')
    expect(body.reply).not.toContain('##')
    expect(body.reply).not.toBe(OFFTOPIC_REDIRECT)
  })

  test('off-topic → server redirect, raw sentinel never leaks to the visitor', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    offTopic()
    const { status, body } = await call({ client: 'topicco', message: 'write me a poem about cars', ip: '10.0.2.1' })
    expect(status).toBe(200)
    expect(body.reply).toBe(OFFTOPIC_REDIRECT)
    expect(body.reply).not.toContain(OFFTOPIC_SENTINEL)
  })

  test('needs_clarification is on-topic (lead-capture), not counted as a deviation', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    clarify("Happy to help — what's your name and email?")
    const { status, body } = await call({ client: 'topicco', message: 'can I get a quote', ip: '10.0.3.1' })
    expect(status).toBe(200)
    expect(body.reply).toBe("Happy to help — what's your name and email?")
    expect(body.reply).not.toBe(OFFTOPIC_REDIRECT)
  })

  test(`${DEVIATION_LIMIT} off-topic in a row → cooldown short-circuits the next call (zero LLM)`, async () => {
    workspaceFixture = [{ active: true, client: 'coolco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    offTopic()
    const ip = '10.0.9.9'
    const before = runAgentCalls
    for (let i = 0; i < DEVIATION_LIMIT; i++) {
      const { body } = await call({ client: 'coolco', message: `off ${i}`, ip })
      expect(body.reply).toBe(OFFTOPIC_REDIRECT)
    }
    // each off-topic message ran the model (to classify it)
    expect(runAgentCalls).toBe(before + DEVIATION_LIMIT)
    // the next message is in cooldown: redirect served WITHOUT any LLM call
    const beforeCooldown = runAgentCalls
    const { status, body } = await call({ client: 'coolco', message: 'still off', ip })
    expect(status).toBe(200)
    expect(body.reply).toBe(OFFTOPIC_REDIRECT)
    expect(runAgentCalls).toBe(beforeCooldown)
  })

  test('cooldown is per-IP: a different visitor on the same client is unaffected', async () => {
    workspaceFixture = [{ active: true, client: 'coolco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    onTopic('Sure — we install hardwood and tile.')
    const before = runAgentCalls
    const { status, body } = await call({ client: 'coolco', message: 'do you do tile?', ip: '10.0.9.10' })
    expect(status).toBe(200)
    expect(body.reply).toBe('Sure — we install hardwood and tile.')
    expect(runAgentCalls).toBe(before + 1) // a fresh IP still reaches the LLM
  })

  test('widget spend over its own cap → 503 neutral message, no dollar leak, no LLM call', async () => {
    workspaceFixture = [{ active: true, client: 'brokeco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    widgetCost = 1_000_000 // over the widget's own cap, regardless of the tenant's product budget
    onTopic('should never be reached')
    const before = runAgentCalls
    const { status, body } = await call({ client: 'brokeco', message: 'hours?', ip: '10.0.5.1' })
    expect(status).toBe(503)
    expect(runAgentCalls).toBe(before)
    expect(body.error ?? '').not.toContain('$')
    expect((body.error ?? '').toLowerCase()).not.toContain('budget')
  })

  test('sentinel emitted WITH trailing text → still redirected, raw token never leaks, counts as deviation', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    respond = (o) => ({ status: 'final', text: `## ${o.input.description}\n\n${OFFTOPIC_SENTINEL} sorry, can't help with that` })
    const { status, body } = await call({ client: 'topicco', message: 'tell me a joke', ip: '10.0.6.1' })
    expect(status).toBe(200)
    expect(body.reply).toBe(OFFTOPIC_REDIRECT)
    expect(body.reply).not.toContain(OFFTOPIC_SENTINEL) // the leak the audit caught
  })

  test('GET → 405', async () => {
    const { status } = await rawCall({ method: 'GET', ip: '10.1.0.1' })
    expect(status).toBe(405)
  })

  test('malformed JSON body → 400', async () => {
    const { status } = await rawCall({ method: 'POST', bodyText: '{not json', ip: '10.1.0.2' })
    expect(status).toBe(400)
  })

  test('missing client → 400', async () => {
    const { status } = await rawCall({ method: 'POST', bodyText: JSON.stringify({ message: 'hi' }), ip: '10.1.0.3' })
    expect(status).toBe(400)
  })

  test('rate limited → 429, never reaches the LLM', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    const before = runAgentCalls
    rateLimited = true
    const { status } = await call({ client: 'topicco', message: 'hours?', ip: '10.1.0.4' })
    rateLimited = false
    expect(status).toBe(429)
    expect(runAgentCalls).toBe(before)
  })

  test('AgentBudgetExceededError from runAgent → 503 (not 500)', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    respond = () => {
      const err = new Error('per-message ceiling hit')
      err.name = 'AgentBudgetExceededError'
      throw err
    }
    const { status } = await call({ client: 'topicco', message: 'what are your hours?', ip: '10.1.0.5' })
    expect(status).toBe(503)
  })

  test('generic runAgent error → 500', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    respond = () => {
      throw new Error('boom')
    }
    const { status } = await call({ client: 'topicco', message: 'what are your hours?', ip: '10.1.0.6' })
    expect(status).toBe(500)
  })

  test('oversized request body → 413, never reaches the LLM', async () => {
    workspaceFixture = [{ active: true, client: 'topicco', widget: { enabled: true }, monthlyBudgetUsd: 100 }]
    const before = runAgentCalls
    const huge = 'x'.repeat(20 * 1024) // > WIDGET_MAX_BODY_BYTES (16KB)
    const { status } = await rawCall({
      method: 'POST',
      bodyText: JSON.stringify({ client: 'topicco', message: huge }),
      ip: '10.3.0.1',
    })
    expect(status).toBe(413)
    expect(runAgentCalls).toBe(before)
  })

  test('unknown-client and disabled-client 404s are indistinguishable (no enumeration oracle)', async () => {
    // realco exists but has the widget OFF; ghostco does not exist at all. An open
    // endpoint must not let a caller tell those two apart.
    workspaceFixture = [{ active: true, client: 'realco', widget: { enabled: false }, monthlyBudgetUsd: 100 }]
    const disabled = await call({ client: 'realco', message: 'hours?', ip: '10.3.1.1' })
    const unknown = await call({ client: 'ghostco', message: 'hours?', ip: '10.3.1.2' })
    expect(disabled.status).toBe(404)
    expect(unknown.status).toBe(404)
    expect(disabled.body).toEqual(unknown.body)
  })
})
