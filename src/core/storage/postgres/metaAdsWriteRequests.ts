import { createHash } from 'crypto'
import { isPostgresStorageEnabled, normalizeClientKey, withDbClient } from './connection.js'

export type MetaAdsWriteRequestStatus = 'claimed' | 'succeeded' | 'failed'

export interface MetaAdsWriteRequestClaimInput {
  client: string
  operation: string
  idempotencyKey: string
  payload: unknown
}

export type MetaAdsWriteRequestClaim =
  | { status: 'claimed'; idempotencyKey: string }
  | { status: 'replayed'; idempotencyKey: string; providerId: string | null; response: Record<string, unknown> }
  | { status: 'conflict'; idempotencyKey: string; reason: 'payload_mismatch' }
  | { status: 'blocked'; idempotencyKey: string; reason: 'in_progress' | 'failed' }

interface MetaAdsWriteRequestRow {
  idempotency_key: string
  request_hash: string
  status: MetaAdsWriteRequestStatus
  provider_id: string | null
  response: unknown
}

const memoryRequests = new Map<string, {
  requestHash: string
  status: MetaAdsWriteRequestStatus
  providerId: string | null
  response: Record<string, unknown>
}>()

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex')
}

function requestKey(client: string, operation: string, idempotencyKey: string): string {
  return `${normalizeClientKey(client)}:${operation}:${idempotencyKey.trim()}`
}

function normalizeResponse(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function claimFromRow(
  row: MetaAdsWriteRequestRow,
  requestHash: string,
): MetaAdsWriteRequestClaim {
  if (row.request_hash !== requestHash) {
    return { status: 'conflict', idempotencyKey: row.idempotency_key, reason: 'payload_mismatch' }
  }
  if (row.status === 'succeeded') {
    return {
      status: 'replayed',
      idempotencyKey: row.idempotency_key,
      providerId: row.provider_id,
      response: normalizeResponse(row.response),
    }
  }
  return {
    status: 'blocked',
    idempotencyKey: row.idempotency_key,
    reason: row.status === 'failed' ? 'failed' : 'in_progress',
  }
}

function claimMemoryRequest(input: MetaAdsWriteRequestClaimInput): MetaAdsWriteRequestClaim {
  const requestHash = hashPayload(input.payload)
  const key = requestKey(input.client, input.operation, input.idempotencyKey)
  const existing = memoryRequests.get(key)
  if (!existing) {
    memoryRequests.set(key, {
      requestHash,
      status: 'claimed',
      providerId: null,
      response: {},
    })
    return { status: 'claimed', idempotencyKey: input.idempotencyKey }
  }
  return claimFromRow({
    idempotency_key: input.idempotencyKey,
    request_hash: existing.requestHash,
    status: existing.status,
    provider_id: existing.providerId,
    response: existing.response,
  }, requestHash)
}

export async function claimMetaAdsWriteRequest(
  input: MetaAdsWriteRequestClaimInput,
): Promise<MetaAdsWriteRequestClaim> {
  const idempotencyKey = input.idempotencyKey.trim()
  const operation = input.operation.trim()
  if (!idempotencyKey || !operation) {
    throw new Error('idempotencyKey and operation are required for Meta Ads writes.')
  }

  if (!isPostgresStorageEnabled()) return claimMemoryRequest({ ...input, idempotencyKey, operation })

  const client = normalizeClientKey(input.client)
  const requestHash = hashPayload(input.payload)
  return withDbClient(async (db) => {
    const inserted = await db.query<{ idempotency_key: string }>(
      `INSERT INTO nxflo_meta_ads_write_requests
        (workspace_id, operation, idempotency_key, request_hash, status)
       VALUES ($1, $2, $3, $4, 'claimed')
       ON CONFLICT (workspace_id, operation, idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [client, operation, idempotencyKey, requestHash],
    )
    if (inserted.rows.length > 0) return { status: 'claimed', idempotencyKey }

    const existing = await db.query<MetaAdsWriteRequestRow>(
      `SELECT idempotency_key, request_hash, status, provider_id, response
       FROM nxflo_meta_ads_write_requests
       WHERE workspace_id = $1 AND operation = $2 AND idempotency_key = $3
       LIMIT 1`,
      [client, operation, idempotencyKey],
    )
    const row = existing.rows[0]
    if (!row) return { status: 'blocked', idempotencyKey, reason: 'in_progress' }
    return claimFromRow(row, requestHash)
  })
}

export async function completeMetaAdsWriteRequest(input: {
  client: string
  operation: string
  idempotencyKey: string
  providerId?: string | null
  response: Record<string, unknown>
}): Promise<void> {
  const idempotencyKey = input.idempotencyKey.trim()
  const operation = input.operation.trim()
  if (!idempotencyKey || !operation) return

  if (!isPostgresStorageEnabled()) {
    const key = requestKey(input.client, operation, idempotencyKey)
    const existing = memoryRequests.get(key)
    if (!existing) return
    memoryRequests.set(key, {
      ...existing,
      status: 'succeeded',
      providerId: input.providerId ?? null,
      response: input.response,
    })
    return
  }

  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_meta_ads_write_requests
       SET status = 'succeeded',
           provider_id = $4,
           response = $5::jsonb,
           updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND operation = $2 AND idempotency_key = $3`,
      [
        normalizeClientKey(input.client),
        operation,
        idempotencyKey,
        input.providerId ?? null,
        JSON.stringify(input.response),
      ],
    )
  })
}

export async function failMetaAdsWriteRequest(input: {
  client: string
  operation: string
  idempotencyKey: string
  error: string
}): Promise<void> {
  const idempotencyKey = input.idempotencyKey.trim()
  const operation = input.operation.trim()
  if (!idempotencyKey || !operation) return

  if (!isPostgresStorageEnabled()) {
    const key = requestKey(input.client, operation, idempotencyKey)
    const existing = memoryRequests.get(key)
    if (!existing) return
    memoryRequests.set(key, {
      ...existing,
      status: 'failed',
      response: { error: input.error },
    })
    return
  }

  await withDbClient(async (db) => {
    await db.query(
      `UPDATE nxflo_meta_ads_write_requests
       SET status = 'failed',
           response = $4::jsonb,
           updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND operation = $2 AND idempotency_key = $3`,
      [
        normalizeClientKey(input.client),
        operation,
        idempotencyKey,
        JSON.stringify({ error: input.error }),
      ],
    )
  })
}
