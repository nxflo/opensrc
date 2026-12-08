import { runAgent } from '../../../core/agents/runner.js'
import { getInteractiveAnthropic } from '../../../core/workflows/anthropicProvider.js'
import { monthlyWidgetCostForClient } from '../../../core/session/budget.js'
import { WIDGET_COST_WORKFLOW_ID, recordWorkflowCostEntry } from '../../../core/storage/postgres/workflowCosts.js'
import { effectiveBookingWindows, type WidgetBookingConfig, type WidgetBookingMode } from '../../../core/auth/workspaces.js'
import { loadClientMemory } from '../../../core/memory/clientMemory.js'
import {
  leadDispositionFromFormPayload,
  sanitizeLeadDispositionInput,
  type LeadDispositionRow,
  type SanitizedLeadDispositionInput,
} from '../../../core/storage/postgresStorage.js'
import type { CrmActivityCreateInput, CrmActivityRow, CrmLeadUpsertResult } from '../../../core/storage/postgres/crm.js'
import type { CAPIEventParams, CAPISendResult } from '../../../core/integrations/capi/index.js'
import type { EmailMessage, EmailSendResult } from '../../../core/integrations/email.js'
// Reuse the widget chat route's shared security primitives — ONE workspace cache,
// ONE 404 string (so the booking endpoint can't be used as a tenant-enumeration
// oracle that the chat endpoint isn't), the same body cap + slug normalizer.
import {
  WIDGET_MAX_BODY_BYTES,
  WIDGET_UNAVAILABLE_404,
  normalizeClient,
  replyBody,
  resolveWorkspaceInfo,
} from './widgetChat.js'

// Public, unauthenticated booking endpoint for the embeddable widget. Two shapes,
// picked by the tenant's SERVER-SIDE booking.mode (never the visitor):
//   - 'dropoff' (default): the customer brings equipment to the shop. They pick a
//     drop-off window + describe their device/problem.
//   - 'onsite': the crew comes to the customer (an in-home / on-site estimate — floor
//     removal, roofing, etc.). The customer picks a window + gives a service address
//     and what they want quoted.
// Either way the server writes a CRM lead (disposition 'estimate_scheduled') with an
// AI-written intake brief FOR THE SHOP/CREW, fires Meta CAPI ('Schedule'), and emails
// the shop. Security posture is IDENTICAL to widgetChat + the existing /api/forms/lead
// (which already accepts public CRM-writing leads):
//   - The only LLM call (the brief) runs toolMode:'none' — no read/write tool is
//     ever reachable, so a jailbroken brief can at most write attacker-chosen text
//     into a CRM note, no higher-trust than the visitor's own free-text problem.
//   - disposition/dueAt/timeWindow/device are validated server-side, never model-
//     decided; timeWindow MUST be one of the tenant's configured windows.
//   - per-IP + per-client rate limits, 16KB body cap, and the widget's OWN budget
//     envelope (WIDGET_COST_WORKFLOW_ID, excluded from the tenant product budget).
//   - the confirmation returned to the visitor is composed from validated fields,
//     never from model output.

type LogLevel = 'info' | 'warn' | 'error'

export interface WidgetBookingRouteDeps {
  sendCorsJson: (req: Request, data: unknown, status?: number) => Response
  corsPreflight: (req: Request) => Response
  requestIp: (req: Request) => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  getMetaCAPIStatus: (client: string) => Promise<{ connected: boolean; pixelId?: string }>
  sendMetaCAPIEvent: (client: string, params: CAPIEventParams) => Promise<CAPISendResult>
  isEmailEnabled: () => boolean
  sendEmail: (message: EmailMessage) => Promise<EmailSendResult>
  upsertLeadDisposition: (input: SanitizedLeadDispositionInput) => Promise<LeadDispositionRow | null>
  // Widened to unknown to match the demo dep boundary (the real crm.js fn returns
  // CrmLeadUpsertResult — cast at the call site where we read deal/contact ids).
  upsertCrmFromLeadDisposition: (row: LeadDispositionRow) => Promise<unknown>
  createCrmActivity: (client: string, input: CrmActivityCreateInput) => Promise<CrmActivityRow>
  runBackgroundTask?: (task: Promise<void>) => void
  /** Fallback booking notification address (NXFLO_LEAD_NOTIFICATION_EMAIL); unset = no fallback email. */
  notificationRecipient?: string
}

