import { NXFLO_CONTACT_EMAILS } from '../../../shared/contacts.js'

export interface WelcomeStarterEmailInput {
  to: string
  displayName?: string
  workspaceLoginUrl: string
  trialDays?: number
  trialFeeUsd?: number
  cadence?: 'monthly' | 'annual'
}

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderWelcomeStarterEmail(input: WelcomeStarterEmailInput): RenderedEmail {
  const greetingName = input.displayName ? input.displayName.split(' ')[0] : 'there'
  const cadence = input.cadence ?? 'monthly'
  const recurringPrice = cadence === 'annual' ? '$3,500/yr' : '$350/mo'

  const trialLine = (input.trialDays && input.trialFeeUsd)
    ? `You're on a ${input.trialDays}-day trial — your card was charged $${input.trialFeeUsd} today. Your full ${recurringPrice} subscription kicks in on day ${input.trialDays + 1}. Cancel anytime before then if it's not a fit.`
    : ''

  const subject = 'Welcome to nxflo — your workspace is ready'

  const text = [
    `Hey ${greetingName},`,
    '',
    'Welcome to nxflo. Your Starter workspace is provisioned and ready to use.',
    '',
    ...(trialLine ? [trialLine, ''] : []),
    'Log in here:',
    input.workspaceLoginUrl,
    '',
    'What to do first (in order, takes ~10 minutes):',
    '1. Run /brand-onboard — captures your voice, services, and target customers.',
    '2. Connect your ad accounts under Settings → Integrations (Meta, Google Ads, GA4, plus 3 more).',
    '3. Send your first prompt: try "audit my Google Ads from the last 30 days" or "draft 5 Meta ad headlines for [your service]."',
    '',
    'A reminder on billing: your subscription includes platform access. AI/API credits used are metered and billed separately based on consumption — you can see live usage on your dashboard.',
    '',
    'Need help? Reply to this email — it goes straight to support.',
    '',
    '— nxflo team',
    NXFLO_CONTACT_EMAILS.support,
  ].join('\n')

  const safeUrl = escapeHtml(input.workspaceLoginUrl)
  const safeName = escapeHtml(greetingName)
  const trialHtml = trialLine ? `<p>${escapeHtml(trialLine)}</p>` : ''

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Welcome to nxflo</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px; color: #111; line-height: 1.6; background: #fff;">
  <p>Hey ${safeName},</p>
  <p>Welcome to nxflo. Your Starter workspace is provisioned and ready to use.</p>
  ${trialHtml}
  <p style="margin: 28px 0;">
    <a href="${safeUrl}" style="display: inline-block; background: #0a0a0a; color: #fff; padding: 14px 28px; text-decoration: none; font-weight: 600; border-radius: 4px;">Open your workspace</a>
  </p>
  <p><strong>What to do first</strong> (in order, takes ~10 minutes):</p>
  <ol>
    <li>Run <code style="background: #f4f4f5; padding: 2px 6px; border-radius: 3px;">/brand-onboard</code> — captures your voice, services, target customers.</li>
    <li>Connect your ad accounts under <em>Settings → Integrations</em> (Meta, Google Ads, GA4, plus 3 more).</li>
    <li>Send your first prompt: try <em>"audit my Google Ads from the last 30 days"</em> or <em>"draft 5 Meta ad headlines for [your service]."</em></li>
  </ol>
  <p style="background: #f9fafb; border-left: 3px solid #d4d4d8; padding: 12px 16px; margin: 24px 0; color: #444;">
    <strong>On billing:</strong> your subscription includes platform access. AI/API credits used are metered and billed separately based on consumption — see live usage on your dashboard.
  </p>
  <p>Need help? Reply to this email — it goes straight to support.</p>
  <p style="margin-top: 32px; color: #555;">
    — nxflo team<br>
    <a href="mailto:${NXFLO_CONTACT_EMAILS.support}" style="color: #555;">${NXFLO_CONTACT_EMAILS.support}</a>
  </p>
</body>
</html>`

  return { subject, html, text }
}
