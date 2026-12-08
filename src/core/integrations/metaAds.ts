import { mkdir, readFile, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import {
  claimMetaAdsWriteRequest,
  completeMetaAdsWriteRequest,
  failMetaAdsWriteRequest,
} from '../storage/postgres/metaAdsWriteRequests.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import { invalidateManifestCache } from './manifest.js'

const DEFAULT_META_GRAPH_API_VERSION = 'v19.0'
const META_VERSION_RE = /^v\d+\.\d+$/

// ads_management is required for explicit, user-approved campaign writes.
const SCOPES = ['ads_read', 'ads_management', 'business_management']
const META_ADS_TOKEN_PLATFORM = 'meta_ads'
const META_ADS_TOKEN_FILE = 'meta_ads.json'
const META_CAMPAIGN_CREATE_OPERATION = 'campaign.create'
const META_CAMPAIGN_WRITE_FIELDS = 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,created_time,updated_time'

export interface MetaAdsConnectionStatus {
  connected: boolean
  configured?: boolean
  setupState?: 'ready_to_connect' | 'credentials_missing'
  setupMessage?: string
  appId?: string
  adAccountId?: string
  graphApiVersion?: string
  techProviderTokenConfigured?: boolean
  userId?: string
  userName?: string
  email?: string
  adAccounts?: Array<{ id: string; name: string; currency: string; status: number }>
  adAccountsDegraded?: boolean
  adAccountsError?: string
  connectedAt?: string
  updatedAt?: string
}

export interface MetaCampaignCreateInput {
  adAccountId: string
  name: string
  objective: string
  idempotencyKey: string
  specialAdCategories?: string[]
  dailyBudgetCents?: number
  lifetimeBudgetCents?: number
  startTime?: string
  stopTime?: string
}

export interface MetaCampaignUpdateInput {
  campaignId: string
  name?: string
  status?: 'ACTIVE' | 'PAUSED'
  dailyBudgetCents?: number
  lifetimeBudgetCents?: number
  startTime?: string
  stopTime?: string
}

export interface MetaCampaignWriteResult {
  ok: boolean
  id?: string
  replayed?: boolean
  campaign?: Record<string, unknown>
  raw: Record<string, unknown>
}

interface MetaTokenRecord {
  accessToken: string
  adAccountId?: string
  userId?: string
  userName?: string
  email?: string
  expiresAt?: string
  connectedAt: string
  updatedAt: string
}

interface MetaAdsConfig {
  appId: string
  appSecret: string
}

interface MetaRuntimeStatus {
  appId?: string
  graphApiVersion: string
  techProviderTokenConfigured: boolean
}

function readMetaAppId(): string {
  return process.env.META_APP_ID
    ?? process.env.NXFLO_META_APP_ID
    ?? process.env.FACEBOOK_APP_ID
    ?? ''
}

function readMetaAppSecret(): string {
  return process.env.META_APP_SECRET
    ?? process.env.NXFLO_META_APP_SECRET
    ?? process.env.FACEBOOK_APP_SECRET
    ?? ''
}

function readMetaTechProviderToken(): string {
  return process.env.META_TECH_PROVIDER_TOKEN
    ?? process.env.NXFLO_META_TECH_PROVIDER_TOKEN
    ?? ''
}

export function getMetaGraphApiVersion(): string {
  const configured = process.env.META_GRAPH_API_VERSION
    ?? process.env.NXFLO_META_GRAPH_API_VERSION
    ?? ''
  const value = configured.trim()
  return META_VERSION_RE.test(value) ? value : DEFAULT_META_GRAPH_API_VERSION
}

function metaGraphUrl(): string {
  return `https://graph.facebook.com/${getMetaGraphApiVersion()}`
}

function metaOAuthUrl(): string {
  return `https://www.facebook.com/${getMetaGraphApiVersion()}/dialog/oauth`
}

function metaTokenUrl(): string {
  return `${metaGraphUrl()}/oauth/access_token`
}

export function getMetaRuntimeStatus(): MetaRuntimeStatus {
  const appId = readMetaAppId().trim()
  return {
    appId: appId || undefined,
    graphApiVersion: getMetaGraphApiVersion(),
    techProviderTokenConfigured: Boolean(readMetaTechProviderToken().trim()),
  }
}

function getMetaAdsConfig(): MetaAdsConfig {
  const appId = readMetaAppId().trim()
  const appSecret = readMetaAppSecret().trim()

  if (!appId || !appSecret) {
    throw new Error('Meta Ads is not configured. Set META_APP_ID and META_APP_SECRET.')
  }

  return { appId, appSecret }
}

function getMetaSetupStatus(): Pick<MetaAdsConnectionStatus, 'configured' | 'setupState' | 'setupMessage' | 'appId' | 'graphApiVersion' | 'techProviderTokenConfigured'> {
  const runtime = getMetaRuntimeStatus()
  try {
    getMetaAdsConfig()
    return { configured: true, setupState: 'ready_to_connect', ...runtime }
  } catch (err) {
    return {
      configured: false,
      setupState: 'credentials_missing',
      setupMessage: err instanceof Error ? err.message : 'Meta Ads OAuth credentials are not configured.',
      ...runtime,
    }
  }
}

function getIntegrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

function tokenPath(client: string): string {
  return join(getIntegrationsDir(client), META_ADS_TOKEN_FILE)
}

async function loadTokenRecord(client: string): Promise<MetaTokenRecord | null> {
  if (isPostgresStorageEnabled()) {
    const dbOutcome = await withStorageFallback<MetaTokenRecord | null>({
      op: 'metaAdsTokenLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, META_ADS_TOKEN_PLATFORM)
        return record ? record as MetaTokenRecord : null
      },
    })
    if (dbOutcome.ok && dbOutcome.value) {
      return dbOutcome.value
    }
  }

  const fsOutcome = await withStorageFallback<MetaTokenRecord | null>({
    op: 'metaAdsTokenLoad',
    opType: 'read',
    client,
    filesystem: async () => {
      try {
        const raw = await readFile(tokenPath(client), 'utf-8')
        return JSON.parse(raw) as MetaTokenRecord
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return null
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) {
    return fsOutcome.value
  }
  return null
}

async function saveTokenRecord(client: string, record: MetaTokenRecord): Promise<void> {
  const fsOutcome = await withStorageFallback<void>({
    op: 'metaAdsTokenSave',
    opType: 'write',
    client,
    filesystem: async () => {
      const dir = getIntegrationsDir(client)
      await mkdir(dir, { recursive: true })
      await writeFile(tokenPath(client), JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      return
    },
  })

  if (!fsOutcome.ok && !isPostgresStorageEnabled()) return

  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'metaAdsTokenSave',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, META_ADS_TOKEN_PLATFORM, record)
        return
      },
    })
  }
  invalidateManifestCache(client)
}