const WIDGET_BOOKING_ROUTE = '/api/widget/booking'
const MAX_DEVICE_CHARS = 240
const MAX_ISSUE_CHARS = 2000
const MAX_NAME_CHARS = 200
const MAX_ADDRESS_CHARS = 240
const PER_BRIEF_BUDGET_USD = 0.1
const PER_IP_BOOKINGS_PER_MIN = 6
const PER_CLIENT_BOOKINGS_PER_MIN = 30
const BOOKING_TEMPERATURE = 0.2
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000

export function isWidgetBookingRoute(pathname: string): boolean {
  return pathname === WIDGET_BOOKING_ROUTE
}

type BookingGuard =
  | { ok: true; booking: WidgetBookingConfig; instructions: string }
  | { ok: false; status: number; error: string; reason: string }

// Gate before any LLM/CRM work. Booking is opt-in WITHIN an already-enabled widget;
// unknown-client / widget-off / booking-off all return the byte-identical 404 so the
// caller can't tell which tenants exist or have booking on (no enumeration oracle).
async function bookingGuard(client: string): Promise<BookingGuard> {
  const info = await resolveWorkspaceInfo(client)
  if (!info.exists || !info.enabled || !info.booking?.enabled) {
    let reason = 'booking_disabled'
    if (!info.exists) reason = 'unknown_client'
    else if (!info.enabled) reason = 'widget_disabled'
    return { ok: false, status: 404, error: WIDGET_UNAVAILABLE_404, reason }
  }
  const spent = await monthlyWidgetCostForClient(client)
  if (spent + PER_BRIEF_BUDGET_USD > info.cap) {
    return {
      ok: false,
      status: 503,
      error: "Online booking is taking a quick break. Leave your email and we'll follow up.",
      reason: 'budget_exceeded',
    }
  }
  return { ok: true, booking: info.booking, instructions: info.instructions }
}

function trimStr(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

// Friendly date label for the visitor-facing confirmation (server-composed, never
// model output). Falls back to the raw ISO date if formatting fails.
function prettyDate(dropoffDate: string): string {
  try {
    return new Date(`${dropoffDate}T12:00:00Z`).toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
    })
  } catch {
    return dropoffDate
  }
}

function buildBriefPrompt(opts: {
  client: string
  mode: WidgetBookingMode
  device: string
  issue: string
  address: string
  brand: string
  bookingInstructions: string
}): string {
  if (opts.mode === 'onsite') {
    return [
      `You are writing a short intake brief FOR THE ESTIMATING CREW at "${opts.client}" about an in-home / on-site estimate a customer just booked on the website. The customer will NOT see this — it is internal prep so the crew knows what they are walking into.`,
      'Output EXACTLY these four labeled lines and nothing else (no preamble, no markdown headers):',
      'Service: <what the customer wants quoted — type of work + any size/scope they gave, or "not specified">',
      "Project details: <plain restatement of the customer's own words>",
      'What to expect on-site: <1-2 grounded prep notes for the visit; never promise a price, scope, or timeline>',
      'Urgency: <low / normal / high, with a 3-6 word reason inferred from the wording>',
      'Rules: ground everything ONLY in the customer text below. Never invent measurements, prices, materials, or timelines. Keep the whole brief under 120 words.',
      ...(opts.bookingInstructions ? ['', 'Shop guidance:', opts.bookingInstructions] : []),
      '',
      '## What the customer wants quoted',
      opts.device,
      '',
      '## Customer-described project',
      opts.issue,
      ...(opts.address ? ['', '## Service address', opts.address] : []),
      '',
      '## Shop/brand context (for terminology only)',
      opts.brand || '(none on file)',
    ].join('\n')
  }
  return [
    `You are writing a short intake brief FOR THE TECHNICIANS at "${opts.client}" about a device drop-off a customer just booked on the website. The customer will NOT see this — it is internal prep so the team knows what is coming in.`,
    'Output EXACTLY these four labeled lines and nothing else (no preamble, no markdown headers):',
    'Device: <make/model/type as best understood, or "not specified">',
    "Reported problem: <plain restatement of the customer's own words>",
    'What to expect: <1-2 grounded checks the tech might start with; never promise a diagnosis, price, or turnaround>',
    'Urgency: <low / normal / high, with a 3-6 word reason inferred from the wording>',
    'Rules: ground everything ONLY in the customer text below. Never invent specs, prices, parts, or timelines. Keep the whole brief under 120 words.',
    ...(opts.bookingInstructions ? ['', 'Shop guidance:', opts.bookingInstructions] : []),
    '',
    '## Customer-provided device',
    opts.device,
    '',
    '## Customer-described problem',
    opts.issue,
    '',
    '## Shop/brand context (for terminology only)',
    opts.brand || '(none on file)',
  ].join('\n')
}

