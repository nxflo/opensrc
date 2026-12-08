import { describe, expect, test } from 'bun:test'
import { createWebhookRouteDeps } from '../src/apps/daemon/webhookRouteDeps.js'
import type { WebhookConfig } from '../src/core/integrations/webhooks.js'

function sendJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status })
}

function webhookConfig(): WebhookConfig {
  return {
    id: 'leads',
    name: 'Leads',
    description: 'Lead intake',
    direction: 'inbound',
    secret: 'secret',
    createdAt: '2026-05-13T00:00:00.000Z',
    triggerCount: 0,
    enabled: true,
  }
}

describe('webhook route dependency builder', () => {
  test('wires public, provider, and generic webhook dependencies from one input', async () => {
    const events: string[] = []
    const dispatches: string[] = []
    const deps = createWebhookRouteDeps({
      sendJson,
      logEvent: (_level, event) => events.push(event),
      listClients: async () => ['client-a'],
      validateInboundWebhook: async (client, webhookId, secret) => (
        client === 'client-a' && webhookId === 'leads' && secret === 'secret' ? webhookConfig() : null
      ),
      dispatchWebhookWorkflows: (webhookId, client) => dispatches.push(`${client}:${webhookId}`),
      upsertLeadDisposition: async () => null,
      upsertCrmFromLeadDisposition: async () => ({}),
      getMetaWebhookVerifyToken: () => 'meta-token',
    })

    expect(deps.publicWebhook.getMetaWebhookVerifyToken()).toBe('meta-token')
    expect(deps.stripeWebhook.sendJson).toBe(sendJson)
    expect(deps.pipedriveWebhook.sendJson).toBe(sendJson)
    expect(await deps.genericWebhook.listClients()).toEqual(['client-a'])
    expect(await deps.genericWebhook.validateInboundWebhook('client-a', 'leads', 'secret')).toEqual(webhookConfig())

    deps.genericWebhook.dispatchWebhookWorkflows('leads', 'client-a', {})
    deps.publicWebhook.logEvent('info', 'meta_webhook_verify')
    expect(dispatches).toEqual(['client-a:leads'])
    expect(events).toEqual(['meta_webhook_verify'])
  })
})
