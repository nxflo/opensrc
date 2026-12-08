import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import {
  saveMetaCAPIConfig,
  getMetaCAPIStatus,
  sendMetaCAPIEvent,
  disconnectMetaCAPI,
} from '../integrations/capi/index.js'
import type { CAPIEventName, CAPIActionSource } from '../integrations/capi/index.js'

const EVENT_NAMES: CAPIEventName[] = [
  'Purchase', 'Lead', 'CompleteRegistration', 'InitiateCheckout',
  'AddToCart', 'ViewContent', 'Contact', 'Schedule',
  'SubmitApplication', 'Subscribe', 'StartTrial', 'Search',
  'AddPaymentInfo', 'PageView',
]

const ACTION_SOURCES: CAPIActionSource[] = [
  'website', 'app', 'phone_call', 'chat', 'email', 'other',
  'system_generated', 'business_messaging',
]

// ── Configure ─────────────────────────────────────────────────────────

export const capiConfigureTool = defineTool({
  name: 'capi_configure',
  description: 'Configure Meta Conversions API (CAPI) for server-side event tracking. Requires pixel ID and server access token from Meta Events Manager.',
  inputSchema: z.object({
    pixelId: z.string().min(1).describe('Meta pixel ID'),
    accessToken: z.string().min(1).describe('Server access token from Meta Events Manager'),
    testEventCode: z.string().optional().describe('Test event code for validation (e.g. TEST12345)'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const now = new Date().toISOString()
    await saveMetaCAPIConfig(ctx.client, {
      pixelId: input.pixelId,
      accessToken: input.accessToken,
      testEventCode: input.testEventCode,
      connectedAt: now,
      updatedAt: now,
    })
    return toolOk(`Meta CAPI configured. Pixel ID: ${input.pixelId}${input.testEventCode ? ` (test mode: ${input.testEventCode})` : ''}`)
  },
})

// ── Status ────────────────────────────────────────────────────────────

export const capiStatusTool = defineTool({
  name: 'capi_status',
  description: 'Check Meta Conversions API configuration status.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getMetaCAPIStatus(ctx.client)
    if (!status.connected) return toolOk('Meta CAPI not configured. Use capi_configure to set up.')
    return toolOk(`Meta CAPI connected. Pixel ID: ${status.pixelId}`)
  },
})

// ── Send Event ────────────────────────────────────────────────────────

export const capiSendEventTool = defineTool({
  name: 'capi_send_event',
  description: 'Send a conversion event to Meta via the Conversions API. Supports Purchase, Lead, CompleteRegistration, and other standard events. PII (email, phone) is hashed automatically by the SDK before sending.',
  inputSchema: z.object({
    eventName: z.enum(EVENT_NAMES as [string, ...string[]]).describe('Standard Meta event name'),
    actionSource: z.enum(ACTION_SOURCES as [string, ...string[]]).default('website').describe('Where the conversion happened'),
    eventSourceUrl: z.string().optional().describe('URL where the event occurred (required for website events)'),
    eventId: z.string().optional().describe('Unique event ID for deduplication with browser pixel'),
    email: z.string().optional().describe('Customer email (plain text — hashed by SDK before sending)'),
    phone: z.string().optional().describe('Customer phone with country code (plain text — hashed by SDK)'),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    zip: z.string().optional(),
    country: z.string().optional(),
    externalId: z.string().optional().describe('Your internal customer ID'),
    clientIpAddress: z.string().optional(),
    clientUserAgent: z.string().optional(),
    fbc: z.string().optional().describe('Facebook click ID from _fbc cookie'),
    fbp: z.string().optional().describe('Facebook browser ID from _fbp cookie'),
    value: z.number().optional().describe('Conversion value'),
    currency: z.string().optional().describe('Currency code (e.g. USD)'),
    contentType: z.string().optional().describe('product or product_group'),
    contentIds: z.array(z.string()).optional().describe('Product SKUs or IDs'),
    orderId: z.string().optional().describe('Order/transaction ID'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const result = await sendMetaCAPIEvent(ctx.client, {
      eventName: input.eventName as CAPIEventName,
      actionSource: (input.actionSource ?? 'website') as CAPIActionSource,
      eventSourceUrl: input.eventSourceUrl,
      eventId: input.eventId,
      value: input.value,
      currency: input.currency,
      contentType: input.contentType,
      contentIds: input.contentIds,
      orderId: input.orderId,
      userData: {
        email: input.email,
        phone: input.phone,
        firstName: input.firstName,
        lastName: input.lastName,
        city: input.city,
        state: input.state,
        zip: input.zip,
        country: input.country,
        externalId: input.externalId,
        clientIpAddress: input.clientIpAddress,
        clientUserAgent: input.clientUserAgent,
        fbc: input.fbc,
        fbp: input.fbp,
      },
    })

    if (!result.success) return toolError(result.error ?? 'Failed to send event.')

    const parts = [`Event "${input.eventName}" sent to Meta CAPI.`]
    if (result.eventsReceived) parts.push(`Events received: ${result.eventsReceived}`)
    if (result.fbTraceId) parts.push(`Trace ID: ${result.fbTraceId}`)
    if (result.messages?.length) parts.push(`Messages: ${result.messages.join(', ')}`)
    return toolOk(parts.join(' '))
  },
})

// ── Test Event ────────────────────────────────────────────────────────

export const capiTestTool = defineTool({
  name: 'capi_test',
  description: 'Send a test event to Meta CAPI to verify the configuration works. Uses the test_event_code if configured.',
  inputSchema: z.object({
    email: z.string().optional().describe('Test email to include'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const result = await sendMetaCAPIEvent(ctx.client, {
      eventName: 'PageView',
      actionSource: 'website',
      eventSourceUrl: 'https://test.example.com',
      eventId: `test_${Date.now()}`,
      userData: {
        email: input.email ?? 'test@example.com',
      },
    })

    if (!result.success) return toolError(`Test failed: ${result.error}`)
    return toolOk(`Test event sent successfully. Events received: ${result.eventsReceived ?? 'unknown'}. Trace ID: ${result.fbTraceId ?? 'none'}. Check Meta Events Manager > Test Events to confirm.`)
  },
})

// ── Disconnect ────────────────────────────────────────────────────────

export const capiDisconnectTool = defineTool({
  name: 'capi_disconnect',
  description: 'Remove Meta CAPI configuration for this workspace.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    await disconnectMetaCAPI(ctx.client)
    return toolOk('Meta CAPI disconnected.')
  },
})
