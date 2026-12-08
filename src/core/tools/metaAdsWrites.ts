import { z } from 'zod'
import { logAuditEventAsync } from '../storage/postgres/auditLog.js'
import {
  createMetaCampaign,
  pauseMetaCampaign,
  updateMetaCampaign,
  type MetaCampaignWriteResult,
} from '../integrations/metaAds.js'
import { defineTool, toolError, toolOk } from './types.js'

const centsSchema = z.number().int().positive()
const isoDateTimeSchema = z.string().min(10).max(80)
const idempotencyKeySchema = z.string().trim().min(8).max(120)

const createCampaignSchema = z.object({
  adAccountId: z.string().trim().min(2).describe('Meta ad account ID, with or without act_ prefix.'),
  name: z.string().trim().min(1).max(240),
  objective: z.string().trim().min(3).max(80).describe('Meta campaign objective, e.g. OUTCOME_LEADS or OUTCOME_SALES.'),
  idempotencyKey: idempotencyKeySchema.describe('Unique key for this create request. Reuse the same key only to retry the same request.'),
  specialAdCategories: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
  dailyBudgetCents: centsSchema.optional(),
  lifetimeBudgetCents: centsSchema.optional(),
  startTime: isoDateTimeSchema.optional(),
  stopTime: isoDateTimeSchema.optional(),
})

const updateCampaignSchema = z.object({
  campaignId: z.string().trim().min(2),
  name: z.string().trim().min(1).max(240).optional(),
  status: z.enum(['ACTIVE', 'PAUSED']).optional(),
  dailyBudgetCents: centsSchema.optional(),
  lifetimeBudgetCents: centsSchema.optional(),
  startTime: isoDateTimeSchema.optional(),
  stopTime: isoDateTimeSchema.optional(),
})

const pauseCampaignSchema = z.object({
  campaignId: z.string().trim().min(2),
})

type CreateCampaignInput = z.infer<typeof createCampaignSchema>
type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>
type PauseCampaignInput = z.infer<typeof pauseCampaignSchema>

function auditMetaCampaignWrite(
  client: string,
  action: 'create' | 'update' | 'pause',
  payload: Record<string, unknown>,
): void {
  logAuditEventAsync({
    workspaceId: client,
    actor: 'agent_tool',
    action: `integration.meta.campaign.${action}`,
    target: 'integration:meta',
    payload,
  })
}

function campaignResultLine(result: MetaCampaignWriteResult): string {
  const campaign = result.campaign ?? result.raw
  const id = typeof campaign.id === 'string' ? campaign.id : result.id
  const name = typeof campaign.name === 'string' ? campaign.name : undefined
  const status = typeof campaign.status === 'string' ? campaign.status : undefined
  const parts = [
    id ? `campaign ${id}` : 'campaign',
    name ? `"${name}"` : undefined,
    status ? `status ${status}` : undefined,
  ].filter(Boolean)
  return parts.join(' — ')
}

function changedFields(input: UpdateCampaignInput): string[] {
  const fields: string[] = []
  if (input.name !== undefined) fields.push('name')
  if (input.status !== undefined) fields.push('status')
  if (input.dailyBudgetCents !== undefined) fields.push('dailyBudgetCents')
  if (input.lifetimeBudgetCents !== undefined) fields.push('lifetimeBudgetCents')
  if (input.startTime !== undefined) fields.push('startTime')
  if (input.stopTime !== undefined) fields.push('stopTime')
  return fields
}

export const metaCreateCampaignTool = defineTool<CreateCampaignInput>({
  name: 'meta_ads_create_campaign',
  description: 'Create a paused Meta Ads campaign after explicit user approval. Requires ads_management and an idempotency key to prevent duplicate paused campaign creation on retries.',
  inputSchema: createCampaignSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await createMetaCampaign(ctx.client, input)
      auditMetaCampaignWrite(ctx.client, 'create', {
        adAccountId: input.adAccountId,
        campaignId: result.id,
        idempotencyKey: input.idempotencyKey,
        replayed: result.replayed === true,
      })
      const replayed = result.replayed ? ' Existing result replayed from the idempotency ledger.' : ''
      return toolOk(`Meta campaign created paused: ${campaignResultLine(result)}.${replayed}`, result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Meta campaign create failed.')
    }
  },
})

export const metaUpdateCampaignTool = defineTool<UpdateCampaignInput>({
  name: 'meta_ads_update_campaign',
  description: 'Update a Meta Ads campaign after explicit user approval. Supports name, ACTIVE/PAUSED status, budget, and schedule fields.',
  inputSchema: updateCampaignSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await updateMetaCampaign(ctx.client, input)
      auditMetaCampaignWrite(ctx.client, 'update', {
        campaignId: input.campaignId,
        changedFields: changedFields(input),
      })
      return toolOk(`Meta campaign updated: ${campaignResultLine(result)}.`, result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Meta campaign update failed.')
    }
  },
})

export const metaPauseCampaignTool = defineTool<PauseCampaignInput>({
  name: 'meta_ads_pause_campaign',
  description: 'Pause a Meta Ads campaign after explicit user approval.',
  inputSchema: pauseCampaignSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await pauseMetaCampaign(ctx.client, input.campaignId)
      auditMetaCampaignWrite(ctx.client, 'pause', { campaignId: input.campaignId })
      return toolOk(`Meta campaign paused: ${campaignResultLine(result)}.`, result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Meta campaign pause failed.')
    }
  },
})
