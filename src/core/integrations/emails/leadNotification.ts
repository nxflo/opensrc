export interface LeadNotificationInput {
  source: string
  email: string
  name?: string
  company?: string
  role?: string
  spend?: string
  bottleneck?: string
  phone?: string
  ip?: string
  referer?: string
  leadId?: number
}

export interface RenderedLeadEmail {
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
}

function row(label: string, value?: string | number): string {
  if (value === undefined || value === null || value === '') return ''
  const v = typeof value === 'number' ? String(value) : value
  return `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;vertical-align:top;width:120px;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#111827;font-size:14px;">${escapeHtml(v)}</td></tr>`
}

function textRow(label: string, value?: string | number): string {
  if (value === undefined || value === null || value === '') return ''
  return `${label}: ${value}\n`
}

export function renderLeadNotificationEmail(input: LeadNotificationInput): RenderedLeadEmail {
  const subject = `[nxflo] New lead — ${input.email}${input.company ? ` (${input.company})` : ''}`

  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:32px;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;padding:32px;">
    <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#6b7280;margin-bottom:8px;">${escapeHtml(input.source)}</div>
    <h1 style="font-size:18px;color:#111827;margin:0 0 24px 0;font-weight:600;">New lead from ${escapeHtml(input.email)}</h1>
    <table style="width:100%;border-collapse:collapse;">
      ${row('Name', input.name)}
      ${row('Email', input.email)}
      ${row('Phone', input.phone)}
      ${row('Company', input.company)}
      ${row('Role', input.role)}
      ${row('Spend', input.spend)}
      ${row('Bottleneck', input.bottleneck)}
      ${row('Source URL', input.referer)}
      ${row('IP', input.ip)}
      ${row('Lead ID', input.leadId)}
    </table>
  </div>
</body></html>`

  const text = `${input.source}\nNew lead from ${input.email}\n\n` +
    textRow('Name', input.name) +
    textRow('Email', input.email) +
    textRow('Phone', input.phone) +
    textRow('Company', input.company) +
    textRow('Role', input.role) +
    textRow('Spend', input.spend) +
    textRow('Bottleneck', input.bottleneck) +
    textRow('Source URL', input.referer) +
    textRow('IP', input.ip) +
    textRow('Lead ID', input.leadId)

  return { subject, html, text }
}
