import { describe, expect, test } from 'bun:test'
import {
  createIntegrationRouteDeps,
  type IntegrationRouteDepsInput,
} from '../src/apps/daemon/integrationRouteDeps.js'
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
  }
}

describe('integration route dependency builder', () => {
  test('wires integration guards, OAuth handlers, and shared response helpers', async () => {
    const events: string[] = []
    const audits: string[] = []
    const getWorkspaceAuthContext: IntegrationRouteDepsInput['getWorkspaceAuthContext'] = async () => ({
      workspace: workspace(),
      source: 'cookie',
    })
    const requireCookieCsrfIfNeeded: IntegrationRouteDepsInput['requireCookieCsrfIfNeeded'] = () => ({ ok: true })
    const requireWorkspacePermission: IntegrationRouteDepsInput['requireWorkspacePermission'] = () => null
    const withHeaders = (res: Response) => {
      res.headers.set('x-test', '1')
      return res
    }
    const input: IntegrationRouteDepsInput = {
      sendJson,
      unauthorized: () => new Response('Unauthorized', { status: 401 }),
      redirect: to => new Response(null, { status: 302, headers: { Location: to } }),
      serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
      withHeaders,
      publicUrl: 'https://app.nxflo.io',
      escapeHtml: value => value.replace(/</g, '&lt;'),
      buildConnectLink: ticket => `https://app.nxflo.io/connect?ticket=${ticket}`,
      buildDefaultReturnUrl: () => 'https://app.nxflo.io/',
      normalizeReturnUrl: value => value ?? 'https://app.nxflo.io/',
      withRedirectParams: target => `${target}?ok=1`,
      appendCalendarAuditEvent: async () => undefined,
      exchangeGoogleCalendarCode: (async () => ({})) as IntegrationRouteDepsInput['exchangeGoogleCalendarCode'],
      getGoogleCalendarAuthUrl: (() => 'https://google.example/auth') as IntegrationRouteDepsInput['getGoogleCalendarAuthUrl'],
      exchangeGoogleCloudCode: (async () => ({})) as IntegrationRouteDepsInput['exchangeGoogleCloudCode'],
      getGoogleCloudAuthUrl: (() => 'https://cloud.example/auth') as IntegrationRouteDepsInput['getGoogleCloudAuthUrl'],
      issueState: (client, _returnTo, _apps, flow = 'apps') => `${flow}:${client}`,
      consumeGoogleAppsState: state => ({ client: `apps-${state}`, apps: ['calendar'] }),
      consumeStateForFlow: (state, flow) => ({ client: `${flow}-${state}` }),
      issueConnectTicket: client => `ticket:${client}`,
      consumeConnectTicket: ticket => ({ client: `ticket-${ticket}` }),
      getWorkspaceByClient: async client => (client === 'client-a' ? workspace() : null),
      getWorkspaceAuthContext,
      requireCookieCsrfIfNeeded,
      requireWorkspacePermission,
      requestIp: () => '127.0.0.1',
      getAuthSource: () => 'cookie',
      logEvent: (_level, event) => events.push(event),
      logIntegrationAudit: (client, platform, action) => audits.push(`${client}:${platform}:${action}`),
    }

    const deps = createIntegrationRouteDeps(input)

    expect(deps.integrationMutationGuard.requireWorkspacePermission).toBe(requireWorkspacePermission)
    expect(deps.wordpress.logIntegrationAudit).toBe(input.logIntegrationAudit)
    expect(deps.googleAdSense.getWorkspaceAuthContext).toBe(getWorkspaceAuthContext)
    expect(deps.googleApps.consumeState('state')).toEqual({ client: 'apps-state', apps: ['calendar'] })
    expect(deps.googleCloud.consumeState('state', 'cloud')).toEqual({ client: 'cloud-state' })
    expect(deps.adPlatform.getAuthSource(new Request('https://app.nxflo.io'))).toBe('cookie')
    expect(deps.adcp.requireCookieCsrfIfNeeded).toBe(requireCookieCsrfIfNeeded)
    expect(deps.googleAdsBrief.withHeaders(new Response()).headers.get('x-test')).toBe('1')
    expect(deps.metaPagesCustom.requireCookieCsrfIfNeeded).toBe(requireCookieCsrfIfNeeded)

    deps.metaAds.logEvent('info', 'meta_ads_connected')
    deps.adPlatform.logIntegrationAudit('client-a', 'google-ads', 'connect.succeeded')
    expect(events).toEqual(['meta_ads_connected'])
    expect(audits).toEqual(['client-a:google-ads:connect.succeeded'])
  })
})
