import { describe, expect, test } from 'bun:test'
import { closePool } from '../src/core/storage/postgres/connection.js'

// closePool runs on daemon shutdown. With no PG configured (the default test
// env) no pool is ever lazily created, so it must be a safe no-op — and
// idempotent, since shutdown paths can call it more than once.
describe('closePool', () => {
  test('is a no-op (resolves, no throw) when no pool exists', async () => {
    await expect(closePool()).resolves.toBeUndefined()
  })

  test('is idempotent — a second call is still safe', async () => {
    await closePool()
    await expect(closePool()).resolves.toBeUndefined()
  })
})
