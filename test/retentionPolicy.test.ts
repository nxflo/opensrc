import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_RETENTION_POLICY_DAYS,
  buildPostgresRetentionStatements,
  getRetentionCutoffs,
  resolveRetentionPolicy,
} from '../src/core/privacy/retention.js'

describe('data retention policy', () => {
  test('default retention windows match the product privacy baseline', () => {
    expect(DEFAULT_RETENTION_POLICY_DAYS).toEqual({
      workflowPayloadDays: 30,
      workflowRunDays: 90,
      workflowNodeAttemptDays: 90,
      workflowCostDays: 400,
      inviteRecordDays: 30,
      authSessionDays: 30,
      auditLogDays: 400,
      leadRecordDays: 730,
      generatedContentDays: 365,
    })
  })

  test('invalid overrides are ignored while valid overrides are applied', () => {
    expect(resolveRetentionPolicy({
      workflowPayloadDays: 14,
      workflowRunDays: -1,
      auditLogDays: Number.NaN,
    })).toMatchObject({
      workflowPayloadDays: 14,
      workflowRunDays: 90,
      auditLogDays: 400,
    })
  })

  test('cutoffs are deterministic and based on whole-day retention windows', () => {
    const now = new Date('2026-05-13T12:00:00.000Z')
    const cutoffs = getRetentionCutoffs(now, {
      workflowPayloadDays: 1,
      leadRecordDays: 2,
    })

    expect(cutoffs.workflowPayloadsBefore).toBe('2026-05-12T12:00:00.000Z')
    expect(cutoffs.leadRecordsBefore).toBe('2026-05-11T12:00:00.000Z')
    expect(cutoffs.auditLogsBefore).toBe('2025-04-08T12:00:00.000Z')
  })

  test('postgres cleanup statements minimize payloads before deleting records', () => {
    const statements = buildPostgresRetentionStatements(new Date('2026-05-13T12:00:00.000Z'))
    const keys = statements.map(statement => `${statement.dataset}:${statement.action}`)

    expect(keys).toEqual([
      'workflow_payloads:minimize',
      'workflow_node_attempts:minimize',
      'workflow_node_attempts:delete',
      'workflow_runs:delete',
      'workflow_cost_entries:delete',
      'workspace_invites:delete',
      'workspace_seat_invites:delete',
      'auth_sessions:delete',
      'audit_logs:delete',
      'lead_records:delete',
      'generated_content:delete',
    ])
    expect(statements[0].sql).toContain("status NOT IN ('queued', 'running')")
    expect(statements[1].sql).toContain("status <> 'running'")
    expect(statements.every(statement => statement.values.length === 1)).toBe(true)
  })
})
