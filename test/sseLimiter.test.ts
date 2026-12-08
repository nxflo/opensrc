import { describe, expect, test } from 'bun:test'
import {
  acquireSseSlot,
  sseSlotStats,
  SSE_PER_WORKSPACE_MAX,
  SSE_PER_INSTANCE_MAX,
} from '../src/apps/daemon/routes/sseLimiter.js'

// The module holds process-global counters; each test fully releases what it
// acquires so the suite stays order-independent.
describe('sseLimiter', () => {
  test('per-workspace cap rejects beyond SSE_PER_WORKSPACE_MAX, release frees a slot', () => {
    const leases = []
    for (let i = 0; i < SSE_PER_WORKSPACE_MAX; i++) {
      const l = acquireSseSlot('acme')
      expect(l).not.toBeNull()
      leases.push(l!)
    }
    // One past the cap → rejected.
    expect(acquireSseSlot('acme')).toBeNull()
    // Releasing one frees exactly one slot.
    leases[0].release()
    const reopened = acquireSseSlot('acme')
    expect(reopened).not.toBeNull()
    leases[1].release()
    leases[2].release()
    reopened!.release()
    expect(sseSlotStats().instanceTotal).toBe(0)
  })

  test('separate workspaces have independent budgets', () => {
    const a = acquireSseSlot('alpha')
    const b = acquireSseSlot('beta')
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(sseSlotStats().workspaces).toBe(2)
    a!.release()
    b!.release()
    expect(sseSlotStats().workspaces).toBe(0)
  })

  test('release is idempotent (abort + cancel can both fire)', () => {
    const l = acquireSseSlot('dup')!
    expect(sseSlotStats().instanceTotal).toBe(1)
    l.release()
    l.release() // second call is a no-op, must not double-decrement
    expect(sseSlotStats().instanceTotal).toBe(0)
    // A fresh acquire still works (counter wasn't driven negative).
    const again = acquireSseSlot('dup')!
    expect(again).not.toBeNull()
    again.release()
  })

  test('per-instance cap rejects across workspaces', () => {
    const leases = []
    // Fill the instance using many distinct workspaces (1 each, under per-ws cap).
    for (let i = 0; i < SSE_PER_INSTANCE_MAX; i++) {
      const l = acquireSseSlot(`ws-${i}`)
      expect(l).not.toBeNull()
      leases.push(l!)
    }
    expect(acquireSseSlot('ws-overflow')).toBeNull()
    for (const l of leases) l.release()
    expect(sseSlotStats().instanceTotal).toBe(0)
  })
})
