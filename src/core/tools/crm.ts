import { z } from 'zod'
import {
  createCrmActivity,
  createCrmContact,
  createCrmDeal,
  isPostgresStorageEnabled,
  listCrmContacts,
  listCrmDeals,
  listCrmPipeline,
  updateCrmDeal,
  type CrmActivityCreateInput,
  type CrmContactCreateInput,
  type CrmContactRow,
  type CrmDealCreateInput,
  type CrmDealStatus,
  type CrmDealUpdateInput,
  type CrmDealWithRelations,
  type CrmPipelineBoard,
} from '../storage/postgres/index.js'
import { defineTool, toolError, toolOk } from './types.js'

const DealStatusSchema = z.enum(['open', 'won', 'lost', 'spam'])
const OptionalStringSchema = z.string().trim().min(1).optional()
const NullableStringSchema = z.string().trim().nullable().optional()
const OptionalMoneySchema = z.union([z.number(), z.string()]).nullable().optional()

const CrmListInputSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
})

const CrmListDealsInputSchema = CrmListInputSchema.extend({
  status: DealStatusSchema.optional(),
})

const CrmCreateContactInputSchema = z.object({
  displayName: OptionalStringSchema.describe('Full display name when first/last are not split.'),
  firstName: OptionalStringSchema,
  lastName: OptionalStringSchema,
  email: OptionalStringSchema,
  phone: OptionalStringSchema,
  companyName: OptionalStringSchema,
  title: OptionalStringSchema,
  address: OptionalStringSchema,
  city: OptionalStringSchema,
  state: OptionalStringSchema,
  zip: OptionalStringSchema,
})

const CrmCreateDealInputSchema = CrmCreateContactInputSchema.extend({
  title: z.string().trim().min(1).describe('Deal/opportunity title.'),
  contactId: OptionalStringSchema,
  companyId: OptionalStringSchema,
  stageId: OptionalStringSchema.describe('CRM stage id. Omit to use the default New stage.'),
  value: OptionalMoneySchema.describe('Deal value as a number or numeric string.'),
  currency: OptionalStringSchema.describe('Currency code, defaults to USD.'),
  notes: OptionalStringSchema,
})

const CrmUpdateDealInputSchema = z.object({
  id: z.string().trim().min(1).describe('NXFLO CRM deal id.'),
  title: OptionalStringSchema,
  stageId: OptionalStringSchema,
  status: DealStatusSchema.optional(),
  value: OptionalMoneySchema,
  currency: NullableStringSchema,
  notes: NullableStringSchema,
})

const CrmCreateActivityInputSchema = z.object({
  subject: z.string().trim().min(1),
  body: OptionalStringSchema,
  type: OptionalStringSchema.describe('Activity type such as note, task, call, email, or meeting.'),
  status: OptionalStringSchema.describe('Activity status such as open or done.'),
  dealId: OptionalStringSchema,
  contactId: OptionalStringSchema,
  companyId: OptionalStringSchema,
  dueAt: OptionalStringSchema.describe('Optional due date/time as an ISO string.'),
})

type CrmListInput = z.infer<typeof CrmListInputSchema>
type CrmListDealsInput = z.infer<typeof CrmListDealsInputSchema>
type CrmCreateContactToolInput = z.infer<typeof CrmCreateContactInputSchema>
type CrmCreateDealToolInput = z.infer<typeof CrmCreateDealInputSchema>
type CrmUpdateDealToolInput = z.infer<typeof CrmUpdateDealInputSchema>
type CrmCreateActivityToolInput = z.infer<typeof CrmCreateActivityInputSchema>

function ensureCrmStorageEnabled(): string | null {
  return isPostgresStorageEnabled() ? null : 'CRM storage is not configured for this environment.'
}

function limitFor(input: CrmListInput, fallback = 25): number {
  return Math.max(1, Math.min(100, input.limit ?? fallback))
}

function moneyValue(value: string | number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const parsed = Number(value.replace(/[$,]/g, '').trim())
  return Number.isFinite(parsed) ? parsed : null
}

