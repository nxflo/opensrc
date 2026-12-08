import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import {
  saveGA4Config,
  getGA4Status,
  sendGA4Event,
  validateGA4Event,
  disconnectGA4,
} from '../integrations/capi/ga4.js'

// ── Configure ─────────────────────────────────────────────────────────

export const ga4ConfigureTool = defineTool({
  name: 'ga4_configure',
  description: 'Configure GA4 Measurement Protocol for server-side event tracking. Requires measurement ID (G-XXXXXXX) and API secret from GA4 admin.',
  inputSchema: z.object({
    measurementId: z.string().min(1).describe('GA4 measurement ID (e.g. G-XXXXXXXXXX)'),
    apiSecret: z.string().min(1).describe('Measurement Protocol API secret'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const now = new Date().toISOString()
    await saveGA4Config(ctx.client, {
      measurementId: input.measurementId,
      apiSecret: input.apiSecret,
      connectedAt: now,
      updatedAt: now,
    })
    return toolOk(`GA4 Measurement Protocol configured. Measurement ID: ${input.measurementId}`)
  },
})

// ── Status ────────────────────────────────────────────────────────────

export const ga4StatusTool = defineTool({
  name: 'ga4_status',
  description: 'Check GA4 Measurement Protocol configuration status.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getGA4Status(ctx.client)
    if (!status.connected) return toolOk('GA4 Measurement Protocol not configured. Use ga4_configure to set up.')
    return toolOk(`GA4 MP connected. Measurement ID: ${status.measurementId}`)
  },
})

// ── Send Event ────────────────────────────────────────────────────────

export const ga4SendEventTool = defineTool({
  name: 'ga4_send_event',
  description: 'Send a server-side event to GA4 via Measurement Protocol. Supports purchase, generate_lead, sign_up, and any custom event name. No PII hashing needed — GA4 MP uses client_id for attribution.',
  inputSchema: z.object({
    clientId: z.string().describe('GA4 client ID (from _ga cookie, or generate a UUID for server-only events)'),
    userId: z.string().optional().describe('Your internal user ID for cross-device tracking'),
    eventName: z.string().describe('Event name: purchase, generate_lead, sign_up, page_view, or custom'),
    currency: z.string().optional().describe('Currency code (e.g. USD) — required for purchase'),
    value: z.number().optional().describe('Monetary value — required for purchase'),
    transactionId: z.string().optional().describe('Order/transaction ID — required for purchase'),
    items: z.array(z.object({
      item_id: z.string().optional(),
      item_name: z.string().optional(),
      price: z.number().optional(),
      quantity: z.number().optional(),
    })).optional().describe('Product items for ecommerce events'),
    customParams: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Additional event parameters'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const params: Record<string, string | number | boolean> = {}

    if (input.currency) params.currency = input.currency
    if (input.value !== undefined) params.value = input.value
    if (input.transactionId) params.transaction_id = input.transactionId
    if (input.items) params.items = JSON.stringify(input.items) as unknown as string
    if (input.customParams) Object.assign(params, input.customParams)

    const result = await sendGA4Event(ctx.client, {
      clientId: input.clientId,
      userId: input.userId,
      events: [{ name: input.eventName, params }],
    })

    if (!result.success) return toolError(result.error ?? 'Failed to send GA4 event.')
    return toolOk(`Event "${input.eventName}" sent to GA4 Measurement Protocol.`)
  },
})

// ── Test / Validate ───────────────────────────────────────────────────

export const ga4TestTool = defineTool({
  name: 'ga4_test',
  description: 'Validate a test event against GA4 Measurement Protocol debug endpoint. Returns validation errors if any.',
  inputSchema: z.object({
    eventName: z.string().default('page_view').describe('Event name to test'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const result = await validateGA4Event(ctx.client, {
      clientId: 'test_' + Date.now(),
      events: [{ name: input.eventName, params: { engagement_time_msec: 100 } }],
    })

    if (!result.valid) {
      return toolError(`Validation failed: ${result.messages.join('; ')}`)
    }
    return toolOk(`Validation passed — event "${input.eventName}" is valid. Send it with ga4_send_event to fire for real.`)
  },
})

// ── Disconnect ────────────────────────────────────────────────────────

export const ga4DisconnectTool = defineTool({
  name: 'ga4_disconnect',
  description: 'Remove GA4 Measurement Protocol configuration for this workspace.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    await disconnectGA4(ctx.client)
    return toolOk('GA4 Measurement Protocol disconnected.')
  },
})
