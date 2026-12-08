import { afterEach, describe, expect, test } from 'bun:test'
import { getInstanceId } from '../src/core/coordination/instanceIdentity.js'
import { InMemorySignalBus } from '../src/core/coordination/inMemorySignalBus.js'
import { PgSignalBus } from '../src/core/coordination/pgSignalBus.js'
import {
  getSignalBus,
  isCoordinationActive,
  releaseLeasesOnShutdown,
  resetSignalBusForTests,
  type SignalBus,
} from '../src/core/coordination/signalBus.js'
import { isPostgresStorageEnabled } from '../src/core/storage/postgres/connection.js'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

describe('instanceIdentity', () => {
  test('is stable within a process', () => {
    expect(getInstanceId()).toBe(getInstanceId())
    expect(getInstanceId().length).toBeGreaterThan(0)
  })
})

describe('coordination gate + factory', () => {
  afterEach(() => {
    delete process.env.NXFLO_STATEFUL_COORDINATION
    resetSignalBusForTests()
  })

  test('disabled by default (flag off ⇒ inactive regardless of PG)', () => {
    delete process.env.NXFLO_STATEFUL_COORDINATION
    expect(isCoordinationActive()).toBe(false)
  })

  test('getSignalBus falls back to the in-memory bus when disabled', () => {
    delete process.env.NXFLO_STATEFUL_COORDINATION
    resetSignalBusForTests()
    expect(getSignalBus()).toBeInstanceOf(InMemorySignalBus)
  })
})

describe('InMemorySignalBus (single-instance / flag-off behavior)', () => {
  test('acquire is single-flight against a different owner, re-entrant for the same owner', async () => {
    const bus = new InMemorySignalBus()
    expect(await bus.acquireLease('s1', 'A', 30)).toBe(true)
    expect(await bus.acquireLease('s1', 'A', 30)).toBe(true) // same owner re-acquires (sequential turns)
    expect(await bus.acquireLease('s1', 'B', 30)).toBe(false) // different owner blocked while fresh
  })

  test('an expired lease can be taken over', async () => {
    const bus = new InMemorySignalBus()
    expect(await bus.acquireLease('s2', 'A', 0.02)).toBe(true)
    await sleep(40)
    expect(await bus.getLeaseOwner('s2')).toBeNull()
    expect(await bus.acquireLease('s2', 'B', 30)).toBe(true)
  })

  test('cancel flag is set, read on heartbeat, and cleared on re-acquire', async () => {
    const bus = new InMemorySignalBus()
    await bus.acquireLease('s3', 'A', 30)
    await bus.requestCancel('s3')
    expect((await bus.renewLeaseAndReadCancel('s3', 'A', 30)).cancelRequested).toBe(true)
    await bus.acquireLease('s3', 'A', 30) // re-acquire clears the stale cancel
    expect((await bus.renewLeaseAndReadCancel('s3', 'A', 30)).cancelRequested).toBe(false)
  })

  test('renew reports a lost lease after release', async () => {
    const bus = new InMemorySignalBus()
    await bus.acquireLease('s4', 'A', 30)
    await bus.releaseLease('s4', 'A')
    expect((await bus.renewLeaseAndReadCancel('s4', 'A', 30)).owned).toBe(false)
  })

  test('listLive reflects active leases', async () => {
    const bus = new InMemorySignalBus()
    await bus.acquireLease('live1', 'A', 30)
    const live = await bus.listLive()
    expect(live.some((l) => l.sessionId === 'live1' && l.owner === 'A')).toBe(true)
  })
})

