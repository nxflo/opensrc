import {
  createStripeCheckoutSession,
  createStripePortalSession,
  deriveBillingUpdateFromStripeEvent,
  getWorkspaceStripeBillingStatus,
  parseAndVerifyStripeWebhook,
} from '../../../core/integrations/stripeBilling.js'
import type { StripeBillingPatch, StripeWebhookEvent } from '../../../core/integrations/stripeBilling.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import { logAuditEventAsync } from '../../../core/storage/postgresStorage.js'
import type { WorkspacePermission } from '../../../core/auth/rbac.js'

type LogLevel = 'info' | 'warn' | 'error'
type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface BillingRouteDeps {
  sendJson: JsonResponse
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  hasPermission?: (workspace: WorkspaceRecord, permission: WorkspacePermission) => boolean
  buildDefaultGoogleReturnUrl: () => string
  normalizeGoogleReturnUrl: (value: string | null, fallback: string) => string
  withRedirectParams: (rawUrl: string, params: Record<string, string>) => string
  saveWorkspaceBillingPatch: (workspace: WorkspaceRecord, patch: StripeBillingPatch) => Promise<WorkspaceRecord>
  getWorkspaceByClient: (client: string) => Promise<WorkspaceRecord | null>
  getWorkspaceByStripeCustomerId: (customerId: string) => Promise<WorkspaceRecord | null>
}

export function isBillingRoute(pathname: string): boolean {
  return pathname.startsWith('/api/billing/')
}

export async function handleBillingRoute(pathname: string, req: Request, deps: BillingRouteDeps): Promise<Response | null> {
  if (!isBillingRoute(pathname)) return null

  if (pathname === '/api/billing/status' && req.method === 'GET') {
    const auth = await deps.getWorkspaceAuthContext(req)
    if (!auth) return deps.unauthorized()
    if (!canAccessBilling(deps, auth.workspace)) return deps.sendJson({ error: 'Forbidden' }, 403)
    return deps.sendJson(getWorkspaceStripeBillingStatus(auth.workspace))
  }

  if (pathname === '/api/billing/checkout' && req.method === 'POST') {
    return handleCheckout(req, deps)
  }

  if (pathname === '/api/billing/portal' && req.method === 'POST') {
    return handlePortal(req, deps)
  }

  if (pathname === '/api/billing/webhook' && req.method === 'POST') {
    return handleBillingWebhook(req, deps)
  }

  return null
}

