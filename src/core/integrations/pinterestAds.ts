import {
  loadToken, saveToken, deleteToken, getValidToken, expiresAtFromSeconds,
  exchangeCode, refreshAccessToken, apiGet,
  getAdPlatformSetupStatus,
  type OAuthConfig, type AdTokenRecord, type AdConnectionStatus,
} from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'

const PLATFORM = 'pinterest'
const API_BASE = 'https://api.pinterest.com/v5'

function getConfig(): OAuthConfig {
  const clientId = process.env.PINTEREST_APP_ID ?? process.env.NXFLO_PINTEREST_APP_ID ?? ''
  const clientSecret = process.env.PINTEREST_APP_SECRET ?? process.env.NXFLO_PINTEREST_APP_SECRET ?? ''
  if (!clientId || !clientSecret) throw new Error('Pinterest Ads is not configured. Set PINTEREST_APP_ID and PINTEREST_APP_SECRET.')
  return {
    platform: 'Pinterest',
    authUrl: 'https://www.pinterest.com/oauth/',
    tokenUrl: `${API_BASE}/oauth/token`,
    clientId,
    clientSecret,
    scopes: ['ads:read', 'user_accounts:read'],
    scopeSeparator: ',',
    useBasicAuth: true,
    extraAuthParams: { response_type: 'code' },
  }
}

export function getPinterestOAuthRedirectUri(publicUrl: string): string {
  return process.env.PINTEREST_OAUTH_REDIRECT_URI?.trim() ?? `${publicUrl.replace(/\/+$/, '')}/api/integrations/pinterest/callback`
}

export function getPinterestAuthUrl(state: string, redirectUri: string): string {
  const cfg = getConfig()
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    state,
    scope: cfg.scopes.join(','),
    response_type: 'code',
  })
  return `${cfg.authUrl}?${params.toString()}`
}

export async function exchangePinterestCode(client: string, code: string, redirectUri: string): Promise<AdConnectionStatus> {
  const cfg = getConfig()
  const result = await exchangeCode(cfg, code, redirectUri)
  if (!result.accessToken) throw new Error('Pinterest did not return an access token.')

  const now = new Date().toISOString()
  await saveToken(client, PLATFORM, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    expiresAt: expiresAtFromSeconds(result.expiresIn),
    connectedAt: now,
    updatedAt: now,
  })
  invalidateManifestCache(client)

  return { connected: true, platform: PLATFORM, connectedAt: now, updatedAt: now }
}

async function pinterestGet(client: string, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const cfg = getConfig()
  const token = await getValidToken(client, PLATFORM, async (record) => {
    if (!record.refreshToken) throw new Error('Pinterest refresh token missing. Reconnect.')
    const refreshed = await refreshAccessToken(cfg, record.refreshToken)
    return { accessToken: refreshed.accessToken, expiresAt: expiresAtFromSeconds(refreshed.expiresIn), refreshToken: refreshed.refreshToken }
  })
  return apiGet(token, API_BASE, path, params)
}

export async function getPinterestConnectionStatus(client: string): Promise<AdConnectionStatus> {
  const setup = getAdPlatformSetupStatus(getConfig)
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return { connected: false, platform: PLATFORM, ...setup }
  return { connected: true, platform: PLATFORM, ...setup, connectedAt: record.connectedAt, updatedAt: record.updatedAt }
}

export async function disconnectPinterest(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

export async function listPinterestAdAccounts(client: string): Promise<Array<{ id: string; name: string; currency?: string }>> {
  const data = await pinterestGet(client, '/ad_accounts', { page_size: '50' })
  const items = (data.items as Array<{ id: string; name: string; currency: string }>) ?? []
  return items.map(a => ({ id: a.id, name: a.name, currency: a.currency }))
}

export async function listPinterestCampaigns(client: string, adAccountId: string): Promise<Array<Record<string, unknown>>> {
  const data = await pinterestGet(client, `/ad_accounts/${adAccountId}/campaigns`, { page_size: '50' })
  return (data.items as Array<Record<string, unknown>>) ?? []
}

export async function getPinterestInsights(client: string, adAccountId: string, startDate: string, endDate: string): Promise<Array<Record<string, unknown>>> {
  const data = await pinterestGet(client, `/ad_accounts/${adAccountId}/analytics`, {
    start_date: startDate,
    end_date: endDate,
    columns: 'SPEND_IN_MICRO_DOLLAR,IMPRESSION_1,CLICKTHROUGH_1,CTR_1,CPM_IN_MICRO_DOLLAR,CPC_IN_MICRO_DOLLAR,TOTAL_CONVERSIONS,TOTAL_ENGAGEMENT',
    granularity: 'TOTAL',
  })
  return Array.isArray(data) ? data : [data]
}
