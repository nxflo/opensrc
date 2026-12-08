import { afterEach, describe, expect, test } from 'bun:test'
import {
  consumeOracleWriteApproval,
  hasActiveOracleWriteApproval,
  recordOracleWriteApproval,
} from '../src/apps/daemon/oracleApprovals.js'

// oracleApprovals.ts reads wall-clock via Date.now() throughout (the exported
// API never threads an injectable clock — only the internal prune() takes an
// optional `now`). So, mirroring test/toolApprovals.test.ts, we monkeypatch
// Date.now to drive TTL behavior deterministically rather than waiting 60s of
// real time. The module also keeps a single process-wide Map keyed by
// sessionId with no reset helper, so each test uses a distinct sessionId to
// avoid cross-test state bleed.
const realDateNow = Date.now

afterEach(() => {
  Date.now = realDateNow
})

function setNow(timestamp: number): void {
  Date.now = () => timestamp
}

const ORACLE_APPROVAL_TTL_MS = 60_000

describe('oracle write approvals', () => {
  test('record then consume happy path', () => {
    const sessionId = 'oracle-happy-path'
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'yes proceed')

    // Diagnostic view sees an active approval before consumption.
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)

    // Matching dispatch consumes it.
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(true)
  })

  test('single-use: a second consume after a successful one fails', () => {
    const sessionId = 'oracle-single-use'
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'confirmed')

    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(true)
    // Second consume of the same approval must fail (consumed flag set).
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(false)
    // And the diagnostic helper agrees it is no longer active.
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(false)
  })

  test('TTL expiry: an approval older than 60s cannot be consumed', () => {
    const issuedAt = Date.parse('2026-05-26T12:00:00.000Z')
    setNow(issuedAt)

    const sessionId = 'oracle-ttl-expiry'
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'send it')
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)

    // Advance the clock 1ms past the 60s TTL.
    setNow(issuedAt + ORACLE_APPROVAL_TTL_MS + 1)

    expect(hasActiveOracleWriteApproval(sessionId)).toBe(false)
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(false)
  })

  test('TTL boundary: an approval at exactly the expiry instant is still valid', () => {
    const issuedAt = Date.parse('2026-05-26T12:00:00.000Z')
    setNow(issuedAt)

    const sessionId = 'oracle-ttl-boundary'
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'go ahead')

    // consume uses `Date.now() > expiresAt`, so the exact expiry instant
    // (now === expiresAt) is still inside the window.
    setNow(issuedAt + ORACLE_APPROVAL_TTL_MS)

    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(true)
  })

  test('intendedAgentType MISMATCH: approval bound to X is not consumed by a dispatch to Y (PR #154 task-binding guard)', () => {
    const sessionId = 'oracle-task-binding'
    // Oracle approved a write intended for ops_engineer.
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'yes')

    // A dispatch to a DIFFERENT specialist must NOT consume the approval —
    // this is the prompt-injection redirect (approve task X, dispatch task Y)
    // that PR #154's task-binding closes.
    expect(consumeOracleWriteApproval(sessionId, 'media_buyer')).toBe(false)

    // Crucially the approval is NOT burned by the mismatched attempt — it
    // remains usable for a later legitimate dispatch to the bound specialist.
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(true)
    // ...and only then is it single-use spent.
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(false)
  })

  test('legacy approval with no intendedAgentType matches any dispatch', () => {
    const sessionId = 'oracle-legacy-unbound'
    // No intendedAgentType — backward-compat path: binding is sessionId + TTL
    // + single-use only.
    recordOracleWriteApproval(sessionId)

    expect(consumeOracleWriteApproval(sessionId, 'media_buyer')).toBe(true)
  })

  test('empty sessionId is rejected on record and consume', () => {
    recordOracleWriteApproval('', 'ops_engineer', 'yes')
    expect(hasActiveOracleWriteApproval('')).toBe(false)
    expect(consumeOracleWriteApproval('', 'ops_engineer')).toBe(false)
  })

  test('re-recording within the TTL extends the approval (idempotent overwrite)', () => {
    const issuedAt = Date.parse('2026-05-26T12:00:00.000Z')
    setNow(issuedAt)

    const sessionId = 'oracle-re-record'
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'first')

    // Advance 59s — still active — then re-record, which resets expiry.
    setNow(issuedAt + 59_000)
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)
    recordOracleWriteApproval(sessionId, 'ops_engineer', 'second')

    // 2s later: would be expired against the FIRST record, but the second
    // record pushed expiry to issuedAt + 59s + 60s.
    setNow(issuedAt + 61_000)
    expect(hasActiveOracleWriteApproval(sessionId)).toBe(true)
    expect(consumeOracleWriteApproval(sessionId, 'ops_engineer')).toBe(true)
  })
})
