import { describe, expect, test } from 'bun:test'
import { AgentPool } from '../src/core/teams/agentPool.js'

describe('AgentPool', () => {
  test('runs tasks up to concurrency limit', async () => {
    const pool = new AgentPool(2)
    const order: string[] = []

    const delay = (ms: number) => new Promise(r => setTimeout(r, ms))

    const p1 = pool.run(async () => { order.push('start-1'); await delay(50); order.push('end-1') })
    const p2 = pool.run(async () => { order.push('start-2'); await delay(50); order.push('end-2') })
    const p3 = pool.run(async () => { order.push('start-3'); await delay(10); order.push('end-3') })

    expect(pool.activeCount).toBe(2)
    expect(pool.queuedCount).toBe(1)

    await Promise.all([p1, p2, p3])
    expect(order).toContain('start-1')
    expect(order).toContain('start-2')
    expect(order).toContain('start-3')
  })

  test('releases slot on error', async () => {
    const pool = new AgentPool(1)
    try {
      await pool.run(async () => { throw new Error('fail') })
    } catch { /* expected */ }
    expect(pool.activeCount).toBe(0)
    const result = await pool.run(async () => 'ok')
    expect(result).toBe('ok')
  })

  test('drain rejects queued waiters', async () => {
    const pool = new AgentPool(1)
    const delay = (ms: number) => new Promise(r => setTimeout(r, ms))

    // Fill the pool
    const p1 = pool.run(async () => { await delay(100) })
    // This will queue — catch immediately so drain doesn't cause unhandled rejection
    const p2 = pool.run(async () => 'should not run').catch(e => e as Error)

    // Drain — p2 should reject
    pool.drain()

    await p1
    const err = await p2
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('drained')
  })

  test('drain prevents new acquisitions', async () => {
    const pool = new AgentPool(1)
    pool.drain()
    await expect(pool.run(async () => 'nope')).rejects.toThrow('drained')
  })

  test('reset allows new work after drain', async () => {
    const pool = new AgentPool(1)
    pool.drain()
    pool.reset()
    const result = await pool.run(async () => 'ok')
    expect(result).toBe('ok')
  })
})
