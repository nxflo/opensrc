import { afterEach, describe, expect, test } from 'bun:test'
import { resolvePgPoolMax } from '../src/core/storage/postgres/connection.js'

// db-f1-micro has a hard ~25 connection cap (~22 usable after superuser
// reservation). The pool default × max Cloud Run instances (3) must stay under
// that. 6 × 3 = 18. This pins the default so a careless bump back to 8 (24, over
// budget) fails the suite.
describe('resolvePgPoolMax', () => {
  const orig = process.env.PGMAX
  afterEach(() => {
    if (orig === undefined) delete process.env.PGMAX
    else process.env.PGMAX = orig
  })

  test('defaults to 6 when PGMAX is unset', () => {
    delete process.env.PGMAX
    expect(resolvePgPoolMax()).toBe(6)
  })

  test('respects a valid PGMAX override (larger instance)', () => {
    process.env.PGMAX = '12'
    expect(resolvePgPoolMax()).toBe(12)
  })

  test('falls back to the default for invalid or < 1 PGMAX', () => {
    process.env.PGMAX = '0'
    expect(resolvePgPoolMax()).toBe(6)
    process.env.PGMAX = 'abc'
    expect(resolvePgPoolMax()).toBe(6)
    process.env.PGMAX = ''
    expect(resolvePgPoolMax()).toBe(6)
  })
})
