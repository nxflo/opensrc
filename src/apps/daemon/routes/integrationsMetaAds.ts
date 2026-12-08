import {
  createMetaCampaign,
  disconnectMetaAds,
  exchangeMetaCode,
  getAdAccountInsights,
  getMetaAdsConnectionStatus,
  getMetaAuthUrl,
  getMetaOAuthRedirectUri,
  getRealtimeSnapshot,
  pauseMetaCampaign,
  setMetaAdsPreferredAdAccount,
  updateMetaCampaign,
} from '../../../core/integrations/metaAds.js'
import type { MetaAdsConnectionStatus, MetaCampaignCreateInput, MetaCampaignUpdateInput } from '../../../core/integrations/metaAds.js'
import {
  getCAPIEventStats,
  getRecentCAPIEvents,
  isPostgresStorageEnabled,
  type CAPIEventRow,
} from '../../../core/storage/postgresStorage.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import { acquireSseSlot, type SseLease } from './sseLimiter.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }
type LogLevel = 'info' | 'warn' | 'error'
type MetaAdAccount = { id: string; name: string; currency: string; status: number }
type RealtimeSnapshot = Awaited<ReturnType<typeof getRealtimeSnapshot>>
type CAPIEventStats = Awaited<ReturnType<typeof getCAPIEventStats>>

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface OAuthStateMeta {
  client: string
  returnTo?: string
  apps?: string[]
}

interface MetaAdsRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  redirect: (to: string, status?: number) => Response
  serveHtml: (body: string) => Response
  withHeaders: (res: Response) => Response
  publicUrl: string
  escapeHtml: (value: string) => string
  buildDefaultReturnUrl: () => string
  normalizeReturnUrl: (raw: string | null, fallback: string) => string
  withRedirectParams: (target: string, params: Record<string, string>) => string
  issueState: (client: string, returnTo: string | undefined, apps: string[], flow?: string) => string
  consumeState: (state: string, flow: string) => OAuthStateMeta | null
  getConnectionStatus?: (client: string) => Promise<MetaAdsConnectionStatus>
  getAdAccountInsights?: (
    client: string,
    adAccountId: string,
    datePreset?: string,
    timeRange?: { since: string; until: string },
  ) => Promise<Array<Record<string, unknown>>>
  getRealtimeSnapshot?: (client: string, adAccountId: string) => Promise<RealtimeSnapshot>
  exchangeCode?: (client: string, code: string, redirectUri: string) => Promise<MetaAdsConnectionStatus>
  getOAuthRedirectUri?: (publicUrl: string) => string
  getAuthUrl?: (state: string, redirectUri: string) => string
  setPreferredAdAccount?: (client: string, adAccountId: string) => Promise<MetaAdsConnectionStatus>
  disconnect?: (client: string) => Promise<boolean>
  createCampaign?: (client: string, input: MetaCampaignCreateInput) => ReturnType<typeof createMetaCampaign>
  updateCampaign?: (client: string, input: MetaCampaignUpdateInput) => ReturnType<typeof updateMetaCampaign>
  pauseCampaign?: (client: string, campaignId: string) => ReturnType<typeof pauseMetaCampaign>
  isPostgresStorageEnabled?: () => boolean
  getRecentCAPIEvents?: (client: string, limit?: number, since?: string) => Promise<CAPIEventRow[]>
  getCAPIEventStats?: (client: string, since?: string) => Promise<CAPIEventStats>
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  logIntegrationAudit: (
    client: string,
    platform: string,
    action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect' | 'settings.update' | 'campaign.create' | 'campaign.update' | 'campaign.pause',
    payload?: Record<string, unknown>,
    actor?: string,
  ) => void
}

const META_ADS_OAUTH_FLOW = 'meta_ads'
const META_INSIGHTS_DATE_PRESETS = new Set([
  'today',
  'yesterday',
  'last_3d',
  'last_7d',
  'last_14d',
  'last_28d',
  'last_30d',
  'last_90d',
  'this_month',
  'last_month',
])

