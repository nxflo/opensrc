import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  buildPostmortemCommand,
  computePulseFindings,
  queuePostmortemTasks,
  tickTelemetryPulse,
  type PulseInputs,
} from '../src/core/telemetry/pulseRunner.js'
import {
  insertPulseRow,
  listPulseRows,
  markPulseRows,
  PULSE_GLOBAL_CLIENT,
  __resetPulseMemory,
} from '../src/core/storage/postgres/telemetryPulse.js'
import type { ErrorLogRow } from '../src/core/storage/postgres/errorLog.js'
import type { AgentInvocationRecord } from '../src/core/storage/postgres/agentInvocations.js'
import type { AgentFeedbackRow } from '../src/core/storage/postgres/feedback.js'

// computePulseFindings is pure (inputs in, findings out — no I/O, no clock);
// the store tests exercise the memory fallback's dedupe semantics, which is
// what makes alerts idempotent per time bucket.

const NOW = new Date('2026-06-12T18:30:00.000Z')

function errorRow(over: Partial<ErrorLogRow> = {}): ErrorLogRow {
  return {
    id: 1,
    createdAt: NOW.toISOString(),
    requestId: null,
    method: 'POST',
    route: '/api/chat',
    status: 500,
    message: 'boom',
    stack: null,
    client: null,
    workspaceTokenHash: null,
    extra: null,
    ...over,
  }
}

function invocation(over: Partial<AgentInvocationRecord> = {}): AgentInvocationRecord {
  return {
    id: `inv_${Math.random().toString(36).slice(2, 8)}`,
    workspaceId: 'rentco',
    kind: 'agent',
    agentType: 'researcher',
    description: 'scan',
    promptHash: 'h',
    status: 'failed',
    confirmedWrite: false,
    startedAt: NOW,
    ...over,
  } as AgentInvocationRecord
}

function feedback(over: Partial<AgentFeedbackRow> = {}): AgentFeedbackRow {
  return {
    client: 'rentco',
    sessionId: 's1',
    messageIndex: 0,
    rating: -1,
    comment: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  }
}

function inputs(over: Partial<PulseInputs> = {}): PulseInputs {
  return {
    now: NOW,
    errors: [],
    invocationsByClient: new Map(),
    negativeFeedbackByClient: new Map(),
    ...over,
  }
}

beforeEach(() => __resetPulseMemory())
afterEach(() => {
  delete process.env.NXFLO_TELEMETRY_PULSE
  delete process.env.NXFLO_PULSE_5XX_THRESHOLD
  delete process.env.NXFLO_AUTO_POSTMORTEM
})

describe('computePulseFindings', () => {
  test('quiet inputs produce zero findings', () => {
    expect(computePulseFindings(inputs())).toHaveLength(0)
  })

  test('5xx spike fires at the threshold, grouped by route, hour-bucketed dedupe key', () => {
    const errors = Array.from({ length: 10 }, (_, i) => errorRow({ id: i }))
    const findings = computePulseFindings(inputs({ errors }))
    expect(findings).toHaveLength(1)
    expect(findings[0]?.client).toBe(PULSE_GLOBAL_CLIENT)
    expect(findings[0]?.dedupeKey).toBe('5xx:/api/chat:2026-06-12T18')
    expect(findings[0]?.metrics.count).toBe(10)
  })

  test('9 same-route 5xx stays quiet; sub-500 statuses never count', () => {
    const nine = Array.from({ length: 9 }, (_, i) => errorRow({ id: i }))
    const fourxx = Array.from({ length: 20 }, (_, i) => errorRow({ id: 100 + i, status: 404 }))
    expect(computePulseFindings(inputs({ errors: [...nine, ...fourxx] }))).toHaveLength(0)
  })

  test('5xx threshold is env-overridable', () => {
    process.env.NXFLO_PULSE_5XX_THRESHOLD = '2'
    const findings = computePulseFindings(inputs({ errors: [errorRow({ id: 1 }), errorRow({ id: 2 })] }))
    expect(findings).toHaveLength(1)
  })

  test('agent failure streak fires per (workspace, agentType) with evidence ids', () => {
    const failures = [invocation(), invocation(), invocation()]
    const fine = [invocation({ status: 'final' }), invocation({ agentType: 'copywriter' })]
    const findings = computePulseFindings(
      inputs({ invocationsByClient: new Map([['rentco', [...failures, ...fine]]]) }),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.client).toBe('rentco')
    expect(findings[0]?.dedupeKey).toBe('agentfail:researcher:2026-06-12T18')
    expect((findings[0]?.metrics.invocationIds as string[]).length).toBe(3)
  })

  test('budget_exceeded counts toward the failure streak', () => {
    const mix = [invocation(), invocation({ status: 'budget_exceeded' }), invocation({ status: 'budget_exceeded' })]
    const findings = computePulseFindings(inputs({ invocationsByClient: new Map([['rentco', mix]]) }))
    expect(findings).toHaveLength(1)
  })

  test('negative-feedback cluster fires per workspace with day-bucketed key', () => {
    const ratings = [feedback(), feedback({ messageIndex: 1 }), feedback({ messageIndex: 2, sessionId: 's2' })]
    const findings = computePulseFindings(
      inputs({ negativeFeedbackByClient: new Map([['rentco', ratings]]) }),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.dedupeKey).toBe('negfb:2026-06-12')
    expect(findings[0]?.metrics.sessions).toEqual(['s1', 's2'])
  })
})