export function getMetaOAuthRedirectUri(publicUrl: string): string {
  const configured = process.env.META_OAUTH_REDIRECT_URI ?? process.env.NXFLO_META_OAUTH_REDIRECT_URI
  if (configured?.trim()) return configured.trim()
  return `${publicUrl.replace(/\/+$/, '')}/api/integrations/meta/callback`
}

export function getMetaAuthUrl(state: string, redirectUri: string): string {
  const cfg = getMetaAdsConfig()
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: redirectUri,
    state,
    scope: SCOPES.join(','),
    response_type: 'code',
  })
  return `${metaOAuthUrl()}?${params.toString()}`
}

export async function exchangeMetaCode(
  client: string,
  code: string,
  redirectUri: string,
): Promise<MetaAdsConnectionStatus> {
  const cfg = getMetaAdsConfig()
  const existingRecord = await loadTokenRecord(client)

  // Exchange code for short-lived token
  const tokenRes = await fetch(metaTokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      redirect_uri: redirectUri,
      code,
    }),
  })

  if (!tokenRes.ok) {
    const body = await tokenRes.text()
    throw new Error(`Meta token exchange failed: ${body}`)
  }

  const tokenData = await tokenRes.json() as { access_token: string; token_type: string; expires_in?: number }
  if (!tokenData.access_token) throw new Error('Meta did not return an access token.')

  // Exchange for long-lived token
  const longLivedRes = await fetch(metaTokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      fb_exchange_token: tokenData.access_token,
    }),
  })

  let accessToken = tokenData.access_token
  let expiresAt: string | undefined

  if (longLivedRes.ok) {
    const longLivedData = await longLivedRes.json() as { access_token: string; expires_in?: number }
    if (longLivedData.access_token) {
      accessToken = longLivedData.access_token
      if (longLivedData.expires_in) {
        expiresAt = new Date(Date.now() + longLivedData.expires_in * 1000).toISOString()
      }
    }
  }

  // Get user info
  const meRes = await fetch(`${metaGraphUrl()}/me?${new URLSearchParams({ fields: 'id,name,email' })}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  const me = meRes.ok
    ? await meRes.json() as { id?: string; name?: string; email?: string }
    : {}

  const now = new Date().toISOString()
  const record: MetaTokenRecord = {
    accessToken,
    adAccountId: existingRecord?.adAccountId,
    userId: me.id,
    userName: me.name,
    email: me.email,
    expiresAt,
    connectedAt: now,
    updatedAt: now,
  }

  await saveTokenRecord(client, record)

  return {
    connected: true,
    userId: me.id,
    userName: me.name,
    email: me.email,
    connectedAt: now,
    updatedAt: now,
  }
}

async function getAccessToken(client: string): Promise<string> {
  const record = await loadTokenRecord(client)
  if (!record?.accessToken) {
    throw new Error('Meta Ads is not connected for this workspace. Use + → Connect Meta Ads.')
  }
  return record.accessToken
}

async function graphGetWithToken(
  accessToken: string,
  path: string,
  params?: Record<string, string>,
): Promise<Record<string, unknown>> {
  const query = new URLSearchParams(params)
  const querySuffix = query.toString()
  const res = await fetch(`${metaGraphUrl()}${path}${querySuffix ? `?${querySuffix}` : ''}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json() as Record<string, unknown>
  if (!res.ok) {
    const error = body.error as { message?: string } | undefined
    throw new Error(`Meta API error: ${error?.message ?? `HTTP ${res.status}`}`)
  }
  return body
}