const META_ADS_ROUTES = new Set([
  '/api/integrations/meta/status',
  '/api/integrations/meta/metrics',
  '/api/integrations/meta/settings',
  '/api/integrations/meta/connect',
  '/api/integrations/meta/callback',
  '/api/integrations/meta/realtime',
  '/api/integrations/meta/realtime/stream',
  '/api/integrations/meta/disconnect',
  '/api/integrations/meta/deletion',
])

type MetaCampaignRoute =
  | { kind: 'create' }
  | { kind: 'update'; campaignId: string }
  | { kind: 'pause'; campaignId: string }

export function isMetaAdsRoute(pathname: string): boolean {
  return META_ADS_ROUTES.has(pathname) || parseMetaCampaignRoute(pathname) !== null
}

export async function handleMetaAdsRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: MetaAdsRouteDeps,
): Promise<Response | null> {
  if (!isMetaAdsRoute(pathname)) return null

  if (pathname === '/api/integrations/meta/callback' && req.method === 'GET') {
    return handleCallback(url, deps)
  }

  if (pathname === '/api/integrations/meta/deletion' && req.method === 'GET') {
    return handleDeletionGet(url, deps)
  }

  if (pathname === '/api/integrations/meta/deletion' && req.method === 'POST') {
    return handleDeletionPost(req, deps)
  }

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  const campaignRoute = parseMetaCampaignRoute(pathname)
  if (campaignRoute?.kind === 'create' && req.method === 'POST') {
    return handleCreateCampaign(req, auth, deps)
  }

  if (campaignRoute?.kind === 'update' && req.method === 'PATCH') {
    return handleUpdateCampaign(req, auth, campaignRoute.campaignId, deps)
  }

  if (campaignRoute?.kind === 'pause' && req.method === 'POST') {
    return handlePauseCampaign(req, auth, campaignRoute.campaignId, deps)
  }

  if (pathname === '/api/integrations/meta/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (pathname === '/api/integrations/meta/metrics' && req.method === 'GET') {
    return handleMetrics(url, auth, deps)
  }

  if (pathname === '/api/integrations/meta/settings' && req.method === 'PATCH') {
    return handleSettingsUpdate(req, auth, deps)
  }

  if (pathname === '/api/integrations/meta/connect' && req.method === 'GET') {
    return handleConnect(url, auth, deps)
  }

  if (pathname === '/api/integrations/meta/realtime' && req.method === 'GET') {
    return handleRealtime(url, auth, deps)
  }

  if (pathname === '/api/integrations/meta/realtime/stream' && req.method === 'GET') {
    return handleRealtimeStream(req, url, auth, deps)
  }

  if (pathname === '/api/integrations/meta/disconnect' && req.method === 'POST') {
    return handleDisconnect(req, auth, deps)
  }

  return null
}

function parseMetaCampaignRoute(pathname: string): MetaCampaignRoute | null {
  if (pathname === '/api/integrations/meta/campaigns') return { kind: 'create' }
  const pause = pathname.match(/^\/api\/integrations\/meta\/campaigns\/([^/]+)\/pause$/)
  if (pause?.[1]) return { kind: 'pause', campaignId: decodeURIComponent(pause[1]) }
  const update = pathname.match(/^\/api\/integrations\/meta\/campaigns\/([^/]+)$/)
  if (update?.[1]) return { kind: 'update', campaignId: decodeURIComponent(update[1]) }
  return null
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  try {
    const getStatus = deps.getConnectionStatus ?? getMetaAdsConnectionStatus
    const status = await getStatus(auth.workspace.client)
    return deps.sendJson(status)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load Meta Ads status.' }, 500)
  }
}

