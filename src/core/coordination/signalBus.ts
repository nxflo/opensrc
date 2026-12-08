import { isStatefulCoordinationEnabled } from '../../shared/config/featureFlags.js'
import { isPostgresStorageEnabled } from '../storage/postgres/connection.js'
import { InMemorySignalBus } from './inMemorySignalBus.js'
import { PgSignalBus } from './pgSignalBus.js'

/**
 * Cross-instance live-session coordination.
 *
 * The daemon runs as N disposable Cloud Run instances. Durable session history
 * already lives in Postgres, so any instance can rehydrate any session — what's
 * missing is the coordination layer: who currently owns a live run, a
 * single-flight lock so two instances don't run the same turn, and a way to
 * cancel a stream running on a *different* instance.
 *
 * Cancellation is the subtle one. It is idempotent and edge-triggered toward a
 * terminal state, so the robust mechanism is a durable flag the owning
 * instance POLLS (it tolerates dropped messages), not push pub/sub (at-most-once,
 * loses the message exactly when a worker is mid-chunk). So this interface is
 * poll-based: `requestCancel` sets a durable flag; the owner reads it on its
 * heartbeat via `renewLeaseAndReadCancel`. A future Redis implementation can add
 * a pub/sub wake-up as a pure latency optimization — the poll stays the truth.
 *
 * Every method is best-effort: implementations must never throw into the caller
 * (a DB blip must not break chat). TTLs are the backstop for anything missed.
 */
export interface LeaseRenewResult {
  /** False if this instance no longer owns the lease (it expired / was reclaimed). */
  owned: boolean
  /** True if an interrupt was requested for this session from any instance. */
  cancelRequested: boolean
}

export interface LivePresence {
  sessionId: string
  owner: string
  expiresAt: string
}

/**
 * Lease TTL. Must comfortably exceed the heartbeat interval (the owning
 * instance renews every COORD_POLL_INTERVAL_MS) so a brief event-loop stall
 * doesn't drop the lease mid-turn. Also bounds crash recovery: if an instance
 * dies ungracefully, another instance can take over the session after at most
 * this long.
 */
export const LEASE_TTL_SECONDS = 30
/** Heartbeat + cancel-poll cadence ⇒ worst-case cross-instance interrupt latency. */
export const COORD_POLL_INTERVAL_MS = 2000

/** Coordination is active only when the flag is on AND Postgres is available. */
export function isCoordinationActive(): boolean {
  return isStatefulCoordinationEnabled() && isPostgresStorageEnabled()
}

export interface SignalBus {
  /**
   * Acquire the session lease for a turn — the cross-instance single-flight
   * gate. Succeeds unless a DIFFERENT instance holds a fresh (non-expired)
   * lease (the genuine "two instances racing the same session" / reconnect-to-
   * a-different-instance case). The same instance always re-acquires its own
   * lease, so rapid sequential turns never spuriously collide. On success,
   * claims ownership and clears any stale cancel flag. Returns false ⇒ another
   * instance owns this live session ⇒ caller sends session_busy.
   */
  acquireLease(sessionId: string, owner: string, ttlSeconds: number): Promise<boolean>
  /** Heartbeat + cancel poll in one round-trip. `owned:false` ⇒ lost the lease. */
  renewLeaseAndReadCancel(sessionId: string, owner: string, ttlSeconds: number): Promise<LeaseRenewResult>
  /** Request that whichever instance owns this session aborts its stream. Idempotent. */
  requestCancel(sessionId: string): Promise<void>
  releaseLease(sessionId: string, owner: string): Promise<void>
  getLeaseOwner(sessionId: string): Promise<string | null>
  /** Presence — sessions currently leased (an active turn) somewhere in the fleet. */
  listLive(): Promise<LivePresence[]>
}

let bus: SignalBus | null = null

/**
 * The single swap seam. Coordination is active only when the flag is on AND
 * Postgres is available; otherwise we fall back to the in-memory bus, which
 * reproduces today's single-instance, local-only behavior exactly.
 *
 * To add Redis later: construct a RedisSignalBus here behind a wiring constant.
 * No call site changes.
 */
export function getSignalBus(): SignalBus {
  if (bus) return bus
  bus =
    isStatefulCoordinationEnabled() && isPostgresStorageEnabled()
      ? new PgSignalBus()
      : new InMemorySignalBus()
  return bus
}

/** Test helper — forces the next getSignalBus() to re-evaluate the flag/env. */
export function resetSignalBusForTests(): void {
  bus = null
}

/**
 * Proactively release every lease this instance owns for the given sessions —
 * called on SIGTERM/SIGINT drain. Cloud Run gives an instance ~10s between
 * SIGTERM and SIGKILL on scale-in/deploy; without this, a session this instance
 * was serving stays leased until its TTL ({@link LEASE_TTL_SECONDS}) expires,
 * blocking another instance from picking it up that whole time. Releasing up
 * front collapses that window to ~0.
 *
 * Best-effort by contract: a failed release is swallowed and falls back to TTL
 * expiry, so a DB blip during shutdown never wedges the drain. Safe to run
 * alongside the per-turn `finally` release in runAgentTurn — `releaseLease` is
 * an idempotent DELETE.
 */
export async function releaseLeasesOnShutdown(
  bus: SignalBus,
  sessionIds: string[],
  owner: string,
): Promise<void> {
  await Promise.all(sessionIds.map((id) => bus.releaseLease(id, owner).catch(() => {})))
}
