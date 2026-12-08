import type { DemoLeadInput, DemoLeadRecord } from '../../../core/storage/postgres/demoLeads.js'
import type {
  CAPIEventParams,
  CAPISendResult,
} from '../../../core/integrations/capi/index.js'
import type { EmailMessage, EmailSendResult } from '../../../core/integrations/email.js'
import type {
  LeadNotificationInput,
  RenderedLeadEmail,
} from '../../../core/integrations/emails/leadNotification.js'
import { sendZapierLeadAlert } from '../../../core/integrations/zapierLeadAlert.js'
import type { DaemonMessage } from '../protocol.js'
import {
  type LandingPageViewInput,
  leadDispositionFromFormPayload,
  sanitizeLeadDispositionInput,
  type LeadDispositionRow,
  type SanitizedLeadDispositionInput,
} from '../../../core/storage/postgresStorage.js'
import { NXFLO_CONTACT_EMAILS } from '../../../shared/contacts.js'
import { getPublicHostname, readEnvList } from '../../../shared/config/deployment.js'

type JsonResponse = (data: unknown, status?: number) => Response
type CorsJsonResponse = (req: Request, data: unknown, status?: number) => Response
type LogLevel = 'info' | 'warn' | 'error'

interface DemoRouteDeps {
  sendJson: JsonResponse
  sendCorsJson: CorsJsonResponse
  corsPreflight: (req: Request) => Response
  requestIp: (req: Request) => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  saveDemoLead: (input: DemoLeadInput) => Promise<DemoLeadRecord | null>
  getMetaCAPIStatus: (client: string) => Promise<{ connected: boolean; pixelId?: string }>
  sendMetaCAPIEvent: (client: string, params: CAPIEventParams) => Promise<CAPISendResult>
  isEmailEnabled: () => boolean
  renderLeadNotificationEmail: (input: LeadNotificationInput) => RenderedLeadEmail
  sendEmail: (message: EmailMessage) => Promise<EmailSendResult>
  upsertLeadDisposition?: (input: SanitizedLeadDispositionInput) => Promise<LeadDispositionRow | null>
  upsertCrmFromLeadDisposition?: (row: LeadDispositionRow) => Promise<unknown>
  logLandingPageView?: (input: LandingPageViewInput) => Promise<void>
  broadcastToClient?: (client: string, msg: DaemonMessage) => number
  leadClient?: string
  runBackgroundTask?: (task: Promise<void>) => void
  now: () => number
  /** Lead notification address (NXFLO_LEAD_NOTIFICATION_EMAIL); unset = no notification email. */
  notificationRecipient?: string
}

interface DemoLeadContext {
  client: string
  sourceIdPrefix: string
  body: Record<string, unknown>
  email?: string
  ip: string
  userAgent?: string
  referer?: string
  landingPage?: string
  fbp?: string
  fbc?: string
  fullName?: string
  firstName?: string
  lastName?: string
  phone?: string
  company?: string
  role?: string
  spend?: string
  bottleneck?: string
  utm?: Record<string, string>
  leadSource: string
}

const DEMO_ROUTE = '/api/demo'
const FORM_LEAD_ROUTE = '/api/forms/lead'
const PAGEVIEW_ROUTE = '/api/events/pageview'
const FORM_ROUTES = new Set([DEMO_ROUTE, FORM_LEAD_ROUTE, PAGEVIEW_ROUTE])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UTM_KEYS = [
  'utm_source',
  'utm_campaign',
  'utm_medium',
  'utm_content',
  'utm_term',
  'span_tier',
  'vertical',
  'phone',
  'row_num',
]

export function isDemoRoute(pathname: string): boolean {
  return FORM_ROUTES.has(pathname)
}