async function handleMetrics(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const datePreset = parseMetaDatePreset(url.searchParams.get('datePreset'))
  const requestedAccountId = url.searchParams.get('adAccountId')?.trim() ?? ''

  try {
    const getStatus = deps.getConnectionStatus ?? getMetaAdsConnectionStatus
    const status = await getStatus(auth.workspace.client)
    if (!status.connected) {
      return deps.sendJson({
        connected: false,
        datePreset,
        adAccount: null,
        metrics: null,
      })
    }

    const selectedAccount = selectMetaAdAccount(status.adAccounts ?? [], requestedAccountId, status.adAccountId)
    if (!selectedAccount) {
      return deps.sendJson({
        connected: false,
        degraded: true,
        datePreset,
        adAccount: null,
        metrics: null,
        message: 'No ad accounts are available for this workspace.',
      })
    }

    const getInsights = deps.getAdAccountInsights ?? getAdAccountInsights
    const insights = await getInsights(auth.workspace.client, selectedAccount.id, datePreset)
    const row = (insights[0] ?? {}) as Record<string, unknown>
    return deps.sendJson({
      connected: true,
      datePreset,
      adAccount: selectedAccount,
      metrics: {
        spend: toFiniteNumber(row.spend),
        impressions: toFiniteNumber(row.impressions),
        reach: toFiniteNumber(row.reach),
        clicks: toFiniteNumber(row.clicks),
        ctr: toFiniteNumber(row.ctr),
        cpc: toFiniteNumber(row.cpc),
        cpm: toFiniteNumber(row.cpm),
        frequency: toFiniteNumber(row.frequency),
      },
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load Meta Ads metrics.' }, 500)
  }
}

async function handleSettingsUpdate(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject(req)
  const adAccountId = body ? requiredString(body, 'adAccountId') : null
  if (!adAccountId) return deps.sendJson({ error: 'adAccountId is required.' }, 400)

  try {
    const setPreferredAdAccount = deps.setPreferredAdAccount ?? setMetaAdsPreferredAdAccount
    const status = await setPreferredAdAccount(auth.workspace.client, adAccountId)
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'settings.update', {
      adAccountId: status.adAccountId ?? adAccountId,
    })
    return deps.sendJson({
      ok: true,
      adAccountId: status.adAccountId ?? adAccountId,
      status,
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to update Meta Ads settings.' }, 400)
  }
}

function handleConnect(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Response {
  try {
    const returnTo = deps.normalizeReturnUrl(url.searchParams.get('returnTo'), deps.buildDefaultReturnUrl())
    const state = deps.issueState(auth.workspace.client, returnTo, ['meta'], META_ADS_OAUTH_FLOW)
    const getRedirectUri = deps.getOAuthRedirectUri ?? getMetaOAuthRedirectUri
    const getAuthUrl = deps.getAuthUrl ?? getMetaAuthUrl
    const redirectUri = getRedirectUri(deps.publicUrl)
    const authUrl = getAuthUrl(state, redirectUri)
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'connect.initiated')
    return deps.redirect(authUrl)
  } catch (err) {
    const returnTo = deps.normalizeReturnUrl(null, deps.buildDefaultReturnUrl())
    const message = err instanceof Error ? err.message : 'Failed to initialize Meta OAuth.'
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'connect.failed', { reason: message })
    return deps.redirect(deps.withRedirectParams(returnTo, { meta: 'error', meta_message: message }))
  }
}

async function handleCallback(
  url: URL,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const state = url.searchParams.get('state') ?? ''
  const stateMeta = deps.consumeState(state, META_ADS_OAUTH_FLOW)
  const code = url.searchParams.get('code') ?? ''
  const error = url.searchParams.get('error_description') ?? url.searchParams.get('error')
  const returnTo = stateMeta?.returnTo
    ? deps.normalizeReturnUrl(stateMeta.returnTo, deps.buildDefaultReturnUrl())
    : undefined

  if (error) {
    return handleCallbackError(error, returnTo, stateMeta, deps)
  }

  if (!stateMeta || !code) {
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Meta Ads</title></head><body><h2>Invalid or expired OAuth state</h2><p>Close this tab and reconnect from nxflo.</p></body></html>')
  }

  try {
    const getRedirectUri = deps.getOAuthRedirectUri ?? getMetaOAuthRedirectUri
    const exchangeCode = deps.exchangeCode ?? exchangeMetaCode
    const redirectUri = getRedirectUri(deps.publicUrl)
    await exchangeCode(stateMeta.client, code, redirectUri)
    deps.logIntegrationAudit(stateMeta.client, 'meta', 'connect.succeeded', {}, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { meta: 'connected' }))
    }
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Meta Ads</title></head><body><h2>Meta Ads Connected</h2><p>You can close this tab and return to nxflo.</p></body></html>')
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    deps.logIntegrationAudit(stateMeta.client, 'meta', 'connect.failed', { reason: message }, 'oauth_callback')
    if (returnTo) {
      return deps.redirect(deps.withRedirectParams(returnTo, { meta: 'error', meta_message: message }))
    }
    return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Meta Ads</title></head><body><h2>Meta Ads Connection Failed</h2><p>${deps.escapeHtml(message)}</p><p>Close this tab and try again.</p></body></html>`)
  }
}

function handleCallbackError(
  error: string,
  returnTo: string | undefined,
  stateMeta: OAuthStateMeta | null,
  deps: MetaAdsRouteDeps,
): Response {
  if (stateMeta?.client) {
    deps.logIntegrationAudit(stateMeta.client, 'meta', 'connect.failed', { reason: error }, 'oauth_callback')
  }
  if (returnTo) {
    return deps.redirect(deps.withRedirectParams(returnTo, { meta: 'error', meta_message: error }))
  }
  return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Meta Ads</title></head><body><h2>Meta Ads Connection Failed</h2><p>${deps.escapeHtml(error)}</p><p>Close this tab and try again.</p></body></html>`)
}

