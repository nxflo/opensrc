import {
  handleAdPlatformRoute,
  type AdPlatformRouteDef,
} from '../../../core/integrations/adPlatformRoutes.js'
import {
  disconnectGoogleAds,
  exchangeGoogleAdsCode,
  getGoogleAdsAuthUrl,
  getGoogleAdsConnectionStatus,
  getGoogleAdsOAuthRedirectUri,
} from '../../../core/integrations/googleAds.js'
import {
  disconnectLinkedin,
  exchangeLinkedinCode,
  getLinkedinAuthUrl,
  getLinkedinConnectionStatus,
  getLinkedinOAuthRedirectUri,
} from '../../../core/integrations/linkedinAds.js'
import {
  disconnectMetaPages,
  exchangeMetaPagesCode,
  getMetaPagesAuthUrl,
  getMetaPagesConnectionStatus,
  getMetaPagesOAuthRedirectUri,
} from '../../../core/integrations/metaPages.js'
import {
  disconnectPinterest,
  exchangePinterestCode,
  getPinterestAuthUrl,
  getPinterestConnectionStatus,
  getPinterestOAuthRedirectUri,
} from '../../../core/integrations/pinterestAds.js'
import {
  disconnectSnapchat,
  exchangeSnapchatCode,
  getSnapchatAuthUrl,
  getSnapchatConnectionStatus,
  getSnapchatOAuthRedirectUri,
} from '../../../core/integrations/snapchatAds.js'
import {
  disconnectTiktok,
  exchangeTiktokCode,
  getTiktokAuthUrl,
  getTiktokConnectionStatus,
  getTiktokOAuthRedirectUri,
} from '../../../core/integrations/tiktokAds.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface AdPlatformRouteDeps {
  sendJson: JsonResponse
  redirect: (to: string) => Response
  serveHtml: (html: string) => Response
  escapeHtml: (value: string) => string
  buildDefaultReturnUrl: () => string
  normalizeReturnUrl: (raw: string | null, fallback: string) => string
  withRedirectParams: (target: string, params: Record<string, string>) => string
  publicUrl: string
  issueState: (client: string, returnTo: string, apps: string[], flow: string) => string
  consumeState: (state: string, flow: string) => { client: string; returnTo?: string } | null
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => { ok: boolean; error?: string; status?: number }
  getAuthSource: (req: Request) => WorkspaceAuthSource
  platformDefs?: AdPlatformRouteDef[]
  logIntegrationAudit: (
    client: string,
    platform: string,
    action: 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect',
    payload?: Record<string, unknown>,
    actor?: string,
  ) => void
}

const AD_PLATFORMS: AdPlatformRouteDef[] = [
  { slug: 'google-ads', label: 'Google Ads', getAuthUrl: getGoogleAdsAuthUrl, getRedirectUri: getGoogleAdsOAuthRedirectUri, exchangeCode: exchangeGoogleAdsCode, getStatus: getGoogleAdsConnectionStatus, disconnect: disconnectGoogleAds, stateFlow: 'ad_platform_google_ads' },
  { slug: 'tiktok', label: 'TikTok Ads', getAuthUrl: getTiktokAuthUrl, getRedirectUri: getTiktokOAuthRedirectUri, exchangeCode: (client, code) => exchangeTiktokCode(client, code), getStatus: getTiktokConnectionStatus, disconnect: disconnectTiktok, codeParam: 'auth_code', stateFlow: 'ad_platform_tiktok' },
  { slug: 'pinterest', label: 'Pinterest Ads', getAuthUrl: getPinterestAuthUrl, getRedirectUri: getPinterestOAuthRedirectUri, exchangeCode: exchangePinterestCode, getStatus: getPinterestConnectionStatus, disconnect: disconnectPinterest, stateFlow: 'ad_platform_pinterest' },
  { slug: 'linkedin', label: 'LinkedIn Ads', getAuthUrl: getLinkedinAuthUrl, getRedirectUri: getLinkedinOAuthRedirectUri, exchangeCode: exchangeLinkedinCode, getStatus: getLinkedinConnectionStatus, disconnect: disconnectLinkedin, stateFlow: 'ad_platform_linkedin' },
  { slug: 'snapchat', label: 'Snapchat Ads', getAuthUrl: getSnapchatAuthUrl, getRedirectUri: getSnapchatOAuthRedirectUri, exchangeCode: exchangeSnapchatCode, getStatus: getSnapchatConnectionStatus, disconnect: disconnectSnapchat, stateFlow: 'ad_platform_snapchat' },
  { slug: 'meta-pages', label: 'Meta Pages + Instagram', getAuthUrl: getMetaPagesAuthUrl, getRedirectUri: getMetaPagesOAuthRedirectUri, exchangeCode: exchangeMetaPagesCode, getStatus: getMetaPagesConnectionStatus, disconnect: disconnectMetaPages, stateFlow: 'integration_meta_pages' },
]

const AD_PLATFORM_SLUGS = new Set(AD_PLATFORMS.map(platform => platform.slug))

export function isAdPlatformIntegrationRoute(pathname: string): boolean {
  const parts = pathname.split('/')
  if (parts.length !== 5) return false
  if (parts[1] !== 'api' || parts[2] !== 'integrations') return false
  if (!AD_PLATFORM_SLUGS.has(parts[3]!)) return false
  return parts[4] === 'status'
    || parts[4] === 'connect'
    || parts[4] === 'callback'
    || parts[4] === 'disconnect'
}

export function handleAdPlatformIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: AdPlatformRouteDeps,
): Promise<Response> | null {
  if (!isAdPlatformIntegrationRoute(pathname)) return null

  for (const platformDef of deps.platformDefs ?? AD_PLATFORMS) {
    const result = handleAdPlatformRoute(platformDef, pathname, req.method, {
      getAuth: () => deps.getWorkspaceAuthContext(req),
      getUrlParam: name => url.searchParams.get(name),
      issueState: deps.issueState,
      consumeState: deps.consumeState,
      requireCsrf: (_auth, source) => deps.requireCookieCsrfIfNeeded(req, source as WorkspaceAuthSource),
      getAuthSource: () => deps.getAuthSource(req),
      json: deps.sendJson,
      redirect: deps.redirect,
      serveHtml: deps.serveHtml,
      escapeHtml: deps.escapeHtml,
      buildDefaultReturnUrl: deps.buildDefaultReturnUrl,
      normalizeReturnUrl: deps.normalizeReturnUrl,
      withRedirectParams: deps.withRedirectParams,
      publicUrl: deps.publicUrl,
      audit: event => deps.logIntegrationAudit(
        event.client,
        platformDef.slug,
        event.action,
        event.payload ?? {},
        event.actor,
      ),
    })
    if (result) return result
  }

  return null
}
