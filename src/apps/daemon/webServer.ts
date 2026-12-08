import { existsSync } from 'fs'
import { readdir } from 'fs/promises'
import { randomBytes } from 'crypto'
import { createBootstrapRequestValidator } from './bootstrap.js'
import { dispatchDaemonRoute } from './routeDispatcher.js'
import { validateAdminToken } from '../../shared/config/index.js'
import {
  getFeatureFlagSnapshot,
  isLegacyWorkspaceTokenExchangeEnabled,
} from '../../shared/config/featureFlags.js'
import { getPublicHostname, getPublicUrl, readEnvList } from '../../shared/config/deployment.js'
import { listClients, getMemoryDir, saveMemoryFile, listClientMemoryFiles } from '../../core/memory/clientMemory.js'
import { MEMORY_CATEGORY } from '../../core/memory/taxonomy.js'
import { saveDemoLead } from '../../core/storage/postgres/demoLeads.js'
import { sendMetaCAPIEvent, getMetaCAPIStatus } from '../../core/integrations/capi/index.js'
import { sendEmail, isEmailEnabled } from '../../core/integrations/email.js'
import { renderLeadNotificationEmail } from '../../core/integrations/emails/leadNotification.js'
import { syncPipedriveLeadDispositions } from '../../core/integrations/pipedrive.js'
import { budgetStatusForClient } from '../../core/session/budget.js'
import { deleteSession, sessionBelongsToClient } from '../../core/session/storage.js'
import {
  saveWorkspace,
  listWorkspaces,
  hashPassword,
  reconcileWorkspaceRecords,
  validateToken,
} from '../../core/auth/workspaces.js'
import { consumeWorkspaceInvite } from '../../core/auth/invites.js'
import {
  authenticateWorkspaceLogin,
  consumeWorkspaceSeatInvite,
  findActiveWorkspaceSeatByEmail,
  issueWorkspaceSeatInvite,
  listWorkspaceSeats,
  syncWorkspaceCredentialSeat,
  updateWorkspaceSeat,
} from '../../core/auth/seats.js'
import { issueOAuthState, consumeOAuthState as consumeSignedOAuthState } from '../../core/auth/oauthState.js'
import {
  issueWorkspaceSession,
  issueWorkspaceWsTicket,
  validateWorkspaceAccessTokenContext,
  WORKSPACE_WS_TICKET_TTL_MS,
} from '../../core/auth/sessionTokens.js'
import type {
  WorkspaceImpersonationClaims,
  WorkspaceSessionUser,
} from '../../core/auth/sessionTokens.js'
import { LIMITS } from '../../shared/config/constants.js'
import { clientIpFromForwardedFor } from '../../shared/utils/clientIp.js'
import {
  exchangeGoogleCalendarCode,
  getGoogleCalendarAuthUrl,
  normalizeGoogleAppKeys,
} from '../../core/integrations/googleCalendar.js'
import { appendGoogleCalendarAuditEvent } from '../../core/integrations/googleCalendarAudit.js'
import {
  exchangeGoogleCloudCode,
  getGoogleCloudAuthUrl,
} from '../../core/integrations/googleCloud.js'
import {
  getWorkspaceStripeBillingStatus,
  mergeWorkspaceBilling,
} from '../../core/integrations/stripeBilling.js'
import { synthesizeAudio } from '../../core/integrations/elevenlabs.js'
import {
  backfillCrmFromLeadDispositions,
  checkPostgresHealth,
  createCrmActivity,
  createCrmContact,
  createCrmDeal,
  deleteContentFromDb,
  getContentFromDb,
  getPostgresPoolStats,
  isPostgresStorageEnabled,
  listContentCalendarFromDb,
  listContentFromDb,
  getCrmDeal,
  listCrmActivities,
  listCrmContacts,
  listCrmDeals,
  listCrmOwners,
  listCrmPipeline,
  listLandingPageMetrics,
  listLeadDispositions,
  logLandingPageView,
  logAuditEventAsync,
  logErrorAsync,
  mergeCrmContacts,
  updateContentCalendarEntry,
  updateContentMetadataInDb,
  updateCrmContact,
  updateCrmDeal,
  updateLeadDisposition,
  upsertCrmFromLeadDisposition,
  upsertSanitizedLeadDisposition,
} from '../../core/storage/postgresStorage.js'
import { upsertFeedback } from '../../core/storage/postgres/feedback.js'
import { validateInboundWebhook, fireOutboundWebhooksForEvent } from '../../core/integrations/webhooks.js'
import { findWorkflowsByWebhookId } from '../../core/storage/postgres/workflows.js'
import { executeWorkflow } from '../../core/workflows/runner.js'
import type { WorkspaceRecord } from '../../core/auth/workspaces.js'
import { logAuthRouteStartupWarnings } from './routes/auth.js'
import {
  GOOGLE_ADS_BRIEF_APPLY_ROUTE,
  GOOGLE_ADS_BRIEF_DETAIL_ROUTE,
} from './routes/integrationsGoogleAdsBriefs.js'
import { handleSystemRoute } from './routes/system.js'
import {
  CONTENT_CALENDAR_ENTRY_ROUTE,
  CONTENT_ITEM_ROUTE,
  CRM_CONTACT_ITEM_ROUTE,
  CRM_CONTACT_MERGE_ROUTE,
  CRM_DEAL_ITEM_ROUTE,
  LEAD_DISPOSITION_ITEM_ROUTE,
  SESSION_ITEM_ROUTE,
} from './routes/workspaceData.js'
import { startScheduler as startWorkflowScheduler, stopScheduler as stopWorkflowScheduler } from '../../core/workflows/scheduler.js'
import { startBookingAutomations, stopBookingAutomations } from '../../core/bookings/automationRunner.js'
import { startTelemetryPulse, stopTelemetryPulse } from '../../core/telemetry/pulseRunner.js'
import { toolRegistry } from '../../core/tools/index.js'
import { createToolApproval, requiresServerToolApproval } from './toolApprovals.js'
import {
  getSafetyMetricsSnapshot,
  recordRouteErrorMetric,
} from '../../core/observability/safetyMetrics.js'
import {
  hasWorkspacePermission,
  normalizeWorkspaceRole,
  principalIsElevatedSuperuser,
  workspacePermissionsFor,
  type WorkspacePermission,
} from '../../core/auth/rbac.js'
import { createWorkspaceFileStore } from '../../core/files/workspaceFileStore.js'
import {
  createDaemonRouteSteps,
  type DaemonRouteStepDeps,
} from './routeSteps.js'
import { createCoreRouteDeps } from './coreRouteDeps.js'
import { createIntegrationRouteDeps } from './integrationRouteDeps.js'
import { createWebhookRouteDeps } from './webhookRouteDeps.js'
import {
  createWebSocketLifecycle,
  type WebSocketPeer,
  type WsState,
} from './websocketLifecycle.js'
import { createWorkspaceRouteDeps } from './workspaceRouteDeps.js'

export { shouldServeStaticSpaFallback } from './routes/static.js'
export {
  isDataExportRoute,
  isDataMutationRoute,
  isIntegrationMutationRoute,
} from './routeAccessGuards.js'

// ── Rate limiter (per IP, sliding window) ─────────────────────────────────

const rateCounts = new Map<string, { count: number; resetAt: number }>()

function isRateLimited(ip: string, maxReqs: number = LIMITS.restRateMaxReqs): boolean {
  const now = Date.now()
  const entry = rateCounts.get(ip)
  if (!entry || now > entry.resetAt) {
    rateCounts.set(ip, { count: 1, resetAt: now + LIMITS.restRateWindowMs })
    return false
  }
  entry.count++
  return entry.count > maxReqs
}

// Login brute-force limiter: 5 attempts per minute per email/IP combo
const loginAttempts = new Map<string, { count: number; resetAt: number }>()