async function handleRealtime(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  try {
    const selectedAccount = await resolveMetaAdAccount(auth.workspace.client, url.searchParams.get('adAccountId')?.trim() ?? '', deps)
    if (!selectedAccount) {
      return deps.sendJson({ connected: false, snapshot: null, capiEvents: null, message: 'No ad accounts available or Meta Ads not connected.' })
    }

    const todayIso = todayStartIso()
    const getSnapshot = deps.getRealtimeSnapshot ?? getRealtimeSnapshot
    const [snapshot, capi] = await Promise.all([
      getSnapshot(auth.workspace.client, selectedAccount.id),
      loadRealtimeCapiData(auth.workspace.client, todayIso, deps),
    ])

    return deps.sendJson({
      connected: true,
      adAccount: selectedAccount,
      snapshot,
      capiEvents: {
        available: capi.available,
        recent: stripCAPIEventSensitiveFields(capi.recent),
        todayStats: capi.todayStats,
      },
      warnings: capi.warnings.length > 0 ? capi.warnings : undefined,
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load real-time data.' }, 500)
  }
}

async function handleRealtimeStream(
  req: Request,
  url: URL,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const intervalMs = Math.max(60_000, Math.min(300_000, Number(url.searchParams.get('interval')) || 60_000))
  const selectedAccount = await resolveMetaAdAccount(auth.workspace.client, url.searchParams.get('adAccountId')?.trim() ?? '', deps)
  if (!selectedAccount) {
    return deps.sendJson({ error: 'No ad accounts available or Meta Ads not connected.' }, 400)
  }

  const lease = acquireSseSlot(auth.workspace.client)
  if (!lease) return deps.sendJson({ error: 'Too many concurrent streams. Close an open dashboard and retry.' }, 429)

  return deps.withHeaders(new Response(createRealtimeStream(auth.workspace.client, selectedAccount, intervalMs, deps, req.signal, lease), {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  }))
}

async function handleCreateCampaign(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject(req)
  const parsed = parseCreateCampaignInput(body)
  if ('error' in parsed) return deps.sendJson({ error: parsed.error }, 400)

  try {
    const createCampaign = deps.createCampaign ?? createMetaCampaign
    const result = await createCampaign(auth.workspace.client, parsed.input)
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'campaign.create', {
      adAccountId: parsed.input.adAccountId,
      campaignId: result.id,
      idempotencyKey: parsed.input.idempotencyKey,
      replayed: result.replayed === true,
    })
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to create Meta campaign.' }, 500)
  }
}

async function handleUpdateCampaign(
  req: Request,
  auth: WorkspaceAuthContext,
  campaignId: string,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject(req)
  const parsed = parseUpdateCampaignInput(campaignId, body)
  if ('error' in parsed) return deps.sendJson({ error: parsed.error }, 400)

  try {
    const updateCampaign = deps.updateCampaign ?? updateMetaCampaign
    const result = await updateCampaign(auth.workspace.client, parsed.input)
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'campaign.update', {
      campaignId,
      changedFields: parsed.changedFields,
    })
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to update Meta campaign.' }, 500)
  }
}

