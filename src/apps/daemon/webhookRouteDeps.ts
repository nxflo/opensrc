import type { WebhookConfig } from '../../core/integrations/webhooks.js'
import type { DaemonRouteStepDeps } from './routeSteps.js'

type JsonResponse = (data: unknown, status?: number) => Response
type LogEvent = (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void

type WebhookRouteDeps = Pick<
  DaemonRouteStepDeps,
  'publicWebhook' | 'stripeWebhook' | 'booqableWebhook' | 'pipedriveWebhook' | 'genericWebhook'
>

export interface WebhookRouteDepsInput {
  sendJson: JsonResponse
  logEvent: LogEvent
  listClients: () => Promise<string[]>
  validateInboundWebhook: (client: string, webhookId: string, secret: string) => Promise<WebhookConfig | null>
  dispatchWebhookWorkflows: (webhookId: string, client: string, payload: Record<string, unknown>) => void
  upsertLeadDisposition: NonNullable<WebhookRouteDeps['genericWebhook']['upsertLeadDisposition']>
  upsertCrmFromLeadDisposition: NonNullable<WebhookRouteDeps['genericWebhook']['upsertCrmFromLeadDisposition']>
  getMetaWebhookVerifyToken: () => string
}

export function createWebhookRouteDeps(input: WebhookRouteDepsInput): WebhookRouteDeps {
  const common = {
    sendJson: input.sendJson,
    logEvent: input.logEvent,
  }

  return {
    publicWebhook: {
      ...common,
      getMetaWebhookVerifyToken: input.getMetaWebhookVerifyToken,
    },
    stripeWebhook: common,
    booqableWebhook: common,
    pipedriveWebhook: {
      ...common,
      dispatchWebhookWorkflows: input.dispatchWebhookWorkflows,
    },
    genericWebhook: {
      ...common,
      listClients: input.listClients,
      validateInboundWebhook: input.validateInboundWebhook,
      dispatchWebhookWorkflows: input.dispatchWebhookWorkflows,
      upsertLeadDisposition: input.upsertLeadDisposition,
      upsertCrmFromLeadDisposition: input.upsertCrmFromLeadDisposition,
    },
  }
}