describe('pulse store dedupe (memory fallback)', () => {
  const row = {
    client: 'rentco',
    kind: 'alert' as const,
    dedupeKey: 'agentfail:researcher:2026-06-12T18',
    summary: '3 researcher agent failures in the last hour',
    periodStart: '2026-06-12T17:30:00.000Z',
    periodEnd: NOW.toISOString(),
  }

  test('same (client, dedupeKey) inserts once — the inserted flag is the email gate', async () => {
    const first = await insertPulseRow(row)
    const second = await insertPulseRow(row)
    expect(first.inserted).toBe(true)
    expect(second.inserted).toBe(false)
    expect(await listPulseRows({ client: 'rentco' })).toHaveLength(1)
  })

  test('same key under a different client is a separate row', async () => {
    await insertPulseRow(row)
    const other = await insertPulseRow({ ...row, client: 'othertenant' })
    expect(other.inserted).toBe(true)
  })

  test('markPulseRows transitions status', async () => {
    const { row: saved } = await insertPulseRow(row)
    const n = await markPulseRows([saved.id], 'notified')
    expect(n).toBe(1)
    expect((await listPulseRows({ status: 'notified' }))[0]?.id).toBe(saved.id)
  })

  test('list filters by kind and status', async () => {
    await insertPulseRow(row)
    await insertPulseRow({ ...row, kind: 'daily', dedupeKey: 'daily:2026-06-12' })
    expect(await listPulseRows({ kind: 'daily' })).toHaveLength(1)
    expect(await listPulseRows({ kind: 'alert', status: 'open' })).toHaveLength(1)
  })
})

describe('queuePostmortemTasks', () => {
  function streakFinding() {
    return computePulseFindings(
      inputs({ invocationsByClient: new Map([['rentco', [invocation(), invocation(), invocation()]]]) }),
    )
  }

  test('flag off → no task rows even with a failure streak', async () => {
    const tasks = await queuePostmortemTasks(streakFinding(), NOW)
    expect(tasks).toHaveLength(0)
    expect(await listPulseRows({ kind: 'postmortem_task' })).toHaveLength(0)
  })

  test('streak queues exactly one task per workspace+agentType per day', async () => {
    process.env.NXFLO_AUTO_POSTMORTEM = '1'
    const first = await queuePostmortemTasks(streakFinding(), NOW)
    const second = await queuePostmortemTasks(streakFinding(), new Date(NOW.getTime() + 60 * 60_000))
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0) // same day → deduped
    const rows = await listPulseRows({ kind: 'postmortem_task' })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.dedupeKey).toBe('postmortem:researcher:2026-06-12')
    expect(rows[0]?.metrics.evidence).toHaveLength(3)
  })

  test('non-streak findings (5xx spikes) never queue postmortems', async () => {
    process.env.NXFLO_AUTO_POSTMORTEM = '1'
    const fiveXx = computePulseFindings(inputs({ errors: Array.from({ length: 10 }, (_, i) => errorRow({ id: i })) }))
    expect(await queuePostmortemTasks(fiveXx, NOW)).toHaveLength(0)
  })

  test('buildPostmortemCommand renders a paste-able 09-postmortem invocation', async () => {
    process.env.NXFLO_AUTO_POSTMORTEM = '1'
    const [task] = await queuePostmortemTasks(streakFinding(), NOW)
    const command = buildPostmortemCommand(task!)
    expect(command).toStartWith('Run the 09-postmortem skill with inputs: ')
    const parsed = JSON.parse(command.slice('Run the 09-postmortem skill with inputs: '.length))
    expect(parsed.severity).toBe('p2')
    expect(parsed.client).toBe('rentco')
    expect(parsed.incident).toContain('researcher agent failures')
    expect(parsed.evidence_paths).toHaveLength(3)
    expect(parsed.evidence_paths[0]).toStartWith('nxflo_agent_invocations:')
  })
})

describe('tickTelemetryPulse', () => {
  test('is a no-op when the flag is off', async () => {
    const result = await tickTelemetryPulse(NOW)
    expect(result).toEqual({ findings: 0, inserted: 0, postmortemsQueued: 0, emailed: false })
    expect(await listPulseRows({})).toHaveLength(0)
  })

  test('with the flag on, a quiet platform writes only the daily synthesis row (no email)', async () => {
    process.env.NXFLO_TELEMETRY_PULSE = '1'
    const result = await tickTelemetryPulse(NOW)
    expect(result.inserted).toBe(0)
    expect(result.emailed).toBe(false)
    const daily = await listPulseRows({ kind: 'daily' })
    expect(daily).toHaveLength(1)
    expect(daily[0]?.dedupeKey).toBe('daily:2026-06-12')
  })
})
