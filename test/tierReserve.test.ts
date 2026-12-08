/**
 * Smoke tests for the tier reservation shim. Exercises the fail-open paths
 * (PG disabled) and the shape of the reservation outcome. Full concurrency
 * testing requires a live Postgres and is covered by the integration script
 * `scripts/tier-concurrency-smoke.ts`.
 */
import { expect, test, beforeEach, afterEach } from 'bun:test'
import { reserveSkillInvocation, settleSkillInvocation } from '../src/core/pricing/tierCheck.js'

const saved = {
  NXFLO_PG_DSN: process.env.NXFLO_PG_DSN,
  DATABASE_URL: process.env.DATABASE_URL,
  PGHOST: process.env.PGHOST,
  PGDATABASE: process.env.PGDATABASE,
}

beforeEach(() => {
  // Force PG disabled — isPostgresStorageEnabled checks these four env vars,
  // so clearing all of them puts the shim into its fail-open no-op branch.
  delete process.env.NXFLO_PG_DSN
  delete process.env.DATABASE_URL
  delete process.env.PGHOST
  delete process.env.PGDATABASE
})

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

test('reserveSkillInvocation fails open when PG storage is disabled', async () => {
  const result = await reserveSkillInvocation({
    workspaceToken: 'ws_test',
    modelName: 'anthropic/claude-haiku-4.5',
    skillId: '01-research',
  })
  expect(result.allowed).toBe(true)
  if (result.allowed) {
    expect(result.invocationId).toBeNull()
  }
})

test('settleSkillInvocation is a no-op with null invocationId', async () => {
  await settleSkillInvocation({
    invocationId: null,
    outcome: 'success',
    turnsUsed: 1,
  })
  expect(true).toBe(true)
})

test('settleSkillInvocation is a no-op when PG storage is disabled', async () => {
  await settleSkillInvocation({
    invocationId: 42,
    outcome: 'error',
    turnsUsed: 0,
    failureReason: 'test',
  })
  expect(true).toBe(true)
})
