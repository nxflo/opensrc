import { withDbClient } from '../storage/postgres/connection.js'
import type { LeaseRenewResult, LivePresence, SignalBus } from './signalBus.js'

/**
 * Postgres-backed cross-instance coordination.
 *
 * Every method is a SHORT pooled query — no long-lived/held connection. This is
 * deliberate: a held idle connection on Cloud SQL (esp. db-f1-micro over the
 * /cloudsql unix socket) is silently killed, leaks zombie slots toward the ~25
 * cap, and LISTEN/NOTIFY has been observed to stop delivering with no error.
 * Polling short queries sidesteps that entire failure class.
 *
 * FAIL-OPEN: a coordination query that errors must never break chat. On error
 * we log and return the safe default that lets the turn proceed (assume we
 * acquired the lease, assume not cancelled). The worst case of a transient
 * failure is a brief loss of cross-instance protection, never a broken user
 * turn. TTLs are the backstop for anything leaked.
 */
export class PgSignalBus implements SignalBus {
  async acquireLease(sessionId: string, owner: string, ttlSeconds: number): Promise<boolean> {
    try {
      return await withDbClient(async (db) => {
        // Cross-instance single-flight: the conditional UPDATE fires when the
        // existing lease has expired OR is already ours. A fresh lease owned by
        // a DIFFERENT instance blocks acquisition ⇒ caller sends session_busy.
        // Re-acquiring our own lease keeps rapid sequential same-instance turns
        // from colliding (the prior turn's release may not have landed yet).
        const { rows } = await db.query<{ owner_instance: string }>(
          `INSERT INTO nxflo_session_leases (session_id, owner_instance, cancel_requested, leased_at, expires_at)
           VALUES ($1, $2, FALSE, NOW(), NOW() + ($3 * interval '1 second'))
           ON CONFLICT (session_id) DO UPDATE
             SET owner_instance = EXCLUDED.owner_instance,
                 cancel_requested = FALSE,
                 leased_at = NOW(),
                 expires_at = EXCLUDED.expires_at
           WHERE nxflo_session_leases.expires_at < NOW()
              OR nxflo_session_leases.owner_instance = EXCLUDED.owner_instance
           RETURNING owner_instance`,
          [sessionId, owner, ttlSeconds],
        )
        return rows.length > 0 && rows[0].owner_instance === owner
      })
    } catch (err) {
      console.warn('[signal-bus] acquireLease failed; proceeding as owner', err)
      return true
    }
  }

  async renewLeaseAndReadCancel(sessionId: string, owner: string, ttlSeconds: number): Promise<LeaseRenewResult> {
    try {
      return await withDbClient(async (db) => {
        const { rows } = await db.query<{ cancel_requested: boolean }>(
          `UPDATE nxflo_session_leases
             SET expires_at = NOW() + ($3 * interval '1 second')
           WHERE session_id = $1 AND owner_instance = $2
           RETURNING cancel_requested`,
          [sessionId, owner, ttlSeconds],
        )
        if (rows.length === 0) return { owned: false, cancelRequested: false }
        return { owned: true, cancelRequested: rows[0].cancel_requested === true }
      })
    } catch (err) {
      console.warn('[signal-bus] renewLeaseAndReadCancel failed; keeping stream alive', err)
      return { owned: true, cancelRequested: false }
    }
  }

  async requestCancel(sessionId: string): Promise<void> {
    try {
      await withDbClient(async (db) => {
        await db.query(`UPDATE nxflo_session_leases SET cancel_requested = TRUE WHERE session_id = $1`, [sessionId])
      })
    } catch (err) {
      console.warn('[signal-bus] requestCancel failed; cross-instance interrupt not propagated', err)
    }
  }

  async releaseLease(sessionId: string, owner: string): Promise<void> {
    try {
      await withDbClient(async (db) => {
        await db.query(`DELETE FROM nxflo_session_leases WHERE session_id = $1 AND owner_instance = $2`, [
          sessionId,
          owner,
        ])
      })
    } catch (err) {
      console.warn('[signal-bus] releaseLease failed; lease will expire via TTL', err)
    }
  }

  async getLeaseOwner(sessionId: string): Promise<string | null> {
    try {
      return await withDbClient(async (db) => {
        const { rows } = await db.query<{ owner_instance: string }>(
          `SELECT owner_instance FROM nxflo_session_leases WHERE session_id = $1 AND expires_at > NOW()`,
          [sessionId],
        )
        return rows.length > 0 ? rows[0].owner_instance : null
      })
    } catch (err) {
      console.warn('[signal-bus] getLeaseOwner failed', err)
      return null
    }
  }

  async listLive(): Promise<LivePresence[]> {
    try {
      return await withDbClient(async (db) => {
        const { rows } = await db.query<{ session_id: string; owner_instance: string; expires_at: string }>(
          `SELECT session_id, owner_instance, expires_at
           FROM nxflo_session_leases
           WHERE expires_at > NOW()
           ORDER BY leased_at DESC
           LIMIT 500`,
        )
        return rows.map((r) => ({ sessionId: r.session_id, owner: r.owner_instance, expiresAt: r.expires_at }))
      })
    } catch (err) {
      console.warn('[signal-bus] listLive failed', err)
      return []
    }
  }
}
