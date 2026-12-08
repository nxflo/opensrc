/**
 * Per-instance + per-workspace cap on concurrent SSE streams.
 *
 * Each open SSE connection holds one of the Cloud Run instance's
 * request-concurrency slots for its entire lifetime (concurrency=20 × max 3
 * instances = 60 total) AND keeps polling the scarce db-f1-micro pool. Without
 * a cap, a handful of abandoned dashboard tabs can starve transactional traffic
 * and exhaust connections while doing no useful work. This is a process-local
 * counter (per Cloud Run instance) — a backpressure layer, not a distributed
 * quota.
 */

export const SSE_PER_WORKSPACE_MAX = 3
export const SSE_PER_INSTANCE_MAX = 30

const perWorkspace = new Map<string, number>()
let instanceTotal = 0

export interface SseLease {
  /** Release the slot. Idempotent — safe to call from both the abort handler
   *  and the ReadableStream cancel() callback. */
  release(): void
}

/**
 * Try to reserve a stream slot for `client`. Returns a lease whose release()
 * must be called exactly once on teardown, or `null` if a cap is hit (the
 * caller should respond 429 and not open a stream).
 */
export function acquireSseSlot(client: string): SseLease | null {
  if (instanceTotal >= SSE_PER_INSTANCE_MAX) return null
  const current = perWorkspace.get(client) ?? 0
  if (current >= SSE_PER_WORKSPACE_MAX) return null

  perWorkspace.set(client, current + 1)
  instanceTotal += 1

  let released = false
  return {
    release() {
      if (released) return
      released = true
      instanceTotal -= 1
      const next = (perWorkspace.get(client) ?? 1) - 1
      if (next <= 0) perWorkspace.delete(client)
      else perWorkspace.set(client, next)
    },
  }
}

/** Test/diagnostic seam — current occupancy snapshot. */
export function sseSlotStats(): { instanceTotal: number; workspaces: number } {
  return { instanceTotal, workspaces: perWorkspace.size }
}
