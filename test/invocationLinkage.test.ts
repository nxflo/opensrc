import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  clearAgentHooks,
  fireAgentComplete,
  fireTurnComplete,
  type AgentCompleteEvent,
} from '../src/core/agents/hooks.js'
import {
  registerDefaultAgentHooks,
  resetDefaultAgentHooksRegistered,
} from '../src/core/agents/defaultHooks.js'
import {
  listInvocations,
  resetAgentInvocationMemory,
} from '../src/core/storage/postgres/agentInvocations.js'

// PR 2 of the close-the-feedback-loop epic: AgentCompleteEvent now carries the
// dispatching sessionId, and the persistence hook threads it into
// nxflo_agent_invocations (memory fallback here — no PG in the test runner).
// This is what lets invocation telemetry join to sessions and to
// nxflo_agent_feedback.

const CLIENT = 'rentco'

function completeEvent(over: Partial<AgentCompleteEvent> = {}): AgentCompleteEvent {
  const startedAt = new Date('2026-06-12T10:00:00.000Z')
  return {
    agentType: 'researcher',
    description: 'market scan',
    sessionId: 'sess-42',
    status: 'final',
    outcomeText: 'Found three competitors.',
    costUsd: 0.04,
    turnsUsed: 2,
    client: CLIENT,
    startedAt,
    endedAt: new Date(startedAt.getTime() + 5_000),
    ...over,
  }
}

beforeEach(() => {
  // Default hooks write activity JSONL under NXFLO_HOME — point it at a temp
  // dir so test runs never touch the real ~/.nxflo.
  process.env.NXFLO_HOME = `/tmp/nxflo-test-${process.pid}`
  resetAgentInvocationMemory()
  resetDefaultAgentHooksRegistered()
  clearAgentHooks()
  registerDefaultAgentHooks()
})

afterEach(() => {
  clearAgentHooks()
  resetDefaultAgentHooksRegistered()
  delete process.env.NXFLO_HOME
})

describe('agent invocation session linkage', () => {
  test('persisted invocation row carries the dispatching sessionId', async () => {
    await fireAgentComplete(completeEvent())

    const rows = await listInvocations({ workspaceId: CLIENT })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sessionId).toBe('sess-42')
    expect(rows[0]?.agentType).toBe('researcher')
    expect(rows[0]?.status).toBe('final')
  })

  test('sessionId stays absent for non-session callers (workflow/CLI paths)', async () => {
    await fireAgentComplete(completeEvent({ sessionId: undefined }))

    const rows = await listInvocations({ workspaceId: CLIENT })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sessionId).toBeUndefined()
  })

  test('rows filter by sessionId so per-session rollups work', async () => {
    await fireAgentComplete(completeEvent({ sessionId: 'sess-a', description: 'task a' }))
    await fireAgentComplete(completeEvent({ sessionId: 'sess-b', description: 'task b' }))

    const sessionA = await listInvocations({ workspaceId: CLIENT, sessionId: 'sess-a' })
    expect(sessionA).toHaveLength(1)
    expect(sessionA[0]?.description).toBe('task a')
  })

  test('fireTurnComplete accepts a real toolCallsCount (no longer hardcoded 0)', async () => {
    // The turn-cost hook only appends JSONL; this asserts the event contract
    // accepts the threaded count without throwing (hooks are best-effort).
    await fireTurnComplete({
      sessionId: 'sess-42',
      client: CLIENT,
      model: 'claude-haiku-4-5',
      costUsd: 0.01,
      toolCallsCount: 7,
      coordinator: true,
      endedAt: new Date('2026-06-12T10:00:10.000Z'),
    })
  })
})