function isLoginLimited(key: string): boolean {
  const now = Date.now()
  const entry = loginAttempts.get(key)
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + 60_000 })
    return false
  }
  entry.count++
  return entry.count > 5
}

export const WEB_PORT = parseInt(process.env.PORT ?? '3001', 10)
const PUBLIC_URL = getPublicUrl()
const validateBootstrapRequest = createBootstrapRequestValidator({
  configuredToken: process.env.NXFLO_ADMIN_BOOTSTRAP_TOKEN?.trim() ?? '',
  nodeEnv: process.env.NODE_ENV,
})
const PUBLIC_ORIGIN = (() => {
  try {
    return new URL(PUBLIC_URL).origin
  } catch {
    return ''
  }
})()
const WORKSPACE_ACCESS_COOKIE = 'nxflo_at'
const WORKSPACE_REFRESH_COOKIE = 'nxflo_rt'
const WORKSPACE_IMPERSONATION_COOKIE = 'nxflo_imp_at'
const AUTH_MODE_HEADER = 'x-nxflo-auth-mode'
const AUTH_MODE_BEARER_VALUE = 'bearer'
const CSRF_HEADER = 'x-nxflo-csrf'
const CSRF_HEADER_VALUE = '1'
const COOKIE_SAME_SITE = 'Lax'
const WORKSPACE_RECONCILE_INTERVAL_MS = 60_000
let lastWorkspaceReconcileMs = 0
const SERVER_STARTED_AT_MS = Date.now()
let webServerInstance: ReturnType<typeof Bun.serve> | null = null

type Severity = 'info' | 'warn' | 'error'

interface RequestMetricSnapshot {
  total: number
  totalLatencyMs: number
  maxLatencyMs: number
  byStatus: Map<number, number>
  byMethod: Map<string, number>
  byPath: Map<string, number>
  errors4xx: number
  errors5xx: number
  rateLimitHits: number
  lastRequestAt?: number
}

const requestMetrics: RequestMetricSnapshot = {
  total: 0,
  totalLatencyMs: 0,
  maxLatencyMs: 0,
  byStatus: new Map(),
  byMethod: new Map(),
  byPath: new Map(),
  errors4xx: 0,
  errors5xx: 0,
  rateLimitHits: 0,
}

function toMetricObject(metrics: Map<string | number, number>): Record<string, number> {
  return Object.fromEntries(metrics)
}

function normalizePathForMetrics(pathname: string): string {
  if (pathname.startsWith('/api/webhooks/')) return '/api/webhooks/:id'
  if (/^\/api\/content-calendar\/\d+$/.test(pathname)) return '/api/content-calendar/:day'
  if (/^\/api\/content\/[A-Za-z0-9_.-]+$/.test(pathname)) return '/api/content/:id'
  return pathname
}

function recordHttpRequest(pathname: string, method: string, status: number, durationMs: number): void {
  requestMetrics.total += 1
  requestMetrics.totalLatencyMs += durationMs
  requestMetrics.maxLatencyMs = Math.max(requestMetrics.maxLatencyMs, durationMs)
  requestMetrics.byStatus.set(status, (requestMetrics.byStatus.get(status) ?? 0) + 1)
  requestMetrics.byMethod.set(method, (requestMetrics.byMethod.get(method) ?? 0) + 1)
  const pathKey = normalizePathForMetrics(pathname)
  requestMetrics.byPath.set(pathKey, (requestMetrics.byPath.get(pathKey) ?? 0) + 1)
  requestMetrics.lastRequestAt = Date.now()
  if (status === 429) requestMetrics.rateLimitHits += 1
  if (status >= 400 && status < 500) requestMetrics.errors4xx += 1
  if (status >= 500) requestMetrics.errors5xx += 1
  recordRouteErrorMetric(pathname, status)
}

function getRequestMetricsSnapshot() {
  return {
    startedAt: new Date(SERVER_STARTED_AT_MS).toISOString(),
    uptimeMs: Date.now() - SERVER_STARTED_AT_MS,
    totalRequests: requestMetrics.total,
    totalLatencyMs: requestMetrics.totalLatencyMs,
    maxLatencyMs: requestMetrics.maxLatencyMs,
    averageLatencyMs: requestMetrics.total ? requestMetrics.totalLatencyMs / requestMetrics.total : 0,
    byStatus: toMetricObject(requestMetrics.byStatus),
    byMethod: toMetricObject(requestMetrics.byMethod),
    byPath: toMetricObject(requestMetrics.byPath),
    errors4xx: requestMetrics.errors4xx,
    errors5xx: requestMetrics.errors5xx,
    rateLimitHits: requestMetrics.rateLimitHits,
    websocket: webSocketLifecycle.getMetricsSnapshot(),
  }
}

function logEvent(level: Severity, event: string, details: Record<string, unknown> = {}): void {
  const payload = {
    level: level.toUpperCase(),
    event,
    ts: new Date().toISOString(),
    service: 'nxflo-daemon',
    ...details,
  }
  const line = JSON.stringify(payload)
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else {
    console.info(line)
  }
}

logAuthRouteStartupWarnings(logEvent)

const webSocketLifecycle = createWebSocketLifecycle({ logEvent })

function dispatchWebhookWorkflows(webhookId: string, client: string, payload: Record<string, unknown>): void {
  void dispatchWebhookWorkflowsAsync(webhookId, client, payload)
}