async function graphGet(client: string, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const token = await getAccessToken(client)
  return graphGetWithToken(token, path, params)
}

function encodeGraphWriteBody(input: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue
    params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
  }
  return params
}

async function graphWrite(
  client: string,
  path: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = await getAccessToken(client)
  const res = await fetch(`${metaGraphUrl()}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: encodeGraphWriteBody(input).toString(),
    signal: AbortSignal.timeout(15_000),
  })

  const text = await res.text()
  const body = text ? JSON.parse(text) as Record<string, unknown> : {}
  if (res.ok) return body

  const error = body.error as { message?: string; code?: number } | undefined
  const message = error?.message ?? `HTTP ${res.status}`
  if (error?.code === 200 || /permission|scope/i.test(message)) {
    throw new Error(`${message}. Reconnect Meta Ads so NXFLO can request ads_management for approved campaign writes.`)
  }
  throw new Error(`Meta API error: ${message}`)
}

function normalizeAdAccountId(adAccountId: string): string {
  const value = adAccountId.trim()
  return value.startsWith('act_') ? value : `act_${value}`
}

function normalizeRequestedAdAccountId(adAccountId: string): string {
  const normalized = normalizeAdAccountId(adAccountId)
  if (!/^act_\d+$/.test(normalized)) {
    throw new Error('Meta ad account ID must look like act_123456789 or 123456789.')
  }
  return normalized
}

function toBudgetParam(value: number | undefined): string | undefined {
  if (value === undefined) return undefined
  return String(Math.round(value))
}

function assertSingleBudget(input: { dailyBudgetCents?: number; lifetimeBudgetCents?: number }): void {
  if (input.dailyBudgetCents !== undefined && input.lifetimeBudgetCents !== undefined) {
    throw new Error('Use dailyBudgetCents or lifetimeBudgetCents, not both.')
  }
}

function assertCampaignUpdateHasChanges(input: MetaCampaignUpdateInput): void {
  const hasChanges = Boolean(
    input.name
      || input.status
      || input.dailyBudgetCents !== undefined
      || input.lifetimeBudgetCents !== undefined
      || input.startTime
      || input.stopTime,
  )
  if (!hasChanges) throw new Error('At least one campaign field must be provided.')
}

function createCampaignPayload(input: MetaCampaignCreateInput): Record<string, unknown> {
  assertSingleBudget(input)
  return {
    name: input.name.trim(),
    objective: input.objective.trim().toUpperCase(),
    status: 'PAUSED',
    special_ad_categories: input.specialAdCategories ?? [],
    daily_budget: toBudgetParam(input.dailyBudgetCents),
    lifetime_budget: toBudgetParam(input.lifetimeBudgetCents),
    start_time: input.startTime,
    stop_time: input.stopTime,
  }
}

function updateCampaignPayload(input: MetaCampaignUpdateInput): Record<string, unknown> {
  assertSingleBudget(input)
  assertCampaignUpdateHasChanges(input)
  return {
    name: input.name?.trim(),
    status: input.status,
    daily_budget: toBudgetParam(input.dailyBudgetCents),
    lifetime_budget: toBudgetParam(input.lifetimeBudgetCents),
    start_time: input.startTime,
    stop_time: input.stopTime,
  }
}

function idFromResponse(response: Record<string, unknown>): string | undefined {
  return typeof response.id === 'string' && response.id.trim() ? response.id : undefined
}

async function getMetaCampaign(client: string, campaignId: string): Promise<Record<string, unknown>> {
  return graphGet(client, `/${campaignId}`, { fields: META_CAMPAIGN_WRITE_FIELDS })
}

function asWriteResult(
  raw: Record<string, unknown>,
  campaign?: Record<string, unknown>,
  replayed = false,
): MetaCampaignWriteResult {
  const id = idFromResponse(campaign ?? raw)
  return {
    ok: raw.success !== false,
    id,
    replayed,
    campaign,
    raw,
  }
}

// ── Public API ──────────────────────────────────────────────────────

export async function getMetaAdsConnectionStatus(client: string): Promise<MetaAdsConnectionStatus> {
  const setup = getMetaSetupStatus()
  const record = await loadTokenRecord(client)
  if (!record?.accessToken) {
    return { connected: false, ...setup }
  }

  try {
    const accounts = await listAdAccounts(client)
    return {
      connected: true,
      ...setup,
      adAccountId: record.adAccountId,
      userId: record.userId,
      userName: record.userName,
      email: record.email,
      adAccounts: accounts,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
    }
  } catch (err) {
    // listAdAccounts can fail transiently (Meta rate limits — error 80004 /
    // subcode 2446079 — and intermittent 5xx). The connection itself is fine
    // (token still works against /me); only the account-listing call is
    // throttled. Fall back to a synthetic adAccounts entry built from the
    // persisted preferred account so downstream resolveMetaAdAccount, the
    // SSE stream, and the CAPI panel keep serving instead of going dark and
    // showing the workspace a misleading DISCONNECTED state.
    const rawMessage = err instanceof Error ? err.message : String(err)
    // Never echo the raw Meta error to clients — it can carry fbtrace_id,
    // numeric error subcodes, internal account/user IDs, or fragments of the
    // upstream token in pathological cases. Categorize into a known reason
    // and return a sanitized human-readable message instead. The full error
    // stays in server logs for ops debugging.
    const reason: 'rate_limited' | 'transient_error' =
      /rate.?limit|too many calls|\b80004\b|\b2446079\b/i.test(rawMessage)
        ? 'rate_limited'
        : 'transient_error'
    const sanitizedError = reason === 'rate_limited'
      ? 'Meta API rate limit reached. Real-time ad-account list temporarily unavailable.'
      : 'Meta API temporarily unavailable. Falling back to last known ad account.'
    console.warn('meta_ads.listAdAccounts.failed', { client, reason, rawMessage })

    const normalizedAccountId = record.adAccountId
      ? (record.adAccountId.startsWith('act_') ? record.adAccountId : `act_${record.adAccountId}`)
      : null
    const fallbackAccounts = normalizedAccountId
      ? [{ id: normalizedAccountId, name: normalizedAccountId, currency: 'USD', status: 1 }]
      : []
    return {
      connected: true,
      ...setup,
      adAccountId: record.adAccountId,
      userId: record.userId,
      userName: record.userName,
      email: record.email,
      adAccounts: fallbackAccounts,
      adAccountsDegraded: true,
      adAccountsError: sanitizedError,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
    }
  }
}

export async function setMetaAdsPreferredAdAccount(
  client: string,
  adAccountId: string,
): Promise<MetaAdsConnectionStatus> {
  const record = await loadTokenRecord(client)
  if (!record?.accessToken) {
    throw new Error('Meta Ads is not connected for this workspace. Reconnect Meta Ads before selecting an ad account.')
  }

  const normalizedAdAccountId = normalizeRequestedAdAccountId(adAccountId)
  const accounts = await listAdAccounts(client)
  const found = accounts.some(account => account.id.replace(/^act_/, '') === normalizedAdAccountId.replace(/^act_/, ''))
  if (!found) {
    throw new Error(`Meta ad account ${normalizedAdAccountId} was not returned by Meta for this workspace token. Reconnect Meta Ads with access to that ad account first.`)
  }

  await saveTokenRecord(client, {
    ...record,
    adAccountId: normalizedAdAccountId,
    updatedAt: new Date().toISOString(),
  })

  return getMetaAdsConnectionStatus(client)
}

export async function setMetaAdsPreferredAdAccountWithoutProviderValidation(
  client: string,
  adAccountId: string,
): Promise<MetaAdsConnectionStatus> {
  const record = await loadTokenRecord(client)
  if (!record?.accessToken) {
    throw new Error('Meta Ads is not connected for this workspace. Reconnect Meta Ads before selecting an ad account.')
  }

  await saveTokenRecord(client, {
    ...record,
    adAccountId: normalizeRequestedAdAccountId(adAccountId),
    updatedAt: new Date().toISOString(),
  })

  return getMetaAdsConnectionStatus(client)
}

export async function disconnectMetaAds(client: string): Promise<boolean> {
  let deleted = false
  const fsOutcome = await withStorageFallback<boolean>({
    op: 'metaAdsTokenDelete',
    opType: 'delete',
    client,
    filesystem: async () => {
      try {
        await unlink(tokenPath(client))
        return true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return false
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) deleted = true

  if (isPostgresStorageEnabled()) {
    const pgOutcome = await withStorageFallback<boolean>({
      op: 'metaAdsTokenDelete',
      opType: 'delete',
      client,
      postgres: async () => {
        return deleteTokenFromDb(client, META_ADS_TOKEN_PLATFORM)
      },
    })
    if (pgOutcome.ok && pgOutcome.value) deleted = true
  }

  invalidateManifestCache(client)
  return deleted
}

export async function listAdAccounts(client: string): Promise<Array<{ id: string; name: string; currency: string; status: number }>> {
  const data = await graphGet(client, '/me/adaccounts', {
    fields: 'id,name,currency,account_status',
    limit: '50',
  })
  const accounts = (data.data as Array<{ id: string; name: string; currency: string; account_status: number }>) ?? []
  return accounts.map(a => ({
    id: a.id,
    name: a.name ?? a.id,
    currency: a.currency ?? 'USD',
    status: a.account_status ?? 0,
  }))
}

export async function listCampaigns(client: string, adAccountId: string): Promise<Array<Record<string, unknown>>> {
  const accountId = normalizeAdAccountId(adAccountId)
  const data = await graphGet(client, `/${accountId}/campaigns`, {
    fields: 'id,name,status,objective,daily_budget,lifetime_budget,start_time,stop_time,created_time,updated_time',
    limit: '50',
  })
  return (data.data as Array<Record<string, unknown>>) ?? []
}

export async function createMetaCampaign(
  client: string,
  input: MetaCampaignCreateInput,
): Promise<MetaCampaignWriteResult> {
  const payload = createCampaignPayload(input)
  const claim = await claimMetaAdsWriteRequest({
    client,
    operation: META_CAMPAIGN_CREATE_OPERATION,
    idempotencyKey: input.idempotencyKey,
    payload: {
      adAccountId: normalizeAdAccountId(input.adAccountId),
      ...payload,
    },
  })

  if (claim.status === 'replayed') return asWriteResult(claim.response, claim.response, true)
  if (claim.status === 'conflict') {
    throw new Error('This idempotencyKey was already used with a different Meta campaign payload.')
  }
  if (claim.status === 'blocked') {
    throw new Error(`This idempotencyKey cannot be reused because the previous create is ${claim.reason}.`)
  }

  try {
    const accountId = normalizeAdAccountId(input.adAccountId)
    const raw = await graphWrite(client, `/${accountId}/campaigns`, payload)
    const campaignId = idFromResponse(raw)
    const campaign = campaignId ? await getMetaCampaign(client, campaignId).catch(() => undefined) : undefined
    const result = asWriteResult(raw, campaign)
    await completeMetaAdsWriteRequest({
      client,
      operation: META_CAMPAIGN_CREATE_OPERATION,
      idempotencyKey: input.idempotencyKey,
      providerId: campaignId ?? null,
      response: campaign ?? raw,
    })
    return result
  } catch (err) {
    await failMetaAdsWriteRequest({
      client,
      operation: META_CAMPAIGN_CREATE_OPERATION,
      idempotencyKey: input.idempotencyKey,
      error: err instanceof Error ? err.message : 'Meta campaign create failed.',
    })
    throw err
  }
}

export async function updateMetaCampaign(
  client: string,
  input: MetaCampaignUpdateInput,
): Promise<MetaCampaignWriteResult> {
  const payload = updateCampaignPayload(input)
  const raw = await graphWrite(client, `/${input.campaignId.trim()}`, payload)
  const campaign = await getMetaCampaign(client, input.campaignId.trim()).catch(() => undefined)
  return asWriteResult(raw, campaign)
}

export async function pauseMetaCampaign(
  client: string,
  campaignId: string,
): Promise<MetaCampaignWriteResult> {
  return updateMetaCampaign(client, { campaignId, status: 'PAUSED' })
}

export async function getCampaignInsights(
  client: string,
  campaignId: string,
  datePreset?: string,
  timeRange?: { since: string; until: string },
): Promise<Array<Record<string, unknown>>> {
  const params: Record<string, string> = {
    fields: 'campaign_name,impressions,reach,clicks,cpc,cpm,ctr,spend,actions,cost_per_action_type,frequency',
  }

  if (timeRange?.since && timeRange?.until) {
    params.time_range = JSON.stringify(timeRange)
  } else {
    params.date_preset = datePreset ?? 'last_7d'
  }

  const data = await graphGet(client, `/${campaignId}/insights`, params)
  return (data.data as Array<Record<string, unknown>>) ?? []
}

export async function getAdAccountInsights(
  client: string,
  adAccountId: string,
  datePreset?: string,
  timeRange?: { since: string; until: string },
): Promise<Array<Record<string, unknown>>> {
  const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`
  const params: Record<string, string> = {
    fields: 'account_name,impressions,reach,clicks,cpc,cpm,ctr,spend,actions,cost_per_action_type,frequency',
  }

  if (timeRange?.since && timeRange?.until) {
    params.time_range = JSON.stringify(timeRange)
  } else {
    params.date_preset = datePreset ?? 'last_7d'
  }

  const data = await graphGet(client, `/${accountId}/insights`, params)
  return (data.data as Array<Record<string, unknown>>) ?? []
}

export async function getAdSetInsights(
  client: string,
  adAccountId: string,
  datePreset?: string,
): Promise<Array<Record<string, unknown>>> {
  const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`
  const params: Record<string, string> = {
    fields: 'adset_name,impressions,reach,clicks,cpc,cpm,ctr,spend,actions,frequency',
    level: 'adset',
    date_preset: datePreset ?? 'last_7d',
  }

  const data = await graphGet(client, `/${accountId}/insights`, params)
  return (data.data as Array<Record<string, unknown>>) ?? []
}

// ── Real-time campaign data (no insights delay) ───────────────────

export interface CampaignLiveStatus {
  id: string
  name: string
  status: string
  effectiveStatus: string
  dailyBudget: number | null
  lifetimeBudget: number | null
  budgetRemaining: number | null
  objective: string
  startTime: string | null
  stopTime: string | null
  updatedTime: string | null
}

export async function getCampaignsLiveStatus(
  client: string,
  adAccountId: string,
): Promise<CampaignLiveStatus[]> {
  const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`
  const data = await graphGet(client, `/${accountId}/campaigns`, {
    fields: 'id,name,status,effective_status,daily_budget,lifetime_budget,budget_remaining,objective,start_time,stop_time,updated_time',
    limit: '100',
    filtering: JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE', 'PAUSED', 'PENDING_REVIEW', 'IN_PROCESS'] }]),
  })
  const campaigns = (data.data as Array<Record<string, unknown>>) ?? []
  return campaigns.map(c => ({
    id: c.id as string,
    name: (c.name as string) ?? '',
    status: (c.status as string) ?? 'UNKNOWN',
    effectiveStatus: (c.effective_status as string) ?? 'UNKNOWN',
    dailyBudget: c.daily_budget ? Number(c.daily_budget) / 100 : null,
    lifetimeBudget: c.lifetime_budget ? Number(c.lifetime_budget) / 100 : null,
    budgetRemaining: c.budget_remaining ? Number(c.budget_remaining) / 100 : null,
    objective: (c.objective as string) ?? '',
    startTime: (c.start_time as string) ?? null,
    stopTime: (c.stop_time as string) ?? null,
    updatedTime: (c.updated_time as string) ?? null,
  }))
}

export async function getRealtimeSnapshot(
  client: string,
  adAccountId: string,
): Promise<{
  campaigns: CampaignLiveStatus[]
  todayInsights: Record<string, unknown>
  fetchedAt: string
}> {
  // Callees handle act_ normalization
  const [campaigns, insights] = await Promise.all([
    getCampaignsLiveStatus(client, adAccountId),
    getAdAccountInsights(client, adAccountId, 'today'),
  ])

  const row = (insights[0] ?? {}) as Record<string, unknown>

  return {
    campaigns,
    todayInsights: {
      spend: row.spend ?? '0',
      impressions: row.impressions ?? '0',
      reach: row.reach ?? '0',
      clicks: row.clicks ?? '0',
      ctr: row.ctr ?? '0',
      cpc: row.cpc ?? '0',
      cpm: row.cpm ?? '0',
      frequency: row.frequency ?? '0',
      actions: row.actions ?? [],
    },
    fetchedAt: new Date().toISOString(),
  }
}

export async function getAudienceSizes(
  client: string,
  adAccountId: string,
): Promise<Array<Record<string, unknown>>> {
  const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`
  const data = await graphGet(client, `/${accountId}/customaudiences`, {
    fields: 'id,name,approximate_count,delivery_status,operation_status',
    limit: '50',
  })
  return (data.data as Array<Record<string, unknown>>) ?? []
}