export async function handleDemoRoute(
  pathname: string,
  req: Request,
  deps: DemoRouteDeps,
): Promise<Response | null> {
  if (!isDemoRoute(pathname)) return null
  if (req.method === 'OPTIONS') return deps.corsPreflight(req)
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  const ip = deps.requestIp(req)
  const rateKey = pathname === PAGEVIEW_ROUTE ? `pageview:${ip}` : `demo:${ip}`
  const rateMax = pathname === PAGEVIEW_ROUTE ? 120 : 5
  if (deps.isRateLimited(rateKey, rateMax)) {
    deps.logEvent('warn', pathname === PAGEVIEW_ROUTE ? 'pageview_rate_limited' : 'demo_lead_rate_limited', { ip })
    return deps.sendCorsJson(req, { error: 'Too many requests. Try again shortly.' }, 429)
  }

  const body = await readDemoLeadBody(req, pathname === PAGEVIEW_ROUTE)
  if (!body) return deps.sendCorsJson(req, { error: 'Invalid request body.' }, 400)
  if (pathname === PAGEVIEW_ROUTE) return saveLandingPageView(req, body, ip, deps)

  const email = normalizeEmail(body.email)
  const phone = trimStr(body.phone, 40)
    ?? trimStr(body.phone_number, 40)
    ?? trimStr(body.phoneNumber, 40)
    ?? trimStr(body.mobile, 40)
  if (!email && pathname === DEMO_ROUTE) return deps.sendCorsJson(req, { error: 'Valid email required.' }, 400)
  if (!email && !phone) return deps.sendCorsJson(req, { error: 'Valid email or phone required.' }, 400)

  const context = buildLeadContext(req, body, email || undefined, ip, deps)
  return saveLeadAndDispatchSideEffects(req, context, deps)
}

function saveLandingPageView(
  req: Request,
  body: Record<string, unknown>,
  ip: string,
  deps: DemoRouteDeps,
): Response {
  const pageUrl = resolveLandingPage(req, body)
  if (!pageUrl) return deps.sendCorsJson(req, { error: 'pageUrl required.' }, 400)

  // Reject pageviews from origins we don't own — stops dataset pollution
  // (localhost, Cloud Run raw URLs, third parties) from being attributed to
  // ad campaigns via shared CAPI dataset.
  if (!isAllowedPageviewOrigin(pageUrl)) {
    deps.logEvent('info', 'landing_page_view_rejected_origin', { pageUrl: pageUrl.slice(0, 200) })
    return deps.sendCorsJson(req, { ok: true, skipped: 'origin_not_allowed' })
  }

  if (!deps.logLandingPageView) return deps.sendCorsJson(req, { ok: true })

  const client = resolveLeadClient(req, body, deps)
  const pageviewInput = toLandingPageViewInput(req, body, ip, client, pageUrl)
  const eventId = resolveEventId(body)

  runBackgroundTask(deps.logLandingPageView(pageviewInput), deps)
  deps.logEvent('info', 'landing_page_view', {
    client,
    pageUrl: pageUrl.slice(0, 200),
    eventId,
    sourceIdPrefix: pageviewInput.sourceIdPrefix,
  })

  if (isCAPIPageviewEnabled()) {
    runBackgroundTask(
      sendLandingPageViewCAPI(req, body, ip, client, pageUrl, eventId, deps),
      deps,
    )
  }

  return deps.sendCorsJson(req, { ok: true, event_id: eventId })
}

function isCAPIPageviewEnabled(): boolean {
  // Feature flag — default on. Set NXFLO_CAPI_PAGEVIEW_ENABLED=0 to disable
  // if the upstream CAPI dataset starts seeing pressure.
  return process.env.NXFLO_CAPI_PAGEVIEW_ENABLED !== '0'
}

/**
 * Hosts whose pageviews are recorded: the PUBLIC_URL host plus the hostnames in
 * NXFLO_PAGEVIEW_ALLOWED_HOSTS (comma list: the operator's sites and client
 * landing pages tracked for workspace landing-page analytics).
 */
function allowedPageviewHosts(): Set<string> {
  const listed = readEnvList('NXFLO_PAGEVIEW_ALLOWED_HOSTS').map(host => host.toLowerCase())
  return new Set([getPublicHostname(), ...listed].filter(Boolean))
}

