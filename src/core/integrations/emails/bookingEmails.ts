import type { BookingAutomationKind } from '../../bookings/bookingStatus.js'

// Transactional booking emails. PLATFORM code — every brand-specific value
// (name, from address, owner recipient, timezone, site URL) is INJECTED via the
// BookingEmailBrand the caller resolves from the tenant workspace. Nothing here
// is hardcoded to a specific client.

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

export interface BookingEmailBrand {
  brandName: string
  siteUrl?: string | null
  ownerEmail?: string | null
  phone?: string | null
  /** IANA tz for formatting trip times (tenant setting); undefined → server tz. */
  timeZone?: string | null
}

export interface BookingEmailData {
  customerFirstName?: string | null
  customerName?: string | null
  customerEmail?: string | null
  orderNumber?: string | null
  startsAt?: string | null
  stopsAt?: string | null
  packageSlug?: string | null
  captain?: string | null
  guestCount?: number | null
  currency?: string | null
  grandTotalCents?: number | null
  depositCents?: number | null
}

export interface BookingEmailContext {
  brand: BookingEmailBrand
  booking: BookingEmailData
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function firstName(b: BookingEmailData): string {
  if (b.customerFirstName) return b.customerFirstName
  if (b.customerName) return b.customerName.split(' ')[0]
  return 'there'
}

function fmtMoney(cents?: number | null, currency?: string | null): string | null {
  if (cents == null || !Number.isFinite(cents)) return null
  const amount = cents / 100
  const cur = (currency ?? 'USD').toUpperCase()
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${cur}`
  }
}

function fmtWhen(iso?: string | null, timeZone?: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
      timeZoneName: 'short',
    }).format(d)
  } catch {
    return d.toUTCString()
  }
}

function shell(brand: BookingEmailBrand, heading: string, bodyHtml: string): string {
  const site = brand.siteUrl ? escapeHtml(brand.siteUrl) : null
  return [
    `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#1a1a1a;line-height:1.55;">`,
    `<h1 style="font-size:20px;margin:0 0 16px;">${escapeHtml(heading)}</h1>`,
    bodyHtml,
    `<hr style="border:none;border-top:1px solid #e6e6e6;margin:28px 0 16px;">`,
    `<p style="font-size:12px;color:#888;margin:0;">${escapeHtml(brand.brandName)}${
      brand.phone ? ` · ${escapeHtml(brand.phone)}` : ''
    }${site ? ` · <a href="${site}" style="color:#888;">${site.replace(/^https?:\/\//, '')}</a>` : ''}</p>`,
    `</div>`,
  ].join('')
}

function tripFacts(b: BookingEmailData, brand: BookingEmailBrand): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = []
  const when = fmtWhen(b.startsAt, brand.timeZone)
  if (when) facts.push({ label: 'When', value: when })
  if (b.packageSlug) facts.push({ label: 'Package', value: b.packageSlug })
  if (b.captain) facts.push({ label: 'Captain', value: b.captain })
  if (b.guestCount) facts.push({ label: 'Guests', value: String(b.guestCount) })
  const total = fmtMoney(b.grandTotalCents, b.currency)
  if (total) facts.push({ label: 'Total', value: total })
  const deposit = fmtMoney(b.depositCents, b.currency)
  if (deposit) facts.push({ label: 'Refundable deposit', value: deposit })
  if (b.orderNumber) facts.push({ label: 'Confirmation', value: b.orderNumber })
  return facts
}

function factsHtml(facts: { label: string; value: string }[]): string {
  if (!facts.length) return ''
  return (
    `<table style="font-size:14px;border-collapse:collapse;margin:8px 0 4px;">` +
    facts
      .map(
        (f) =>
          `<tr><td style="padding:4px 16px 4px 0;color:#666;">${escapeHtml(f.label)}</td>` +
          `<td style="padding:4px 0;"><strong>${escapeHtml(f.value)}</strong></td></tr>`,
      )
      .join('') +
    `</table>`
  )
}

function factsText(facts: { label: string; value: string }[]): string {
  return facts.map((f) => `${f.label}: ${f.value}`).join('\n')
}

// ── the five templates ───────────────────────────────────────────────────────

export function renderBookingConfirmation(ctx: BookingEmailContext): RenderedEmail {
  const { brand, booking } = ctx
  const facts = tripFacts(booking, brand)
  const subject = `You're booked with ${brand.brandName}${booking.orderNumber ? ` — ${booking.orderNumber}` : ''}`
  const text = [
    `Hi ${firstName(booking)},`,
    '',
    `Your booking with ${brand.brandName} is confirmed. Here are the details:`,
    '',
    factsText(facts),
    '',
    `We'll send a reminder the day before. Questions? Just reply to this email.`,
    '',
    `— ${brand.brandName}`,
  ].join('\n')
  const html = shell(
    brand,
    `You're booked, ${escapeHtml(firstName(booking))} 🌊`,
    `<p style="font-size:14px;">Your booking with <strong>${escapeHtml(brand.brandName)}</strong> is confirmed. Here are the details:</p>${factsHtml(
      facts,
    )}<p style="font-size:14px;">We'll send a reminder the day before. Questions? Just reply to this email.</p>`,
  )
  return { subject, html, text }
}

export function renderBookingReminder(ctx: BookingEmailContext): RenderedEmail {
  const { brand, booking } = ctx
  const facts = tripFacts(booking, brand)
  const when = fmtWhen(booking.startsAt, brand.timeZone)
  const subject = `Tomorrow: your trip with ${brand.brandName}`
  const text = [
    `Hi ${firstName(booking)},`,
    '',
    `Quick reminder — your trip with ${brand.brandName} is coming up${when ? ` (${when})` : ''}.`,
    '',
    factsText(facts),
    '',
    `Bring sunscreen, a hat, and soft-soled shoes. Reply with any questions.`,
    '',
    `— ${brand.brandName}`,
  ].join('\n')
  const html = shell(
    brand,
    `See you soon, ${escapeHtml(firstName(booking))}`,
    `<p style="font-size:14px;">Quick reminder — your trip with <strong>${escapeHtml(
      brand.brandName,
    )}</strong> is coming up${when ? ` (<strong>${escapeHtml(when)}</strong>)` : ''}.</p>${factsHtml(
      facts,
    )}<p style="font-size:14px;">Bring sunscreen, a hat, and soft-soled shoes. Reply with any questions.</p>`,
  )
  return { subject, html, text }
}

export function renderBookingReviewRequest(ctx: BookingEmailContext): RenderedEmail {
  const { brand, booking } = ctx
  const subject = `How was your trip with ${brand.brandName}?`
  const reviewLine = brand.siteUrl ? `Leave a review: ${brand.siteUrl}` : 'Just reply and let us know how it went.'
  const text = [
    `Hi ${firstName(booking)},`,
    '',
    `Thanks for spending the day with ${brand.brandName} — we hope it was unforgettable.`,
    '',
    `If you have a minute, a quick review means the world to a small crew. ${reviewLine}`,
    '',
    `Hope to have you back on the water soon.`,
    '',
    `— ${brand.brandName}`,
  ].join('\n')
  const cta = brand.siteUrl
    ? `<p style="font-size:14px;"><a href="${escapeHtml(brand.siteUrl)}" style="display:inline-block;background:#1a1a1a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;">Leave a review</a></p>`
    : `<p style="font-size:14px;">Just reply and let us know how it went.</p>`
  const html = shell(
    brand,
    `How was it, ${escapeHtml(firstName(booking))}?`,
    `<p style="font-size:14px;">Thanks for spending the day with <strong>${escapeHtml(
      brand.brandName,
    )}</strong> — we hope it was unforgettable.</p><p style="font-size:14px;">If you have a minute, a quick review means the world to a small crew.</p>${cta}`,
  )
  return { subject, html, text }
}

export function renderDepositRelease(ctx: BookingEmailContext): RenderedEmail {
  const { brand, booking } = ctx
  const deposit = fmtMoney(booking.depositCents, booking.currency)
  const subject = `Your deposit has been released — ${brand.brandName}`
  const text = [
    `Hi ${firstName(booking)},`,
    '',
    `Good news — your refundable security deposit${deposit ? ` of ${deposit}` : ''} has been released back to your card. It may take a few business days to appear, depending on your bank.`,
    '',
    `Thanks again for boating with ${brand.brandName}.`,
    '',
    `— ${brand.brandName}`,
  ].join('\n')
  const html = shell(
    brand,
    `Deposit released`,
    `<p style="font-size:14px;">Good news — your refundable security deposit${
      deposit ? ` of <strong>${escapeHtml(deposit)}</strong>` : ''
    } has been released back to your card. It may take a few business days to appear, depending on your bank.</p><p style="font-size:14px;">Thanks again for boating with <strong>${escapeHtml(
      brand.brandName,
    )}</strong>.</p>`,
  )
  return { subject, html, text }
}

export function renderOwnerNotification(ctx: BookingEmailContext): RenderedEmail {
  const { brand, booking } = ctx
  const facts = tripFacts(booking, brand)
  const who = booking.customerName ?? booking.customerEmail ?? 'A guest'
  const subject = `New booking${booking.orderNumber ? ` ${booking.orderNumber}` : ''} — ${who}`
  const contact = [booking.customerEmail, booking.customerName].filter(Boolean).join(' · ')
  const text = [
    `New booking for ${brand.brandName}.`,
    '',
    `Guest: ${who}`,
    contact ? `Contact: ${contact}` : '',
    '',
    factsText(facts),
  ]
    .filter(Boolean)
    .join('\n')
  const html = shell(
    brand,
    `New booking 🎉`,
    `<p style="font-size:14px;">New booking for <strong>${escapeHtml(brand.brandName)}</strong>.</p><p style="font-size:14px;">Guest: <strong>${escapeHtml(
      String(who),
    )}</strong>${contact ? `<br>${escapeHtml(contact)}` : ''}</p>${factsHtml(facts)}`,
  )
  return { subject, html, text }
}

/** Pick the renderer for an automation kind. */
export function renderBookingEmail(kind: BookingAutomationKind, ctx: BookingEmailContext): RenderedEmail {
  switch (kind) {
    case 'confirmation':
      return renderBookingConfirmation(ctx)
    case 'reminder_24h':
      return renderBookingReminder(ctx)
    case 'review_request':
      return renderBookingReviewRequest(ctx)
    case 'deposit_release_reminder':
      return renderDepositRelease(ctx)
    case 'owner_notification':
      return renderOwnerNotification(ctx)
  }
}

/** Who receives this automation: the owner for owner_notification, else the guest. */
export function recipientForKind(kind: BookingAutomationKind, brand: BookingEmailBrand, booking: BookingEmailData): string | null {
  if (kind === 'owner_notification') return brand.ownerEmail ?? null
  return booking.customerEmail ?? null
}