async function dispatchWebhookWorkflowsAsync(
  webhookId: string,
  client: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    const workflows = await findWorkflowsByWebhookId(webhookId)
    for (const workflow of workflows) {
      if (workflow.client !== client) continue
      void executeWorkflow({ workflow, trigger: 'webhook', triggerData: payload })
        .catch(err => logEvent('error', 'workflow_run_failed', {
          workflowId: workflow.id,
          error: err instanceof Error ? err.message : String(err),
        }))
    }
  } catch (err) {
    logEvent('error', 'workflow_dispatch_failed', {
      webhookId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ── Auth helpers ───────────────────────────────────────────────────────────

function getBearerToken(req: Request): string | null {
  const auth = req.headers.get('Authorization') ?? req.headers.get('authorization')
  if (!auth?.startsWith('Bearer ')) return null
  return auth.slice(7).trim()
}

function getCookie(req: Request, name: string): string | null {
  const cookieHeader = req.headers.get('cookie') ?? ''
  if (!cookieHeader) return null
  for (const rawPart of cookieHeader.split(';')) {
    const part = rawPart.trim()
    if (!part) continue
    const eq = part.indexOf('=')
    const key = eq >= 0 ? part.slice(0, eq).trim() : part
    if (key !== name) continue
    const value = eq >= 0 ? part.slice(eq + 1) : ''
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return null
}

function wantsBearerAuthMode(req: Request): boolean {
  return (req.headers.get(AUTH_MODE_HEADER) ?? '').trim().toLowerCase() === AUTH_MODE_BEARER_VALUE
}

function serializeCookie(name: string, value: string, options: {
  maxAgeSeconds: number
  path?: string
  httpOnly?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
  secure?: boolean
}): string {
  const encoded = encodeURIComponent(value)
  const parts = [`${name}=${encoded}`]
  parts.push(`Path=${options.path ?? '/'}`)
  parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`)
  parts.push(`SameSite=${options.sameSite ?? COOKIE_SAME_SITE}`)
  if (options.httpOnly !== false) parts.push('HttpOnly')
  if (options.secure ?? process.env.NODE_ENV === 'production') parts.push('Secure')
  return parts.join('; ')
}

function appendSessionCookies(
  res: Response,
  session: {
    accessToken: string
    refreshToken: string
    accessTokenExpiresInMs: number
    refreshTokenExpiresInMs: number
  },
): void {
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_ACCESS_COOKIE, session.accessToken, {
    maxAgeSeconds: Math.max(1, Math.floor(session.accessTokenExpiresInMs / 1000)),
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }))
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_REFRESH_COOKIE, session.refreshToken, {
    maxAgeSeconds: Math.max(1, Math.floor(session.refreshTokenExpiresInMs / 1000)),
    path: '/api/auth',
    httpOnly: true,
    sameSite: 'Lax',
  }))
}

function clearSessionCookies(res: Response): void {
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_ACCESS_COOKIE, '', {
    maxAgeSeconds: 0,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }))
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_REFRESH_COOKIE, '', {
    maxAgeSeconds: 0,
    path: '/api/auth',
    httpOnly: true,
    sameSite: 'Lax',
  }))
}

function appendImpersonationCookie(res: Response, accessToken: string, ttlMs: number): void {
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_IMPERSONATION_COOKIE, accessToken, {
    maxAgeSeconds: Math.max(1, Math.floor(ttlMs / 1000)),
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }))
}

function clearImpersonationCookie(res: Response): void {
  res.headers.append('Set-Cookie', serializeCookie(WORKSPACE_IMPERSONATION_COOKIE, '', {
    maxAgeSeconds: 0,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }))
}

type WorkspaceAuthSource = 'bearer' | 'cookie'

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  accessToken: string
  source: WorkspaceAuthSource
  sessionId: string
  workspaceSessionVersion: number
  user?: WorkspaceSessionUser
  effectiveRole: WorkspaceRecord['role']
  impersonation?: WorkspaceImpersonationClaims
}

async function getWorkspaceAuthContext(req: Request): Promise<WorkspaceAuthContext | null> {
  // Impersonation cookie takes precedence — the super-user is deliberately
  // acting as another workspace. Regular cookies stay untouched so exit
  // returns them to their own session without re-authing.
  const impCookie = getCookie(req, WORKSPACE_IMPERSONATION_COOKIE)
  if (impCookie) {
    const ctx = await validateWorkspaceAccessTokenContext(impCookie)
    if (ctx && ctx.impersonation) {
      return {
        workspace: { ...ctx.workspace, role: ctx.effectiveRole },
        accessToken: impCookie,
        source: 'cookie',
        sessionId: ctx.sessionId,
        workspaceSessionVersion: ctx.workspaceSessionVersion,
        user: ctx.user,
        effectiveRole: ctx.effectiveRole,
        impersonation: ctx.impersonation,
      }
    }
  }

  const bearer = getBearerToken(req)
  if (bearer) {
    const ctx = await validateWorkspaceAccessTokenContext(bearer)
    if (ctx) {
      return {
        workspace: { ...ctx.workspace, role: ctx.effectiveRole },
        accessToken: bearer,
        source: 'bearer',
        sessionId: ctx.sessionId,
        workspaceSessionVersion: ctx.workspaceSessionVersion,
        user: ctx.user,
        effectiveRole: ctx.effectiveRole,
      }
    }
  }

  const cookieAccessToken = getCookie(req, WORKSPACE_ACCESS_COOKIE)
  if (!cookieAccessToken) return null
  const ctx = await validateWorkspaceAccessTokenContext(cookieAccessToken)
  if (!ctx) return null
  return {
    workspace: { ...ctx.workspace, role: ctx.effectiveRole },
    accessToken: cookieAccessToken,
    source: 'cookie',
    sessionId: ctx.sessionId,
    workspaceSessionVersion: ctx.workspaceSessionVersion,
    user: ctx.user,
    effectiveRole: ctx.effectiveRole,
  }
}

/**
 * Gate an admin route. Accepts either:
 *   - Legacy: `Authorization: Bearer <adminToken>` matching the shared secret
 *     in config.json. No identity, no audit trail — kept for backward compat
 *     with the AdminPanel UI until it's ported to session auth.
 *   - Preferred: a workspace cookie/bearer session whose workspace record has
 *     `is_superuser=true`. Real identity, per-user rotation, audit-ready.
 *
 * Returns null on success; a Response to return on failure.
 */
async function requireAdmin(req: Request): Promise<{ source: 'bearer' | 'session'; actor?: WorkspaceRecord } | Response> {
  const bearer = getBearerToken(req)
  if (bearer && await validateAdminToken(bearer)) {
    return { source: 'bearer' }
  }
  const auth = await getWorkspaceAuthContext(req)
  // isSuperuser is workspace-scoped; require an elevated seat role (owner/admin)
  // before granting admin powers so analyst/billing-only seats in a superuser
  // workspace cannot reach /api/admin/*. Legacy sessions (no seat) keep working
  // because normalizeWorkspaceRole defaults to 'owner'.
  if (auth && principalIsElevatedSuperuser(auth.workspace)) {
    return { source: 'session', actor: auth.workspace }
  }
  return unauthorized()
}

function validateCookieCsrf(req: Request): { ok: true } | { ok: false; status: number; error: string } {
  const marker = (req.headers.get(CSRF_HEADER) ?? '').trim()
  if (marker !== CSRF_HEADER_VALUE) {
    return { ok: false, status: 403, error: 'Missing CSRF header.' }
  }
  const origin = (req.headers.get('origin') ?? '').trim()
  if (origin && PUBLIC_ORIGIN && origin !== PUBLIC_ORIGIN) {
    return { ok: false, status: 403, error: 'Invalid request origin.' }
  }
  return { ok: true }
}

function requireCookieCsrfIfNeeded(req: Request, source: WorkspaceAuthSource): { ok: true } | { ok: false; status: number; error: string } {
  if (source !== 'cookie') return { ok: true }
  return validateCookieCsrf(req)
}

function workspaceForbidden(): Response {
  return withHeaders(new Response(JSON.stringify({ error: 'Forbidden' }), {
    status: 403,
    headers: { 'Content-Type': 'application/json' },
  }))
}

function requireWorkspacePermission(
  auth: { workspace: WorkspaceRecord },
  permission: WorkspacePermission,
): Response | null {
  return hasWorkspacePermission(auth.workspace, permission) ? null : workspaceForbidden()
}

function getRefreshTokenFromRequest(req: Request, bodyToken?: string): { token: string | null; source: 'body' | 'cookie' | null } {
  const body = bodyToken?.trim() ?? ''
  if (body) return { token: body, source: 'body' }
  const cookieToken = getCookie(req, WORKSPACE_REFRESH_COOKIE)
  if (!cookieToken) return { token: null, source: null }
  return { token: cookieToken, source: 'cookie' }
}

async function getWorkspaceByClient(client: string): Promise<WorkspaceRecord | null> {
  if (!client) return null
  const workspaces = await listWorkspaces()
  return workspaces.find(w => w.client === client) ?? null
}

async function getWorkspaceByStripeCustomerId(customerId: string): Promise<WorkspaceRecord | null> {
  if (!customerId) return null
  const workspaces = await listWorkspaces()
  return workspaces.find(w => w.billing?.customerId === customerId) ?? null
}

async function saveWorkspaceBillingPatch(
  workspace: WorkspaceRecord,
  patch: Parameters<typeof mergeWorkspaceBilling>[1],
): Promise<WorkspaceRecord> {
  const nextBilling = mergeWorkspaceBilling(workspace.billing, patch)
  const nextWorkspace: WorkspaceRecord = { ...workspace, billing: nextBilling }
  await saveWorkspace(nextWorkspace)
  return nextWorkspace
}

// ── OAuth state (ephemeral, in-memory) ────────────────────────────────────

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000
const GOOGLE_CONNECT_TICKET_TTL_MS = 60 * 60 * 1000
const OAUTH_FLOW_GOOGLE_APPS = 'google_apps'
const OAUTH_FLOW_GOOGLE_CALENDAR_LEGACY = 'google_calendar'

function consumeGoogleOauthStateForFlow(state: string, flow: string): { client: string; returnTo?: string; apps?: string[] } | null {
  const claims = consumeSignedOAuthState<Record<string, unknown>>(state, flow)
  if (!claims) return null
  const client = typeof claims.client === 'string' ? claims.client : ''
  if (!client) return null
  const returnTo = typeof claims.returnTo === 'string' ? claims.returnTo : undefined
  const apps = normalizeGoogleAppKeys(claims.apps)
  return { client, returnTo, apps }
}

function consumeGoogleOauthState(state: string): { client: string; returnTo?: string; apps?: string[] } | null {
  return consumeGoogleOauthStateForFlow(state, OAUTH_FLOW_GOOGLE_APPS)
    ?? consumeGoogleOauthStateForFlow(state, OAUTH_FLOW_GOOGLE_CALENDAR_LEGACY)
}

function issueGoogleOauthStateForApps(
  client: string,
  returnTo: string | undefined,
  apps: string[],
  flow = OAUTH_FLOW_GOOGLE_APPS,
): string {
  return issueOAuthState({ flow, client, returnTo, apps }, OAUTH_STATE_TTL_MS)
}

function issueGoogleConnectTicket(client: string, returnTo: string | undefined, apps: string[]): string {
  return issueOAuthState({ flow: 'google_calendar_connect', client, returnTo, apps }, GOOGLE_CONNECT_TICKET_TTL_MS)
}

function consumeGoogleConnectTicket(ticket: string): { client: string; returnTo?: string; apps?: string[] } | null {
  const claims = consumeSignedOAuthState<Record<string, unknown>>(ticket, 'google_calendar_connect')
  if (!claims) return null
  const client = typeof claims.client === 'string' ? claims.client : ''
  if (!client) return null
  const returnTo = typeof claims.returnTo === 'string' ? claims.returnTo : undefined
  const apps = normalizeGoogleAppKeys(claims.apps)
  return { client, returnTo, apps }
}

function generateCspNonce(): string {
  return randomBytes(16).toString('base64')
}

function buildCsp(nonce: string): string {
  const connectSrc = [
    "'self'",
    'wss:',
    ...(process.env.NODE_ENV === 'production' ? [] : ['ws:']),
    'https://www.google-analytics.com',
    'https://analytics.google.com',
    'https://www.facebook.com',
    'https://region1.google-analytics.com',
    'https://googleads.g.doubleclick.net',
    'https://www.googleadservices.com',
    'https://www.google.com',
    'https://www.googletagmanager.com',
    'https://stats.g.doubleclick.net',
    ...readEnvList('NXFLO_CSP_CONNECT_SRC'),
  ].join(' ')

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://www.googletagmanager.com https://connect.facebook.net https://www.google-analytics.com https://www.googleadservices.com https://googleads.g.doubleclick.net`,
    "script-src-attr 'none'",
    `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
    `style-src-elem 'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
    // React style props still rely on inline style attributes.
    "style-src-attr 'unsafe-inline'",
    `connect-src ${connectSrc}`,
    "img-src 'self' data: blob: https://lh3.googleusercontent.com https://www.facebook.com https://www.google-analytics.com https://googleads.g.doubleclick.net https://www.googleadservices.com https://www.google.com https://stats.g.doubleclick.net https://www.googletagmanager.com https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://*.tile.openstreetmap.org",
    "font-src 'self' https://fonts.gstatic.com https://fonts.googleapis.com",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-src https://lookerstudio.google.com https://datastudio.google.com https://www.googletagmanager.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(process.env.NODE_ENV === 'production' ? ['upgrade-insecure-requests'] : []),
  ].join('; ')
}

function injectNonce(html: string, nonce: string): string {
  // Add nonce to all <script> tags (inline and src-loaded)
  return html.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`)
}

function serveHtml(body: Buffer | Uint8Array | string): Response {
  const nonce = generateCspNonce()
  const html = typeof body === 'string' ? body : Buffer.from(body).toString('utf-8')
  return withHeaders(new Response(injectNonce(html, nonce), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': buildCsp(nonce),
      'Cache-Control': 'no-store, must-revalidate',
      // Force-bust stale client caches from the broken-bundle incident.
      // Only wipes cache (not cookies/storage) so users stay logged in.
      'Clear-Site-Data': '"cache"',
    },
  }))
}

// ── Security headers ──────────────────────────────────────────────────────

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '0',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  ...(process.env.NODE_ENV === 'production' ? { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload' } : {}),
}

function withHeaders(res: Response): Response {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(k)) res.headers.set(k, v)
  }
  // Strip server identity
  res.headers.delete('Server')
  return res
}

// ── Helpers ────────────────────────────────────────────────────────────────

function json(data: unknown, status = 200): Response {
  return withHeaders(new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }))
}

function unauthorized(): Response {
  return withHeaders(new Response('Unauthorized', { status: 401 }))
}

// ── Public CORS — FIRST-PARTY origins, trusted for ALL public routes that
// reflect the origin with credentials, INCLUDING credentialed auth routes
// (login/signup): this deployment's PUBLIC_URL origin plus the exact origins in
// NXFLO_PUBLIC_CORS_ORIGINS (comma list, e.g. the operator's marketing site).
// Do NOT add external client domains here — an allowlisted external origin can
// issue credentialed cross-origin requests to auth routes. Scope client sites to
// lead capture via NXFLO_LEAD_CORS_ORIGINS instead.
const PUBLIC_CORS_ORIGINS = new Set<string>(
  [PUBLIC_ORIGIN, ...readEnvList('NXFLO_PUBLIC_CORS_ORIGINS')].filter(Boolean),
)

// External client marketing sites — the exact origins in NXFLO_LEAD_CORS_ORIGINS
// (comma list, empty by default) — allowed ONLY for the public lead-capture
// routes (/api/demo, /api/forms/lead, /api/events/pageview), never for auth or
// any credentialed endpoint. Their forms POST leads cross-origin to the daemon.
// One entry per live client origin (apex + www). Adding a wrong/missing domain
// is non-fatal — it just means that client's cross-origin lead POST fails the
// browser preflight until corrected; it can never expose a credentialed route.
const CLIENT_LEAD_CORS_ORIGINS = new Set<string>(readEnvList('NXFLO_LEAD_CORS_ORIGINS'))

function resolveCorsOrigin(req: Request): string | null {
  const origin = req.headers.get('origin')
  if (!origin) return null
  return PUBLIC_CORS_ORIGINS.has(origin) ? origin : null
}

// withCredentials defaults true for FIRST-PARTY auth routes (cookie/CSRF flows
// need it). The lead-capture path passes false: those routes are credential-less
// and reflect EXTERNAL client origins, where pairing a specific origin with
// Allow-Credentials:true is a CORS smell and a future-footgun if such a helper is
// ever wired to a credentialed route. (The widget path uses applyWidgetCorsHeaders.)
function applyCorsHeaders(res: Response, origin: string | null, withCredentials = true): Response {
  if (!origin) return res
  res.headers.set('Access-Control-Allow-Origin', origin)
  if (withCredentials) res.headers.set('Access-Control-Allow-Credentials', 'true')
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type, X-NXFLO-CSRF, Authorization')
  res.headers.set('Access-Control-Max-Age', '600')
  res.headers.set('Vary', 'Origin')
  return res
}

function corsPreflight(req: Request): Response {
  const origin = resolveCorsOrigin(req)
  const res = withHeaders(new Response(null, { status: origin ? 204 : 403 }))
  return applyCorsHeaders(res, origin)
}

function corsJson(req: Request, data: unknown, status = 200): Response {
  return applyCorsHeaders(json(data, status), resolveCorsOrigin(req))
}

// Lead-capture CORS: first-party origins PLUS external client sites. Wired
// only to the demo (lead/pageview) route group, never to auth/credentialed
// routes, so adding a client domain cannot expose session-token endpoints.
function resolveLeadCorsOrigin(req: Request): string | null {
  const origin = req.headers.get('origin')
  if (!origin) return null
  return PUBLIC_CORS_ORIGINS.has(origin) || CLIENT_LEAD_CORS_ORIGINS.has(origin) ? origin : null
}

function leadCorsPreflight(req: Request): Response {
  const origin = resolveLeadCorsOrigin(req)
  const res = withHeaders(new Response(null, { status: origin ? 204 : 403 }))
  return applyCorsHeaders(res, origin, false)
}

function leadCorsJson(req: Request, data: unknown, status = 200): Response {
  return applyCorsHeaders(json(data, status), resolveLeadCorsOrigin(req), false)
}

// Widget chat CORS: the public visitor-chat endpoint (/api/widget/chat) is
// credential-less (client-slug scoped, no cookies), READ-ONLY, per-IP rate
// limited and per-client budget capped — so it is safe to open to ANY origin,
// letting the embeddable widget answer on arbitrary client sites with zero
// per-domain CORS upkeep. Critically: this path NEVER sets Allow-Credentials,
// so an open ('*') origin can never carry a cookie/session. Do NOT wire these
// helpers to any auth/credentialed route.
function applyWidgetCorsHeaders(res: Response): Response {
  res.headers.set('Access-Control-Allow-Origin', '*')
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type, X-NXFLO-Client')
  res.headers.set('Access-Control-Max-Age', '600')
  res.headers.set('Vary', 'Origin')
  return res
}

function widgetCorsPreflight(_req: Request): Response {
  return applyWidgetCorsHeaders(withHeaders(new Response(null, { status: 204 })))
}

function widgetCorsJson(_req: Request, data: unknown, status = 200): Response {
  return applyWidgetCorsHeaders(json(data, status))
}

async function reconcileWorkspaceTaxonomyIfNeeded(force = false): Promise<void> {
  const now = Date.now()
  if (!force && now - lastWorkspaceReconcileMs < WORKSPACE_RECONCILE_INTERVAL_MS) return
  lastWorkspaceReconcileMs = now
  try {
    const result = await reconcileWorkspaceRecords()
    logEvent('info', 'workspace_reconciliation', {
      reviewed: result.reviewed,
      normalized: result.normalized,
      deactivated: result.deactivated,
    })
  } catch (err) {
    logEvent('error', 'workspace_reconciliation_error', {
      error: err instanceof Error ? err.message : 'Unknown error',
      stack: err instanceof Error ? err.stack : undefined,
    })
  }
}

export function methodNotAllowed(allowedMethods: readonly string[]): Response {
  return withHeaders(new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json',
      Allow: allowedMethods.join(', '),
    },
  }))
}

/** 301 from any host listed in NXFLO_LEGACY_HOSTS (comma list) to the PUBLIC_URL host. Unset = no redirect. */
export function canonicalAppRedirect(req: Request): Response | null {
  const legacyHosts = readEnvList('NXFLO_LEGACY_HOSTS').map(host => host.toLowerCase())
  if (legacyHosts.length === 0) return null
  const host = (req.headers.get('host') ?? '').toLowerCase().replace(/:\d+$/, '')
  if (!legacyHosts.includes(host)) return null
  const publicHostname = getPublicHostname()
  if (!publicHostname) return null

  const canonical = new URL(req.url)
  canonical.hostname = publicHostname
  canonical.protocol = 'https:'
  canonical.port = ''
  return Response.redirect(canonical.toString(), 301)
}

export function isRateLimitedHttpPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname === '/ws'
}

export function methodGuardResponse(pathname: string, method: string): Response | null {
  const allowedMethods = resolveAllowedMethods(pathname)
  if (!allowedMethods || allowedMethods.includes(method)) return null
  return methodNotAllowed(allowedMethods)
}

const ROUTE_ALLOWED_METHODS: Record<string, readonly string[]> = {
  '/health': ['GET'],
  '/ws': ['GET'],
  '/api/metrics': ['GET'],
  '/api/admin/workspaces/reconcile': ['POST'],
  '/api/admin/impersonate': ['POST'],
  '/api/admin/impersonate/exit': ['POST'],
  '/api/admin/validate': ['GET'],
  '/api/admin/rotate': ['POST'],
  '/api/admin/workspaces': ['GET', 'POST'],
  '/api/admin/workspaces/budget': ['GET', 'PUT'],
  '/api/workspace/budget': ['GET'],
  '/api/admin/integrations/google/calendar': ['GET'],
  '/api/config': ['GET'],
  '/api/clients': ['GET', 'POST'],
  '/api/auth/login': ['POST'],
  '/api/auth/signup': ['POST', 'OPTIONS'],
  '/api/auth/exchange': ['POST'],
  '/api/demo': ['POST', 'OPTIONS'],
  '/api/events/pageview': ['POST', 'OPTIONS'],
  '/api/forms/lead': ['POST', 'OPTIONS'],
  '/api/auth/refresh': ['POST'],
  '/api/auth/revoke': ['POST'],
  '/api/auth/revoke-all': ['POST'],
  '/api/auth/google': ['GET'],
  '/api/auth/google/callback': ['GET'],
  '/api/billing/status': ['GET'],
  '/api/billing/checkout': ['POST'],
  '/api/billing/portal': ['POST'],
  '/api/billing/webhook': ['POST'],
  '/api/workspace/status': ['GET'],
  '/api/workspace/ws-ticket': ['GET'],
  '/api/tool-approvals': ['POST'],
  '/api/voice/narrate': ['POST'],
  '/api/workspace/onboard': ['POST'],
  '/api/workspace/credentials': ['POST'],
  '/api/workspace/seats': ['GET', 'POST'],
  '/api/workspace/connectors': ['GET'],
  '/api/integrations/google/calendar/status': ['GET'],
  '/api/integrations/google/calendar/connect': ['GET', 'POST'],
  '/api/integrations/google/calendar/callback': ['GET'],
  '/api/integrations/google/calendar/disconnect': ['POST'],
  '/api/integrations/google/calendar/sync': ['POST'],
  '/api/integrations/google/calendar/events': ['GET', 'POST'],
  '/api/integrations/google/calendar/freebusy': ['POST'],
  '/api/integrations/google/calendar/audit': ['GET'],
  '/api/integrations/google/apps/status': ['GET'],
  '/api/integrations/google/apps/connect': ['GET', 'POST'],
  '/api/integrations/google/apps/callback': ['GET'],
  '/api/integrations/google/apps/disconnect': ['POST'],
  '/api/integrations/google/adsense/status': ['GET'],
  '/api/integrations/google/adsense/earnings': ['GET'],
  '/api/integrations/wordpress/status': ['GET'],
  '/api/integrations/wordpress/connect': ['POST'],
  '/api/integrations/wordpress/disconnect': ['POST'],
  '/api/integrations/wordpress/audit': ['GET'],
  '/api/integrations/wordpress/pages': ['GET'],
  '/api/integrations/adcp/status': ['GET'],
  '/api/integrations/adcp/connect': ['GET', 'POST'],
  '/api/integrations/adcp/disconnect': ['POST'],
  '/api/integrations/google-ai/status': ['GET'],
  '/api/integrations/google-ai/connect': ['POST'],
  '/api/integrations/google-ai/disconnect': ['POST'],
  '/api/integrations/google/cloud/status': ['GET'],
  '/api/integrations/google/cloud/connect': ['GET'],
  '/api/integrations/google/cloud/callback': ['GET'],
  '/api/integrations/google/cloud/disconnect': ['POST'],
  '/api/integrations/google/cloud/bootstrap': ['POST'],
  '/api/integrations/meta/status': ['GET'],
  '/api/integrations/meta/metrics': ['GET'],
  '/api/integrations/meta/settings': ['PATCH'],
  '/api/integrations/meta/connect': ['GET'],
  '/api/integrations/meta/callback': ['GET'],
  '/api/integrations/meta/campaigns': ['POST'],
  '/api/integrations/meta/disconnect': ['POST'],
  '/api/integrations/meta/deletion': ['GET', 'POST'],
  '/api/integrations/meta/realtime': ['GET'],
  '/api/integrations/meta/realtime/stream': ['GET'],
  '/api/data/landing-pages/metrics': ['GET'],
  '/api/data/lead-dispositions': ['GET'],
  '/api/data/lead-dispositions/sync': ['POST'],
  '/api/crm/activities': ['GET', 'POST'],
  '/api/crm/backfill': ['POST'],
  '/api/crm/contacts': ['GET', 'POST'],
  '/api/crm/deals': ['GET', 'POST'],
  '/api/crm/owners': ['GET'],
  '/api/crm/pipeline': ['GET'],
  '/api/content-calendar': ['GET'],
  '/api/content': ['GET'],
  '/api/memory': ['GET'],
  '/api/files/tree': ['GET'],
  '/api/files/index': ['GET'],
  '/api/files/file': ['GET', 'PUT', 'DELETE'],
  '/api/files/upload': ['POST'],
  '/api/files/mkdir': ['POST'],
  '/api/files/rename': ['POST'],
  '/api/files/reindex': ['POST'],
  '/api/files/usage': ['GET'],
  '/api/workspace/available': ['GET'],
  '/api/workspace/switch': ['POST'],
  // Google Ads, TikTok, Pinterest, LinkedIn, Snapchat (generated)
  '/api/integrations/google-ads/status': ['GET'],
  '/api/integrations/google-ads/connect': ['GET'],
  '/api/integrations/google-ads/callback': ['GET'],
  '/api/integrations/google-ads/disconnect': ['POST'],
  '/api/integrations/google-ads/briefs': ['GET'],
  '/api/integrations/tiktok/status': ['GET'],
  '/api/integrations/tiktok/connect': ['GET'],
  '/api/integrations/tiktok/callback': ['GET'],
  '/api/integrations/tiktok/disconnect': ['POST'],
  '/api/integrations/pinterest/status': ['GET'],
  '/api/integrations/pinterest/connect': ['GET'],
  '/api/integrations/pinterest/callback': ['GET'],
  '/api/integrations/pinterest/disconnect': ['POST'],
  '/api/integrations/linkedin/status': ['GET'],
  '/api/integrations/linkedin/connect': ['GET'],
  '/api/integrations/linkedin/callback': ['GET'],
  '/api/integrations/linkedin/disconnect': ['POST'],
  '/api/integrations/snapchat/status': ['GET'],
  '/api/integrations/snapchat/connect': ['GET'],
  '/api/integrations/snapchat/callback': ['GET'],
  '/api/integrations/snapchat/disconnect': ['POST'],
  '/api/integrations/meta-pages/status': ['GET'],
  '/api/integrations/meta-pages/connect': ['GET'],
  '/api/integrations/meta-pages/callback': ['GET'],
  '/api/integrations/meta-pages/disconnect': ['POST'],
  '/api/integrations/meta-pages/active-page': ['POST'],
  '/api/integrations/meta-pages/publish': ['POST'],
  // ── Intel (geo dashboard) routes ────────────────────────────────
  '/api/intel/markets': ['GET'],
  '/api/intel/dealers': ['GET'],
  '/api/intel/census': ['GET'],
  '/api/intel/drive-time-matrix': ['POST'],
  '/api/intel/isochrones': ['POST'],
  '/api/intel/directions': ['POST'],
  '/api/intel/health': ['GET'],
  '/api/intel/snapshots': ['POST'],
  '/api/intel/events/stream': ['GET'],
  '/api/intel/pins': ['GET', 'POST'],
  '/api/intel/chat': ['POST'],
  '/api/intel/geocode': ['GET'],
  '/api/intel/foottraffic': ['GET'],
  // ── Workflows (n8n-style automations) ───────────────────────────
  '/api/workflows': ['GET', 'POST'],
  '/api/workflows/nodes': ['GET'],
  '/api/workflows/results': ['GET'],
  '/api/workflows/scheduled-agent': ['POST'],
  '/api/workflows/from-prompt': ['POST'],
}

function logIntegrationAudit(
  client: string,
  platform: string,
  action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect' | 'settings.update' | 'campaign.create' | 'campaign.update' | 'campaign.pause',
  payload: Record<string, unknown> = {},
  actor = 'workspace_user',
): void {
  logAuditEventAsync({
    workspaceId: client,
    actor,
    action: `integration.${action}`,
    target: `integration:${platform}`,
    payload: {
      platform,
      ...payload,
    },
  })
}

const ADMIN_WORKSPACE_DEACTIVATE_ROUTE = /^\/api\/admin\/workspaces\/[a-z0-9-]+\/deactivate$/
const WORKFLOW_ITEM_ROUTE = /^\/api\/workflows\/[A-Za-z0-9_-]+$/
const WORKFLOW_RUN_ROUTE = /^\/api\/workflows\/[A-Za-z0-9_-]+\/run$/
const WORKFLOW_RUNS_ROUTE = /^\/api\/workflows\/[A-Za-z0-9_-]+\/runs$/
const WORKFLOW_RUN_CANCEL_ROUTE = /^\/api\/workflows\/[A-Za-z0-9_-]+\/runs\/[A-Za-z0-9_-]+\/cancel$/
const INTEL_PIN_ITEM_ROUTE = /^\/api\/intel\/pins\/\d+$/
const WORKSPACE_SEAT_ITEM_ROUTE = /^\/api\/workspace\/seats\/[^/]+$/
const META_ADS_CAMPAIGN_ITEM_ROUTE = /^\/api\/integrations\/meta\/campaigns\/[^/]+$/
const META_ADS_CAMPAIGN_PAUSE_ROUTE = /^\/api\/integrations\/meta\/campaigns\/[^/]+\/pause$/

// Dynamic (param'd) routes → allowed methods, tested in order. Exact-path
// routes live in ROUTE_ALLOWED_METHODS and are matched first.
const PATTERN_ALLOWED_METHODS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [ADMIN_WORKSPACE_DEACTIVATE_ROUTE, ['POST']],
  [CONTENT_CALENDAR_ENTRY_ROUTE, ['PATCH']],
  [CONTENT_ITEM_ROUTE, ['GET', 'PATCH', 'DELETE']],
  [CRM_CONTACT_ITEM_ROUTE, ['PATCH']],
  [CRM_CONTACT_MERGE_ROUTE, ['POST']],
  [CRM_DEAL_ITEM_ROUTE, ['PATCH']],
  [LEAD_DISPOSITION_ITEM_ROUTE, ['PATCH']],
  [GOOGLE_ADS_BRIEF_APPLY_ROUTE, ['POST']],
  [GOOGLE_ADS_BRIEF_DETAIL_ROUTE, ['GET']],
  [META_ADS_CAMPAIGN_ITEM_ROUTE, ['PATCH']],
  [META_ADS_CAMPAIGN_PAUSE_ROUTE, ['POST']],
  [WORKFLOW_RUN_ROUTE, ['POST']],
  [WORKFLOW_RUNS_ROUTE, ['GET']],
  [WORKFLOW_RUN_CANCEL_ROUTE, ['POST']],
  [WORKFLOW_ITEM_ROUTE, ['GET', 'PUT', 'DELETE']],
  [SESSION_ITEM_ROUTE, ['DELETE']],
  [INTEL_PIN_ITEM_ROUTE, ['PATCH', 'DELETE']],
  [WORKSPACE_SEAT_ITEM_ROUTE, ['PATCH']],
]

export function resolveAllowedMethods(pathname: string): readonly string[] | null {
  const exact = ROUTE_ALLOWED_METHODS[pathname]
  if (exact) return exact
  for (const [pattern, methods] of PATTERN_ALLOWED_METHODS) {
    if (pattern.test(pathname)) return methods
  }
  return null
}

function sessionAuthResponse(
  session: {
    accessToken: string
    refreshToken: string
    accessTokenExpiresInMs: number
    refreshTokenExpiresInMs: number
    sessionId: string
  },
  workspace: WorkspaceRecord,
): Record<string, unknown> {
  return {
    token: session.accessToken,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    accessTokenExpiresInMs: session.accessTokenExpiresInMs,
    refreshTokenExpiresInMs: session.refreshTokenExpiresInMs,
    sessionId: session.sessionId,
    displayName: workspace.displayName,
    client: workspace.client,
  }
}

function cookieSessionResponse(
  session: {
    accessTokenExpiresInMs: number
    refreshTokenExpiresInMs: number
    sessionId: string
  },
  workspace: WorkspaceRecord,
): Record<string, unknown> {
  return {
    ok: true,
    sessionId: session.sessionId,
    accessTokenExpiresInMs: session.accessTokenExpiresInMs,
    refreshTokenExpiresInMs: session.refreshTokenExpiresInMs,
    displayName: workspace.displayName,
    client: workspace.client,
  }
}

function buildSessionAuthHttpResponse(
  req: Request,
  session: {
    accessToken: string
    refreshToken: string
    accessTokenExpiresInMs: number
    refreshTokenExpiresInMs: number
    sessionId: string
  },
  workspace: WorkspaceRecord,
): Response {
  if (wantsBearerAuthMode(req)) {
    return json(sessionAuthResponse(session, workspace))
  }
  const res = json(cookieSessionResponse(session, workspace))
  appendSessionCookies(res, session)
  return res
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function buildDefaultGoogleReturnUrl(): string {
  return `${PUBLIC_URL.replace(/\/+$/, '')}/`
}

function buildGoogleCalendarConnectLink(ticket: string): string {
  const redirectLink = new URL('/api/integrations/google/apps/connect', PUBLIC_URL)
  redirectLink.searchParams.set('ticket', ticket)
  return redirectLink.toString()
}

function normalizeGoogleReturnUrl(raw: string | null, fallback: string): string {
  const stripTokenFragments = (target: URL): string => {
    target.searchParams.delete('token')
    const hash = target.hash.startsWith('#') ? target.hash.slice(1) : target.hash
    if (hash) {
      const params = new URLSearchParams(hash)
      params.delete('token')
      const nextHash = params.toString()
      target.hash = nextHash ? `#${nextHash}` : ''
    }
    return target.toString()
  }

  const value = raw?.trim()
  if (!value) return fallback
  try {
    const appOrigin = new URL(PUBLIC_URL).origin
    if (value.startsWith('/')) {
      const parsed = new URL(`${appOrigin}${value}`)
      return stripTokenFragments(parsed)
    }
    const parsed = new URL(value)
    if (parsed.origin !== appOrigin) return fallback
    return stripTokenFragments(parsed)
  } catch {
    return fallback
  }
}

function withRedirectParams(target: string, params: Record<string, string>): string {
  try {
    const next = new URL(target)
    for (const [key, value] of Object.entries(params)) {
      next.searchParams.set(key, value)
    }
    return next.toString()
  } catch {
    return target
  }
}

function redirect(to: string, status = 302): Response {
  return withHeaders(new Response(null, {
    status,
    headers: { Location: to },
  }))
}

/** Check if the client has any memory files beyond the blank MEMORY.md */
async function isOnboarded(client: string): Promise<boolean> {
  const memDir = getMemoryDir(client)
  if (!existsSync(memDir)) return false
  try {
    const files = await readdir(memDir)
    return files.some(f => f.endsWith('.md') && f !== 'MEMORY.md')
  } catch {
    return false
  }
}

function requestIp(server: Bun.Server<WsState>, req: Request): string {
  // Prefer the platform-set X-Forwarded-For client IP over the socket peer: behind
  // Cloud Run / Google Front End the socket peer is the shared proxy, so socket-only
  // keying makes every per-IP limiter (login, demo lead, and the widget deviation
  // cooldown) effectively global. See clientIpFromForwardedFor for the spoofability
  // caveat — this is granularity, not a hard boundary.
  return clientIpFromForwardedFor(req.headers.get('x-forwarded-for')) ?? server.requestIP(req)?.address ?? 'unknown'
}

function buildDaemonRouteStepDeps(req: Request, server: Bun.Server<WsState>): DaemonRouteStepDeps {
  const webhookDeps = createWebhookRouteDeps({
    sendJson: json,
    logEvent,
    listClients,
    validateInboundWebhook,
    dispatchWebhookWorkflows,
    upsertLeadDisposition: upsertSanitizedLeadDisposition,
    upsertCrmFromLeadDisposition,
    getMetaWebhookVerifyToken: () => process.env.NXFLO_META_WEBHOOK_TOKEN ?? '',
  })
  const workspaceFileStore = createWorkspaceFileStore()
  const workspaceDeps = createWorkspaceRouteDeps({
    sendJson: json,
    logEvent,
    unauthorized,
    getWorkspaceAuthContext,
    requireCookieCsrfIfNeeded,
    createCrmActivity,
    createCrmContact,
    createCrmDeal,
    mergeCrmContacts,
    isOnboarded,
    getBudgetStatus: budgetStatusForClient,
    issueWorkspaceWsTicket,
    workspaceWsTicketTtlMs: WORKSPACE_WS_TICKET_TTL_MS,
    normalizeWorkspaceRole,
    workspacePermissionsFor,
    getWorkspaceBillingStatus: getWorkspaceStripeBillingStatus,
    getTool: toolName => toolRegistry.get(toolName),
    requiresServerToolApproval,
    createToolApproval,
    saveMemoryFile,
    memoryCategory: MEMORY_CATEGORY,
    hashPassword,
    saveWorkspace,
    syncWorkspaceCredentialSeat,
    listWorkspaceSeats,
    issueWorkspaceSeatInvite,
    updateWorkspaceSeat,
    synthesizeVoice: synthesizeAudio,
    publicUrl: PUBLIC_URL,
    upsertFeedback,
    listWorkspaces,
    getWorkspaceByClient,
    issueWorkspaceSession,
    buildSessionAuthHttpResponse,
    findActiveSeatForWorkspace: findActiveWorkspaceSeatByEmail,
    withHeaders,
    fileStore: workspaceFileStore,
    isElevatedSuperuser: (workspace) => principalIsElevatedSuperuser(workspace),
    logFilesAudit: (input) => logAuditEventAsync(input),
    deleteContentFromDb,
    deleteSession,
    getContentFromDb,
    isPostgresStorageEnabled,
    listContentCalendarFromDb,
    listContentFromDb,
    listCrmActivities,
    listCrmContacts,
    listCrmDeals,
    listCrmOwners,
    listCrmPipeline,
    listLandingPageMetrics,
    listLeadDispositions,
    listClientMemoryFiles,
    sessionBelongsToClient,
    syncPipedriveLeadDispositions,
    backfillCrmFromLeadDispositions,
    updateContentCalendarEntry,
    updateContentMetadataInDb,
    updateCrmContact,
    updateCrmDeal,
    getCrmDeal,
    fireOutboundWebhooksForEvent,
    updateLeadDisposition,
    upsertCrmFromLeadDisposition,
  })
  const integrationDeps = createIntegrationRouteDeps({
    sendJson: json,
    unauthorized,
    redirect,
    serveHtml,
    withHeaders,
    publicUrl: PUBLIC_URL,
    escapeHtml,
    buildConnectLink: buildGoogleCalendarConnectLink,
    buildDefaultReturnUrl: buildDefaultGoogleReturnUrl,
    normalizeReturnUrl: normalizeGoogleReturnUrl,
    withRedirectParams,
    appendCalendarAuditEvent: appendGoogleCalendarAuditEvent,
    exchangeGoogleCalendarCode,
    getGoogleCalendarAuthUrl,
    exchangeGoogleCloudCode,
    getGoogleCloudAuthUrl,
    issueState: issueGoogleOauthStateForApps,
    consumeGoogleAppsState: consumeGoogleOauthState,
    consumeStateForFlow: consumeGoogleOauthStateForFlow,
    issueConnectTicket: issueGoogleConnectTicket,
    consumeConnectTicket: consumeGoogleConnectTicket,
    getWorkspaceByClient,
    getWorkspaceAuthContext,
    requireCookieCsrfIfNeeded,
    requireWorkspacePermission,
    requestIp: request => requestIp(server, request),
    getAuthSource: request => (
      request.headers.get(AUTH_MODE_HEADER) === AUTH_MODE_BEARER_VALUE ? 'bearer' : 'cookie'
    ),
    logEvent,
    logIntegrationAudit,
  })
  const coreDeps = createCoreRouteDeps({
    sendJson: json,
    corsJson,
    sendCorsJson: corsJson,
    corsPreflight,
    leadCorsJson,
    leadCorsPreflight,
    widgetCorsJson,
    widgetCorsPreflight,
    applyCors: (request, response) => applyCorsHeaders(response, resolveCorsOrigin(request)),
    logEvent,
    unauthorized,
    withHeaders,
    serveHtml,
    publicUrl: PUBLIC_URL,
    requestIp: () => requestIp(server, req),
    requestIpForRequest: request => requestIp(server, request),
    isRateLimited,
    isLoginLimited,
    wantsBearerAuthMode,
    validateCookieCsrf,
    requireCookieCsrfIfNeeded,
    getRefreshTokenFromRequest,
    getWorkspaceAuthContext,
    getCookie,
    authenticateWithPassword: authenticateWorkspaceLogin,
    consumeWorkspaceInvite,
    consumeSeatInvite: consumeWorkspaceSeatInvite,
    issueWorkspaceSession,
    isLegacyWorkspaceTokenExchangeEnabled,
    validateToken,
    impersonationCookieName: WORKSPACE_IMPERSONATION_COOKIE,
    clearSessionCookies,
    clearImpersonationCookie,
    appendSessionCookies,
    buildSessionAuthHttpResponse,
    closeWebSocketsForSession: webSocketLifecycle.closeWebSocketsForSession,
    closeWebSocketsForClient: webSocketLifecycle.closeWebSocketsForClient,
    getRequestMetricsSnapshot,
    getSafetyMetricsSnapshot,
    getPostgresPoolStats,
    requireAdmin,
    upgrade: data => server.upgrade(req, { data }),
    validateBootstrapRequest,
    getWorkspaceByClient,
    appendImpersonationCookie,
    buildDefaultGoogleReturnUrl,
    issueGoogleConnectTicket,
    buildGoogleCalendarConnectLink,
    onWorkspaceDeactivated: client => {
      webSocketLifecycle.closeWebSocketsForClient(client, 'Workspace access has been revoked.')
    },
    onAuthSessionRevoked: sessionId => {
      webSocketLifecycle.closeWebSocketsForSession(sessionId, 'Impersonation session ended.')
    },
    saveDemoLead,
    logLandingPageView,
    getMetaCAPIStatus,
    sendMetaCAPIEvent,
    isEmailEnabled,
    renderLeadNotificationEmail,
    sendEmail,
    upsertLeadDisposition: upsertSanitizedLeadDisposition,
    upsertCrmFromLeadDisposition,
    createCrmActivity,
    broadcastToClient: webSocketLifecycle.broadcastToClient,
    now: () => Date.now(),
    notificationRecipient: process.env.NXFLO_LEAD_NOTIFICATION_EMAIL?.trim() || undefined,
    normalizeGoogleReturnUrl,
    withRedirectParams,
    saveWorkspaceBillingPatch,
    getWorkspaceByStripeCustomerId,
    billingHasPermission: (workspace, permission) => hasWorkspacePermission(workspace, permission),
    requireWorkspacePermission,
    workflowHasPermission: (permission, auth) => hasWorkspacePermission(auth.workspace, permission),
  })

  return {
    ...coreDeps,
    ...workspaceDeps,
    ...integrationDeps,
    ...webhookDeps,
    bookings: {
      sendJson: json,
      sendCorsJson: corsJson,
      corsPreflight,
      requestIp: request => requestIp(server, request),
      isRateLimited,
      logEvent,
    },
    booqableWebhook: {
      sendJson: json,
      logEvent,
    },
  }
}

// ── Server ─────────────────────────────────────────────────────────────────

export function startWebServer(): void {
  if (webServerInstance) return
  logEvent('info', 'web_server_start', {
    message: 'Web server started',
    csp: buildCsp('<nonce>'),
  })
  void reconcileWorkspaceTaxonomyIfNeeded(true)
  startWorkflowScheduler()
  startBookingAutomations()
  startTelemetryPulse()
  webServerInstance = Bun.serve({
    port: WEB_PORT,

    fetch: async (req, server) => {
      const startedAt = Date.now()
      const url = new URL(req.url)
      const { pathname } = url
      const method = req.method

      try {
        const response = await (async () => {
          const canonicalRedirect = canonicalAppRedirect(req)
          if (canonicalRedirect) return canonicalRedirect

          await reconcileWorkspaceTaxonomyIfNeeded()

          const systemResponse = await handleSystemRoute(pathname, req, {
            sendJson: json,
            withHeaders,
            methodNotAllowed,
            checkPostgresHealth,
            getFeatureFlagSnapshot,
            serverStartedAtMs: SERVER_STARTED_AT_MS,
            now: () => Date.now(),
          })
          if (systemResponse) return systemResponse

          const methodDenied = methodGuardResponse(pathname, req.method)
          if (methodDenied) return methodDenied

          if (isRateLimitedHttpPath(pathname)) {
            const ip = server.requestIP(req)?.address ?? 'unknown'
            if (isRateLimited(ip)) {
              return new Response('Too Many Requests', { status: 429 })
            }
          }

          const dispatched = await dispatchDaemonRoute(createDaemonRouteSteps(
            { pathname, req, url },
            buildDaemonRouteStepDeps(req, server),
          ))

          return dispatched?.response
        })()
        const statusCode = response?.status ?? 101
        const elapsedMs = Date.now() - startedAt
        recordHttpRequest(pathname, method, statusCode, elapsedMs)
        return response
      } catch (err) {
        const elapsedMs = Date.now() - startedAt
        recordHttpRequest(pathname, method, 500, elapsedMs)
        const message = err instanceof Error ? err.message : 'Unknown error'
        const stack = err instanceof Error ? err.stack : undefined
        logEvent('error', 'request_unhandled_error', { pathname, method, error: message, stack })
        logErrorAsync({
          method,
          route: pathname,
          status: 500,
          message,
          stack,
          extra: { durationMs: elapsedMs },
        })
        return json({ error: 'Internal server error' }, 500)
      }
    },

    websocket: {
      open(ws) {
        webSocketLifecycle.open(ws as unknown as WebSocketPeer)
      },

      async message(ws, data) {
        await webSocketLifecycle.message(ws as unknown as WebSocketPeer, data)
      },

      close(ws) {
        webSocketLifecycle.close(ws as unknown as WebSocketPeer)
      },
    },
  })
}

export async function stopWebServer(): Promise<void> {
  // Halt the background loops started in startWebServer() so no scheduler /
  // booking / telemetry tick fires mid-shutdown. The stop helpers are idempotent
  // no-ops when a loop was never started.
  stopWorkflowScheduler()
  stopBookingAutomations()
  stopTelemetryPulse()
  if (!webServerInstance) return
  const server = webServerInstance
  webServerInstance = null
  try {
    await server.stop(true)
  } catch {
    // Best-effort shutdown; process exit will still tear down listeners.
  }
}
