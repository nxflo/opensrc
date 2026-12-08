import { NXFLO_DEFAULT_EMAIL_FROM } from '../../shared/contacts.js'

const RESEND_API_BASE = 'https://api.resend.com'

export interface EmailMessage {
  to: string
  from?: string
  subject: string
  html: string
  text: string
  replyTo?: string
}

export interface EmailSendResult {
  ok: boolean
  id?: string
  error?: string
}

export interface EmailConfigStatus {
  enabled: boolean
  hasApiKey: boolean
  defaultFrom: string
}

function getResendApiKey(): string {
  return (process.env.RESEND_API_KEY ?? process.env.NXFLO_RESEND_API_KEY ?? '').trim()
}

function getDefaultFromAddress(): string {
  return (process.env.NXFLO_EMAIL_FROM ?? NXFLO_DEFAULT_EMAIL_FROM).trim()
}

export function isEmailEnabled(): boolean {
  return getResendApiKey().length > 0
}

export function getEmailConfigStatus(): EmailConfigStatus {
  const apiKey = getResendApiKey()
  return {
    enabled: apiKey.length > 0,
    hasApiKey: apiKey.length > 0,
    defaultFrom: getDefaultFromAddress(),
  }
}

export async function sendEmail(message: EmailMessage): Promise<EmailSendResult> {
  const apiKey = getResendApiKey()
  if (!apiKey) {
    return { ok: false, error: 'RESEND_API_KEY not configured' }
  }

  const body: Record<string, unknown> = {
    from: message.from ?? getDefaultFromAddress(),
    to: [message.to],
    subject: message.subject,
    html: message.html,
    text: message.text,
  }
  if (message.replyTo) body.reply_to = message.replyTo

  try {
    const res = await fetch(`${RESEND_API_BASE}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    const text = await res.text()
    let payload: Record<string, unknown> = {}
    if (text) {
      try {
        payload = JSON.parse(text) as Record<string, unknown>
      } catch {
        payload = { raw: text }
      }
    }

    if (!res.ok) {
      const message = typeof payload.message === 'string'
        ? payload.message
        : `Resend API error (${res.status})`
      return { ok: false, error: message }
    }

    const id = typeof payload.id === 'string' ? payload.id : undefined
    return { ok: true, id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Email send failed' }
  }
}
