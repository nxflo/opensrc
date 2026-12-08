import {
  loadToken, saveToken, deleteToken, getValidToken, expiresAtFromSeconds,
  exchangeCode, refreshAccessToken, apiGet,
  getAdPlatformSetupStatus,
  type OAuthConfig, type AdTokenRecord, type AdConnectionStatus,
} from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'

const PLATFORM = 'snapchat'
const API_BASE = 'https://adsapi.snapchat.com/v1'

function cleanSnapchatId(raw: string, label: string): string {
  const value = raw.trim()
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(value)) {
    throw new Error(`${label} must contain only letters, numbers, dashes, or underscores.`)
  }
  return value
}

function normalizeSnapchatTime(raw: string, label: string): string {
  const value = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    throw new Error(`${label} must be an ISO timestamp like 2026-04-01T00:00:00Z.`)
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new Error(`${label} must be a valid timestamp.`)
  return parsed.toISOString().replace('.000Z', 'Z')
}

function getConfig(): OAuthConfig {
  const clientId = process.env.SNAPCHAT_CLIENT_ID ?? process.env.NXFLO_SNAPCHAT_CLIENT_ID ?? ''
  const clientSecret = process.env.SNAPCHAT_CLIENT_SECRET ?? process.env.NXFLO_SNAPCHAT_CLIENT_SECRET ?? ''
  if (!clientId || !clientSecret) throw new Error('Snapchat Ads is not configured. Set SNAPCHAT_CLIENT_ID and SNAPCHAT_CLIENT_SECRET.')
  return {
    platform: 'Snapchat',
    authUrl: 'https://accounts.snapchat.com/login/oauth2/authorize',
    tokenUrl: 'https://accounts.snapchat.com/login/oauth2/access_token',
    clientId,
    clientSecret,
    scopes: ['snapchat-marketing-api'],
    scopeSeparator: ' ',
  }
}

export function getSnapchatOAuthRedirectUri(publicUrl: string): string {
  return process.env.SNAPCHAT_OAUTH_REDIRECT_URI?.trim() ?? `${publicUrl.replace(/\/+$/, '')}/api/integrations/snapchat/callback`
}

export function getSnapchatAuthUrl(state: string, redirectUri: string): string {
  const cfg = getConfig()
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    state,
    scope: cfg.scopes.join(' '),
  })
  return `${cfg.authUrl}?${params.toString()}`
}

export async function exchangeSnapchatCode(client: string, code: string, redirectUri: string): Promise<AdConnectionStatus> {
  const cfg = getConfig()
  const result = await exchangeCode(cfg, code, redirectUri)
  if (!result.accessToken) throw new Error('Snapchat did not return an access token.')

  const now = new Date().toISOString()
  await saveToken(client, PLATFORM, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    expiresAt: expiresAtFromSeconds(result.expiresIn ?? 1800), // 30 min default
    connectedAt: now,
    updatedAt: now,
  })
  invalidateManifestCache(client)

  return { connected: true, platform: PLATFORM, connectedAt: now, updatedAt: now }
}

async function snapGet(client: string, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const cfg = getConfig()
  const token = await getValidToken(client, PLATFORM, async (record) => {
    if (!record.refreshToken) throw new Error('Snapchat refresh token missing. Reconnect.')
    const refreshed = await refreshAccessToken(cfg, record.refreshToken)
    return { accessToken: refreshed.accessToken, expiresAt: expiresAtFromSeconds(refreshed.expiresIn ?? 1800), refreshToken: refreshed.refreshToken }
  })
  return apiGet(token, API_BASE, path, params)
}

export async function getSnapchatConnectionStatus(client: string): Promise<AdConnectionStatus> {
  const setup = getAdPlatformSetupStatus(getConfig)
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return { connected: false, platform: PLATFORM, ...setup }
  return { connected: true, platform: PLATFORM, ...setup, connectedAt: record.connectedAt, updatedAt: record.updatedAt }
}

export async function disconnectSnapchat(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function listSnapchatOrganizations(client: string): Promise<Array<{ id: string; name: string }>> {
  const data = await snapGet(client, '/me/organizations')
  const orgs = (data.organizations as Array<{ organization: { id: string; name: string } }>) ?? []
  return orgs.map(o => ({ id: o.organization.id, name: o.organization.name }))
}

export async function listSnapchatAdAccounts(client: string, orgId: string): Promise<Array<{ id: string; name: string; currency?: string; status?: string }>> {
  const data = await snapGet(client, `/organizations/${cleanSnapchatId(orgId, 'orgId')}/adaccounts`)
  const accounts = (data.adaccounts as Array<{ adaccount: { id: string; name: string; currency: string; status: string } }>) ?? []
  return accounts.map(a => ({ id: a.adaccount.id, name: a.adaccount.name, currency: a.adaccount.currency, status: a.adaccount.status }))
}

export async function listSnapchatCampaigns(client: string, adAccountId: string): Promise<Array<Record<string, unknown>>> {
  const data = await snapGet(client, `/adaccounts/${cleanSnapchatId(adAccountId, 'adAccountId')}/campaigns`)
  const campaigns = (data.campaigns as Array<{ campaign: Record<string, unknown> }>) ?? []
  return campaigns.map(c => c.campaign)
}

export async function getSnapchatCampaignStats(client: string, campaignId: string, startTime: string, endTime: string): Promise<Record<string, unknown>> {
  const start = normalizeSnapchatTime(startTime, 'startTime')
  const end = normalizeSnapchatTime(endTime, 'endTime')
  if (start > end) throw new Error('startTime must be on or before endTime.')
  const data = await snapGet(client, `/campaigns/${cleanSnapchatId(campaignId, 'campaignId')}/stats`, {
    granularity: 'TOTAL',
    start_time: start,
    end_time: end,
    fields: 'impressions,swipes,spend,video_views,screen_time_millis',
  })
  return data
}
