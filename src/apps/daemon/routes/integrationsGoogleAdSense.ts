import {
  getAdSenseEarningsSummary,
  listAdSenseAccounts,
} from '../../../core/integrations/googleAdSense.js'
import { getGoogleCalendarConnectionStatus } from '../../../core/integrations/googleCalendar.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface GoogleAdSenseRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
}

const GOOGLE_ADSENSE_ROUTES = new Set([
  '/api/integrations/google/adsense/status',
  '/api/integrations/google/adsense/earnings',
])

const ADSENSE_DATE_RANGES = new Set([
  'TODAY',
  'YESTERDAY',
  'MONTH_TO_DATE',
  'YEAR_TO_DATE',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
])

type AdSenseDateRange =
  | 'TODAY'
  | 'YESTERDAY'
  | 'MONTH_TO_DATE'
  | 'YEAR_TO_DATE'
  | 'LAST_7_DAYS'
  | 'LAST_30_DAYS'

export function isGoogleAdSenseIntegrationRoute(pathname: string): boolean {
  return GOOGLE_ADSENSE_ROUTES.has(pathname)
}

export async function handleGoogleAdSenseIntegrationRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: GoogleAdSenseRouteDeps,
): Promise<Response | null> {
  if (!isGoogleAdSenseIntegrationRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/integrations/google/adsense/status' && req.method === 'GET') {
    return handleStatus(auth, deps)
  }

  if (pathname === '/api/integrations/google/adsense/earnings' && req.method === 'GET') {
    return handleEarnings(url, auth, deps)
  }

  return null
}

async function handleStatus(
  auth: WorkspaceAuthContext,
  deps: GoogleAdSenseRouteDeps,
): Promise<Response> {
  try {
    const status = await getGoogleCalendarConnectionStatus(auth.workspace.client)
    const hasAdSenseScope = Boolean(status.appAccess?.adsense)
    const accounts = hasAdSenseScope
      ? await listAdSenseAccounts(auth.workspace.client).catch(() => [])
      : []
    return deps.sendJson({
      connected: hasAdSenseScope && accounts.length > 0,
      hasScope: hasAdSenseScope,
      accounts: accounts.map(account => ({
        id: account.name,
        displayName: account.displayName,
        state: account.state,
      })),
      account: accounts[0]?.displayName,
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load AdSense status.' }, 500)
  }
}

async function handleEarnings(
  url: URL,
  auth: WorkspaceAuthContext,
  deps: GoogleAdSenseRouteDeps,
): Promise<Response> {
  const dateRange = parseDateRange(url.searchParams.get('dateRange'))
  const requestedAccount = url.searchParams.get('accountId')?.trim() || ''

  try {
    const accounts = await listAdSenseAccounts(auth.workspace.client)
    if (accounts.length === 0) {
      return deps.sendJson({
        connected: false,
        dateRange,
        account: null,
        summary: null,
        message: 'No AdSense accounts on connected Google identity.',
      })
    }
    const account = (requestedAccount
      ? accounts.find(item => item.name === requestedAccount || item.name.endsWith(requestedAccount))
      : null) ?? accounts[0]
    const summary = await getAdSenseEarningsSummary(auth.workspace.client, account.name, dateRange)
    return deps.sendJson({
      connected: true,
      dateRange,
      account: { id: account.name, displayName: account.displayName, state: account.state },
      summary: {
        earnings: summary.earnings,
        clicks: summary.clicks,
        impressions: summary.impressions,
        currency: summary.currency ?? 'USD',
        rows: summary.rows,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to load AdSense earnings.'
    return classifyEarningsError(msg, dateRange, deps)
  }
}

function parseDateRange(raw: string | null): AdSenseDateRange {
  const value = raw?.trim().toUpperCase() ?? 'LAST_30_DAYS'
  return ADSENSE_DATE_RANGES.has(value) ? value as AdSenseDateRange : 'LAST_30_DAYS'
}

function classifyEarningsError(
  msg: string,
  dateRange: AdSenseDateRange,
  deps: GoogleAdSenseRouteDeps,
): Response {
  if (/not connected|refresh did not return|invalid_grant/i.test(msg)) {
    return deps.sendJson({
      connected: false,
      reason: 'reauth_required',
      dateRange,
      message: 'Google connection expired \u2014 reconnect Google Apps.',
    }, 200)
  }
  if (/AdSense API 403/i.test(msg)) {
    return deps.sendJson({
      connected: false,
      reason: 'scope_missing',
      dateRange,
      message: 'Google account is connected but AdSense scope is missing \u2014 reconnect with AdSense permission.',
    }, 200)
  }
  if (/AdSense API 404/i.test(msg)) {
    return deps.sendJson({
      connected: false,
      reason: 'no_account',
      dateRange,
      message: 'No AdSense account found on connected identity.',
    }, 200)
  }
  if (/AdSense API 429/i.test(msg)) {
    return deps.sendJson({
      connected: true,
      reason: 'rate_limited',
      dateRange,
      message: 'AdSense rate limit hit \u2014 try again in a minute.',
    }, 200)
  }
  return deps.sendJson({ error: msg, reason: 'upstream_error', dateRange }, 502)
}
