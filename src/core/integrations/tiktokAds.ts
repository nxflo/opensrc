import {
  loadToken, saveToken, deleteToken, getValidToken, expiresAtFromSeconds,
  getAdPlatformSetupStatus,
  type AdTokenRecord, type AdConnectionStatus,
} from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'

const PLATFORM = 'tiktok'
const AUTH_URL = 'https://business-api.tiktok.com/portal/auth'
const TOKEN_URL = 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/'
const API_BASE = 'https://business-api.tiktok.com/open_api/v1.3'

function cleanAdvertiserId(advertiserId: string): string {
  const value = advertiserId.trim()
  if (!/^\d{3,32}$/.test(value)) throw new Error('TikTok advertiser ID must contain only digits.')
  return value
}

function assertDate(raw: string, label: string): string {
  const value = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${label} must be in YYYY-MM-DD format.`)
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} must be a valid calendar date.`)
  }
  return value
}

function normalizeDateRange(dateRange: { start: string; end: string }): { start: string; end: string } {
  const start = assertDate(dateRange.start, 'startDate')
  const end = assertDate(dateRange.end, 'endDate')
  if (start > end) throw new Error('startDate must be on or before endDate.')
  return { start, end }
}

function getConfig() {
  const appId = process.env.TIKTOK_APP_ID ?? process.env.NXFLO_TIKTOK_APP_ID ?? ''
  const appSecret = process.env.TIKTOK_APP_SECRET ?? process.env.NXFLO_TIKTOK_APP_SECRET ?? ''
  if (!appId || !appSecret) throw new Error('TikTok Ads is not configured. Set TIKTOK_APP_ID and TIKTOK_APP_SECRET.')
  return { appId, appSecret }
}

export function getTiktokOAuthRedirectUri(publicUrl: string): string {
  return process.env.TIKTOK_OAUTH_REDIRECT_URI?.trim() ?? `${publicUrl.replace(/\/+$/, '')}/api/integrations/tiktok/callback`
}

export function getTiktokAuthUrl(state: string, redirectUri: string): string {
  const cfg = getConfig()
  const params = new URLSearchParams({ app_id: cfg.appId, redirect_uri: redirectUri, state })
  return `${AUTH_URL}?${params.toString()}`
}

export async function exchangeTiktokCode(client: string, authCode: string): Promise<AdConnectionStatus> {
  const cfg = getConfig()
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: cfg.appId, secret: cfg.appSecret, auth_code: authCode }),
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json() as { code: number; message: string; data?: { access_token?: string; advertiser_ids?: string[] } }
  if (body.code !== 0 || !body.data?.access_token) {
    throw new Error(`TikTok token exchange failed: ${body.message}`)
  }

  const now = new Date().toISOString()
  await saveToken(client, PLATFORM, {
    accessToken: body.data.access_token,
    extra: { advertiserIds: body.data.advertiser_ids ?? [] },
    connectedAt: now,
    updatedAt: now,
  })
  invalidateManifestCache(client)

  return { connected: true, platform: PLATFORM, connectedAt: now, updatedAt: now }
}

async function tiktokGet(client: string, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const token = await getValidToken(client, PLATFORM)
  const query = params ? `?${new URLSearchParams(params).toString()}` : ''
  const res = await fetch(`${API_BASE}${path}${query}`, {
    headers: { 'Access-Token': token },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json() as { code: number; message: string; data?: Record<string, unknown> }
  if (body.code !== 0) throw new Error(`TikTok API error: ${body.message}`)
  return body.data ?? {}
}

async function tiktokPost(client: string, path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = await getValidToken(client, PLATFORM)
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Access-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json() as { code: number; message: string; data?: Record<string, unknown> }
  if (body.code !== 0) throw new Error(`TikTok API error: ${body.message}`)
  return body.data ?? {}
}

export async function getTiktokConnectionStatus(client: string): Promise<AdConnectionStatus> {
  const setup = getAdPlatformSetupStatus(getConfig)
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return { connected: false, platform: PLATFORM, ...setup }
  return { connected: true, platform: PLATFORM, ...setup, connectedAt: record.connectedAt, updatedAt: record.updatedAt }
}

export async function disconnectTiktok(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function listTiktokAdAccounts(client: string): Promise<Array<{ id: string; name: string }>> {
  const record = await loadToken(client, PLATFORM)
  const ids = (record?.extra?.advertiserIds as string[]) ?? []
  if (ids.length === 0) return []
  const data = await tiktokGet(client, '/advertiser/info/', { advertiser_ids: JSON.stringify(ids) })
  const list = (data.list as Array<{ advertiser_id: string; advertiser_name: string }>) ?? []
  return list.map(a => ({ id: a.advertiser_id, name: a.advertiser_name }))
}

export async function listTiktokCampaigns(client: string, advertiserId: string): Promise<Array<Record<string, unknown>>> {
  const data = await tiktokPost(client, '/campaign/get/', { advertiser_id: cleanAdvertiserId(advertiserId), page_size: 50 })
  return (data.list as Array<Record<string, unknown>>) ?? []
}

export async function getTiktokInsights(client: string, advertiserId: string, dateRange: { start: string; end: string }): Promise<Array<Record<string, unknown>>> {
  const dates = normalizeDateRange(dateRange)
  const data = await tiktokPost(client, '/report/integrated/get/', {
    advertiser_id: cleanAdvertiserId(advertiserId),
    report_type: 'BASIC',
    data_level: 'AUCTION_CAMPAIGN',
    dimensions: ['campaign_id'],
    metrics: ['spend', 'impressions', 'clicks', 'cpc', 'cpm', 'ctr', 'reach', 'frequency', 'conversion', 'cost_per_conversion'],
    start_date: dates.start,
    end_date: dates.end,
    page_size: 50,
  })
  return (data.list as Array<Record<string, unknown>>) ?? []
}