function trimOrNull(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function contactInput(input: CrmCreateContactToolInput): CrmContactCreateInput {
  return {
    displayName: trimOrNull(input.displayName),
    firstName: trimOrNull(input.firstName),
    lastName: trimOrNull(input.lastName),
    email: trimOrNull(input.email),
    phone: trimOrNull(input.phone),
    companyName: trimOrNull(input.companyName),
    title: trimOrNull(input.title),
    address: trimOrNull(input.address),
    city: trimOrNull(input.city),
    state: trimOrNull(input.state),
    zip: trimOrNull(input.zip),
  }
}

function dealInput(input: CrmCreateDealToolInput): CrmDealCreateInput {
  return {
    ...contactInput(input),
    title: input.title.trim(),
    contactId: trimOrNull(input.contactId),
    companyId: trimOrNull(input.companyId),
    stageId: trimOrNull(input.stageId),
    value: moneyValue(input.value),
    currency: trimOrNull(input.currency) ?? 'USD',
    notes: trimOrNull(input.notes),
  }
}

function dealPatch(input: CrmUpdateDealToolInput): CrmDealUpdateInput {
  return {
    title: trimOrNull(input.title) ?? undefined,
    stageId: trimOrNull(input.stageId) ?? undefined,
    status: input.status as CrmDealStatus | undefined,
    value: Object.prototype.hasOwnProperty.call(input, 'value') ? moneyValue(input.value) : undefined,
    currency: Object.prototype.hasOwnProperty.call(input, 'currency') ? trimOrNull(input.currency) : undefined,
    notes: Object.prototype.hasOwnProperty.call(input, 'notes') ? trimOrNull(input.notes) : undefined,
  }
}

function activityInput(input: CrmCreateActivityToolInput): CrmActivityCreateInput {
  return {
    subject: input.subject.trim(),
    body: trimOrNull(input.body),
    type: trimOrNull(input.type) ?? 'note',
    status: trimOrNull(input.status),
    dealId: trimOrNull(input.dealId),
    contactId: trimOrNull(input.contactId),
    companyId: trimOrNull(input.companyId),
    dueAt: trimOrNull(input.dueAt),
  }
}

function formatMoney(value: number | null, currency: string | null): string {
  if (value === null) return 'no value'
  const code = currency ?? 'USD'
  return `${code} ${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
}

function contactLabel(contact: CrmDealWithRelations['contact']): string {
  if (!contact) return 'no contact'
  return contact.displayName ?? contact.email ?? contact.phone ?? contact.id
}

function companyLabel(company: CrmDealWithRelations['company']): string {
  return company?.name || 'no company'
}

function dealLine(deal: CrmDealWithRelations): string {
  const value = formatMoney(deal.value, deal.currency)
  return `- **${deal.title}** (${deal.id}) -- ${deal.status}, ${value}; ${contactLabel(deal.contact)} at ${companyLabel(deal.company)}`
}

function contactLine(contact: CrmContactRow): string {
  const email = contact.email ?? 'no email'
  const phone = contact.phone ?? 'no phone'
  return `- **${contact.displayName}** (${contact.id}) -- ${email}; ${phone}`
}

function pipelineSummary(board: CrmPipelineBoard): string {
  const sections = board.stages.map(stage => {
    const deals = stage.deals.length > 0
      ? stage.deals.map(dealLine).join('\n')
      : '- No deals'
    return `## ${stage.name} (${stage.deals.length})\n${deals}`
  })
  return `# ${board.pipeline.name}\n\n${sections.join('\n\n')}`
}

export const crmPipelineTool = defineTool({
  name: 'crm_pipeline',
  description: 'Show the first-party NXFLO CRM pipeline columns and current deal rows from Postgres.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const board = await listCrmPipeline(ctx.client)
    return toolOk(pipelineSummary(board), { pipeline: board.pipeline, stages: board.stages })
  },
})

export const crmListDealsTool = defineTool({
  name: 'crm_list_deals',
  description: 'List recent first-party NXFLO CRM deals. Optionally filter by deal status.',
  inputSchema: CrmListDealsInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const deals = await listCrmDeals(ctx.client, limitFor(input))
    const filtered = input.status ? deals.filter(deal => deal.status === input.status) : deals
    if (filtered.length === 0) return toolOk('No CRM deals found.', { deals: [] })
    return toolOk(filtered.map(dealLine).join('\n'), { deals: filtered })
  },
})

export const crmListContactsTool = defineTool({
  name: 'crm_list_contacts',
  description: 'List recent first-party NXFLO CRM contacts from Postgres.',
  inputSchema: CrmListInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const contacts = await listCrmContacts(ctx.client, limitFor(input))
    if (contacts.length === 0) return toolOk('No CRM contacts found.', { contacts: [] })
    return toolOk(contacts.map(contactLine).join('\n'), { contacts })
  },
})

export const crmCreateContactTool = defineTool({
  name: 'crm_create_contact',
  description: 'Create or update a first-party NXFLO CRM contact locally in Postgres. This does not write to external CRM providers.',
  inputSchema: CrmCreateContactInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const contact = await createCrmContact(ctx.client, contactInput(input))
    return toolOk(`CRM contact saved: ${contact.displayName} (${contact.id}).`, { contact })
  },
})

export const crmCreateDealTool = defineTool({
  name: 'crm_create_deal',
  description: 'Create a first-party NXFLO CRM deal locally in Postgres. This does not write to external CRM providers.',
  inputSchema: CrmCreateDealInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const deal = await createCrmDeal(ctx.client, dealInput(input))
    return toolOk(`CRM deal created: ${deal.title} (${deal.id}).`, { deal })
  },
})

export const crmUpdateDealTool = defineTool({
  name: 'crm_update_deal',
  description: 'Update a first-party NXFLO CRM deal locally in Postgres, including stage, status, value, currency, title, and notes.',
  inputSchema: CrmUpdateDealInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const deal = await updateCrmDeal(ctx.client, input.id, dealPatch(input))
    if (!deal) return toolError(`CRM deal not found: ${input.id}`)
    return toolOk(`CRM deal updated: ${deal.title} (${deal.id}).`, { deal })
  },
})

export const crmCreateActivityTool = defineTool({
  name: 'crm_create_activity',
  description: 'Create a first-party NXFLO CRM activity or note locally in Postgres and attach it to a deal, contact, or company.',
  inputSchema: CrmCreateActivityInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const disabled = ensureCrmStorageEnabled()
    if (disabled) return toolError(disabled)
    const activity = await createCrmActivity(ctx.client, activityInput(input))
    return toolOk(`CRM activity created: ${activity.subject} (${activity.id}).`, { activity })
  },
})
