import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { evaluateTrajectory, getAgentTrajectoryNotice } from '../src/core/agents/trajectory.js'
import {
  completeAgentInvocation,
  startAgentInvocation,
  resetAgentInvocationMemory,
  type AgentInvocationRecord,
  type AgentInvocationStatus,
} from '../src/core/storage/postgres/agentInvocations.js'

// evaluateTrajectory is pure; getAgentTrajectoryNotice must FAIL OPEN on every
// path that isn't "flag on + PG on + recent failures" — it sits on the chat
// dispatch hot path and may never block or throw.

const NOW = new Date('2026-06-12T19:00:00.000Z')

function record(status: AgentInvocationStatus, i = 0): AgentInvocationRecord {
  return {
    id: `inv_${status}_${i}`,
    workspaceId: 'rentco',
    kind: 'agent',
    agentType: 'researcher',
    description: 'scan',
    promptHash: 'h',
    status,
    confirmedWrite: false,
    startedAt: NOW,
  } as AgentInvocationRecord
}

afterEach(() => {
  delete process.env.NXFLO_TRAJECTORY_ROUTING
})

describe('evaluateTrajectory (pure)', () => {
  test('no history → no warning', () => {
    expect(evaluateTrajectory([]).warning).toBeNull()
  })

  test('3 of last 5 failed → warning with counts', () => {
    const records = [
      record('failed', 1),
      record('budget_exceeded', 2),
      record('final', 3),
      record('failed', 4),
      record('final', 5),
    ]
    const result = evaluateTrajectory(records)
    expect(result.failed).toBe(3)
    expect(result.total).toBe(5)
    expect(result.warning).toContain('3 of the last 5 runs')
  })

  test('2 of 5 failed stays quiet (below threshold)', () => {
    const records = [record('failed', 1), record('failed', 2), record('final', 3), record('final', 4), record('final', 5)]
    expect(evaluateTrajectory(records).warning).toBeNull()
  })

  test('window only counts the most recent N; older failures age out', () => {
    // 5 recent successes followed by 3 old failures — quiet.
    const records = [
      ...Array.from({ length: 5 }, (_, i) => record('final', i)),
      ...Array.from({ length: 3 }, (_, i) => record('failed', 10 + i)),
    ]
    expect(evaluateTrajectory(records).warning).toBeNull()
  })

  test('running invocations are ignored, not counted as failures or successes', () => {
    const records = [
      record('running', 1),
      record('failed', 2),
      record('failed', 3),
      record('failed', 4),
    ]
    const result = evaluateTrajectory(records)
    expect(result.total).toBe(3)
    expect(result.warning).not.toBeNull()
  })

  test('threshold + window are configurable', () => {
    const records = [record('failed', 1), record('failed', 2)]
    expect(evaluateTrajectory(records, { failThreshold: 2 }).warning).not.toBeNull()
    expect(evaluateTrajectory(records, { failThreshold: 3 }).warning).toBeNull()
  })
})

describe('getAgentTrajectoryNotice (fail-open hot path)', () => {
  beforeEach(() => resetAgentInvocationMemory())

  test('flag off → null even with failure history', async () => {
    expect(await getAgentTrajectoryNotice('rentco', 'researcher')).toBeNull()
  })

  test('flag on but PG disabled → null (memory store is dev-only, not signal)', async () => {
    process.env.NXFLO_TRAJECTORY_ROUTING = '1'
    // Seed failures into the memory store to prove they're NOT consulted when
    // PG is off — fail-open means no notice rather than a half-trusted one.
    for (let i = 0; i < 5; i++) {
      const id = await startAgentInvocation({
        workspaceId: 'rentco',
        kind: 'agent',
        agentType: 'researcher',
        description: 'scan',
        prompt: 'scan',
        startedAt: NOW,
      })
      await completeAgentInvocation({ id, status: 'failed', endedAt: NOW })
    }
    expect(await getAgentTrajectoryNotice('rentco', 'researcher')).toBeNull()
  })
})
