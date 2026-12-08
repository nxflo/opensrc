import { createHash } from 'node:crypto'
import { isPostgresStorageEnabled, withDbClient } from './connection.js'

export interface ErrorLogInput {
  requestId?: string
  method?: string
  route?: string
  status?: number
  message: string
  stack?: string
  client?: string
  workspaceToken?: string
  extra?: Record<string, unknown>
}

export interface ErrorLogRow {
  id: number
  createdAt: string
  requestId: string | null
  method: string | null
  route: string | null
  status: number | null
  message: string
  stack: string | null
  client: string | null
  workspaceTokenHash: string | null
  extra: Record<string, unknown> | null
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

/**
 * Fire-and-forget. Never throws to the caller. When PG is disabled or fails,
 * falls back to console.error so the error is still visible in Cloud Run logs.
 */
export function logErrorAsync(input: ErrorLogInput): void {
  void (async () => {
    if (!isPostgresStorageEnabled()) {
      console.error('[error-log:nopg]', {
        route: input.route,
        status: input.status,
        message: input.message,
      })
      return
    }
    try {
      await withDbClient(async (db) => {
        await db.query(
          `INSERT INTO nxflo_error_log (request_id, method, route, status, message, stack, client, workspace_token_hash, extra)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            input.requestId ?? null,
            input.method ?? null,
            input.route ?? null,
            input.status ?? null,
            input.message.slice(0, 4000),
            input.stack ? input.stack.slice(0, 8000) : null,
            input.client ?? null,
            input.workspaceToken ? hashToken(input.workspaceToken) : null,
            input.extra ? JSON.stringify(input.extra) : null,
          ],
        )
      })
    } catch (err) {
      // Don't let logging failures crash anything. Just emit to stderr.
      console.error('[error-log:insert-failed]', err instanceof Error ? err.message : String(err), {
        route: input.route,
        status: input.status,
        message: input.message,
      })
    }
  })()
}

export async function getRecentErrors(opts: {
  limit?: number
  sinceIso?: string
  route?: string
  minStatus?: number
}): Promise<ErrorLogRow[]> {
  return withDbClient(async (db) => {
    const conditions: string[] = []
    const params: unknown[] = []
    if (opts.sinceIso) {
      params.push(opts.sinceIso)
      conditions.push(`created_at >= $${params.length}`)
    }
    if (opts.route) {
      params.push(opts.route)
      conditions.push(`route = $${params.length}`)
    }
    if (typeof opts.minStatus === 'number') {
      params.push(opts.minStatus)
      conditions.push(`status >= $${params.length}`)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    params.push(Math.max(1, Math.min(500, opts.limit ?? 50)))
    const result = await db.query(
      `SELECT id, created_at, request_id, method, route, status, message, stack, client, workspace_token_hash, extra
       FROM nxflo_error_log ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    )
    return result.rows.map((row: unknown) => {
      const r = row as Record<string, unknown>
      return {
        id: r.id as number,
        createdAt: r.created_at as string,
        requestId: (r.request_id as string | null) ?? null,
        method: (r.method as string | null) ?? null,
        route: (r.route as string | null) ?? null,
        status: (r.status as number | null) ?? null,
        message: r.message as string,
        stack: (r.stack as string | null) ?? null,
        client: (r.client as string | null) ?? null,
        workspaceTokenHash: (r.workspace_token_hash as string | null) ?? null,
        extra: (r.extra as Record<string, unknown> | null) ?? null,
      }
    })
  })
}
