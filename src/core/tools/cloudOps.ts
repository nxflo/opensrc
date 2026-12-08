/**
 * cloudOps.ts — operator capability tools for Cloud Run + Cloud SQL.
 *
 * Closes the "Claude Code for marketing+ops" gap: lets the opsEngineer
 * specialist (and the orchestrator) take real ops actions through chat instead
 * of the operator dropping to a terminal. Three tools:
 *
 *   - cloud_run_list_revisions  (read-only, no gate beyond RBAC + agent allowlist)
 *   - cloud_run_set_traffic     (write — oracle-gated AND idempotency-key required)
 *   - cloud_sql_query           (read-only, allowlisted query templates only)
 *
 * Authorization model (defense in depth):
 *   1. Agent allowlist — only `ops_engineer` lists these tools.
 *   2. Runner RBAC gate — set_traffic requires data_write permission.
 *      Read tools are unmapped → no RBAC requirement.
 *   3. Superuser gate — added to rbac.ts (toolRequiresSuperuser) so even an
 *      owner of a *customer* workspace cannot reach production infra; only
 *      principalIsElevatedSuperuser passes.
 *   4. Oracle gate (set_traffic only) — orchestrator must call consult_oracle
 *      with decision_type='write_confirmation' first.
 *   5. Idempotency ledger (set_traffic only) — same key in 24h is a no-op.
 *
 * No free-text SQL. The cloud_sql_query tool dispatches a small enum of
 * pre-registered query keys, each backed by a static SQL template that the
 * model cannot influence.
 *
 * Target: the Cloud Run service named by GOOGLE_CLOUD_PROJECT, CLOUD_RUN_REGION
 * and CLOUD_RUN_SERVICE. All three are required; the Cloud Run tools refuse to
 * run until they are set.
 *
 * Access path: Cloud Run admin API is called with a metadata-server access
 * token. The daemon's service account needs `roles/run.viewer` for reads and
 * `roles/run.admin` for set_traffic, for example:
 *   gcloud projects add-iam-policy-binding <project> \
 *     --member=serviceAccount:<service-account-email> \
 *     --role=roles/run.viewer
 */
import { defineTool, toolOk, toolError } from './types.js'
import { z } from 'zod'
import { withDbClient } from '../storage/postgres/connection.js'
import { logSilentFallback } from '../observability/silentFallback.js'

interface CloudRunTarget {
  project: string
  region: string
  service: string
}

const CLOUD_RUN_NOT_CONFIGURED = 'Cloud Run target not configured. Set GOOGLE_CLOUD_PROJECT, CLOUD_RUN_REGION and CLOUD_RUN_SERVICE.'

function cloudRunTarget(): CloudRunTarget | null {
  const project = process.env.GOOGLE_CLOUD_PROJECT?.trim()
  const region = process.env.CLOUD_RUN_REGION?.trim()
  const service = process.env.CLOUD_RUN_SERVICE?.trim()
  if (!project || !region || !service) return null
  return { project, region, service }
}

function cloudRunServiceUrl(target: CloudRunTarget): string {
  return `https://${target.region}-run.googleapis.com/v2/projects/${target.project}/locations/${target.region}/services/${target.service}`
}

async function getMetadataAccessToken(): Promise<string | null> {
  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(2000) },
    )
    if (!res.ok) return null
    const body = await res.json() as { access_token?: string }
    return body.access_token ?? null
  } catch {
    return null
  }
}

// ── cloud_run_list_revisions ─────────────────────────────────────────────────