describe('releaseLeasesOnShutdown (SIGTERM drain — guardrail #1)', () => {
  test('releases this instance’s leases so another instance can reclaim immediately', async () => {
    const bus = new InMemorySignalBus()
    await bus.acquireLease('d1', 'inst-A', 30)
    await bus.acquireLease('d2', 'inst-A', 30)

    await releaseLeasesOnShutdown(bus, ['d1', 'd2'], 'inst-A')

    expect(await bus.getLeaseOwner('d1')).toBeNull()
    expect(await bus.getLeaseOwner('d2')).toBeNull()
    // The whole point: a different instance can take over without waiting out the TTL.
    expect(await bus.acquireLease('d1', 'inst-B', 30)).toBe(true)
  })

  test('is best-effort — a failing release never throws into the drain', async () => {
    const throwingBus = {
      releaseLease: async () => {
        throw new Error('db down mid-shutdown')
      },
    } as unknown as SignalBus
    // Must resolve, not reject — shutdown must never hang on a DB blip.
    await expect(releaseLeasesOnShutdown(throwingBus, ['x', 'y'], 'inst-A')).resolves.toBeUndefined()
  })

  test('only releases leases this instance owns (owner-scoped)', async () => {
    const bus = new InMemorySignalBus()
    await bus.acquireLease('mine', 'inst-A', 30)
    await bus.acquireLease('theirs', 'inst-B', 30)

    // Draining inst-A must not touch inst-B's lease (releaseLease is owner-scoped).
    await releaseLeasesOnShutdown(bus, ['mine', 'theirs'], 'inst-A')

    expect(await bus.getLeaseOwner('mine')).toBeNull()
    expect(await bus.getLeaseOwner('theirs')).toBe('inst-B')
  })
})

// Two PgSignalBus instances sharing one Postgres simulate two Cloud Run
// instances. Skipped unless a database is configured (NXFLO_PG_DSN /
// DATABASE_URL / PGHOST+PGDATABASE). Running these also exercises migration 0017.
const hasPg = isPostgresStorageEnabled()

describe('PgSignalBus (cross-instance, requires Postgres)', () => {
  const busA = new PgSignalBus()
  const busB = new PgSignalBus()

  test.skipIf(!hasPg)('cross-instance cancel: B requests, A reads it on its heartbeat', async () => {
    const sid = `coord-${crypto.randomUUID()}`
    expect(await busA.acquireLease(sid, 'inst-A', 30)).toBe(true)
    await busB.requestCancel(sid)
    expect(await busA.renewLeaseAndReadCancel(sid, 'inst-A', 30)).toEqual({ owned: true, cancelRequested: true })
    await busA.releaseLease(sid, 'inst-A')
  })

  test.skipIf(!hasPg)('cross-instance single-flight blocks a different instance', async () => {
    const sid = `coord-${crypto.randomUUID()}`
    expect(await busA.acquireLease(sid, 'inst-A', 30)).toBe(true)
    expect(await busB.acquireLease(sid, 'inst-B', 30)).toBe(false)
    expect(await busA.getLeaseOwner(sid)).toBe('inst-A')
    await busA.releaseLease(sid, 'inst-A')
  })

  test.skipIf(!hasPg)('an expired lease is reclaimable by another instance', async () => {
    const sid = `coord-${crypto.randomUUID()}`
    expect(await busA.acquireLease(sid, 'inst-A', 0.1)).toBe(true)
    await sleep(300)
    expect(await busB.acquireLease(sid, 'inst-B', 30)).toBe(true)
    expect(await busB.getLeaseOwner(sid)).toBe('inst-B')
    await busB.releaseLease(sid, 'inst-B')
  })

  test.skipIf(!hasPg)('a fresh acquire clears a stale cancel flag', async () => {
    const sid = `coord-${crypto.randomUUID()}`
    await busA.acquireLease(sid, 'inst-A', 30)
    await busB.requestCancel(sid)
    await busA.releaseLease(sid, 'inst-A')
    await busA.acquireLease(sid, 'inst-A', 30)
    expect((await busA.renewLeaseAndReadCancel(sid, 'inst-A', 30)).cancelRequested).toBe(false)
    await busA.releaseLease(sid, 'inst-A')
  })
})
