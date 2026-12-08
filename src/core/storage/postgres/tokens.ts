import { withDbClient, normalizeClientKey } from './connection.js'

export type ConnectionStatus = 'healthy' | 'needs_reauth' | 'revoked' | 'unknown'

export interface ConnectionStatusRow {
  platform: string
  status: ConnectionStatus
  lastCheckedAt: string | null
  lastError: string | null
  updatedAt: string
}

/** pg returns TIMESTAMP/TIMESTAMPTZ as ISO strings (global type parser in connection.ts); coerce defensively in case a Date slips through. */
function isoTimestamp(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value
}

export async function updateConnectionStatus(
  client: string,
  platform: string,
  status: ConnectionStatus,
  error?: string | null,
): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `
      UPDATE nxflo_integration_tokens
      SET connection_status = $3,
          last_checked_at = NOW(),
          last_error = $4
      WHERE client = $1 AND platform = $2
      `,
      [normalizeClientKey(client), platform, status, error ?? null],
    )
  })
}

export async function loadConnectionStatusesFromDb(client: string): Promise<ConnectionStatusRow[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{
      platform: string
      connection_status: ConnectionStatus
      // pg returns TIMESTAMP/TIMESTAMPTZ as ISO strings (global type parser in
      // connection.ts), but a Date can still arrive if that parser is bypassed.
      last_checked_at: string | Date | null
      last_error: string | null
      updated_at: string | Date
    }>(
      `
      SELECT platform, connection_status, last_checked_at, last_error, updated_at
      FROM nxflo_integration_tokens
      WHERE client = $1
      ORDER BY platform
      `,
      [normalizeClientKey(client)],
    )
    return result.rows.map((r) => ({
      platform: r.platform,
      status: r.connection_status,
      lastCheckedAt: r.last_checked_at == null ? null : isoTimestamp(r.last_checked_at),
      lastError: r.last_error,
      updatedAt: isoTimestamp(r.updated_at),
    }))
  })
}

export async function loadTokenFromDb(client: string, platform: string): Promise<unknown | null> {
  return withDbClient(async (db) => {
    const result = await db.query<{ record: unknown }>(
      'SELECT record FROM nxflo_integration_tokens WHERE client = $1 AND platform = $2 LIMIT 1',
      [normalizeClientKey(client), platform],
    )
    return result.rows[0]?.record ?? null
  })
}

export async function saveTokenInDb(client: string, platform: string, record: unknown): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `
      INSERT INTO nxflo_integration_tokens (client, platform, record, updated_at)
      VALUES ($1, $2, $3::jsonb, NOW())
      ON CONFLICT (client, platform) DO UPDATE
      SET record = EXCLUDED.record,
          updated_at = NOW()
      `,
      [normalizeClientKey(client), platform, JSON.stringify(record)],
    )
  })
}

export async function deleteTokenFromDb(client: string, platform: string): Promise<boolean> {
  return withDbClient(async (db) => {
    const result = await db.query(
      'DELETE FROM nxflo_integration_tokens WHERE client = $1 AND platform = $2',
      [normalizeClientKey(client), platform],
    )
    return (result.rowCount ?? 0) > 0
  })
}

export async function listIntegrationPlatformsFromDb(client: string): Promise<string[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ platform: string }>(
      'SELECT platform FROM nxflo_integration_tokens WHERE client = $1 ORDER BY platform',
      [normalizeClientKey(client)],
    )
    return result.rows.map(r => r.platform)
  })
}
