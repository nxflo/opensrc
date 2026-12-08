import { createHash } from 'crypto'

export const WORKFLOW_IDEMPOTENCY_VERSION = '2026-05-13.workflow-idempotency.v1'

function stableValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(stableValue)
  if (typeof value !== 'object') return value

  const input = value as Record<string, unknown>
  const output: Record<string, unknown> = {}
  for (const key of Object.keys(input).sort()) {
    output[key] = stableValue(input[key])
  }
  return output
}

export function hashWorkflowNodeInput(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex')
}

export function createWorkflowRunIdempotencyKey(params: {
  client: string
  workflowId: string
  trigger: string
  scope: unknown
}): string {
  const scopeHash = hashWorkflowNodeInput(params.scope)
  return `${WORKFLOW_IDEMPOTENCY_VERSION}:workspace:${params.client}:workflow:${params.workflowId}:trigger:${params.trigger}:scope:${scopeHash}`
}

export function createWorkflowNodeIdempotencyKey(params: {
  runIdempotencyKey: string
  nodeId: string
  stepId: string
}): string {
  return `${params.runIdempotencyKey}:node:${params.nodeId}:step:${params.stepId}`
}