function isAllowedPageviewOrigin(pageUrl: string): boolean {
  try {
    const parsed = new URL(pageUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    if (allowedPageviewHosts().has(host)) return true
    // Block every other host: run.app raw URLs, IP literals, *.test, etc.
    return false
  } catch {
    return false
  }
}

function extractPageInfo(pageUrl: string): { path: string; host: string } {
  try {
    const parsed = new URL(pageUrl)
    return {
      path: parsed.pathname || '/',
      host: parsed.hostname.toLowerCase(),
    }
  } catch {
    return { path: '/', host: 'unknown' }
  }
}

function resolveEventId(body: Record<string, unknown>): string {
  return trimStr(body.event_id, 200)
    ?? trimStr(body.eventId, 200)
    ?? trimStr(body.submission_id, 200)
    ?? trimStr(body.submissionId, 200)
    ?? `nxflo_pv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

async function sendLandingPageViewCAPI(
  req: Request,
  body: Record<string, unknown>,
  ip: string,
  client: string,
  pageUrl: string,
  eventId: string,
  deps: DemoRouteDeps,
): Promise<void> {
  try {
    const status = await deps.getMetaCAPIStatus(client)
    if (!status.connected) {
      deps.logEvent('info', 'landing_page_view_capi_skipped', { client, reason: 'not_configured' })
      return
    }

    const userAgent = req.headers.get('user-agent') ?? undefined
    const pageInfo = extractPageInfo(pageUrl)
    const event: CAPIEventParams = {
      eventName: 'PageView',
      actionSource: 'website',
      eventSourceUrl: pageUrl,
      eventId,
      contentType: 'page',
      userData: {
        clientIpAddress: ip !== 'unknown' ? ip : undefined,
        clientUserAgent: userAgent,
        fbp: trimStr(body.fbp, 256) ?? trimStr(body._fbp, 256),
        fbc: trimStr(body.fbc, 512) ?? trimStr(body._fbc, 512),
      },
      customData: {
        client,
        source_id_prefix: resolveLeadSourceIdPrefix(req, body, client),
        page_url: pageUrl,
        // content_name / content_category match the browser Pixel side so
        // Meta reports break down by lander URL — lets ad attribution
        // surface per-page conversion rate instead of one bucket per pixel.
        content_name: pageInfo.path,
        content_category: pageInfo.host,
        ...(buildUtm(body) ?? {}),
      },
    }

    const result = await deps.sendMetaCAPIEvent(client, event)
    const received = typeof result.eventsReceived === 'number' && result.eventsReceived >= 1
    if (!result.success || !received) {
      deps.logEvent('warn', 'landing_page_view_capi_failed', {
        client,
        eventId,
        eventsReceived: result.eventsReceived,
        error: result.error,
      })
      return
    }
    deps.logEvent('info', 'landing_page_view_capi_sent', {
      client,
      eventId,
      fbTraceId: result.fbTraceId,
    })
  } catch (err) {
    deps.logEvent('warn', 'landing_page_view_capi_threw', {
      client,
      eventId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function toLandingPageViewInput(
  req: Request,
  body: Record<string, unknown>,
  ip: string,
  client: string,
  pageUrl: string,
): LandingPageViewInput {
  return {
    client,
    pageUrl,
    pageTitle: trimStr(body.page_title, 300) ?? trimStr(body.pageTitle, 300) ?? trimStr(body.title, 300),
    sourceIdPrefix: resolveLeadSourceIdPrefix(req, body, client),
    visitorId: trimStr(body.visitor_id, 200) ?? trimStr(body.visitorId, 200) ?? trimStr(body.anonymous_id, 200) ?? trimStr(body.anonymousId, 200),
    sessionId: trimStr(body.session_id, 200) ?? trimStr(body.sessionId, 200),
    ip,
    userAgent: req.headers.get('user-agent') ?? undefined,
    referer: req.headers.get('referer') ?? undefined,
    utm: buildUtm(body),
    metadata: buildPageviewMetadata(body),
    occurredAt: trimStr(body.occurred_at, 80) ?? trimStr(body.occurredAt, 80) ?? trimStr(body.timestamp, 80),
  }
}

async function saveLeadAndDispatchSideEffects(
  req: Request,
  context: DemoLeadContext,
  deps: DemoRouteDeps,
): Promise<Response> {
  try {
    const record = context.email ? await deps.saveDemoLead(toDemoLeadInput(context, context.email)) : null
    deps.logEvent('info', 'demo_lead_captured', {
      client: context.client,
      email: context.email,
      id: record?.id,
      ip: context.ip,
      source: context.leadSource,
    })

    runBackgroundTask(syncWebsiteLeadToCrm(context, record, deps), deps)
    runBackgroundTask(sendMetaCAPILeadEvent(context, record, deps), deps)
    dispatchLeadNotification(context, record, deps)
    return deps.sendCorsJson(req, { ok: true })
  } catch (err) {
    deps.logEvent('error', 'demo_lead_failed', {
      client: context.client,
      email: context.email,
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.sendCorsJson(req, { error: `Could not save your request. Please email ${NXFLO_CONTACT_EMAILS.support} directly.` }, 500)
  }
}

async function readDemoLeadBody(req: Request, allowEmpty = false): Promise<Record<string, unknown> | null> {
  const contentType = req.headers.get('content-type') ?? ''
  try {
    if (contentType.includes('application/json')) return await readJsonBody(req)
    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      return await readFormBody(req)
    }
    return await readJsonBody(req)
  } catch {
    return allowEmpty ? {} : null
  }
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  return await req.json() as Record<string, unknown>
}

async function readFormBody(req: Request): Promise<Record<string, unknown>> {
  const form = await req.formData()
  const body: Record<string, unknown> = {}
  for (const [key, value] of form.entries()) {
    body[key] = typeof value === 'string' ? value : ''
  }
  return body
}

function normalizeEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return EMAIL_RE.test(email) ? email : ''
}

function resolveLeadClient(
  req: Request,
  body: Record<string, unknown>,
  deps: DemoRouteDeps,
): string {
  const candidate = trimStr(req.headers.get('x-nxflo-client'), 80)
    ?? trimStr(req.headers.get('x-workspace-client'), 80)
    ?? trimStr(req.headers.get('x-crm-client'), 80)
    ?? trimStr(body.workspace_client, 80)
    ?? trimStr(body.workspaceClient, 80)
    ?? trimStr(body.client_slug, 80)
    ?? trimStr(body.clientSlug, 80)
    ?? trimStr(body.nxflo_client, 80)
    ?? trimStr(body.client, 80)
    ?? trimStr(deps.leadClient, 80)
    ?? 'nxflo'
  return normalizeLeadClient(candidate) ?? 'nxflo'
}

function normalizeLeadClient(value: string | undefined): string | undefined {
  const normalized = value
    ?.toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
  return normalized || undefined
}

function resolveLeadSourceIdPrefix(
  req: Request,
  body: Record<string, unknown>,
  client: string,
): string {
  const explicit = trimStr(req.headers.get('x-nxflo-source-prefix'), 80)
    ?? trimStr(req.headers.get('x-lead-source-prefix'), 80)
    ?? trimStr(body.source_id_prefix, 80)
    ?? trimStr(body.sourceIdPrefix, 80)
  return normalizeSourceIdPrefix(explicit) ?? defaultLeadSourceIdPrefix(client)
}

function resolveLandingPage(req: Request, body: Record<string, unknown>): string | undefined {
  return trimStr(body.landing_page, 1000)
    ?? trimStr(body.landingPage, 1000)
    ?? trimStr(body.page_url, 1000)
    ?? trimStr(body.pageUrl, 1000)
    ?? trimStr(body.url, 1000)
    ?? trimStr(body.href, 1000)
    ?? trimStr(req.headers.get('referer'), 1000)
}

function defaultLeadSourceIdPrefix(client: string): string {
  return normalizeSourceIdPrefix(`${client}_site`) ?? 'website_form'
}

function normalizeSourceIdPrefix(value: string | undefined): string | undefined {
  const normalized = value
    ?.toLowerCase()
    .trim()
    .replace(/[^a-z0-9_.-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+/, '')
    .replace(/[_-]+$/, '')
  return normalized || undefined
}

function buildLeadContext(
  req: Request,
  body: Record<string, unknown>,
  email: string | undefined,
  ip: string,
  deps: DemoRouteDeps,
): DemoLeadContext {
  const fullName = trimStr(body.name, 120)
  const nameParts = fullName?.split(/\s+/).filter(Boolean) ?? []
  const client = resolveLeadClient(req, body, deps)
  const referer = req.headers.get('referer') ?? undefined
  return {
    client,
    sourceIdPrefix: resolveLeadSourceIdPrefix(req, body, client),
    body,
    email,
    ip,
    userAgent: req.headers.get('user-agent') ?? undefined,
    referer,
    landingPage: resolveLandingPage(req, body) ?? referer,
    fbp: trimStr(body.fbp, 256) ?? trimStr(body._fbp, 256),
    fbc: trimStr(body.fbc, 512) ?? trimStr(body._fbc, 512),
    fullName,
    firstName: nameParts[0],
    lastName: nameParts.length > 1 ? nameParts.slice(1).join(' ') : undefined,
    phone: trimStr(body.phone, 40)
      ?? trimStr(body.phone_number, 40)
      ?? trimStr(body.phoneNumber, 40)
      ?? trimStr(body.mobile, 40),
    company: trimStr(body.company, 200) ?? trimStr(body.business, 200),
    role: trimStr(body.role, 80) ?? trimStr(body.span_tier, 80),
    spend: trimStr(body.spend, 40),
    bottleneck: trimStr(body.bottleneck, 2000) ?? trimStr(body.vertical, 2000) ?? trimStr(body.situation, 2000),
    utm: buildUtm(body),
    leadSource: trimStr(body.source, 120)
      ?? trimStr(body.form_type, 120)
      ?? trimStr(body.utm_source, 80)
      ?? 'nxflo_site_demo_form',
  }
}

function buildUtm(body: Record<string, unknown>): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const key of UTM_KEYS) {
    const value = trimStr(body[key], 200)
    if (value) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function buildPageviewMetadata(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {}
  for (const key of ['form_id', 'formId', 'variant', 'campaign', 'placement', 'event_id', 'eventId']) {
    const value = trimStr(body[key], 200)
    if (value) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function toDemoLeadInput(context: DemoLeadContext, email: string): DemoLeadInput {
  return {
    name: context.fullName,
    email,
    company: context.company,
    role: context.role,
    spend: context.spend,
    bottleneck: context.bottleneck,
    ip: context.ip,
    userAgent: context.userAgent,
    referer: context.referer,
    utm: context.utm,
  }
}

async function syncWebsiteLeadToCrm(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): Promise<void> {
  if (!deps.upsertLeadDisposition || !deps.upsertCrmFromLeadDisposition) return
  try {
    const input = leadDispositionFromFormPayload(
      context.client,
      toWebsiteLeadPayload(context, record, deps),
      { source: 'website_form', sourceIdPrefix: context.sourceIdPrefix },
    )
    const row = await deps.upsertLeadDisposition(sanitizeLeadDispositionInput(input))
    if (!row) return
    await deps.upsertCrmFromLeadDisposition(row)
    notifyLeadInApp(row, deps)
    notifyLeadZapier(row, deps)
    deps.logEvent('info', 'website_form_crm_mirrored', {
      client: row.client,
      dispositionId: row.id,
      source: row.source,
      sourceId: row.sourceId,
    })
  } catch (err) {
    deps.logEvent('error', 'website_form_crm_mirror_failed', {
      client: context.client,
      email: context.email,
      phone: context.phone,
      sourceId: websiteLeadSourceId(context, record, deps),
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function toWebsiteLeadPayload(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): Record<string, unknown> {
  return {
    ...context.body,
    submission_id: websiteLeadSubmissionId(context, record, deps),
    submitted_at: new Date(deps.now()).toISOString(),
    name: context.fullName,
    email: context.email,
    phone: context.phone,
    company: context.company,
    role: context.role,
    spend: context.spend,
    message: context.bottleneck,
    landing_page: context.landingPage,
    referer: context.referer,
    source: context.leadSource,
    ...(context.utm ?? {}),
  }
}

function websiteLeadSubmissionId(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): string {
  const explicitId = trimStr(context.body.submission_id, 200)
    ?? trimStr(context.body.submissionId, 200)
    ?? trimStr(context.body.entry_id, 200)
    ?? trimStr(context.body.entryId, 200)
    ?? trimStr(context.body.id, 200)
    ?? trimStr(context.body.lead_id, 200)
    ?? trimStr(context.body.leadId, 200)
  if (explicitId) return explicitId
  if (record?.id) return `demo_lead_${record.id}`
  return `website_lead_${deps.now()}`
}

function websiteLeadSourceId(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): string {
  return `${context.sourceIdPrefix}:${websiteLeadSubmissionId(context, record, deps)}`
}

function notifyLeadInApp(row: LeadDispositionRow, deps: DemoRouteDeps): void {
  if (!deps.broadcastToClient) return
  const count = deps.broadcastToClient(row.client, {
    type: 'crm_lead_created',
    lead: {
      id: row.id,
      client: row.client,
      source: row.source,
      sourceId: row.sourceId,
      name: row.contactName ?? undefined,
      email: row.email ?? undefined,
      phone: row.phone ?? undefined,
      company: row.company ?? undefined,
      landingPage: row.landingPage ?? undefined,
      createdAt: row.createdAt,
    },
    message: leadPushMessage(row),
  })
  deps.logEvent('info', 'website_form_crm_push_sent', {
    client: row.client,
    dispositionId: row.id,
    sourceId: row.sourceId,
    recipients: count,
  })
}

function leadPushMessage(row: LeadDispositionRow): string {
  const contact = row.contactName ?? row.email ?? row.phone ?? 'New lead'
  return row.company ? `${contact} from ${row.company}` : contact
}

function notifyLeadZapier(row: LeadDispositionRow, deps: DemoRouteDeps): void {
  const dispatch = sendZapierLeadAlert({
    workspace: row.client,
    leadId: String(row.id),
    contactName: row.contactName ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    company: row.company ?? null,
    message: row.message ?? null,
    landingPage: row.landingPage ?? null,
    referer: row.referer ?? null,
    utm: (row.utm ?? {}) as Record<string, string | null | undefined>,
    createdAt: row.createdAt,
  })
  if (deps.runBackgroundTask) {
    deps.runBackgroundTask(dispatch)
  } else {
    void dispatch
  }
}

async function sendMetaCAPILeadEvent(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): Promise<void> {
  try {
    const sourceId = websiteLeadSourceId(context, record, deps)
    const status = await deps.getMetaCAPIStatus(context.client)
    if (!status.connected) {
      deps.logEvent('warn', 'demo_lead_capi_skipped', {
        client: context.client,
        email: context.email,
        sourceId,
        reason: 'not_configured',
      })
      return
    }

    const event = buildMetaCAPIEvent(context, record, deps)
    const result = await deps.sendMetaCAPIEvent(context.client, event)
    const receivedZero = typeof result.eventsReceived === 'number' && result.eventsReceived < 1
    if (!result.success || receivedZero) {
      deps.logEvent('warn', 'demo_lead_capi_failed', {
        client: context.client,
        email: context.email,
        sourceId,
        eventId: event.eventId,
        eventsReceived: result.eventsReceived,
        error: result.error ?? 'Meta CAPI did not report a received event.',
      })
      return
    }
    deps.logEvent('info', 'demo_lead_capi_sent', {
      client: context.client,
      email: context.email,
      sourceId,
      eventId: event.eventId,
      eventsReceived: result.eventsReceived,
      fbTraceId: result.fbTraceId,
    })
  } catch (err) {
    deps.logEvent('warn', 'demo_lead_capi_threw', {
      client: context.client,
      email: context.email,
      sourceId: websiteLeadSourceId(context, record, deps),
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function buildMetaCAPIEvent(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): CAPIEventParams {
  return {
    eventName: 'Lead',
    actionSource: 'website',
    eventSourceUrl: context.landingPage ?? context.referer,
    eventId: websiteLeadSubmissionId(context, record, deps),
    userData: {
      email: context.email,
      phone: context.phone,
      firstName: context.firstName,
      lastName: context.lastName,
      externalId: context.email ?? context.phone,
      clientIpAddress: context.ip !== 'unknown' ? context.ip : undefined,
      clientUserAgent: context.userAgent,
      fbp: context.fbp,
      fbc: context.fbc,
    },
    customData: {
      client: context.client,
      lead_source: context.leadSource,
      source_id_prefix: context.sourceIdPrefix,
      landing_page: context.landingPage,
      company: context.company,
      role: context.role,
      spend: context.spend,
    },
  }
}

function dispatchLeadNotification(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
  deps: DemoRouteDeps,
): void {
  const to = deps.notificationRecipient
  if (!to || !deps.isEmailEnabled()) return
  const rendered = deps.renderLeadNotificationEmail(toLeadNotificationInput(context, record))
  runBackgroundTask(sendLeadNotificationEmail(to, rendered, context, deps), deps)
}

function runBackgroundTask(task: Promise<void>, deps: DemoRouteDeps): void {
  if (deps.runBackgroundTask) {
    deps.runBackgroundTask(task)
    return
  }
  void task
}

function toLeadNotificationInput(
  context: DemoLeadContext,
  record: DemoLeadRecord | null,
): LeadNotificationInput {
  return {
    source: context.leadSource,
    email: context.email ?? context.phone ?? 'unknown contact',
    name: context.fullName,
    company: context.company,
    role: context.role,
    spend: context.spend,
    bottleneck: context.bottleneck,
    phone: context.phone,
    ip: context.ip !== 'unknown' ? context.ip : undefined,
    referer: context.referer,
    leadId: record?.id,
  }
}

async function sendLeadNotificationEmail(
  to: string,
  rendered: RenderedLeadEmail,
  context: DemoLeadContext,
  deps: DemoRouteDeps,
): Promise<void> {
  try {
    const result = await deps.sendEmail({
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo: context.email,
    })
    if (!result.ok) {
      deps.logEvent('warn', 'demo_lead_notify_failed', { email: context.email, error: result.error })
      return
    }
    deps.logEvent('info', 'demo_lead_notify_sent', { email: context.email, id: result.id })
  } catch (err) {
    deps.logEvent('warn', 'demo_lead_notify_threw', {
      email: context.email,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

function trimStr(value: unknown, max = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}