export const cloudRunListRevisionsTool = defineTool({
  name: 'cloud_run_list_revisions',
  description: 'List recent Cloud Run revisions for the production app service along with traffic percentages. Read-only. Use BEFORE cloud_run_set_traffic to identify the target revision.',
  inputSchema: z.object({
    limit: z.number().min(1).max(20).optional().describe('Max revisions to return (default 5).'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input) => {
    const target = cloudRunTarget()
    if (!target) return toolError(CLOUD_RUN_NOT_CONFIGURED)
    const token = await getMetadataAccessToken()
    if (!token) {
      return toolError('Cloud Run API access requires a metadata-server token — this tool runs only inside the production Cloud Run environment, not locally.')
    }
    const limit = input.limit ?? 5
    const url = `${cloudRunServiceUrl(target)}/revisions?pageSize=${limit}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      logSilentFallback({
        component: 'cloudOps.listRevisions',
        reason: 'api_error',
        context: { status: res.status, bodyPreview: body.slice(0, 200) },
      })
      return toolError(`Cloud Run API returned ${res.status}. The service account likely lacks roles/run.viewer on ${target.project}.`)
    }
    const data = await res.json() as {
      revisions?: Array<{ name: string; createTime?: string; conditions?: Array<{ type: string; state: string }> }>
    }
    const revisions = data.revisions ?? []

    const svcRes = await fetch(cloudRunServiceUrl(target), {
      headers: { Authorization: `Bearer ${token}` },
    })
    const traffic = new Map<string, number>()
    if (svcRes.ok) {
      const svc = await svcRes.json() as { trafficStatuses?: Array<{ revision?: string; percent?: number }> }
      for (const t of svc.trafficStatuses ?? []) {
        if (t.revision) traffic.set(t.revision, t.percent ?? 0)
      }
    }

    const lines = revisions.map(r => {
      const shortName = r.name.split('/').pop() || r.name
      const pct = traffic.get(shortName) ?? 0
      const created = r.createTime ?? 'unknown'
      const trafficCol = pct > 0 ? `**traffic ${pct}%**` : 'traffic 0%'
      return `- ${shortName} | created ${created} | ${trafficCol}`
    })
    return toolOk([
      `## Cloud Run revisions for ${target.service}`,
      '',
      ...lines,
      '',
      'To roll back: call `cloud_run_set_traffic` with the target revision and a fresh idempotency key.',
    ].join('\n'))
  },
})

// ── cloud_run_set_traffic ────────────────────────────────────────────────────

const CLOUD_OPS_IDEMPOTENCY_SQL = `
  CREATE TABLE IF NOT EXISTS nxflo_cloud_ops_idempotency (
    tool_name        TEXT NOT NULL,
    idempotency_key  TEXT NOT NULL,
    client           TEXT,
    payload          JSONB,
    applied_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tool_name, idempotency_key)
  )
`

