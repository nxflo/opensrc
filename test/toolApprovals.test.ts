import { afterEach, describe, expect, test } from 'bun:test'
import {
  consumeToolApproval,
  createToolApproval,
  resetToolApprovalsForTest,
} from '../src/apps/daemon/toolApprovals.js'

const realDateNow = Date.now

afterEach(() => {
  Date.now = realDateNow
  resetToolApprovalsForTest()
})

function setNow(timestamp: number): void {
  Date.now = () => timestamp
}

describe('tool approvals', () => {
  test('parallel approval consumption only allows one successful caller', async () => {
    const input = {
      adAccountId: 'act_123',
      name: 'Launch leads',
      objective: 'OUTCOME_LEADS',
    }
    const approval = createToolApproval('client-a', 'meta_ads_create_campaign', input)

    const attempts = await Promise.all(
      Array.from({ length: 12 }, () => Promise.resolve().then(() => (
        consumeToolApproval('client-a', approval.approvalId, 'meta_ads_create_campaign', input)
      ))),
    )
    const successes = attempts.filter(attempt => attempt.ok)
    const rejected = attempts.filter(attempt => !attempt.ok)

    expect(successes).toHaveLength(1)
    expect(rejected).toHaveLength(11)
    expect(rejected.every(attempt => !attempt.ok && attempt.reason === 'approval_not_found_or_expired')).toBe(true)
  })

  test('expired approvals cannot be consumed', () => {
    const issuedAt = Date.parse('2026-05-15T12:00:00.000Z')
    setNow(issuedAt)
    const input = { url: 'https://example.com/hook', body: { ok: true } }
    const approval = createToolApproval('client-a', 'webhook_send', input)

    setNow(Date.parse(approval.expiresAt) + 1)

    expect(consumeToolApproval('client-a', approval.approvalId, 'webhook_send', input)).toEqual({
      ok: false,
      reason: 'approval_not_found_or_expired',
    })
  })

  test('workspace, tool, and payload mismatches reject and burn the approval', () => {
    const input = { campaignId: 'campaign_1', status: 'PAUSED' }

    const workspaceApproval = createToolApproval('client-a', 'meta_ads_pause_campaign', input)
    expect(consumeToolApproval('client-b', workspaceApproval.approvalId, 'meta_ads_pause_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_workspace_mismatch',
    })
    expect(consumeToolApproval('client-a', workspaceApproval.approvalId, 'meta_ads_pause_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_not_found_or_expired',
    })

    const toolApproval = createToolApproval('client-a', 'meta_ads_pause_campaign', input)
    expect(consumeToolApproval('client-a', toolApproval.approvalId, 'meta_ads_update_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_tool_mismatch',
    })
    expect(consumeToolApproval('client-a', toolApproval.approvalId, 'meta_ads_pause_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_not_found_or_expired',
    })

    const payloadApproval = createToolApproval('client-a', 'meta_ads_pause_campaign', input)
    expect(consumeToolApproval('client-a', payloadApproval.approvalId, 'meta_ads_pause_campaign', {
      ...input,
      status: 'ACTIVE',
    })).toEqual({
      ok: false,
      reason: 'approval_payload_mismatch',
    })
    expect(consumeToolApproval('client-a', payloadApproval.approvalId, 'meta_ads_pause_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_not_found_or_expired',
    })
  })

  test('approval input hashes are stable across object key order', () => {
    const input = {
      name: 'Ordered campaign',
      targeting: {
        geo: 'US',
        interests: ['crm', 'automation'],
      },
    }
    const reordered = {
      targeting: {
        interests: ['crm', 'automation'],
        geo: 'US',
      },
      name: 'Ordered campaign',
    }
    const approval = createToolApproval('client-a', 'meta_ads_create_campaign', input)

    expect(consumeToolApproval('client-a', approval.approvalId, 'meta_ads_create_campaign', reordered)).toEqual({
      ok: true,
    })
  })
})
