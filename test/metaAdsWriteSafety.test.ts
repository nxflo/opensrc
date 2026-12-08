import { describe, expect, test } from 'bun:test'
import { createToolApproval, consumeToolApproval, requiresServerToolApproval } from '../src/apps/daemon/toolApprovals.js'
import {
  claimMetaAdsWriteRequest,
  completeMetaAdsWriteRequest,
} from '../src/core/storage/postgres/metaAdsWriteRequests.js'

describe('Meta Ads write safety', () => {
  test('Meta Ads write tools require server-side approval tokens', () => {
    const input = {
      adAccountId: 'act_123',
      name: 'Spring leads',
      objective: 'OUTCOME_LEADS',
      idempotencyKey: 'spring-leads-1',
    }

    expect(requiresServerToolApproval('meta_ads_create_campaign')).toBe(true)
    expect(requiresServerToolApproval('meta_ads_update_campaign')).toBe(true)
    expect(requiresServerToolApproval('meta_ads_pause_campaign')).toBe(true)
    expect(requiresServerToolApproval('narrate')).toBe(true)

    const approval = createToolApproval('client-a', 'meta_ads_create_campaign', input)
    expect(consumeToolApproval('client-a', approval.approvalId, 'meta_ads_create_campaign', input)).toEqual({ ok: true })
    expect(consumeToolApproval('client-a', approval.approvalId, 'meta_ads_create_campaign', input)).toEqual({
      ok: false,
      reason: 'approval_not_found_or_expired',
    })
  })

  test('campaign create idempotency replays matching completed requests and rejects mismatches', async () => {
    const base = {
      client: `meta_write_${crypto.randomUUID()}`,
      operation: 'campaign.create',
      idempotencyKey: `create-${crypto.randomUUID()}`,
      payload: { adAccountId: 'act_123', name: 'Spring leads' },
    }

    expect(await claimMetaAdsWriteRequest(base)).toEqual({
      status: 'claimed',
      idempotencyKey: base.idempotencyKey,
    })

    await completeMetaAdsWriteRequest({
      client: base.client,
      operation: base.operation,
      idempotencyKey: base.idempotencyKey,
      providerId: '120000000',
      response: { id: '120000000', status: 'PAUSED' },
    })

    expect(await claimMetaAdsWriteRequest(base)).toEqual({
      status: 'replayed',
      idempotencyKey: base.idempotencyKey,
      providerId: '120000000',
      response: { id: '120000000', status: 'PAUSED' },
    })

    expect(await claimMetaAdsWriteRequest({
      ...base,
      payload: { adAccountId: 'act_123', name: 'Different campaign' },
    })).toEqual({
      status: 'conflict',
      idempotencyKey: base.idempotencyKey,
      reason: 'payload_mismatch',
    })
  })
})
