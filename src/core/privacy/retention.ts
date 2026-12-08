import { isPostgresStorageEnabled, withDbClient } from '../storage/postgresStorage.js'

const DAY_MS = 24 * 60 * 60 * 1000

export type RetentionDataset =
  | 'workflow_payloads'
  | 'workflow_runs'
  | 'workflow_node_attempts'
  | 'workflow_cost_entries'
  | 'workspace_invites'
  | 'workspace_seat_invites'
  | 'auth_sessions'
  | 'audit_logs'
  | 'lead_records'
  | 'generated_content'

export interface RetentionPolicyDays {
  /**
   * Large workflow payloads are minimized before the run shell is deleted.
   * This preserves operational history while dropping node outputs early.
   */
  workflowPayloadDays: number
  workflowRunDays: number
  workflowNodeAttemptDays: number
  workflowCostDays: number
  inviteRecordDays: number
  authSessionDays: number
  auditLogDays: number
  leadRecordDays: number
  generatedContentDays: number
}

export interface RetentionCutoffs {
  workflowPayloadsBefore: string
  workflowRunsBefore: string
  workflowNodeAttemptsBefore: string
  workflowCostEntriesBefore: string
  workspaceInvitesBefore: string
  authSessionsBefore: string
  auditLogsBefore: string
  leadRecordsBefore: string
  generatedContentBefore: string
}

export interface RetentionCleanupStatement {
  dataset: RetentionDataset
  action: 'minimize' | 'delete'
  description: string
  sql: string
  values: unknown[]
}

export interface RetentionCleanupResult {
  dryRun: boolean
  postgresEnabled: boolean
  statements: Array<RetentionCleanupStatement & { affectedRows: number | null }>
}

export const DEFAULT_RETENTION_POLICY_DAYS: RetentionPolicyDays = {
  workflowPayloadDays: 30,
  workflowRunDays: 90,
  workflowNodeAttemptDays: 90,
  workflowCostDays: 400,
  inviteRecordDays: 30,
  authSessionDays: 30,
  auditLogDays: 400,
  leadRecordDays: 730,
  generatedContentDays: 365,
}

export function resolveRetentionPolicy(overrides: Partial<RetentionPolicyDays> = {}): RetentionPolicyDays {
  return {
    ...DEFAULT_RETENTION_POLICY_DAYS,
    ...Object.fromEntries(
      Object.entries(overrides).filter(([, value]) => typeof value === 'number' && Number.isFinite(value) && value > 0),
    ),
  }
}

function cutoff(now: Date, days: number): string {
  return new Date(now.getTime() - Math.floor(days) * DAY_MS).toISOString()
}

export function getRetentionCutoffs(
  now = new Date(),
  policy: Partial<RetentionPolicyDays> = {},
): RetentionCutoffs {
  const resolved = resolveRetentionPolicy(policy)
  return {
    workflowPayloadsBefore: cutoff(now, resolved.workflowPayloadDays),
    workflowRunsBefore: cutoff(now, resolved.workflowRunDays),
    workflowNodeAttemptsBefore: cutoff(now, resolved.workflowNodeAttemptDays),
    workflowCostEntriesBefore: cutoff(now, resolved.workflowCostDays),
    workspaceInvitesBefore: cutoff(now, resolved.inviteRecordDays),
    authSessionsBefore: cutoff(now, resolved.authSessionDays),
    auditLogsBefore: cutoff(now, resolved.auditLogDays),
    leadRecordsBefore: cutoff(now, resolved.leadRecordDays),
    generatedContentBefore: cutoff(now, resolved.generatedContentDays),
  }
}

