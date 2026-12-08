import {
  parseAndVerifyStripeWebhook,
  deriveBillingUpdateFromStripeEvent,
} from '../../../core/integrations/stripeBilling.js'
import { provisionWorkspaceFromCheckoutSession } from '../../../core/auth/provisionFromCheckout.js'
import { issueWorkspaceInvite } from '../../../core/auth/invites.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import { sendEmail, isEmailEnabled } from '../../../core/integrations/email.js'
import { renderWelcomeStarterEmail } from '../../../core/integrations/emails/welcomeStarter.js'
import { NXFLO_CONTACT_EMAILS } from '../../../shared/contacts.js'
import { isOneTimeInviteLinksEnabled } from '../../../shared/config/featureFlags.js'
import { getPublicUrl } from '../../../shared/config/deployment.js'

const STRIPE_WEBHOOK_PATH = '/api/webhooks/stripe'

type LogLevel = 'info' | 'warn' | 'error'

export interface StripeWebhookDeps {
  sendJson: (data: unknown, status?: number) => Response
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
}

function getReplyTo(): string {
  return (process.env.NXFLO_EMAIL_REPLY_TO ?? NXFLO_CONTACT_EMAILS.support).trim()
}

export async function handleStripeWebhookRoute(
  pathname: string,
  req: Request,
  deps: StripeWebhookDeps,
): Promise<Response | null> {
  if (pathname !== STRIPE_WEBHOOK_PATH) return null
  if (req.method !== 'POST') {
    return deps.sendJson({ error: 'Method not allowed' }, 405)
  }

  const signatureHeader = req.headers.get('stripe-signature') ?? ''
  if (!signatureHeader) {
    deps.logEvent('warn', 'stripe_webhook_no_signature', {})
    return deps.sendJson({ error: 'Missing stripe-signature header' }, 400)
  }

  // CRITICAL: Stripe signs the raw request body, NOT parsed JSON. Read as text.
  const rawBody = await req.text()

  let event
  try {
    event = parseAndVerifyStripeWebhook(rawBody, signatureHeader)
  } catch (err) {
    deps.logEvent('warn', 'stripe_webhook_invalid', {
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.sendJson({ error: 'Invalid signature' }, 400)
  }

  deps.logEvent('info', 'stripe_webhook_received', {
    eventId: event.id,
    eventType: event.type,
  })

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object
      const sessionId = typeof session.id === 'string' ? session.id : ''
      const mode = typeof session.mode === 'string' ? session.mode : ''

      if (mode !== 'subscription' || !sessionId) {
        deps.logEvent('info', 'stripe_checkout_ignored', { sessionId, mode })
        return deps.sendJson({ ok: true, ignored: 'non-subscription mode' })
      }

      const result = await provisionWorkspaceFromCheckoutSession(sessionId)

      deps.logEvent('info', 'stripe_workspace_provisioned', {
        workspaceTokenPrefix: result.workspace.token.slice(0, 8),
        client: result.workspace.client,
        created: result.created,
        email: result.workspace.email,
        priceId: result.details.recurringPriceId,
        cadence: result.details.cadence,
        trialFeeUsd: result.details.trialFeeUsd,
        trialPeriodDays: result.details.trialPeriodDays,
      })

      let emailResult: { ok: boolean; id?: string; error?: string } | null = null
      if (result.created && result.workspace.email && isEmailEnabled()) {
        const loginUrl = await buildWorkspaceLoginUrl(result.workspace)
        const rendered = renderWelcomeStarterEmail({
          to: result.workspace.email,
          displayName: result.workspace.displayName,
          workspaceLoginUrl: loginUrl,
          trialDays: result.details.trialPeriodDays,
          trialFeeUsd: result.details.trialFeeUsd,
          cadence: result.details.cadence,
        })

        emailResult = await sendEmail({
          to: result.workspace.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          replyTo: getReplyTo(),
        })

        deps.logEvent(
          emailResult.ok ? 'info' : 'warn',
          'stripe_welcome_email',
          {
            to: result.workspace.email,
            ok: emailResult.ok,
            resendId: emailResult.id,
            error: emailResult.error,
          },
        )
      } else if (result.created && result.workspace.email && !isEmailEnabled()) {
        deps.logEvent('warn', 'stripe_welcome_email_skipped_no_resend', {
          to: result.workspace.email,
          workspaceTokenPrefix: result.workspace.token.slice(0, 8),
        })
      }

      return deps.sendJson({
        ok: true,
        provisioned: result.created,
        workspaceClient: result.workspace.client,
        emailSent: emailResult?.ok ?? false,
      })
    }

    // Subscription/invoice lifecycle events — log only in Phase 1.
    // Phase 1.5 will look up workspace by customerId and apply billing patch.
    const update = deriveBillingUpdateFromStripeEvent(event)
    if (update) {
      deps.logEvent('info', 'stripe_lifecycle_event_received', {
        eventType: event.type,
        customerId: update.customerId,
        patch: update.patch,
      })
    }

    return deps.sendJson({ ok: true })
  } catch (err) {
    deps.logEvent('error', 'stripe_webhook_handler_error', {
      eventType: event.type,
      eventId: event.id,
      error: err instanceof Error ? err.message : String(err),
    })
    // 500 → Stripe will retry (idempotent: provisioning by email)
    return deps.sendJson({ error: 'Handler failed' }, 500)
  }
}

async function buildWorkspaceLoginUrl(workspace: WorkspaceRecord): Promise<string> {
  const publicUrl = getPublicUrl()
  if (!isOneTimeInviteLinksEnabled()) {
    return `${publicUrl}/login#token=${encodeURIComponent(workspace.token)}`
  }
  const invite = await issueWorkspaceInvite(workspace)
  return `${publicUrl}/login#invite=${encodeURIComponent(invite.inviteToken)}`
}
