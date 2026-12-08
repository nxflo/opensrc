import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  createWorkflowNodeIdempotencyKey,
  createWorkflowRunIdempotencyKey,
  hashWorkflowNodeInput,
} from '../src/core/workflows/idempotency.js'
import {
  claimWorkflowNodeAttempt,
  completeWorkflowNodeAttempt,
} from '../src/core/storage/postgres/workflowNodeAttempts.js'
import { executeWorkflow } from '../src/core/workflows/runner.js'
import type { Workflow } from '../src/core/workflows/types.js'

let testRoot = ''

beforeAll(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'nxflo-workflow-idempotency-'))
  process.env.NXFLO_HOME = testRoot
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
})

afterAll(async () => {
  if (testRoot) await rm(testRoot, { recursive: true, force: true })
  delete process.env.NXFLO_HOME
  delete process.env.NXFLO_DISABLE_AUTOMIGRATE_FS
})

function attemptInput(idempotencyKey: string, inputHash: string) {
  return {
    client: 'workflow-idempotency-test',
    workflowId: 'workflow-1',
    runId: 'run-1',
    nodeId: 'node-1',
    nodeType: 'tool',
    idempotencyKey,
    inputHash,
    risk: 'workspace_write',
    toolName: 'save_campaign',
  }
}

describe('workflow idempotency', () => {
  test('stable input hash ignores object key order', () => {
    expect(hashWorkflowNodeInput({ b: 2, a: 1 })).toBe(hashWorkflowNodeInput({ a: 1, b: 2 }))
  })

  test('completed node attempts are reused for the same key and input hash', async () => {
    const runKey = createWorkflowRunIdempotencyKey({
      client: 'workflow-idempotency-test',
      workflowId: 'workflow-1',
      trigger: 'manual',
      scope: { runId: crypto.randomUUID() },
    })
    const nodeKey = createWorkflowNodeIdempotencyKey({
      runIdempotencyKey: runKey,
      nodeId: 'node-1',
      stepId: 'node-1-1',
    })
    const inputHash = hashWorkflowNodeInput({ name: 'Launch', content: 'Hello' })

    const first = await claimWorkflowNodeAttempt(attemptInput(nodeKey, inputHash))
    expect(first.shouldExecute).toBe(true)

    await completeWorkflowNodeAttempt(nodeKey, {
      status: 'success',
      output: { kind: 'continue', output: { saved: true } },
    })

    const second = await claimWorkflowNodeAttempt(attemptInput(nodeKey, inputHash))
    expect(second.shouldExecute).toBe(false)
    expect(second.record.status).toBe('success')
    expect(second.record.output).toEqual({ kind: 'continue', output: { saved: true } })
  })

  test('workflow retry can reuse the original run idempotency key', async () => {
    const now = new Date().toISOString()
    const workflow: Workflow = {
      id: crypto.randomUUID(),
      client: `workflow-idempotency-${crypto.randomUUID()}`,
      name: 'Retry probe',
      enabled: true,
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        {
          id: 'save',
          type: 'tool',
          position: { x: 0, y: 120 },
          data: {
            tool: 'save_campaign',
            input: {
              name: 'Retry probe',
              type: 'brief',
              content: 'Idempotent workflow retry probe',
            },
          },
        },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'save' }],
      createdAt: now,
      updatedAt: now,
    }

    const first = await executeWorkflow({
      workflow,
      trigger: 'manual',
      triggerData: {},
      allowWorkspaceWrites: true,
    })
    expect(first.status).toBe('success')
    expect(first.idempotencyKey).toBeTruthy()

    const retry = await executeWorkflow({
      workflow,
      trigger: 'manual',
      triggerData: {},
      allowWorkspaceWrites: true,
      idempotencyKey: first.idempotencyKey,
    })
    expect(retry.status).toBe('success')
    expect(retry.idempotencyKey).toBe(first.idempotencyKey)
    expect(retry.trace?.some(step => step.nodeId === 'save' && step.reusedIdempotencyResult)).toBe(true)
  })
})