export function buildPostgresRetentionStatements(
  now = new Date(),
  policy: Partial<RetentionPolicyDays> = {},
): RetentionCleanupStatement[] {
  const cutoffs = getRetentionCutoffs(now, policy)
  return [
    {
      dataset: 'workflow_payloads',
      action: 'minimize',
      description: 'Clear stored workflow node outputs after the short payload-retention window.',
      sql: `UPDATE nxflo_workflow_runs
            SET node_outputs = '{}'::jsonb
            WHERE started_at < $1::timestamptz
              AND status NOT IN ('queued', 'running')
              AND node_outputs <> '{}'::jsonb`,
      values: [cutoffs.workflowPayloadsBefore],
    },
    {
      dataset: 'workflow_node_attempts',
      action: 'minimize',
      description: 'Clear stored workflow node attempt outputs after the short payload-retention window.',
      sql: `UPDATE nxflo_workflow_node_attempts
            SET output = NULL
            WHERE updated_at < $1::timestamptz
              AND status <> 'running'
              AND output IS NOT NULL`,
      values: [cutoffs.workflowPayloadsBefore],
    },
    {
      dataset: 'workflow_node_attempts',
      action: 'delete',
      description: 'Delete completed workflow node attempt records after run-history retention expires.',
      sql: `DELETE FROM nxflo_workflow_node_attempts
            WHERE updated_at < $1::timestamptz
              AND status <> 'running'`,
      values: [cutoffs.workflowNodeAttemptsBefore],
    },
    {
      dataset: 'workflow_runs',
      action: 'delete',
      description: 'Delete completed workflow run records after run-history retention expires.',
      sql: `DELETE FROM nxflo_workflow_runs
            WHERE started_at < $1::timestamptz
              AND status NOT IN ('queued', 'running')`,
      values: [cutoffs.workflowRunsBefore],
    },
    {
      dataset: 'workflow_cost_entries',
      action: 'delete',
      description: 'Delete workflow model-spend ledger entries after the financial review window expires.',
      sql: `DELETE FROM nxflo_workflow_cost_entries
            WHERE created_at < $1::timestamptz`,
      values: [cutoffs.workflowCostEntriesBefore],
    },
    {
      dataset: 'workspace_invites',
      action: 'delete',
      description: 'Delete expired or consumed invite records after their audit window expires.',
      sql: `DELETE FROM nxflo_workspace_invites
            WHERE (consumed_at IS NOT NULL AND consumed_at < $1::timestamptz)
               OR expires_at < $1::timestamptz`,
      values: [cutoffs.workspaceInvitesBefore],
    },
    {
      dataset: 'workspace_seat_invites',
      action: 'delete',
      description: 'Delete expired or consumed seat invite records after their audit window expires.',
      sql: `DELETE FROM nxflo_workspace_seat_invites
            WHERE (consumed_at IS NOT NULL AND consumed_at < $1::timestamptz)
               OR expires_at < $1::timestamptz`,
      values: [cutoffs.workspaceInvitesBefore],
    },
    {
      dataset: 'auth_sessions',
      action: 'delete',
      description: 'Delete expired or revoked auth session records after their security review window expires.',
      sql: `DELETE FROM nxflo_auth_sessions
            WHERE expires_at < $1::timestamptz
               OR (revoked_at IS NOT NULL AND revoked_at < $1::timestamptz)`,
      values: [cutoffs.authSessionsBefore],
    },
    {
      dataset: 'audit_logs',
      action: 'delete',
      description: 'Delete audit events after the compliance retention window expires.',
      sql: `DELETE FROM nxflo_audit_log
            WHERE ts < $1::timestamptz`,
      values: [cutoffs.auditLogsBefore],
    },
    {
      dataset: 'lead_records',
      action: 'delete',
      description: 'Delete lead disposition records after customer-data retention expires.',
      sql: `DELETE FROM nxflo_lead_dispositions
            WHERE COALESCE(submitted_at, created_at) < $1::timestamptz`,
      values: [cutoffs.leadRecordsBefore],
    },
    {
      dataset: 'generated_content',
      action: 'delete',
      description: 'Delete generated content library items after content retention expires.',
      sql: `DELETE FROM nxflo_content_library
            WHERE saved_at < $1::timestamptz`,
      values: [cutoffs.generatedContentBefore],
    },
  ]
}

export async function runPostgresRetentionCleanup(opts: {
  dryRun?: boolean
  now?: Date
  policy?: Partial<RetentionPolicyDays>
} = {}): Promise<RetentionCleanupResult> {
  const dryRun = opts.dryRun !== false
  const statements = buildPostgresRetentionStatements(opts.now, opts.policy)
  if (!isPostgresStorageEnabled()) {
    return {
      dryRun,
      postgresEnabled: false,
      statements: statements.map(statement => ({ ...statement, affectedRows: null })),
    }
  }

  const results: RetentionCleanupResult['statements'] = []
  await withDbClient(async (db) => {
    for (const statement of statements) {
      if (dryRun) {
        results.push({ ...statement, affectedRows: null })
        continue
      }
      const result = await db.query(statement.sql, statement.values)
      results.push({ ...statement, affectedRows: result.rowCount ?? 0 })
    }
  })

  return {
    dryRun,
    postgresEnabled: true,
    statements: results,
  }
}