async function handlePauseCampaign(
  req: Request,
  auth: WorkspaceAuthContext,
  campaignId: string,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject(req)
  if (!isConfirmedWrite(body)) return deps.sendJson({ error: 'confirm: true is required for Meta Ads writes.' }, 400)

  try {
    const pauseCampaign = deps.pauseCampaign ?? pauseMetaCampaign
    const result = await pauseCampaign(auth.workspace.client, campaignId)
    deps.logIntegrationAudit(auth.workspace.client, 'meta', 'campaign.pause', { campaignId })
    return deps.sendJson({ ok: true, result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to pause Meta campaign.' }, 500)
  }
}

async function handleDisconnect(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const disconnect = deps.disconnect ?? disconnectMetaAds
  const ok = await disconnect(auth.workspace.client)
  deps.logIntegrationAudit(auth.workspace.client, 'meta', 'disconnect', { ok })
  return deps.sendJson({ ok })
}

function handleDeletionGet(
  url: URL,
  deps: MetaAdsRouteDeps,
): Response {
  const confirmationCode = url.searchParams.get('code')?.trim() ?? ''
  if (!confirmationCode) {
    return deps.sendJson({ error: 'confirmation code required' }, 400)
  }
  return deps.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Meta Data Deletion</title></head><body><h2>Data deletion acknowledged</h2><p>Confirmation code: <code>${deps.escapeHtml(confirmationCode)}</code></p></body></html>`)
}

async function handleDeletionPost(
  req: Request,
  deps: MetaAdsRouteDeps,
): Promise<Response> {
  let body: { signed_request?: string } = {}
  try {
    body = await req.json() as { signed_request?: string }
  } catch {
    body = {}
  }

  const confirmationCode = `del_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  deps.logEvent('info', 'meta_data_deletion_request', {
    signedRequestPresent: Boolean(body.signed_request),
    confirmationCode,
  })

  return deps.sendJson({
    url: `${deps.publicUrl}/api/integrations/meta/deletion?code=${confirmationCode}`,
    confirmation_code: confirmationCode,
  })
}

function createRealtimeStream(
  client: string,
  selectedAccount: MetaAdAccount,
  intervalMs: number,
  deps: MetaAdsRouteDeps,
  signal: AbortSignal,
  lease: SseLease,
): ReadableStream<Uint8Array> {
  let alive = true
  let pending: ReturnType<typeof setTimeout> | undefined

  const teardown = () => {
    alive = false
    if (pending) clearTimeout(pending)
    lease.release()
  }

  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      // Stop polling Meta + the CAPI pool and release the slot the instant the
      // client disconnects, instead of leaking a 60s timer per orphaned tab.
      const onAbort = () => {
        teardown()
        try { controller.close() } catch { /* already closed */ }
      }
      signal.addEventListener('abort', onAbort)
      // The client may have already disconnected between slot acquisition and
      // start(); addEventListener won't fire for an already-aborted signal, so
      // handle that case explicitly or the slot + timer leak forever.
      if (signal.aborted) { onAbort(); return }
      const push = (event: string, data: unknown) => {
        if (!alive) return
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        } catch {
          // enqueue fails when the socket is gone — release the slot now rather
          // than waiting on the runtime to deliver an abort.
          teardown()
        }
      }

      const tick = async () => {
        if (!alive) return
        try {
          const getSnapshot = deps.getRealtimeSnapshot ?? getRealtimeSnapshot
          const [snapshot, capi] = await Promise.all([
            getSnapshot(client, selectedAccount.id),
            loadRealtimeCapiData(client, todayStartIso(), deps),
          ])
          push('update', {
            adAccount: selectedAccount,
            snapshot,
            capiEvents: {
              available: capi.available,
              recent: stripCAPIEventSensitiveFields(capi.recent),
              todayStats: capi.todayStats,
            },
            warnings: capi.warnings.length > 0 ? capi.warnings : undefined,
          })
        } catch (err) {
          push('update_error', { message: err instanceof Error ? err.message : 'Fetch failed' })
        }
        if (alive) pending = setTimeout(tick, intervalMs)
      }

      controller.enqueue(encoder.encode(`retry: ${intervalMs}\n\n`))
      void tick()
    },
    cancel() {
      teardown()
    },
  })
}