async function handleCheckout(req: Request, deps: BillingRouteDeps): Promise<Response> {
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  if (!canAccessBilling(deps, auth.workspace)) return deps.sendJson({ error: 'Forbidden' }, 403)
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  let body: { returnTo?: string; successUrl?: string; cancelUrl?: string; priceId?: string; setupFeePriceId?: string } = {}
  try {
    body = await req.json() as { returnTo?: string; successUrl?: string; cancelUrl?: string; priceId?: string; setupFeePriceId?: string }
  } catch {
    body = {}
  }

  const fallbackReturnTo = deps.buildDefaultGoogleReturnUrl()
  const returnTo = deps.normalizeGoogleReturnUrl(body.returnTo ?? null, fallbackReturnTo)
  const successUrl = deps.normalizeGoogleReturnUrl(body.successUrl ?? null, deps.withRedirectParams(returnTo, { billing: 'success' }))
  const cancelUrl = deps.normalizeGoogleReturnUrl(body.cancelUrl ?? null, deps.withRedirectParams(returnTo, { billing: 'cancel' }))
  const priceId = typeof body.priceId === 'string' && body.priceId.trim() ? body.priceId.trim() : undefined
  const setupFeePriceId = typeof body.setupFeePriceId === 'string' && body.setupFeePriceId.trim()
    ? body.setupFeePriceId.trim()
    : undefined

  try {
    const checkout = await createStripeCheckoutSession(auth.workspace, { successUrl, cancelUrl, priceId, setupFeePriceId })
    await deps.saveWorkspaceBillingPatch(auth.workspace, {
      customerId: checkout.customerId,
      subscriptionId: checkout.subscriptionId ?? null,
      priceId: checkout.priceId,
      status: 'incomplete',
    })
    logAuditEventAsync({
      workspaceId: auth.workspace.client,
      actor: 'workspace_user',
      action: 'billing.checkout.created',
      target: `stripe_checkout:${checkout.sessionId}`,
      payload: {
        customerId: checkout.customerId,
        subscriptionId: checkout.subscriptionId ?? null,
        priceId: checkout.priceId,
        setupFeePriceId: checkout.setupFeePriceId ?? null,
      },
    })
    return deps.sendJson({
      url: checkout.checkoutUrl,
      sessionId: checkout.sessionId,
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to create Stripe checkout session.' }, 500)
  }
}

async function handlePortal(req: Request, deps: BillingRouteDeps): Promise<Response> {
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  if (!canAccessBilling(deps, auth.workspace)) return deps.sendJson({ error: 'Forbidden' }, 403)
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  let body: { returnTo?: string } = {}
  try {
    body = await req.json() as { returnTo?: string }
  } catch {
    body = {}
  }
  const fallbackReturnTo = deps.buildDefaultGoogleReturnUrl()
  const returnTo = deps.normalizeGoogleReturnUrl(body.returnTo ?? null, deps.withRedirectParams(fallbackReturnTo, { billing: 'portal' }))

  try {
    const portal = await createStripePortalSession(auth.workspace, { returnUrl: returnTo })
    await deps.saveWorkspaceBillingPatch(auth.workspace, { customerId: portal.customerId })
    logAuditEventAsync({
      workspaceId: auth.workspace.client,
      actor: 'workspace_user',
      action: 'billing.portal.created',
      target: `stripe_customer:${portal.customerId}`,
      payload: {
        customerId: portal.customerId,
      },
    })
    return deps.sendJson({ url: portal.portalUrl })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to create Stripe billing portal session.' }, 500)
  }
}

function canAccessBilling(deps: BillingRouteDeps, workspace: WorkspaceRecord): boolean {
  return deps.hasPermission?.(workspace, 'billing_access') ?? true
}

async function handleBillingWebhook(req: Request, deps: BillingRouteDeps): Promise<Response> {
  const signature = req.headers.get('stripe-signature') ?? ''
  const payload = await req.text()
  let event: StripeWebhookEvent
  try {
    event = parseAndVerifyStripeWebhook(payload, signature)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Invalid webhook signature.' }, 400)
  }

  const update = deriveBillingUpdateFromStripeEvent(event)
  if (!update) return deps.sendJson({ received: true, ignored: true })

  try {
    let workspace: WorkspaceRecord | null = null
    if (update.clientHint) {
      workspace = await deps.getWorkspaceByClient(update.clientHint)
    }
    if (!workspace && update.customerId) {
      workspace = await deps.getWorkspaceByStripeCustomerId(update.customerId)
    }
    if (!workspace) return deps.sendJson({ received: true, ignored: true, reason: 'workspace_not_found' })

    await deps.saveWorkspaceBillingPatch(workspace, update.patch)
    logAuditEventAsync({
      workspaceId: workspace.client,
      actor: 'stripe_webhook',
      action: 'billing.webhook.updated',
      target: update.customerId ? `stripe_customer:${update.customerId}` : `stripe_event:${event.id}`,
      payload: {
        eventId: event.id,
        eventType: event.type,
        customerId: update.customerId ?? null,
        clientHint: update.clientHint ?? null,
        patch: update.patch,
      },
    })
    return deps.sendJson({ received: true })
  } catch (err) {
    deps.logEvent('error', 'stripe_webhook_error', {
      error: err instanceof Error ? err.message : 'Unknown error',
      stack: err instanceof Error ? err.stack : undefined,
    })
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Webhook processing failed.' }, 500)
  }
}
