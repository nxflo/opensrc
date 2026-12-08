import { expect, test } from 'bun:test'
import { executeWorkflow } from '../src/core/workflows/runner.js'
import type { Workflow } from '../src/core/workflows/types.js'

function workflowWithExpression(expression: string): Workflow {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    client: `workflow_expr_${crypto.randomUUID()}`,
    name: 'Expression sandbox probe',
    enabled: false,
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'branch', type: 'branch', position: { x: 0, y: 120 }, data: { expression } },
    ],
    edges: [
      { id: 'e1', source: 'trigger', target: 'branch' },
    ],
    createdAt: now,
    updatedAt: now,
  }
}

test('workflow expressions evaluate safe trigger helpers', async () => {
  const run = await executeWorkflow({
    workflow: workflowWithExpression('Boolean(trigger.email || trigger.phone)'),
    trigger: 'manual',
    triggerData: { email: 'lead@example.com' },
  })

  expect(run.status).toBe('success')
  expect(run.trace?.find(step => step.nodeId === 'branch')?.handle).toBe('true')
})

test('workflow expressions cannot reach runtime globals', async () => {
  const run = await executeWorkflow({
    workflow: workflowWithExpression('process.env.PATH'),
    trigger: 'manual',
    triggerData: {},
  })

  expect(run.status).toBe('failed')
  expect(run.error).toContain('Unknown expression variable "process"')
})
