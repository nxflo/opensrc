import { describe, expect, test } from 'bun:test'
import {
  createCoreRouteDeps,
  type CoreRouteDepsInput,
} from '../src/apps/daemon/coreRouteDeps.js'
import type { WorkspaceRecord } from '../src/core/auth/workspaces.js'

function sendJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status })
}

function workspace(): WorkspaceRecord {
  return {
    token: 'token',
    client: 'client-a',
    displayName: 'Client A',
    createdAt: '2026-05-13T00:00:00.000Z',
    active: true,
    email: 'owner@example.com',
    role: 'owner',
  }
}

describe('core route dependency builder', () => {
  test('wires daemon core route dependencies from one input', async () => {
    const closed: string[] = []
    const events: string[] = []
    const requireWorkspacePermission: CoreRouteDepsInput['requireWorkspacePermission'] = () => null
    const input: CoreRouteDepsInput = {
      sendJson,
      corsJson: (_req, data, status) => sendJson(data, status),
      sendCorsJson: (_req, data, status) => sendJson(data, status),
      corsPreflight: () => new Response(null, { status: 204 }),
      applyCors: (_req, res) => {
        res.headers.set('x-cors', '1')
        return res
      },
      logEvent: (_level, event) => events.push(event),
      unauthorized: () => new Response('Unauthorized', { status: 401 }),
      withHeaders: res => {
        res.headers.set('x-security', '1')
        return res
      },
      serveHtml: body => new Response(typeof body === 'string' ? body : 'html'),
      publicUrl: 'https://app.nxflo.io',
      requestIp: () => '127.0.0.1',
      requestIpForRequest: () => '127.0.0.2',
      isRateLimited: () => false,
      isLoginLimited: () => false,
      wantsBearerAuthMode: () => false,
      validateCookieCsrf: () => ({ ok: true }),
      requireCookieCsrfIfNeeded: () => ({ ok: true }),
      getRefreshTokenFromRequest: () => ({ token: null, source: null }),
      getWorkspaceAuthContext: async () => ({
        workspace: workspace(),
        accessToken: 'access-token',
        source: 'cookie',
        sessionId: 'session-1',
        workspaceSessionVersion: 1,
        effectiveRole: 'owner',
      }),
      getCookie: () => 'cookie-value',
      authenticateWithPassword: async () => ({ workspace: workspace() }),
      consumeWorkspaceInvite: async () => workspace(),
      consumeSeatInvite: async () => ({ workspace: workspace() }),
      issueWorkspaceSession: async () => ({
        accessToken: 'access',
        refreshToken: 'refresh',
        accessTokenExpiresInMs: 1_000,
        refreshTokenExpiresInMs: 2_000,
        sessionId: 'session-1',
      }),
      isLegacyWorkspaceTokenExchangeEnabled: () => true,
      validateToken: async () => workspace(),
      impersonationCookieName: 'nxflo_imp_at',
      clearSessionCookies: res => res.headers.set('x-clear-session', '1'),
      clearImpersonationCookie: res => res.headers.set('x-clear-impersonation', '1'),
      appendSessionCookies: res => res.headers.append('set-cookie', 'nxflo_at=access'),
      buildSessionAuthHttpResponse: () => new Response('session'),
      closeWebSocketsForSession: sessionId => closed.push(`session:${sessionId}`),
      closeWebSocketsForClient: client => closed.push(`client:${client}`),
      getRequestMetricsSnapshot: () => ({ totalRequests: 7 }),
      getSafetyMetricsSnapshot: () => ({ workflowRuns: 3 }),
      getPostgresPoolStats: () => ({ totalCount: 1 }),
      requireAdmin: async () => ({ source: 'bearer' }),
      upgrade: () => true,
      validateBootstrapRequest: () => ({ ok: true }),
      getWorkspaceByClient: async client => (client === 'client-a' ? workspace() : null),
      appendImpersonationCookie: res => res.headers.append('set-cookie', 'nxflo_imp_at=imp'),
      buildDefaultGoogleReturnUrl: () => 'https://app.nxflo.io/',
      issueGoogleConnectTicket: client => `ticket:${client}`,
      buildGoogleCalendarConnectLink: ticket => `https://app.nxflo.io/connect?ticket=${ticket}`,
      onWorkspaceDeactivated: client => closed.push(`deactivated:${client}`),
      onAuthSessionRevoked: sessionId => closed.push(`revoked:${sessionId}`),
      saveDemoLead: (async () => null) as CoreRouteDepsInput['saveDemoLead'],
      logLandingPageView: (async () => undefined) as CoreRouteDepsInput['logLandingPageView'],
      getMetaCAPIStatus: async () => ({ connected: false }),
      sendMetaCAPIEvent: (async () => ({ success: true })) as CoreRouteDepsInput['sendMetaCAPIEvent'],
      isEmailEnabled: () => false,
      renderLeadNotificationEmail: (() => ({
        subject: 'Lead',
        text: 'Lead',
        html: '<p>Lead</p>',
      })) as CoreRouteDepsInput['renderLeadNotificationEmail'],
      sendEmail: (async () => ({ success: true })) as CoreRouteDepsInput['sendEmail'],
      upsertLeadDisposition: (async () => null) as CoreRouteDepsInput['upsertLeadDisposition'],
      upsertCrmFromLeadDisposition: (async () => ({})) as CoreRouteDepsInput['upsertCrmFromLeadDisposition'],
      now: () => 1_800_000_000_000,
      notificationRecipient: 'ops@example.com',
      normalizeGoogleReturnUrl: raw => raw ?? 'https://app.nxflo.io/',
      withRedirectParams: target => `${target}?ok=1`,
      saveWorkspaceBillingPatch: async current => current,
      getWorkspaceByStripeCustomerId: async customerId => (customerId === 'cus_123' ? workspace() : null),
      billingHasPermission: () => true,
      requireWorkspacePermission,
      workflowHasPermission: () => true,
    }

    const deps = createCoreRouteDeps(input)

    expect(deps.metrics.getRequestMetricsSnapshot()).toEqual({ totalRequests: 7 })
    expect(deps.websocket.upgrade({
      workspace: workspace(),
      sessionId: 'session-1',
      workspaceSessionVersion: 1,
    })).toBe(true)
    expect(deps.admin.issueGoogleConnectTicket('client-a', undefined, [])).toBe('ticket:client-a')
    expect(deps.demo.requestIp(new Request('https://app.nxflo.io/api/demo'))).toBe('127.0.0.2')
    expect(await deps.auth.authenticateWithPassword('owner@example.com', 'secret')).toEqual({ workspace: workspace() })
    expect(deps.billing.hasPermission?.(workspace(), 'billing_access')).toBe(true)
    expect(deps.dataExportGuard.requireWorkspacePermission).toBe(requireWorkspacePermission)
    expect(await deps.intel.getWorkspaceAuthContext(new Request('https://app.nxflo.io'))).toMatchObject({
      sessionId: 'session-1',
    })
    expect(deps.workflow.hasPermission('workflow_run', { workspace: workspace() })).toBe(true)
    expect(deps.static.withHeaders(new Response()).headers.get('x-security')).toBe('1')

    deps.admin.onWorkspaceDeactivated?.('client-a')
    deps.admin.onAuthSessionRevoked?.('session-1')
    deps.workflow.logEvent('info', 'workflow_run_allowed')
    expect(closed).toEqual(['deactivated:client-a', 'revoked:session-1'])
    expect(events).toEqual(['workflow_run_allowed'])
  })
})
