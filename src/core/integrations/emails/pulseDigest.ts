import { PULSE_GLOBAL_CLIENT, type PulseRow } from '../../storage/postgres/telemetryPulse.js'

// Operator digest for newly inserted telemetry-pulse alerts. Same rendered
// shape as leadNotification.ts: { subject, html, text }. Deliberately plain —
// this is an ops signal, not marketing collateral.

export interface PulseDigestInput {
  alerts: PulseRow[]
  /** Queued postmortem tasks + their ready-to-paste chat commands. */
  postmortems?: Array<{ task: PulseRow; command: string }>
}

export interface RenderedPulseDigest {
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

function scopeLabel(client: string): string {
  return client === PULSE_GLOBAL_CLIENT ? 'platform' : client
}

export function renderPulseDigestEmail(input: PulseDigestInput): RenderedPulseDigest {
  const count = input.alerts.length
  const date = (input.alerts[0]?.createdAt ?? new Date().toISOString()).slice(0, 10)
  const subject = `[nxflo pulse] ${count} alert${count === 1 ? '' : 's'} — ${date}`

  const htmlRows = input.alerts
    .map(
      (a) =>
        `<tr>` +
        `<td style="padding:6px 12px 6px 0;color:#6b7280;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;vertical-align:top;width:120px;">${escapeHtml(scopeLabel(a.client))}</td>` +
        `<td style="padding:6px 0;color:#111827;font-size:14px;">${escapeHtml(a.summary)}</td>` +
        `</tr>`,
    )
    .join('')

  const postmortems = input.postmortems ?? []
  const postmortemHtml = postmortems.length
    ? [
        `<h3 style="font-size:14px;color:#111827;margin-top:20px;">Queued postmortems (paste into chat to run)</h3>`,
        ...postmortems.map(
          ({ task, command }) =>
            `<p style="color:#111827;font-size:13px;margin:8px 0 2px;">[${escapeHtml(scopeLabel(task.client))}] ${escapeHtml(task.summary)}</p>` +
            `<pre style="background:#f3f4f6;color:#111827;padding:8px 10px;border-radius:4px;font-size:12px;white-space:pre-wrap;word-break:break-word;">${escapeHtml(command)}</pre>`,
        ),
      ].join('')
    : ''

  const html = [
    `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:560px;">`,
    `<h2 style="font-size:16px;color:#111827;">Telemetry pulse — ${count} new alert${count === 1 ? '' : 's'}</h2>`,
    `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${htmlRows}</table>`,
    postmortemHtml,
    `<p style="color:#6b7280;font-size:12px;margin-top:16px;">Rows live in nxflo_telemetry_pulse (status=open). Alerts are deduped per time bucket — a sustained incident emails once per bucket, not per tick.</p>`,
    `</div>`,
  ].join('')

  const text = [
    `Telemetry pulse — ${count} new alert${count === 1 ? '' : 's'}`,
    '',
    ...input.alerts.map((a) => `- [${scopeLabel(a.client)}] ${a.summary}`),
    ...(postmortems.length
      ? [
          '',
          'Queued postmortems (paste into chat to run):',
          ...postmortems.flatMap(({ task, command }) => [`- [${scopeLabel(task.client)}] ${task.summary}`, `  ${command}`]),
        ]
      : []),
    '',
    'Rows live in nxflo_telemetry_pulse (status=open).',
  ].join('\n')

  return { subject, html, text }
}
