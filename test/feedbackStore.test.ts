import { beforeEach, describe, expect, test } from 'bun:test'
import {
  upsertFeedback,
  listFeedback,
  __resetFeedbackMemory,
} from '../src/core/storage/postgres/feedback.js'

// Exercises the in-memory fallback (no PG env in the test runner), which
// mirrors the PG semantics that matter: upsert-on-conflict so a user can
// change their vote, bounded comments, and list filtering.

const CLIENT = 'rentco'

beforeEach(() => __resetFeedbackMemory())

describe('upsertFeedback', () => {
  test('first vote inserts; re-vote updates in place', async () => {
    const first = await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 3, rating: 1 })
    expect(first.inserted).toBe(true)
    expect(first.row.rating).toBe(1)

    const changed = await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 3, rating: -1 })
    expect(changed.inserted).toBe(false)
    expect(changed.row.rating).toBe(-1)
    expect(changed.row.createdAt).toBe(first.row.createdAt)

    const rows = await listFeedback(CLIENT)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.rating).toBe(-1)
  })

  test('distinct message indexes are distinct rows', async () => {
    await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 1, rating: 1 })
    await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 2, rating: -1 })
    expect(await listFeedback(CLIENT)).toHaveLength(2)
  })

  test('comment is trimmed, bounded to 2000 chars, and empty becomes null', async () => {
    const long = await upsertFeedback(CLIENT, {
      sessionId: 's1', messageIndex: 1, rating: -1, comment: `  ${'x'.repeat(3000)}  `,
    })
    expect(long.row.comment).toHaveLength(2000)

    const blank = await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 2, rating: 1, comment: '   ' })
    expect(blank.row.comment).toBeNull()
  })

  test('client key is normalized so lookups are case/whitespace-insensitive', async () => {
    await upsertFeedback('  RentCo  ', { sessionId: 's1', messageIndex: 1, rating: 1 })
    expect(await listFeedback(CLIENT)).toHaveLength(1)
  })
})

describe('listFeedback', () => {
  test('filters by sessionId and rating; respects limit', async () => {
    await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 1, rating: 1 })
    await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 2, rating: -1 })
    await upsertFeedback(CLIENT, { sessionId: 's2', messageIndex: 1, rating: -1 })

    expect(await listFeedback(CLIENT, { sessionId: 's1' })).toHaveLength(2)
    expect(await listFeedback(CLIENT, { rating: -1 })).toHaveLength(2)
    expect(await listFeedback(CLIENT, { sessionId: 's1', rating: -1 })).toHaveLength(1)
    expect(await listFeedback(CLIENT, { limit: 1 })).toHaveLength(1)
  })

  test('does not leak rows across workspaces', async () => {
    await upsertFeedback(CLIENT, { sessionId: 's1', messageIndex: 1, rating: 1 })
    await upsertFeedback('othertenant', { sessionId: 's1', messageIndex: 1, rating: -1 })
    const rows = await listFeedback(CLIENT)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.rating).toBe(1)
  })
})