export async function handleWidgetBookingRoute(
  pathname: string,
  req: Request,
  deps: WidgetBookingRouteDeps,
): Promise<Response | null> {
  if (!isWidgetBookingRoute(pathname)) return null
  if (req.method === 'OPTIONS') return deps.corsPreflight(req)
  if (req.method !== 'POST') return deps.sendCorsJson(req, { error: 'Method not allowed' }, 405)

  const ip = deps.requestIp(req)
  if (deps.isRateLimited(`widget-booking:${ip}`, PER_IP_BOOKINGS_PER_MIN)) {
    deps.logEvent('warn', 'widget_booking_rate_limited', { ip })
    return deps.sendCorsJson(req, { error: 'Too many requests. Please wait a moment.' }, 429)
  }

  const declaredLength = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > WIDGET_MAX_BODY_BYTES) {
    deps.logEvent('warn', 'widget_booking_body_too_large', { ip, declared: declaredLength })
    return deps.sendCorsJson(req, { error: 'Request too large.' }, 413)
  }

  let body: Record<string, unknown>
  try {
    const raw = await req.text()
    if (raw.length > WIDGET_MAX_BODY_BYTES) {
      deps.logEvent('warn', 'widget_booking_body_too_large', { ip, actual: raw.length })
      return deps.sendCorsJson(req, { error: 'Request too large.' }, 413)
    }
    body = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return deps.sendCorsJson(req, { error: 'Invalid request body.' }, 400)
  }

  const client = normalizeClient(body.client) ?? normalizeClient(req.headers.get('x-nxflo-client'))
  if (!client) return deps.sendCorsJson(req, { error: 'Missing client.' }, 400)

  if (deps.isRateLimited(`widget-booking-client:${client}`, PER_CLIENT_BOOKINGS_PER_MIN)) {
    deps.logEvent('warn', 'widget_booking_client_rate_limited', { client })
    return deps.sendCorsJson(req, { error: 'Too many requests right now. Please wait a moment.' }, 429)
  }

  // Cheap field validation before the budget DB read.
  const name = trimStr(body.name, MAX_NAME_CHARS)
  const email = trimStr(body.email, 240).toLowerCase()
  const phone = trimStr(body.phone, 80)
  // `device` carries the dropped-off item (dropoff mode) OR what the customer wants
  // quoted (onsite mode); `address` is the visitor's service address, used in onsite
  // mode only. Mode-specific copy lives client-side; server messages stay neutral so
  // they read fine for either flow (mode isn't known until the guard resolves).
  const device = trimStr(body.device, MAX_DEVICE_CHARS)
  const issue = trimStr(body.issue ?? body.situation ?? body.message, MAX_ISSUE_CHARS)
  const address = trimStr(body.address ?? body.serviceAddress ?? body.service_address, MAX_ADDRESS_CHARS)
  const dropoffDate = trimStr(body.dropoffDate ?? body.dropoff_date, 10)
  const timeWindow = trimStr(body.timeWindow ?? body.time_window, 40)
  const landingPage = trimStr(body.landing_page ?? body.landingPage, 1000)
  const fbp = trimStr(body.fbp ?? body['_fbp'], 256)
  const fbc = trimStr(body.fbc ?? body['_fbc'], 256)
  // Ad-click attribution (forwarded by the embed). Used for Google Ads / Meta
  // conversion matching downstream; logged + echoed back, never trusted for auth.
  const gclid = trimStr(body.gclid, 256)
  const fbclid = trimStr(body.fbclid, 256)
  const gaClientId = trimStr(body.ga_client_id ?? body.gaClientId, 256)

  if (email && !EMAIL_RE.test(email)) return deps.sendCorsJson(req, { error: 'Please enter a valid email.' }, 400)
  if (!email && !phone) return deps.sendCorsJson(req, { error: 'Please add an email or phone so we can confirm.' }, 400)
  if (!device) return deps.sendCorsJson(req, { error: 'Please tell us a little about what you need.' }, 400)
  if (!issue) return deps.sendCorsJson(req, { error: 'Please add a few details.' }, 400)
  if (!DATE_RE.test(dropoffDate)) return deps.sendCorsJson(req, { error: 'Please pick a date.' }, 400)
  if (!timeWindow) return deps.sendCorsJson(req, { error: 'Please pick a time window.' }, 400)

  let guard: BookingGuard
  try {
    guard = await bookingGuard(client)
  } catch (err) {
    deps.logEvent('error', 'widget_booking_guard_failed', {
      client,
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.sendCorsJson(req, { error: 'Booking is unavailable right now. Please try again.' }, 503)
  }
  if (!guard.ok) {
    deps.logEvent('warn', 'widget_booking_blocked', { client, reason: guard.reason })
    return deps.sendCorsJson(req, { error: guard.error }, guard.status)
  }

  // Mode is server-authoritative (from the tenant config), never from the request.
  const mode: WidgetBookingMode = guard.booking.mode === 'onsite' ? 'onsite' : 'dropoff'
  const isOnsite = mode === 'onsite'

  // Onsite estimates happen at the customer's place, so we need somewhere to go.
  if (isOnsite && !address) {
    return deps.sendCorsJson(req, { error: 'Please add the address we should visit.' }, 400)
  }

  // Date + window validation against the TENANT's configured booking policy. Never
  // trust the window/date verbatim — they become CRM appointment data.
  const windows = effectiveBookingWindows(guard.booking)
  if (!windows.includes(timeWindow)) {
    deps.logEvent('warn', 'widget_booking_blocked', { client, reason: 'bad_time_window' })
    return deps.sendCorsJson(req, { error: 'Please pick a valid time window.' }, 400)
  }
  const dropoffMs = Date.parse(`${dropoffDate}T12:00:00Z`)
  const todayMs = Date.now()
  const maxDays = guard.booking.days ?? 14
  if (!Number.isFinite(dropoffMs) || dropoffMs < todayMs - DAY_MS || dropoffMs > todayMs + (maxDays + 1) * DAY_MS) {
    deps.logEvent('warn', 'widget_booking_blocked', { client, reason: 'bad_date' })
    return deps.sendCorsJson(req, { error: 'Please pick a date within the available range.' }, 400)
  }

  // Brand context for the brief's terminology (degrade silently if unavailable).
  let brand = ''
  try {
    brand = await loadClientMemory(client)
  } catch (err) {
    deps.logEvent('warn', 'widget_booking_memory_unavailable', {
      client,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Generate the tech-facing intake brief. Degrade-don't-block: on a non-budget
  // failure, log and proceed with an empty brief so the appointment still lands
  // (losing the booking would be worse than a missing brief). Budget ceiling → 503.
  const costRunId = `booking-${client}-${Date.now()}`
  let brief = ''
  try {
    const handle = await getInteractiveAnthropic()
    const outcome = await runAgent(handle.client, {
      client,
      provider: handle.provider,
      input: {
        agentType: 'analyst',
        description: isOnsite ? 'On-site estimate intake brief' : 'Drop-off intake brief',
        prompt: buildBriefPrompt({ client, mode, device, issue, address, brand, bookingInstructions: guard.booking.instructions ?? '' }),
      },
      toolMode: 'none',
      temperature: BOOKING_TEMPERATURE,
      budgetCeilingUsd: PER_BRIEF_BUDGET_USD,
      onCost: async (turnCostUsd, model, usage) => {
        try {
          await recordWorkflowCostEntry({
            client,
            workflowId: WIDGET_COST_WORKFLOW_ID,
            runId: costRunId,
            nodeId: 'intake_brief',
            model,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            costUsd: turnCostUsd,
          })
        } catch (err) {
          deps.logEvent('warn', 'widget_booking_cost_record_failed', {
            client,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      },
    })
    brief = replyBody(outcome.status === 'final' ? outcome.text : (outcome.question ?? ''))
  } catch (err) {
    if (err instanceof Error && err.name === 'AgentBudgetExceededError') {
      deps.logEvent('warn', 'widget_booking_budget_ceiling', { client })
      return deps.sendCorsJson(req, { error: "Online booking is taking a quick break. We'll follow up by email." }, 503)
    }
    deps.logEvent('warn', 'widget_booking_brief_failed', {
      client,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Write CRM synchronously (so a failure surfaces as 500, mirroring /api/forms/lead),
  // reusing the existing lead-disposition pipeline. The brief lands as the deal note
  // + an appointment activity; the structured fields go in `raw`.
  const submissionId = costRunId
  // The brief is the note when available; otherwise fall back to the raw fields. For
  // onsite estimates fold in the service address so the crew has it even when the
  // (address-free) brief is what's stored.
  let notesBody = brief || `${device}\n\n${issue}`
  if (isOnsite && address) notesBody += `\n\nService address: ${address}`
  const apptSubject = (
    isOnsite ? `In-home estimate: ${device} — ${dropoffDate} (${timeWindow})` : `Drop-off: ${device} — ${dropoffDate} (${timeWindow})`
  ).slice(0, 240)
  let dealId: string | null = null
  try {
    const input = leadDispositionFromFormPayload(
      client,
      {
        name,
        email,
        phone,
        service: device,
        message: issue,
        landing_page: landingPage,
        submission_id: submissionId,
        disposition: 'estimate_scheduled',
        device,
        dropoffDate,
        timeWindow,
        booking_mode: mode,
        service_address: address,
        channel: 'widget_booking',
        brief,
        gclid,
        fbclid,
        ga_client_id: gaClientId,
      },
      { source: 'website_booking_widget', sourceIdPrefix: `${client}_booking` },
    )
    input.disposition = 'estimate_scheduled'
    input.notes = notesBody
    const row = await deps.upsertLeadDisposition(sanitizeLeadDispositionInput(input))
    if (row) {
      const crm = (await deps.upsertCrmFromLeadDisposition(row)) as CrmLeadUpsertResult
      dealId = crm.deal?.id ?? null
      await deps.createCrmActivity(client, {
        dealId,
        contactId: crm.contact?.id ?? null,
        type: 'appointment',
        subject: apptSubject,
        body: notesBody,
        dueAt: `${dropoffDate}T12:00:00.000Z`,
        status: 'open',
      })
    }
  } catch (err) {
    deps.logEvent('error', 'widget_booking_crm_failed', {
      client,
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.sendCorsJson(req, { error: 'We could not record your booking. Please try again.' }, 500)
  }

  // Side-effects: Meta CAPI ('Schedule') + shop email. Background, never block the
  // visitor's confirmation, never fail the booking.
  const userAgent = req.headers.get('user-agent') ?? undefined
  const firstName = name ? name.split(/\s+/)[0] : undefined
  const lastName = name && name.includes(' ') ? name.split(/\s+/).slice(1).join(' ') : undefined
  const fireSideEffects = async (): Promise<void> => {
    try {
      const status = await deps.getMetaCAPIStatus(client)
      if (status.connected) {
        const params: CAPIEventParams = {
          eventName: 'Schedule',
          actionSource: 'website',
          eventSourceUrl: landingPage || undefined,
          eventId: submissionId,
          userData: {
            email: email || undefined,
            phone: phone || undefined,
            firstName,
            lastName,
            externalId: email || phone || undefined,
            clientIpAddress: ip !== 'unknown' ? ip : undefined,
            clientUserAgent: userAgent,
            fbp: fbp || undefined,
            fbc: fbc || undefined,
          },
          // gclid is Google's click id — Meta ignores it; keep it out of the Meta
          // call (it's carried in the CRM payload for the Google Ads upload instead).
          customData: { client, lead_source: 'website_booking_widget', booking_mode: mode, device, dropoff_date: dropoffDate },
        }
        const result = await deps.sendMetaCAPIEvent(client, params)
        if (!result.success) {
          deps.logEvent('warn', 'widget_booking_capi_failed', { client, error: result.error ?? 'unknown' })
        }
      }
    } catch (err) {
      deps.logEvent('warn', 'widget_booking_capi_threw', {
        client,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    try {
      const to = guard.booking.notifyEmail || deps.notificationRecipient
      if (deps.isEmailEnabled() && to) {
        const contactLine = `Contact: ${name || '(no name)'} · ${email || '(no email)'} · ${phone || '(no phone)'}`
        const lines = isOnsite
          ? [
              `New in-home estimate booking for ${client}`,
              '',
              `Service: ${device}`,
              `Details: ${issue}`,
              `Address: ${address || '(none given)'}`,
              `Requested: ${dropoffDate} — ${timeWindow}`,
              contactLine,
              '',
              'Intake brief:',
              brief || '(brief unavailable)',
            ]
          : [
              `New drop-off booking for ${client}`,
              '',
              `Device: ${device}`,
              `Problem: ${issue}`,
              `Requested: ${dropoffDate} — ${timeWindow}`,
              contactLine,
              '',
              'Intake brief:',
              brief || '(brief unavailable)',
            ]
        await deps.sendEmail({
          to,
          subject: isOnsite
            ? `New in-home estimate: ${device} — ${dropoffDate}`
            : `New drop-off booking: ${device} — ${dropoffDate}`,
          text: lines.join('\n'),
          html: `<pre style="font:14px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap">${lines
            .join('\n')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')}</pre>`,
          replyTo: email || undefined,
        })
      }
    } catch (err) {
      deps.logEvent('warn', 'widget_booking_notify_failed', {
        client,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (deps.runBackgroundTask) deps.runBackgroundTask(fireSideEffects())
  else void fireSideEffects()

  deps.logEvent('info', 'widget_booking', { client, ip, dealId, hasBrief: brief.length > 0 })

  const location = guard.booking.dropoffLocation
  const confirmTail = `We'll confirm${email ? ' by email' : ''} shortly.`
  const reply = isOnsite
    ? `You're set for ${timeWindow} on ${prettyDate(dropoffDate)}. We'll come out to ${address} for your free in-home quote. ${confirmTail}`
    : `You're set for ${timeWindow} on ${prettyDate(dropoffDate)}. Bring your ${device}${location ? ` to ${location}` : ''}. ${confirmTail}`
  return deps.sendCorsJson(req, {
    ok: true,
    reply,
    mode,
    // Echo the server submission id so the embed's dataLayer `nxflo_booking` event
    // shares ONE event_id with the server-side CAPI `Schedule` (browser↔server dedup).
    eventId: submissionId,
    appointment: { date: dropoffDate, window: timeWindow },
    // `dropoff` kept for backward compatibility with older embeds; harmless in onsite mode.
    dropoff: { date: dropoffDate, window: timeWindow },
    location: isOnsite ? null : (location ?? null),
  })
}
