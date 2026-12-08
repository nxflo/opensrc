import { describe, expect, test } from 'bun:test'
import { monthlyCostForClient } from '../src/core/session/budget.js'
import {
  monthlyWorkflowCostForClient,
  recordWorkflowCostEntry,
} from '../src/core/storage/postgres/workflowCosts.js'

function currentMonthKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

describe('workflow cost ledger', () => {
  test('workflow agent costs participate in monthly workspace spend', async () => {
    const client = `workflow_cost_${crypto.randomUUID()}`
    const monthKey = currentMonthKey()

    await recordWorkflowCostEntry({
      client,
      workflowId: 'wf-cost',
      runId: 'run-cost',
      nodeId: 'agent',
      model: 'claude-3-5-haiku',
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.125,
    })

    expect(await monthlyWorkflowCostForClient(client, monthKey)).toBe(0.125)
    expect(await monthlyCostForClient(client)).toBe(0.125)
  })
})
