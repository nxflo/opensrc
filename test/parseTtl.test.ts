/**
 * Regression tests for the parseTtl env-fallback bug fixed in PR #63.
 *
 * History: prior implementation used `Number(raw ?? '')` which became
 * `Number('') === 0` when an env var was unset. That is finite, so the
 * !isFinite guard didn't catch it, and every TTL silently bottomed out
 * at `min` in production:
 *   - access tokens: 60s instead of 30min
 *   - refresh tokens: 5min instead of 14 days
 *
 * The fix rejects undefined/null/empty-string explicitly BEFORE calling
 * Number(). These tests pin that contract so a future "cleanup" can't
 * reintroduce the bug.
 */
import { describe, expect, test } from 'bun:test'
import { parseTtl } from '../src/core/auth/sessionTokens.js'

const FALLBACK = 30 * 60 * 1000      // 30 min
const MIN      = 60 * 1000           // 60 s
const MAX      = 24 * 60 * 60 * 1000 // 24 h

describe('parseTtl', () => {
  test('undefined env var → fallback (regression for PR #63)', () => {
    expect(parseTtl(undefined, FALLBACK, MIN, MAX)).toBe(FALLBACK)
  })

  test('empty string env var → fallback', () => {
    expect(parseTtl('', FALLBACK, MIN, MAX)).toBe(FALLBACK)
  })

  test('whitespace-only env var → fallback', () => {
    expect(parseTtl('   ', FALLBACK, MIN, MAX)).toBe(FALLBACK)
  })

  test('non-numeric env var → fallback', () => {
    expect(parseTtl('abc', FALLBACK, MIN, MAX)).toBe(FALLBACK)
    expect(parseTtl('30min', FALLBACK, MIN, MAX)).toBe(FALLBACK)
  })

  test('value below min clamps to min', () => {
    expect(parseTtl('30', FALLBACK, MIN, MAX)).toBe(MIN)
    expect(parseTtl('0', FALLBACK, MIN, MAX)).toBe(MIN)
  })

  test('value above max clamps to max', () => {
    expect(parseTtl('999999999999', FALLBACK, MIN, MAX)).toBe(MAX)
  })

  test('valid value in range returns floor(value)', () => {
    expect(parseTtl('900000', FALLBACK, MIN, MAX)).toBe(900000)
    expect(parseTtl('900000.7', FALLBACK, MIN, MAX)).toBe(900000)
  })

  test('negative numbers clamp to min', () => {
    expect(parseTtl('-5', FALLBACK, MIN, MAX)).toBe(MIN)
  })
})
