import { afterEach, describe, expect, test } from 'bun:test'
import {
  getFeatureFlagSnapshot,
  isLegacyWorkspaceTokenExchangeEnabled,
  isOneTimeInviteLinksEnabled,
} from '../src/shared/config/featureFlags.js'
import { evaluateWorkflowNodePolicy } from '../src/core/workflows/policy.js'
import type { WorkflowNode } from '../src/core/workflows/types.js'

const FLAG_ENV = [
  'NXFLO_WORKFLOW_POLICY_ENFORCEMENT',
  'NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION',
  'NXFLO_ONE_TIME_INVITES',
  'NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE',
] as const

const originalEnv = new Map<string, string | undefined>(
  FLAG_ENV.map((key) => [key, process.env[key]]),
)

afterEach(() => {
  for (const key of FLAG_ENV) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function toolNode(tool: string): WorkflowNode {
  return {
    id: tool,
    type: 'tool',
    position: { x: 0, y: 0 },
    data: { tool, input: {} },
  }
}

describe('feature flags', () => {
  test('defaults preserve the safety rollout posture', () => {
    for (const key of FLAG_ENV) delete process.env[key]
    const flags = getFeatureFlagSnapshot()

    expect(flags.workflowPolicyEnforcement.enabled).toBe(true)
    expect(flags.workflowWorkspaceWriteConfirmation.enabled).toBe(true)
    expect(isOneTimeInviteLinksEnabled()).toBe(true)
    expect(isLegacyWorkspaceTokenExchangeEnabled()).toBe(true)
  })

  test('workflow policy enforcement can be rolled back explicitly', () => {
    process.env.NXFLO_WORKFLOW_POLICY_ENFORCEMENT = '0'

    const policy = evaluateWorkflowNodePolicy(toolNode('webhook_send'), { trigger: 'schedule' })

    expect(policy.risk).toBe('external_write')
    expect(policy.allowed).toBe(true)
  })

  test('manual workspace-write confirmation can be relaxed independently', () => {
    process.env.NXFLO_WORKFLOW_POLICY_ENFORCEMENT = '1'
    process.env.NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION = '0'

    const policy = evaluateWorkflowNodePolicy(toolNode('save_campaign'), { trigger: 'manual' })

    expect(policy.risk).toBe('workspace_write')
    expect(policy.allowed).toBe(true)
  })

  test('legacy workspace-token exchange can be disabled', () => {
    process.env.NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE = 'false'

    expect(isLegacyWorkspaceTokenExchangeEnabled()).toBe(false)
  })
})
