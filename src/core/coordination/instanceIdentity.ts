import { randomUUID } from 'node:crypto'

/**
 * Stable identifier for this daemon process / Cloud Run instance.
 *
 * Used as the `owner_instance` on session ownership leases and turn locks so
 * the coordination layer can tell "this instance owns the session" from
 * "another instance owns it" across a horizontally-scaled fleet.
 *
 * On Cloud Run, K_REVISION names the revision (e.g. `nxflo-app-00042-abc`);
 * we prefix it for human-readable logs, then append a random UUID so two
 * instances of the same revision never collide. Outside Cloud Run K_REVISION
 * is absent and the id is just the UUID.
 *
 * Memoized: the id is generated once per process and is stable for the
 * lifetime of the daemon. It intentionally does NOT survive a restart — a new
 * process is a new owner, and the prior owner's leases self-heal via TTL.
 */
let instanceId: string | null = null

export function getInstanceId(): string {
  if (instanceId) return instanceId
  const revision = process.env.K_REVISION?.trim()
  instanceId = revision ? `${revision}-${randomUUID()}` : randomUUID()
  return instanceId
}