export const cloudRunSetTrafficTool = defineTool({
  name: 'cloud_run_set_traffic',
  description: 'Shift 100% of production traffic to a specific Cloud Run revision (rollback or pin). EXTERNAL WRITE — call consult_oracle with decision_type=write_confirmation first. Requires the full revision name from cloud_run_list_revisions plus an idempotency key (free-form short string). Same key within 24h is a no-op.',
  inputSchema: z.object({
    revision: z.string().min(1).describe('Full revision name like my-service-00042-abc (from cloud_run_list_revisions).'),
    idempotencyKey: z.string().min(8).describe('Short string the operator chose. Two calls with the same key in 24h are no-ops.'),
    reason: z.string().min(1).describe('Short human-readable reason for the rollback (logged for audit).'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const target = cloudRunTarget()
    if (!target) return toolError(CLOUD_RUN_NOT_CONFIGURED)
    const token = await getMetadataAccessToken()
    if (!token) return toolError('Cloud Run API access requires a metadata-server token — this tool runs only in production.')

    let alreadyApplied = false
    try {
      await withDbClient(async (db) => {
        await db.query(CLOUD_OPS_IDEMPOTENCY_SQL)
        const existing = await db.query(
          `SELECT applied_at FROM nxflo_cloud_ops_idempotency
           WHERE tool_name = $1 AND idempotency_key = $2
             AND applied_at > NOW() - INTERVAL '24 hours'`,
          ['cloud_run_set_traffic', input.idempotencyKey],
        )
        if (existing.rowCount && existing.rowCount > 0) {
          alreadyApplied = true
          return
        }
        await db.query(
          `INSERT INTO nxflo_cloud_ops_idempotency (tool_name, idempotency_key, client, payload)
           VALUES ($1, $2, $3, $4)`,
          ['cloud_run_set_traffic', input.idempotencyKey, ctx.client, JSON.stringify({ revision: input.revision, reason: input.reason })],
        )
      })
    } catch (err) {
      logSilentFallback({
        component: 'cloudOps.setTraffic',
        reason: 'idempotency_db_error',
        context: { error: err instanceof Error ? err.message : String(err) },
      })
      return toolError('Idempotency check failed — refusing to proceed without dedup safety. Postgres is required.')
    }
    if (alreadyApplied) {
      return toolOk(`Already applied within the last 24 hours (idempotency key matched). No-op — current state was preserved.`)
    }

    const patch = {
      traffic: [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION', revision: input.revision, percent: 100 }],
    }
    const res = await fetch(
      `${cloudRunServiceUrl(target)}?updateMask=traffic`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
    )
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      logSilentFallback({
        component: 'cloudOps.setTraffic',
        reason: 'api_error',
        context: { status: res.status, revision: input.revision, bodyPreview: body.slice(0, 200) },
      })
      return toolError(`Cloud Run API returned ${res.status}. Service account likely lacks roles/run.admin. Body preview: ${body.slice(0, 200)}`)
    }

    console.warn(JSON.stringify({
      event: 'cloud_ops_write',
      action: 'cloud_run_set_traffic',
      revision: input.revision,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      client: ctx.client,
      timestamp: new Date().toISOString(),
    }))
    return toolOk(`Traffic shifted to ${input.revision} (100%). Reason: ${input.reason}. Verify with cloud_run_list_revisions after 30s.`)
  },
})

// ── cloud_sql_query ──────────────────────────────────────────────────────────

const ALLOWED_QUERIES = {
  recent_lead_count: {
    sql: `SELECT client, COUNT(*) AS leads FROM nxflo_capi_events WHERE event_name = 'Lead' AND created_at > NOW() - INTERVAL '24 hours' GROUP BY client ORDER BY leads DESC LIMIT 50`,
    description: '24h lead-event counts grouped by client workspace.',
  },
  workspaces_summary: {
    sql: `SELECT client, display_name, active, created_at, updated_at FROM nxflo_workspaces ORDER BY updated_at DESC LIMIT 50`,
    description: '50 most recently updated workspaces.',
  },
  workflow_runs_24h: {
    sql: `SELECT workflow_id, status, COUNT(*) AS run_count FROM nxflo_workflow_runs WHERE started_at > NOW() - INTERVAL '24 hours' GROUP BY workflow_id, status ORDER BY run_count DESC LIMIT 50`,
    description: '24h workflow run counts grouped by workflow and status.',
  },
  capi_events_24h: {
    sql: `SELECT event_name, success, COUNT(*) AS event_count FROM nxflo_capi_events WHERE created_at > NOW() - INTERVAL '24 hours' GROUP BY event_name, success ORDER BY event_count DESC LIMIT 50`,
    description: '24h CAPI event counts grouped by event name and success flag.',
  },
  auth_sessions_active: {
    sql: `SELECT client, COUNT(*) AS active_sessions FROM nxflo_auth_sessions WHERE expires_at > NOW() AND revoked_at IS NULL GROUP BY client ORDER BY active_sessions DESC LIMIT 50`,
    description: 'Active (non-revoked, non-expired) auth-session counts by workspace.',
  },
} as const

type AllowedQueryKey = keyof typeof ALLOWED_QUERIES
const ALLOWED_QUERY_KEYS = Object.keys(ALLOWED_QUERIES) as [AllowedQueryKey, ...AllowedQueryKey[]]

export const cloudSqlQueryTool = defineTool({
  name: 'cloud_sql_query',
  description: `Run an allowlisted read-only query against Cloud SQL. No free-text SQL — templates only. Available templates: ${Object.entries(ALLOWED_QUERIES).map(([k, v]) => `${k} (${v.description})`).join('; ')}.`,
  inputSchema: z.object({
    query: z.enum(ALLOWED_QUERY_KEYS).describe('The pre-registered query template to run.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input) => {
    const tmpl = ALLOWED_QUERIES[input.query as AllowedQueryKey]
    if (!tmpl) return toolError(`Unknown query template: ${input.query}.`)
    try {
      const result = await withDbClient(async (db) => db.query(tmpl.sql))
      const rows = result.rows ?? []
      if (rows.length === 0) return toolOk(`Query "${input.query}" — no rows in the last window.`)
      return toolOk([
        `## ${input.query} (${rows.length} rows)`,
        `_${tmpl.description}_`,
        '',
        '```json',
        JSON.stringify(rows, null, 2),
        '```',
      ].join('\n'))
    } catch (err) {
      logSilentFallback({
        component: 'cloudOps.sqlQuery',
        reason: 'db_error',
        context: { query: input.query, error: err instanceof Error ? err.message : String(err) },
      })
      return toolError(`Cloud SQL query failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})
