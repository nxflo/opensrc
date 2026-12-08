import {
  claimDueBookingAutomations,
  getBooking,
  markBookingAutomation,
  type BookingAutomationRow,
  type BookingRow,
} from '../storage/postgres/bookings.js'
import { listWorkspaces } from '../auth/workspaces.js'
import { isEmailEnabled, sendEmail, getEmailConfigStatus } from '../integrations/email.js'
import {
  renderBookingEmail,
  recipientForKind,
  type BookingEmailBrand,
  type BookingEmailData,
} from '../integrations/emails/bookingEmails.js'

// Durable booking-automation worker. Claims due rows (with a visibility timeout,
// FOR UPDATE SKIP LOCKED) and dispatches them as first-party transactional email
// — the same posture as the Stripe welcome email, NOT routed through the
// policy-gated workflow engine. Every brand value is resolved per-tenant from
// the workspace (the booking's `client`); nothing is hardcoded to a client.

const TICK_MS = 60_000
const MAX_ATTEMPTS = 5

let timer: ReturnType<typeof setTimeout> | null = null
let running = false

type Outcome = 'sent' | 'skipped' | 'failed' | 'retry'

export async function tickBookingAutomations(): Promise<{ sent: number; skipped: number; failed: number }> {
  if (running) return { sent: 0, skipped: 0, failed: 0 }
  running = true
  const brandCache = new Map<string, BookingEmailBrand>()
  let sent = 0
  let skipped = 0
  let failed = 0
  try {
    const due = await claimDueBookingAutomations()
    for (const a of due) {
      try {
        const outcome = await dispatchAutomation(a, brandCache)
        if (outcome === 'sent') sent++
        else if (outcome === 'skipped') skipped++
        else if (outcome === 'failed') failed++
      } catch (err) {
        // Unexpected throw — retry until the attempt cap, then give up.
        const terminal = a.attempts >= MAX_ATTEMPTS
        await markBookingAutomation(a.client, a.id, terminal ? 'failed' : 'retry', errMsg(err)).catch(() => undefined)
        if (terminal) failed++
      }
    }
  } catch (err) {
    console.error('[booking automations] tick failed:', err)
  } finally {
    running = false
  }
  return { sent, skipped, failed }
}

async function dispatchAutomation(a: BookingAutomationRow, cache: Map<string, BookingEmailBrand>): Promise<Outcome> {
  if (a.channel !== 'email') {
    // SMS is scaffolded but inert (no provider wired yet).
    await markBookingAutomation(a.client, a.id, 'skipped', 'channel not supported (no SMS provider)')
    return 'skipped'
  }
  if (!isEmailEnabled()) {
    await markBookingAutomation(a.client, a.id, 'skipped', 'email not configured')
    return 'skipped'
  }

  const booking = await getBooking(a.client, a.bookingId)
  if (!booking) {
    await markBookingAutomation(a.client, a.id, 'skipped', 'booking not found')
    return 'skipped'
  }
  // Never send guest-facing automations for a booking that's since been killed.
  if (booking.status === 'cancelled' || booking.status === 'refunded') {
    await markBookingAutomation(a.client, a.id, 'skipped', `booking ${booking.status}`)
    return 'skipped'
  }

  const brand = await resolveBrand(a.client, cache)
  const data = toEmailData(booking)
  const to = recipientForKind(a.kind, brand, data)
  if (!to) {
    await markBookingAutomation(a.client, a.id, 'skipped', 'no recipient address')
    return 'skipped'
  }

  const email = renderBookingEmail(a.kind, { brand, booking: data })
  const replyTo = a.kind === 'owner_notification' ? data.customerEmail ?? undefined : brand.ownerEmail ?? undefined
  const result = await sendEmail({
    to,
    from: brandedFrom(brand),
    replyTo,
    subject: email.subject,
    html: email.html,
    text: email.text,
  })

  if (result.ok) {
    await markBookingAutomation(a.client, a.id, 'sent')
    return 'sent'
  }
  const terminal = a.attempts >= MAX_ATTEMPTS
  await markBookingAutomation(a.client, a.id, terminal ? 'failed' : 'retry', result.error)
  return terminal ? 'failed' : 'retry'
}

async function resolveBrand(client: string, cache: Map<string, BookingEmailBrand>): Promise<BookingEmailBrand> {
  const cached = cache.get(client)
  if (cached) return cached

  let brandName = client
  let ownerEmail: string | null = null
  try {
    const workspaces = await listWorkspaces()
    const ws = workspaces.find((w) => w.client === client)
    if (ws) {
      brandName = ws.displayName?.trim() || client
      ownerEmail = ws.email ?? null
    }
  } catch {
    // fall through to defaults
  }

  const brand: BookingEmailBrand = {
    brandName,
    // ownerEmail is the tenant's own workspace login email (system-of-record);
    // env overrides are deployment-level fallbacks only.
    ownerEmail: ownerEmail ?? envOrNull('NXFLO_BOOKING_OWNER_EMAIL'),
    // TODO(content): move siteUrl/phone/timeZone onto a per-client booking
    // settings record. Until then they're deployment-level env fallbacks.
    siteUrl: envOrNull('NXFLO_BOOKING_SITE_URL'),
    phone: envOrNull('NXFLO_BOOKING_PHONE'),
    timeZone: envOrNull('NXFLO_BOOKING_TIMEZONE'),
  }
  cache.set(client, brand)
  return brand
}

function toEmailData(b: BookingRow): BookingEmailData {
  return {
    customerFirstName: b.customerFirstName,
    customerName: b.customerName,
    customerEmail: b.customerEmail,
    orderNumber: b.orderNumber,
    startsAt: b.startsAt,
    stopsAt: b.stopsAt,
    packageSlug: b.packageSlug,
    captain: b.captain,
    guestCount: b.guestCount,
    currency: b.currency,
    grandTotalCents: b.grandTotalCents,
    depositCents: b.depositCents,
  }
}

/** Branded From header on nxflo's verified sending domain, e.g. `"<Workspace Brand>" <noreply@nxflo.io>`. */
function brandedFrom(brand: BookingEmailBrand): string {
  const override = envOrNull('NXFLO_BOOKING_EMAIL_FROM')
  if (override) return override
  const def = getEmailConfigStatus().defaultFrom
  const match = def.match(/<([^>]+)>/)
  const address = match ? match[1] : def
  const safeName = brand.brandName.replace(/["\\]/g, '')
  return `"${safeName}" <${address}>`
}

function envOrNull(key: string): string | null {
  const v = process.env[key]?.trim()
  return v && v.length > 0 ? v : null
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function startBookingAutomations(): void {
  if (timer) return
  const loop = async () => {
    await tickBookingAutomations().catch((err) => console.error('[booking automations] loop error:', err))
    timer = setTimeout(loop, TICK_MS)
  }
  timer = setTimeout(loop, TICK_MS)
}

export function stopBookingAutomations(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}
