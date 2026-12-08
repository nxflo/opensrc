import type { LeaseRenewResult, LivePresence, SignalBus } from './signalBus.js'

interface LocalLease {
  owner: string
  cancelRequested: boolean
  expiresAt: number
}

/**
 * Single-process coordination. Used when the flag is OFF or Postgres is
 * unavailable. There is only one instance, so ownership is trivially "us", the
 * cross-instance cancel path never fires (the local interruptSession fast path
 * handles every interrupt), and acquireLease — which only blocks a fresh lease
 * held by a DIFFERENT owner — always succeeds. The bus is a faithful no-op that
 * reproduces today's single-instance behavior exactly.
 *
 * JS is single-threaded, so the check-and-set sequences below are atomic within
 * a tick — no lock primitive needed.
 */
export class InMemorySignalBus implements SignalBus {
  private leases = new Map<string, LocalLease>()

  async acquireLease(sessionId: string, owner: string, ttlSeconds: number): Promise<boolean> {
    const existing = this.leases.get(sessionId)
    if (existing && existing.owner !== owner && existing.expiresAt > Date.now()) return false
    this.leases.set(sessionId, { owner, cancelRequested: false, expiresAt: Date.now() + ttlSeconds * 1000 })
    return true
  }

  async renewLeaseAndReadCancel(sessionId: string, owner: string, ttlSeconds: number): Promise<LeaseRenewResult> {
    const lease = this.leases.get(sessionId)
    if (!lease || lease.owner !== owner) return { owned: false, cancelRequested: false }
    lease.expiresAt = Date.now() + ttlSeconds * 1000
    return { owned: true, cancelRequested: lease.cancelRequested }
  }

  async requestCancel(sessionId: string): Promise<void> {
    const lease = this.leases.get(sessionId)
    if (lease) lease.cancelRequested = true
  }

  async releaseLease(sessionId: string, owner: string): Promise<void> {
    const lease = this.leases.get(sessionId)
    if (lease && lease.owner === owner) this.leases.delete(sessionId)
  }

  async getLeaseOwner(sessionId: string): Promise<string | null> {
    const lease = this.leases.get(sessionId)
    if (!lease || lease.expiresAt <= Date.now()) return null
    return lease.owner
  }

  async listLive(): Promise<LivePresence[]> {
    const now = Date.now()
    const live: LivePresence[] = []
    for (const [sessionId, lease] of this.leases) {
      if (lease.expiresAt > now) {
        live.push({ sessionId, owner: lease.owner, expiresAt: new Date(lease.expiresAt).toISOString() })
      }
    }
    return live
  }
}
