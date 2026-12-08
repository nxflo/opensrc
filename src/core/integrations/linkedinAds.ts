import {
  loadToken, saveToken, deleteToken, getValidToken, expiresAtFromSeconds,
  exchangeCode, refreshAccessToken, apiGet,
  getAdPlatformSetupStatus,
  type OAuthConfig, type AdTokenRecord, type AdConnectionStatus,
} from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'

const PLATFORM = 'linkedin'
const API_BASE = 'https://api.linkedin.com/rest'
const API_VERSION = '202404'

function getConfig(): OAuthConfig {
  const clientId = process.env.LINKEDIN_CLIENT_ID ?? process.env.NXFLO_LINKEDIN_CLIENT_ID ?? ''
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET ?? process.env.NXFLO_LINKEDIN_CLIENT_SECRET ?? ''
  if (!clientId || !clientSecret) throw new Error('LinkedIn Ads is not configured. Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET.')
  return {
    platform: 'LinkedIn',
    authUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    clientId,
    clientSecret,
    scopes: ['r_ads', 'r_ads_reporting', 'r_basicprofile'],
    scopeSeparator: ' ',
  }
}

export function getLinkedinOAuthRedirectUri(publicUrl: string): string {
  return process.env.LINKEDIN_OAUTH_REDIRECT_URI?.trim() ?? `${publicUrl.replace(/\/+$/, '')}/api/integrations/linkedin/callback`
}

export function getLinkedinAuthUrl(state: string, redirectUri: string): string {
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

export async function exchangeLinkedinCode(client: string, code: string, redirectUri: string): Promise<AdConnectionStatus> {
  const cfg = getConfig()
  const result = await exchangeCode(cfg, code, redirectUri)
  if (!result.accessToken) throw new Error('LinkedIn did not return an access token.')

  // Get user profile
  let userName: string | undefined
  try {
    const me = await apiGet(result.accessToken, API_BASE, '/me', undefined, {
      extraHeaders: { 'LinkedIn-Version': API_VERSION },
    })
    userName = `${me.firstName ?? ''} ${me.lastName ?? ''}`.trim() || undefined
  } catch { /* profile fetch is optional */ }

  const now = new Date().toISOString()
  await saveToken(client, PLATFORM, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    expiresAt: expiresAtFromSeconds(result.expiresIn),
    userName,
    connectedAt: now,
    updatedAt: now,
  })
  invalidateManifestCache(client)

  return { connected: true, platform: PLATFORM, userName, connectedAt: now, updatedAt: now }
}

async function linkedinGet(client: string, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const cfg = getConfig()
  const token = await getValidToken(client, PLATFORM, async (record) => {
    if (!record.refreshToken) throw new Error('LinkedIn refresh token missing. Reconnect.')
    const refreshed = await refreshAccessToken(cfg, record.refreshToken)
    return { accessToken: refreshed.accessToken, expiresAt: expiresAtFromSeconds(refreshed.expiresIn), refreshToken: refreshed.refreshToken }
  })
  return apiGet(token, API_BASE, path, params, {
    extraHeaders: { 'LinkedIn-Version': API_VERSION },
  })
}

export async function getLinkedinConnectionStatus(client: string): Promise<AdConnectionStatus> {
  const setup = getAdPlatformSetupStatus(getConfig)
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return { connected: false, platform: PLATFORM, ...setup }
  return { connected: true, platform: PLATFORM, ...setup, userName: record.userName, connectedAt: record.connectedAt, updatedAt: record.updatedAt }
}

export async function disconnectLinkedin(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function listLinkedinAdAccounts(client: string): Promise<Array<{ id: string; name: string; currency?: string; status?: string }>> {
  const data = await linkedinGet(client, '/adAccounts', { q: 'search', 'search.status.values[0]': 'ACTIVE', count: '50' })
  const elements = (data.elements as Array<{ id: number; name: string; currency: string; status: string }>) ?? []
  return elements.map(a => ({ id: String(a.id), name: a.name, currency: a.currency, status: a.status }))
}

export async function listLinkedinCampaigns(client: string, accountId: string): Promise<Array<Record<string, unknown>>> {
  const data = await linkedinGet(client, '/adCampaigns', { q: 'search', 'search.account.values[0]': `urn:li:sponsoredAccount:${accountId}`, count: '50' })
  return (data.elements as Array<Record<string, unknown>>) ?? []
}

export async function getLinkedinInsights(client: string, accountId: string, dateRange: { start: string; end: string }): Promise<Array<Record<string, unknown>>> {
  const [startY, startM, startD] = dateRange.start.split('-')
  const [endY, endM, endD] = dateRange.end.split('-')
  const data = await linkedinGet(client, '/adAnalytics', {
    q: 'analytics',
    pivot: 'CAMPAIGN',
    'dateRange.start.year': startY,
    'dateRange.start.month': startM,
    'dateRange.start.day': startD,
    'dateRange.end.year': endY,
    'dateRange.end.month': endM,
    'dateRange.end.day': endD,
    'accounts[0]': `urn:li:sponsoredAccount:${accountId}`,
    fields: 'impressions,clicks,costInLocalCurrency,dateRange',
  })
  return (data.elements as Array<Record<string, unknown>>) ?? []
}
