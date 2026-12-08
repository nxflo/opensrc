import { describe, expect, test } from 'bun:test'
import {
  cancelActiveWorkflowRun,
  isRetryableWorkflowError,
  readNodeRetryAttempts,
  registerActiveWorkflowRun,
} from '../src/core/workflows/durability.js'
import { executeWorkflow } from '../src/core/workflows/runner.js'
import type { Workflow } from '../src/core/workflows/types.js'

function manualWorkflow(): Workflow {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    client: `workflow-durability-${crypto.randomUUID()}`,
    name: 'Durability probe',
    enabled: true,
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ],
    edges: [],
    createdAt: now,
    updatedAt: now,
  }
}

describe('workflow durability', () => {
  test('already-aborted signals cancel active workflow runs', async () => {
    const signal = new AbortController()
    signal.abort()

    const run = await executeWorkflow({
      workflow: manualWorkflow(),
      trigger: 'manual',
      triggerData: {},
      signal: signal.signal,
    })

    expect(run.status).toBe('cancelled')
    expect(run.error).toContain('cancelled')
  })

  test('active run registry exposes process-local cancellation', () => {
    const active = registerActiveWorkflowRun('durability-client', 'run-1')
    expect(active.signal.aborted).toBe(false)
    expect(cancelActiveWorkflowRun('durability-client', 'run-1')).toBe(true)
    expect(active.signal.aborted).toBe(true)
    active.release()
    expect(cancelActiveWorkflowRun('durability-client', 'run-1')).toBe(false)
  })

  test('retry helpers cap retries and avoid non-transient errors', () => {
    expect(readNodeRetryAttempts(99)).toBe(3)
    expect(isRetryableWorkflowError(new Error('HTTP 503 temporarily unavailable'))).toBe(true)
    expect(isRetryableWorkflowError(new Error('Invalid tool input'))).toBe(false)
  })
})
