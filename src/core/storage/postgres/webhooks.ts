import { withDbClient, normalizeClientKey } from './connection.js'

export async function saveWebhookInDb(client: string, id: string, config: unknown): Promise<void> {
  await withDbClient(async (db) => {
    await db.query(
      `INSERT INTO nxflo_webhooks (id, client, config, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (client, id) DO UPDATE
       SET config = EXCLUDED.config, updated_at = NOW()`,
      [id, normalizeClientKey(client), JSON.stringify(config)],
    )
  })
}

export async function loadWebhooksFromDb(client: string): Promise<Array<{ id: string; config: unknown }>> {
  return withDbClient(async (db) => {
    const result = await db.query<{ id: string; config: unknown }>(
      'SELECT id, config FROM nxflo_webhooks WHERE client = $1',
      [normalizeClientKey(client)],
    )
    return result.rows
  })
}

export async function deleteWebhookFromDb(client: string, id: string): Promise<boolean> {
  return withDbClient(async (db) => {
    const result = await db.query(
      'DELETE FROM nxflo_webhooks WHERE client = $1 AND id = $2',
      [normalizeClientKey(client), id],
    )
    return (result.rowCount ?? 0) > 0
  })
}
