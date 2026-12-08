import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

// assertWithinBudget gates the tenant's IN-APP agent. Public widget spend
// (workflowId 'widget-chat') must be EXCLUDED from that gate — otherwise an
// unauthenticated visitor draining the widget could push the tenant over their
// cap and lock them out of the product they pay for (the HIGH the security
// review found). Mock the cost + cap sources budget.ts reads.
// mock.module is PROCESS-GLOBAL: spread the real module, gate on `intercept`,
// and restore in afterAll (see booqableWebhook.test.ts).

const actualWorkflowCosts = { ...(await import('../src/core/storage/postgres/workflowCosts.js')) }
const actualStorage = { ...(await import('../src/core/session/storage.js')) }
const actualWorkspaces = { ...(await import('../src/core/auth/workspaces.js')) }

let intercept = true
let totalWorkflowUsd = 0 // monthlyWorkflowCostForClient — ALL workflow cost incl. widget
let widgetUsd = 0 // monthlyWidgetWorkflowCostForClient — widget-only
let capUsd: number | null = 50

mock.module('../src/core/storage/postgres/workflowCosts.js', () => ({
  ...actualWorkflowCosts,
  monthlyWorkflowCostForClient: async (c: string, m: string) =>
    intercept ? totalWorkflowUsd : actualWorkflowCosts.monthlyWorkflowCostForClient(c, m),
  monthlyWidgetWorkflowCostForClient: async (c: string, m: string) =>
    intercept ? widgetUsd : actualWorkflowCosts.monthlyWidgetWorkflowCostForClient(c, m),
}))
mock.module('../src/core/session/storage.js', () => ({
  ...actualStorage,
  listSessions: async (c: string) => (intercept ? [] : actualStorage.listSessions(c)),
}))
mock.module('../src/core/auth/workspaces.js', () => ({
  ...actualWorkspaces,
  listWorkspaces: async () =>
    intercept
      ? ([{ active: true, client: 'tenant', monthlyBudgetUsd: capUsd }] as unknown as Awaited<
          ReturnType<typeof actualWorkspaces.listWorkspaces>
        >)
      : actualWorkspaces.listWorkspaces(),
}))

const { assertWithinBudget } = await import('../src/core/session/budget.js')

afterAll(() => {
  intercept = false
  mock.module('../src/core/storage/postgres/workflowCosts.js', () => actualWorkflowCosts)
  mock.module('../src/core/session/storage.js', () => actualStorage)
  mock.module('../src/core/auth/workspaces.js', () => actualWorkspaces)
})

async function blocks(): Promise<boolean> {
  try {
    await assertWithinBudget('tenant')
    return false
  } catch {
    return true
  }
}

describe('assertWithinBudget excludes public widget spend', () => {
  beforeEach(() => {
    capUsd = 50
    totalWorkflowUsd = 0
    widgetUsd = 0
  })

  test('widget spend alone, at/over cap, does NOT block in-app (the lockout the audit found)', async () => {
    totalWorkflowUsd = 100 // every dollar is widget spend
    widgetUsd = 100
    expect(await blocks()).toBe(false) // in-app spent = 100 - 100 = 0 < $50
  })

  test('non-widget product spend over cap DOES block in-app', async () => {
    totalWorkflowUsd = 60
    widgetUsd = 0
    expect(await blocks()).toBe(true) // in-app spent = 60 ≥ $50
  })

  test('product over cap still blocks even when widget spend is also present', async () => {
    totalWorkflowUsd = 160 // $60 product + $100 widget
    widgetUsd = 100
    expect(await blocks()).toBe(true) // in-app spent = 160 - 100 = 60 ≥ $50
  })

  test('no cap configured → never blocks', async () => {
    capUsd = null
    totalWorkflowUsd = 1_000
    widgetUsd = 0
    expect(await blocks()).toBe(false)
  })
})