function parseMetaDatePreset(raw: string | null): string {
  const candidate = raw?.trim().toLowerCase() ?? ''
  return META_INSIGHTS_DATE_PRESETS.has(candidate) ? candidate : 'last_7d'
}

async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function isConfirmedWrite(body: Record<string, unknown> | null): body is Record<string, unknown> {
  return body?.confirm === true
}

function requiredString(body: Record<string, unknown>, key: string): string | null {
  const value = body[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalPositiveInteger(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : Number.NaN
}

function optionalSpecialAdCategories(body: Record<string, unknown>): string[] | undefined {
  const value = body.specialAdCategories
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return []
  return value
    .filter(item => typeof item === 'string')
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 10)
}

function parseCreateCampaignInput(
  body: Record<string, unknown> | null,
): { input: MetaCampaignCreateInput } | { error: string } {
  if (!isConfirmedWrite(body)) return { error: 'confirm: true is required for Meta Ads writes.' }

  const adAccountId = requiredString(body, 'adAccountId')
  const name = requiredString(body, 'name')
  const objective = requiredString(body, 'objective')
  const idempotencyKey = requiredString(body, 'idempotencyKey')
  if (!adAccountId || !name || !objective || !idempotencyKey) {
    return { error: 'adAccountId, name, objective, and idempotencyKey are required.' }
  }
  if (idempotencyKey.length < 8) return { error: 'idempotencyKey must be at least 8 characters.' }

  const input: MetaCampaignCreateInput = {
    adAccountId,
    name,
    objective,
    idempotencyKey,
    specialAdCategories: optionalSpecialAdCategories(body),
    dailyBudgetCents: optionalPositiveInteger(body, 'dailyBudgetCents'),
    lifetimeBudgetCents: optionalPositiveInteger(body, 'lifetimeBudgetCents'),
    startTime: optionalString(body, 'startTime'),
    stopTime: optionalString(body, 'stopTime'),
  }
  const budgetError = validateBudgetFields(input.dailyBudgetCents, input.lifetimeBudgetCents)
  return budgetError ? { error: budgetError } : { input }
}

function parseUpdateCampaignInput(
  campaignId: string,
  body: Record<string, unknown> | null,
): { input: MetaCampaignUpdateInput; changedFields: string[] } | { error: string } {
  if (!isConfirmedWrite(body)) return { error: 'confirm: true is required for Meta Ads writes.' }

  const status = optionalString(body, 'status')
  if (status && status !== 'ACTIVE' && status !== 'PAUSED') {
    return { error: 'status must be ACTIVE or PAUSED.' }
  }

  const input: MetaCampaignUpdateInput = {
    campaignId,
    name: optionalString(body, 'name'),
    status: status as MetaCampaignUpdateInput['status'],
    dailyBudgetCents: optionalPositiveInteger(body, 'dailyBudgetCents'),
    lifetimeBudgetCents: optionalPositiveInteger(body, 'lifetimeBudgetCents'),
    startTime: optionalString(body, 'startTime'),
    stopTime: optionalString(body, 'stopTime'),
  }
  const budgetError = validateBudgetFields(input.dailyBudgetCents, input.lifetimeBudgetCents)
  if (budgetError) return { error: budgetError }

  const changedFields = updateChangedFields(input)
  return changedFields.length === 0
    ? { error: 'At least one campaign field must be provided.' }
    : { input, changedFields }
}

function validateBudgetFields(dailyBudgetCents: number | undefined, lifetimeBudgetCents: number | undefined): string | null {
  if (Number.isNaN(dailyBudgetCents) || Number.isNaN(lifetimeBudgetCents)) {
    return 'Budget values must be positive integer cents.'
  }
  if (dailyBudgetCents !== undefined && lifetimeBudgetCents !== undefined) {
    return 'Use dailyBudgetCents or lifetimeBudgetCents, not both.'
  }
  return null
}

function updateChangedFields(input: MetaCampaignUpdateInput): string[] {
  const fields: string[] = []
  if (input.name !== undefined) fields.push('name')
  if (input.status !== undefined) fields.push('status')
  if (input.dailyBudgetCents !== undefined) fields.push('dailyBudgetCents')
  if (input.lifetimeBudgetCents !== undefined) fields.push('lifetimeBudgetCents')
  if (input.startTime !== undefined) fields.push('startTime')
  if (input.stopTime !== undefined) fields.push('stopTime')
  return fields
}

function accountIdMatches(account: MetaAdAccount, id: string): boolean {
  return account.id.replace(/^act_/, '') === id.replace(/^act_/, '')
}

function selectMetaAdAccount(
  adAccounts: MetaAdAccount[],
  requestedAccountId: string,
  preferredAccountId?: string,
): MetaAdAccount | undefined {
  const preferredAccount = preferredAccountId
    ? adAccounts.find(account => accountIdMatches(account, preferredAccountId))
    : undefined
  return (
    requestedAccountId
      ? adAccounts.find(account => accountIdMatches(account, requestedAccountId))
      : undefined
  ) ?? preferredAccount ?? adAccounts.find(account => account.status === 1) ?? adAccounts[0]
}

async function resolveMetaAdAccount(
  client: string,
  requestedAccountId: string,
  deps: MetaAdsRouteDeps,
): Promise<MetaAdAccount | undefined> {
  const getStatus = deps.getConnectionStatus ?? getMetaAdsConnectionStatus
  const status = await getStatus(client)
  if (!status.connected) return undefined
  return selectMetaAdAccount(status.adAccounts ?? [], requestedAccountId, status.adAccountId)
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  if (!normalized) return null
  const parsed = Number.parseFloat(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function stripCAPIEventSensitiveFields<T extends { userData?: unknown; eventData?: unknown; customData?: unknown }>(
  events: T[],
): Array<Omit<T, 'userData' | 'eventData' | 'customData'> & { customData?: Record<string, unknown> }> {
  return events.map((event) => {
    const { userData: _pii, eventData: _evt, customData, ...safe } = event
    const safeCustomData: Record<string, unknown> = {}
    if (customData && typeof customData === 'object') {
      const payload = customData as Record<string, unknown>
      if (typeof payload.value === 'number' && Number.isFinite(payload.value)) safeCustomData.value = payload.value
      if (typeof payload.currency === 'string' && payload.currency.trim()) {
        safeCustomData.currency = payload.currency.trim().toUpperCase()
      }
    }
    return Object.keys(safeCustomData).length > 0
      ? { ...safe, customData: safeCustomData }
      : safe
  })
}

async function loadRealtimeCapiData(
  client: string,
  sinceIso: string,
  deps: MetaAdsRouteDeps,
): Promise<{
  recent: CAPIEventRow[]
  todayStats: { total: number; byEvent: Record<string, number>; successRate: number | null }
  warnings: string[]
  available: boolean
}> {
  const storageEnabled = deps.isPostgresStorageEnabled ?? isPostgresStorageEnabled
  if (!storageEnabled()) {
    return {
      recent: [],
      todayStats: { total: 0, byEvent: {}, successRate: null },
      warnings: ['capi_event_storage_disabled'],
      available: false,
    }
  }

  const warnings: string[] = []
  const getRecentEvents = deps.getRecentCAPIEvents ?? getRecentCAPIEvents
  const getStats = deps.getCAPIEventStats ?? getCAPIEventStats
  const [recentResult, statsResult] = await Promise.allSettled([
    getRecentEvents(client, 25, sinceIso),
    getStats(client, sinceIso),
  ])

  const recent = recentResult.status === 'fulfilled' ? recentResult.value : []
  if (recentResult.status !== 'fulfilled') warnings.push('capi_events_unavailable')

  const todayStats = statsResult.status === 'fulfilled'
    ? statsResult.value
    : { total: 0, byEvent: {}, successRate: null }
  if (statsResult.status !== 'fulfilled') warnings.push('capi_event_stats_unavailable')

  return {
    recent,
    todayStats,
    warnings,
    available: warnings.length === 0,
  }
}

function todayStartIso(): string {
  const todayUtc = new Date()
  todayUtc.setUTCHours(0, 0, 0, 0)
  return todayUtc.toISOString()
}
