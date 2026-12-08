import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import { handleAdminRoute, isAdminRoute } from '../src/apps/daemon/routes/admin.js'
import { handleAuthRoute, isAuthRoute } from '../src/apps/daemon/routes/auth.js'
import { handleBillingRoute } from '../src/apps/daemon/routes/billing.js'
import { handleDemoRoute, isDemoRoute } from '../src/apps/daemon/routes/demo.js'
import {
  handleAdPlatformIntegrationRoute,
  isAdPlatformIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsAdPlatforms.js'
import {
  handleAdcpIntegrationRoute,
  isAdcpIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsAdcp.js'
import {
  handleGoogleAdSenseIntegrationRoute,
  isGoogleAdSenseIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsGoogleAdSense.js'
import {
  handleGoogleAdsBriefRoute,
  isGoogleAdsBriefRoute,
} from '../src/apps/daemon/routes/integrationsGoogleAdsBriefs.js'
import {
  handleGoogleAppsIntegrationRoute,
  isGoogleAppsIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsGoogleApps.js'
import {
  handleGoogleCloudIntegrationRoute,
  isGoogleCloudIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsGoogleCloud.js'
import {
  handleMetaPagesCustomRoute,
  isMetaPagesCustomRoute,
} from '../src/apps/daemon/routes/integrationsMetaPagesCustom.js'
import {
  handleMetaAdsRoute,
  isMetaAdsRoute,
} from '../src/apps/daemon/routes/integrationsMetaAds.js'
import {
  handleWordPressIntegrationRoute,
  isWordPressIntegrationRoute,
} from '../src/apps/daemon/routes/integrationsWordpress.js'
import {
  handleAuthorizedIntelRoute,
  handleIntelRoute,
  isIntelRoute,
} from '../src/apps/daemon/routes/intel.js'
import {
  handleInboundWebhookRoute,
  handlePublicWebhookRoute,
  isPublicWebhookRoute,
} from '../src/apps/daemon/routes/webhooks.js'
import { handleWebSocketUpgradeRoute } from '../src/apps/daemon/routes/websocket.js'
import {
  handleAuthorizedWorkflowRoute,
  handleWorkflowRoute,
} from '../src/apps/daemon/routes/workflows.js'
import {
  handleMetricsRoute,
  handleSystemRoute,
  isSystemRoute,
} from '../src/apps/daemon/routes/system.js'
import {
  handleWorkspaceSwitcherRoute,
  isWorkspaceSwitcherRoute,
} from '../src/apps/daemon/routes/workspaceSwitcher.js'
import {
  handleWorkspaceUtilityRoute,
  isWorkspaceUtilityRoute,
} from '../src/apps/daemon/routes/workspaceUtilities.js'
import {
  handleWorkspaceDataRoute,
  isWorkspaceDataRoute,
} from '../src/apps/daemon/routes/workspaceData.js'
import { staticAssetHeadersForPath, versionStaticAssetUrls } from '../src/apps/daemon/routes/static.js'
import {
  canonicalAppRedirect,
  isDataExportRoute,
  isDataMutationRoute,
  isIntegrationMutationRoute,
  isRateLimitedHttpPath,
  methodNotAllowed,
  methodGuardResponse,
  resolveAllowedMethods,
  shouldServeStaticSpaFallback,
} from '../src/apps/daemon/webServer.js'
import { hasWorkspacePermission } from '../src/core/auth/rbac.js'
import type { AdPlatformRouteDef } from '../src/core/integrations/adPlatformRoutes.js'
import type { WebhookConfig } from '../src/core/integrations/webhooks.js'
import type { WorkspaceRecord } from '../src/core/auth/workspaces.js'
import { createRun, updateRun, upsertWorkflow } from '../src/core/storage/postgres/workflows.js'
import { CURRENT_WORKFLOW_POLICY_VERSION } from '../src/core/workflows/policy.js'

function sendJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function json<T>(res: Response): Promise<T> {
  return await res.json() as T
}

function withParams(target: string, params: Record<string, string>): string {
  const url = new URL(target)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

function workspace(role: WorkspaceRecord['role']): WorkspaceRecord {
  return {
    token: `token-${role ?? 'missing'}`,
    client: `client-${role ?? 'missing'}`,
    displayName: 'Route Contract Workspace',
    createdAt: new Date().toISOString(),
    active: true,
    role,
  }
}

function leadDispositionRow(
  overrides: Partial<{
    id: number
    disposition: 'new' | 'contacted' | 'estimate_scheduled' | 'estimate_sent' | 'won' | 'lost' | 'spam' | 'open'
    notes: string | null
  }> = {},
) {
  return {
    id: 1,
    client: 'client-owner',
    source: 'pipedrive',
    sourceId: 'lead-1',
    submittedAt: '2026-05-13T00:00:00.000Z',
    contactName: 'Ada Lovelace',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: null,
    company: 'Analytical Engines LLC',
    service: null,
    projectType: null,
    address: null,
    city: null,
    state: null,
    zip: null,
    message: null,
    landingPage: null,
    referer: null,
    utm: null,
    disposition: 'new' as const,
    stageId: null,
    stageName: null,
    pipelineId: null,
    dealValue: null,
    currency: null,
    raw: {},
    metadata: {},
    notes: 'Needs follow-up',
    createdAt: '2026-05-13T00:00:00.000Z',
    updatedAt: '2026-05-13T00:00:00.000Z',
    ...overrides,
  }
}

function crmDeal(overrides: Partial<{
  id: string
  title: string
  stageId: string
  status: 'open' | 'won' | 'lost' | 'spam'
  value: number | null
  notes: string | null
  ownerUserId: string | null
  ownerName: string | null
  ownerEmail: string | null
  customFields: Record<string, unknown>
}> = {}) {
  return {
    id: 'deal-1',
    client: 'client-owner',
    title: 'Tile removal',
    contactId: 'contact-1',
    companyId: 'company-1',
    ownerUserId: null,
    ownerName: null,
    ownerEmail: null,
    pipelineId: 'pipeline-1',
    stageId: 'stage-new',
    status: 'open' as const,
    value: 1200,
    currency: 'USD',
    source: 'nxflo',
    sourceId: 'deal-1',
    submittedAt: null,
    expectedCloseAt: null,
    notes: 'Needs follow-up',
    customFields: {},
    raw: {},
    metadata: {},
    createdAt: '2026-05-13T00:00:00.000Z',
    updatedAt: '2026-05-13T00:00:00.000Z',
    contact: { id: 'contact-1', displayName: 'Ada Lovelace', email: 'ada@example.com', phone: null },
    company: { id: 'company-1', name: 'Analytical Engines LLC' },
    owner: null,
    ...overrides,
  }
}

function crmContact(overrides: Partial<{
  id: string
  email: string | null
  phone: string | null
  displayName: string | null
  title: string | null
  ownerUserId: string | null
  ownerName: string | null
  ownerEmail: string | null
  customFields: Record<string, unknown>
}> = {}) {
  return {
    id: 'contact-1',
    client: 'client-owner',
    email: 'ada@example.com',
    phone: null,
    firstName: null,
    lastName: null,
    displayName: 'Ada Lovelace',
    companyId: null,
    ownerUserId: null,
    ownerName: null,
    ownerEmail: null,
    title: null,
    address: null,
    city: null,
    state: null,
    zip: null,
    country: null,
    source: 'nxflo',
    customFields: {},
    raw: {},
    metadata: {},
    createdAt: '2026-05-13T00:00:00.000Z',
    updatedAt: '2026-05-13T00:00:00.000Z',
    ...overrides,
  }
}

type AdminDeps = Parameters<typeof handleAdminRoute>[3]
type AdcpDeps = Parameters<typeof handleAdcpIntegrationRoute>[3]
type AdPlatformDeps = Parameters<typeof handleAdPlatformIntegrationRoute>[3]
type AuthDeps = Parameters<typeof handleAuthRoute>[3]
type AuthorizedIntelDeps = Parameters<typeof handleAuthorizedIntelRoute>[2]
type AuthorizedWorkflowDeps = Parameters<typeof handleAuthorizedWorkflowRoute>[2]
type DemoDeps = Parameters<typeof handleDemoRoute>[2]
type GoogleAdSenseDeps = Parameters<typeof handleGoogleAdSenseIntegrationRoute>[3]
type GoogleAdsBriefDeps = Parameters<typeof handleGoogleAdsBriefRoute>[3]
type GoogleAppsDeps = Parameters<typeof handleGoogleAppsIntegrationRoute>[3]
type GoogleCloudDeps = Parameters<typeof handleGoogleCloudIntegrationRoute>[3]
type MetaAdsDeps = Parameters<typeof handleMetaAdsRoute>[3]
type MetaPagesCustomDeps = Parameters<typeof handleMetaPagesCustomRoute>[2]
type MetricsDeps = Parameters<typeof handleMetricsRoute>[2]
type InboundWebhookDeps = Parameters<typeof handleInboundWebhookRoute>[2]
type PublicWebhookDeps = Parameters<typeof handlePublicWebhookRoute>[3]
type SystemDeps = Parameters<typeof handleSystemRoute>[2]
type WordPressDeps = Parameters<typeof handleWordPressIntegrationRoute>[3]
type WorkspaceDataDeps = Parameters<typeof handleWorkspaceDataRoute>[3]
type WorkspaceSwitcherDeps = Parameters<typeof handleWorkspaceSwitcherRoute>[2]
type WorkspaceUtilitiesDeps = Parameters<typeof handleWorkspaceUtilityRoute>[2]

function adminDeps(overrides: Partial<AdminDeps> = {}): AdminDeps {
  return {
    sendJson,
    publicUrl: 'http://nxflo.local',
    requestIp: () => '127.0.0.1',
    logEvent: () => undefined,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    requireAdmin: async () => ({ source: 'session' }),
    validateBootstrapRequest: () => ({ ok: true }),
    getWorkspaceAuthContext: async () => null,
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    validateCookieCsrf: () => ({ ok: true }),
    getWorkspaceByClient: async () => null,
    getCookie: () => null,
    impersonationCookieName: 'nxflo_imp',
    appendImpersonationCookie: () => undefined,
    clearImpersonationCookie: () => undefined,
    buildDefaultGoogleReturnUrl: () => 'http://nxflo.local/chat',
    issueGoogleConnectTicket: () => 'ticket',
    buildGoogleCalendarConnectLink: ticket => `http://nxflo.local/api/integrations/google/calendar/connect?ticket=${ticket}`,
    ...overrides,
  }
}

function demoDeps(overrides: Partial<DemoDeps> = {}): DemoDeps {
  return {
    sendJson,
    sendCorsJson: (_req, data, status = 200) => sendJson(data, status),
    corsPreflight: () => new Response(null, { status: 204 }),
    requestIp: () => '203.0.113.10',
    isRateLimited: () => false,
    logEvent: () => undefined,
    saveDemoLead: async input => ({
      ...input,
      id: 42,
      createdAt: new Date('2026-05-13T00:00:00.000Z').toISOString(),
      status: 'new',
    }),
    getMetaCAPIStatus: async () => ({ connected: false }),
    sendMetaCAPIEvent: async () => ({ success: true }),
    isEmailEnabled: () => false,
    renderLeadNotificationEmail: () => ({ subject: 'New lead', html: '<p>Lead</p>', text: 'Lead' }),
    sendEmail: async () => ({ ok: true, id: 'email-id' }),
    logLandingPageView: async () => undefined,
    now: () => 1_765_000_000_000,
    notificationRecipient: 'ops@example.com',
    ...overrides,
  }
}

function adPlatformDeps(overrides: Partial<AdPlatformDeps> = {}): AdPlatformDeps {
  return {
    sendJson,
    redirect: (to, status = 302) => new Response(null, { status, headers: { Location: to } }),
    serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    escapeHtml: value => value,
    buildDefaultReturnUrl: () => 'http://nxflo.local/',
    normalizeReturnUrl: (raw, fallback) => raw ?? fallback,
    withRedirectParams: target => target,
    publicUrl: 'http://nxflo.local',
    issueState: () => 'state',
    consumeState: () => null,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    getAuthSource: () => 'cookie',
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function adcpDeps(overrides: Partial<AdcpDeps> = {}): AdcpDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    redirect: (to, status = 302) => new Response(null, { status, headers: { Location: to } }),
    buildDefaultReturnUrl: () => 'http://nxflo.local/',
    normalizeReturnUrl: (raw, fallback) => raw ?? fallback,
    withRedirectParams: withParams,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function adPlatformDef(overrides: Partial<AdPlatformRouteDef> = {}): AdPlatformRouteDef {
  return {
    slug: 'tiktok',
    label: 'TikTok Ads',
    getAuthUrl: (state, redirectUri) => {
      const params = new URLSearchParams({ state, redirect_uri: redirectUri })
      return `https://ads.example/tiktok/oauth?${params}`
    },
    getRedirectUri: publicUrl => `${publicUrl}/api/integrations/tiktok/callback`,
    exchangeCode: async () => ({}),
    getStatus: async () => ({ connected: true }),
    disconnect: async () => true,
    stateFlow: 'ad_platform_tiktok',
    codeParam: 'auth_code',
    ...overrides,
  }
}

function authDeps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    sendJson,
    corsJson: (_req, data, status = 200) => sendJson(data, status),
    corsPreflight: () => new Response(null, { status: 204 }),
    applyCors: (_req, res) => res,
    logEvent: () => undefined,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    withHeaders: res => res,
    serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    requestIp: () => '127.0.0.1',
    isRateLimited: () => false,
    isLoginLimited: () => false,
    wantsBearerAuthMode: () => true,
    validateCookieCsrf: () => ({ ok: true }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    getRefreshTokenFromRequest: (_req, bodyToken) => ({
      token: bodyToken?.trim() || null,
      source: bodyToken?.trim() ? 'body' : null,
    }),
    getWorkspaceAuthContext: async () => null,
    getCookie: () => null,
    authenticateWithPassword: async () => null,
    consumeWorkspaceInvite: async () => null,
    consumeSeatInvite: async () => null,
    issueWorkspaceSession: async workspace => ({
      accessToken: `access-token-${workspace.client}`,
      refreshToken: `refresh-token-${workspace.client}`,
      accessTokenExpiresInMs: 30_000,
      refreshTokenExpiresInMs: 60_000,
      sessionId: `session-${workspace.client}`,
    }),
    isLegacyWorkspaceTokenExchangeEnabled: () => true,
    validateToken: async () => null,
    impersonationCookieName: 'nxflo_imp',
    clearSessionCookies: () => undefined,
    clearImpersonationCookie: () => undefined,
    appendSessionCookies: () => undefined,
    buildSessionAuthHttpResponse: () => sendJson({ ok: true }),
    closeWebSocketsForSession: () => 0,
    closeWebSocketsForClient: () => 0,
    publicUrl: 'http://nxflo.local',
    ...overrides,
  }
}

function googleAdSenseDeps(overrides: Partial<GoogleAdSenseDeps> = {}): GoogleAdSenseDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    ...overrides,
  }
}

function googleAdsBriefDeps(overrides: Partial<GoogleAdsBriefDeps> = {}): GoogleAdsBriefDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    withHeaders: res => res,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    ...overrides,
  }
}

function googleAppsDeps(overrides: Partial<GoogleAppsDeps> = {}): GoogleAppsDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    redirect: (to, status = 302) => new Response(null, { status, headers: { Location: to } }),
    serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    publicUrl: 'http://nxflo.local',
    escapeHtml: value => value,
    buildConnectLink: ticket => `http://nxflo.local/api/integrations/google/apps/connect?ticket=${ticket}`,
    buildDefaultReturnUrl: () => 'http://nxflo.local/',
    normalizeReturnUrl: (raw, fallback) => raw ?? fallback,
    withRedirectParams: target => target,
    appendCalendarAuditEvent: async () => undefined,
    exchangeGoogleCalendarCode: async () => ({
      connected: true,
      email: 'owner@example.com',
      hasRefreshToken: true,
    }),
    getGoogleCalendarAuthUrl: (state, redirectUri, apps) => {
      const params = new URLSearchParams({
        state,
        redirect_uri: redirectUri,
        apps: Array.isArray(apps) ? apps.join(',') : '',
      })
      return `https://accounts.example/google-apps?${params}`
    },
    issueState: () => 'state',
    consumeState: () => null,
    issueConnectTicket: () => 'ticket',
    consumeConnectTicket: () => null,
    getWorkspaceByClient: async () => null,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    requestIp: () => '127.0.0.1',
    logEvent: () => undefined,
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function googleCloudDeps(overrides: Partial<GoogleCloudDeps> = {}): GoogleCloudDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    redirect: (to, status = 302) => new Response(null, { status, headers: { Location: to } }),
    serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    publicUrl: 'http://nxflo.local',
    escapeHtml: value => value,
    buildDefaultReturnUrl: () => 'http://nxflo.local/',
    normalizeReturnUrl: (raw, fallback) => raw ?? fallback,
    withRedirectParams: target => target,
    exchangeGoogleCloudCode: async () => ({
      connected: true,
      email: 'owner@example.com',
      hasRefreshToken: true,
      grantedScopes: ['https://www.googleapis.com/auth/cloud-platform'],
    }),
    getGoogleCloudAuthUrl: (state, redirectUri) => {
      const params = new URLSearchParams({ state, redirect_uri: redirectUri })
      return `https://accounts.example/google-cloud?${params}`
    },
    issueState: () => 'state',
    consumeState: () => null,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function metaPagesCustomDeps(overrides: Partial<MetaPagesCustomDeps> = {}): MetaPagesCustomDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    ...overrides,
  }
}

function metaAdsDeps(overrides: Partial<MetaAdsDeps> = {}): MetaAdsDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    redirect: (to, status = 302) => new Response(null, { status, headers: { Location: to } }),
    serveHtml: body => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    withHeaders: res => res,
    publicUrl: 'http://nxflo.local',
    escapeHtml: value => value,
    buildDefaultReturnUrl: () => 'http://nxflo.local/',
    normalizeReturnUrl: (raw, fallback) => raw ?? fallback,
    withRedirectParams: target => target,
    issueState: () => 'state',
    consumeState: () => null,
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logEvent: () => undefined,
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function wordpressDeps(overrides: Partial<WordPressDeps> = {}): WordPressDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logIntegrationAudit: () => undefined,
    ...overrides,
  }
}

function workspaceDataDeps(overrides: Partial<WorkspaceDataDeps> = {}): WorkspaceDataDeps {
  return {
    sendJson,
    logEvent: () => undefined,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    createCrmActivity: async (client, input) => ({
      id: 1,
      client,
      contactId: input.contactId ?? null,
      companyId: input.companyId ?? null,
      dealId: input.dealId ?? null,
      type: input.type ?? 'note',
      subject: input.subject,
      body: input.body ?? null,
      status: input.status ?? 'done',
      dueAt: input.dueAt ?? null,
      completedAt: null,
      source: 'nxflo',
      sourceId: input.dealId ?? null,
      metadata: {},
      createdAt: '2026-05-13T00:00:00.000Z',
      updatedAt: '2026-05-13T00:00:00.000Z',
    }),
    createCrmContact: async (client, input) => ({
      id: 'contact-1',
      client,
      email: input.email ?? null,
      phone: input.phone ?? null,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      displayName: input.displayName ?? null,
      companyId: null,
      ownerUserId: input.ownerUserId ?? null,
      ownerName: null,
      ownerEmail: null,
      title: input.title ?? null,
      address: input.address ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      zip: input.zip ?? null,
      country: null,
      source: 'nxflo',
      customFields: input.customFields ?? {},
      raw: {},
      metadata: {},
      createdAt: '2026-05-13T00:00:00.000Z',
      updatedAt: '2026-05-13T00:00:00.000Z',
    }),
    createCrmDeal: async () => crmDeal(),
    mergeCrmContacts: async (_client, targetId, sourceId) => ({
      target: crmContact({ id: targetId }),
      merged: crmContact({ id: sourceId, displayName: 'Duplicate Ada', email: 'ada.dup@example.com' }),
      movedDeals: 1,
      movedActivities: 1,
    }),
    updateCrmContact: async (client, id, patch) => ({
      id,
      client,
      email: patch.email ?? 'ada@example.com',
      phone: patch.phone ?? null,
      firstName: patch.firstName ?? null,
      lastName: patch.lastName ?? null,
      displayName: patch.displayName ?? 'Ada Lovelace',
      companyId: null,
      ownerUserId: patch.ownerUserId ?? null,
      ownerName: null,
      ownerEmail: null,
      title: patch.title ?? null,
      address: patch.address ?? null,
      city: patch.city ?? null,
      state: patch.state ?? null,
      zip: patch.zip ?? null,
      country: null,
      source: 'nxflo',
      customFields: patch.customFields ?? {},
      raw: {},
      metadata: {},
      createdAt: '2026-05-13T00:00:00.000Z',
      updatedAt: '2026-05-13T00:00:00.000Z',
    }),
    deleteContentFromDb: async () => false,
    deleteSession: async () => false,
    getContentFromDb: async () => null,
    isPostgresStorageEnabled: () => true,
    listContentCalendarFromDb: async () => [],
    listContentFromDb: async () => [],
    listCrmActivities: async () => [],
    listCrmContacts: async () => [],
    listCrmDeals: async () => [],
    listCrmOwners: async () => [],
    listCrmPipeline: async client => ({
      client,
      pipeline: {
        id: 'pipeline-1',
        client,
        name: 'CRM Pipeline',
        isDefault: true,
        position: 0,
        metadata: {},
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      },
      stages: [],
    }),
    listLandingPageMetrics: async client => ({
      client,
      since: '2026-05-13T00:00:00.000Z',
      rows: [],
      totals: {
        views: 0,
        uniqueVisitors: 0,
        leads: 0,
        wonLeads: 0,
        openLeads: 0,
        lostLeads: 0,
        pipelineValue: 0,
        conversionRate: null,
        capiEvents: 0,
        capiSuccesses: 0,
      },
    }),
    listLeadDispositions: async () => [],
    listClientMemoryFiles: async () => [],
    sessionBelongsToClient: async () => false,
    syncPipedriveLeadDispositions: async client => ({
      client,
      imported: 0,
      scanned: 0,
      sources: { deals: 0, leads: 0 },
      warnings: [],
    }),
    backfillCrmFromLeadDispositions: async client => ({ client, scanned: 0, imported: 0 }),
    updateContentCalendarEntry: async () => null,
    updateContentMetadataInDb: async () => null,
    updateCrmDeal: async () => crmDeal({ stageId: 'stage-contacted' }),
    getCrmDeal: async () => crmDeal(),
    fireOutboundWebhooksForEvent: async () => ({ matched: 0, ok: 0 }),
    updateLeadDisposition: async () => null,
    upsertCrmFromLeadDisposition: async row => ({
      company: null,
      contact: null,
      deal: {
        id: 'deal-1',
        client: row.client,
        title: 'Deal',
        contactId: null,
        companyId: null,
        ownerUserId: null,
        ownerName: null,
        ownerEmail: null,
        pipelineId: 'pipeline-1',
        stageId: 'stage-1',
        status: 'open',
        value: null,
        currency: null,
        source: row.source,
        sourceId: row.sourceId,
        submittedAt: row.submittedAt,
        expectedCloseAt: null,
        notes: row.notes,
        customFields: {},
        raw: {},
        metadata: {},
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      },
    }),
    ...overrides,
  }
}

function workspaceSwitcherDeps(overrides: Partial<WorkspaceSwitcherDeps> = {}): WorkspaceSwitcherDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    listWorkspaces: async () => [workspace('owner')],
    getWorkspaceByClient: async () => null,
    issueWorkspaceSession: async () => ({
      accessToken: 'access',
      refreshToken: 'refresh',
      accessTokenExpiresInMs: 60_000,
      refreshTokenExpiresInMs: 120_000,
      sessionId: 'session-id',
    }),
    buildSessionAuthHttpResponse: () => sendJson({ ok: true }),
    findActiveSeatForWorkspace: async () => null,
    ...overrides,
  }
}

function workspaceUtilitiesDeps(overrides: Partial<WorkspaceUtilitiesDeps> = {}): WorkspaceUtilitiesDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      accessToken: 'access-token',
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    isOnboarded: async () => true,
    getBudgetStatus: async () => ({ ok: true }),
    issueWorkspaceWsTicket: async () => ({ ticket: 'ws-ticket' }),
    workspaceWsTicketTtlMs: 30_000,
    normalizeWorkspaceRole: role => role,
    workspacePermissionsFor: () => ['chat:use'],
    getWorkspaceBillingStatus: () => ({ plan: 'starter' }),
    getTool: () => undefined,
    requiresServerToolApproval: () => false,
    createToolApproval: () => ({
      approvalId: 'approval-id',
      expiresAt: new Date('2026-05-13T00:10:00.000Z').toISOString(),
      ttlMs: 600_000,
    }),
    saveMemoryFile: async () => undefined,
    memoryCategory: {
      brand: 'brand',
      audience: 'audience',
      reference: 'reference',
    },
    hashPassword: async () => 'password-hash',
    saveWorkspace: async () => undefined,
    syncWorkspaceCredentialSeat: async () => null,
    listWorkspaceSeats: async () => [],
    issueWorkspaceSeatInvite: async (_workspace, input) => ({
      inviteToken: 'seat-invite-token',
      inviteUrlPath: '/login#seatInvite=seat-invite-token',
      expiresAt: '2026-05-27T00:00:00.000Z',
      user: {
        id: 'seat-user-id',
        workspaceToken: 'token-owner',
        client: 'client-owner',
        email: input.email,
        displayName: input.displayName ?? input.email,
        role: input.role,
        status: 'invited',
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      },
    }),
    updateWorkspaceSeat: async () => null,
    synthesizeVoice: async () => ({
      audio: Buffer.from('mp3-bytes'),
      sizeBytes: 9,
      voiceId: 'voice-id',
      modelId: 'model-id',
      contentType: 'audio/mpeg',
    }),
    publicUrl: 'http://nxflo.local',
    upsertFeedback: async (client, input) => ({
      row: {
        client,
        sessionId: input.sessionId,
        messageIndex: input.messageIndex,
        rating: input.rating,
        comment: input.comment ?? null,
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      },
      inserted: true,
    }),
    ...overrides,
  }
}

function authorizedIntelDeps(overrides: Partial<AuthorizedIntelDeps> = {}): AuthorizedIntelDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: {
        ...workspace('owner'),
        isSuperuser: true,
      },
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logEvent: () => undefined,
    ...overrides,
  }
}

function authorizedWorkflowDeps(overrides: Partial<AuthorizedWorkflowDeps> = {}): AuthorizedWorkflowDeps {
  return {
    sendJson,
    unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
    getWorkspaceAuthContext: async () => ({
      workspace: workspace('owner'),
      source: 'cookie',
    }),
    requireCookieCsrfIfNeeded: () => ({ ok: true }),
    logEvent: () => undefined,
    hasPermission: (permission, auth) => hasWorkspacePermission(auth.workspace, permission),
    ...overrides,
  }
}

function systemDeps(overrides: Partial<SystemDeps> = {}): SystemDeps {
  return {
    sendJson,
    withHeaders: response => response,
    methodNotAllowed,
    checkPostgresHealth: async () => ({ enabled: true, ok: true }),
    getFeatureFlagSnapshot: () => ({ safe: true }),
    serverStartedAtMs: new Date('2026-05-13T00:00:00.000Z').getTime(),
    now: () => new Date('2026-05-13T00:00:05.000Z').getTime(),
    ...overrides,
  }
}

function metricsDeps(overrides: Partial<MetricsDeps> = {}): MetricsDeps {
  return {
    sendJson,
    requireAdmin: async () => ({ source: 'session' }),
    getRequestMetricsSnapshot: () => ({ totalRequests: 1 }),
    getSafetyMetricsSnapshot: () => ({ workflowRuns: { started: 1 } }),
    getPostgresPoolStats: () => ({ totalCount: 1 }),
    ...overrides,
  }
}

function publicWebhookDeps(overrides: Partial<PublicWebhookDeps> = {}): PublicWebhookDeps {
  return {
    sendJson,
    logEvent: () => undefined,
    getMetaWebhookVerifyToken: () => 'verify-token',
    ...overrides,
  }
}

function inboundWebhookConfig(overrides: Partial<WebhookConfig> = {}): WebhookConfig {
  return {
    id: 'custom-webhook',
    name: 'Custom Operations Hook',
    description: 'Route contract test webhook',
    direction: 'inbound',
    secret: 'secret',
    createdAt: '2026-05-13T00:00:00.000Z',
    triggerCount: 0,
    enabled: true,
    ...overrides,
  }
}

function inboundWebhookDeps(overrides: Partial<InboundWebhookDeps> = {}): InboundWebhookDeps {
  return {
    listClients: async () => ['client-a', 'client-owner'],
    validateInboundWebhook: async (client, webhookId, secret) => {
      if (client !== 'client-owner') return null
      if (webhookId !== 'custom-webhook') return null
      if (secret !== 'secret') return null
      return inboundWebhookConfig()
    },
    dispatchWebhookWorkflows: () => undefined,
    upsertLeadDisposition: async () => null,
    upsertCrmFromLeadDisposition: async () => ({}),
    sendJson,
    logEvent: () => undefined,
    ...overrides,
  }
}

describe('route contracts', () => {
  test('method-not-allowed responses keep JSON shape and Allow header', async () => {
    const res = methodNotAllowed(['GET', 'POST'])
    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('GET, POST')
    expect(await json<{ error: string }>(res)).toEqual({ error: 'Method not allowed' })
  })

  test('canonical app redirect moves a legacy host to the PUBLIC_URL host without preserving port', () => {
    const savedPublicUrl = process.env.PUBLIC_URL
    process.env.NXFLO_LEGACY_HOSTS = 'app.old.example'
    process.env.PUBLIC_URL = 'https://app.example.com'
    try {
      const res = canonicalAppRedirect(new Request('http://app.old.example:3001/chat?x=1', {
        headers: { host: 'app.old.example:3001' },
      }))

      expect(res?.status).toBe(301)
      expect(res?.headers.get('location')).toBe('https://app.example.com/chat?x=1')
      expect(canonicalAppRedirect(new Request('https://app.example.com/chat', {
        headers: { host: 'app.example.com' },
      }))).toBeNull()
    } finally {
      delete process.env.NXFLO_LEGACY_HOSTS
      if (savedPublicUrl === undefined) delete process.env.PUBLIC_URL
      else process.env.PUBLIC_URL = savedPublicUrl
    }
  })

  test('canonical app redirect is off when NXFLO_LEGACY_HOSTS is unset', () => {
    expect(canonicalAppRedirect(new Request('http://app.old.example/chat', {
      headers: { host: 'app.old.example' },
    }))).toBeNull()
  })

  test('method guard delegates allowed-method contracts and falls through unknown routes', async () => {
    const denied = methodGuardResponse('/api/workspace/status', 'POST')
    expect(denied?.status).toBe(405)
    expect(denied?.headers.get('Allow')).toBe('GET')
    expect(await json<{ error: string }>(denied!)).toEqual({ error: 'Method not allowed' })

    expect(methodGuardResponse('/api/workspace/status', 'GET')).toBeNull()
    expect(methodGuardResponse('/api/unknown', 'PATCH')).toBeNull()
  })

  test('rate-limited HTTP path helper covers API and WebSocket traffic only', () => {
    expect(isRateLimitedHttpPath('/api/workspace/status')).toBe(true)
    expect(isRateLimitedHttpPath('/api')).toBe(false)
    expect(isRateLimitedHttpPath('/ws')).toBe(true)
    expect(isRateLimitedHttpPath('/chat')).toBe(false)
  })

  test('dynamic workflow routes resolve allowed methods', () => {
    expect(resolveAllowedMethods('/api/workflows')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/workflows/wf-1')).toEqual(['GET', 'PUT', 'DELETE'])
    expect(resolveAllowedMethods('/api/workflows/scheduled-agent')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/workflows/results')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/workflows/wf-1/run')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/workspace/seats')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/workspace/seats/seat-1')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/workflows/wf-1/runs')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/workflows/wf-1/runs/run-1/cancel')).toEqual(['POST'])
  })

  test('auth routes resolve allowed methods', () => {
    expect(resolveAllowedMethods('/api/auth/login')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/auth/signup')).toEqual(['POST', 'OPTIONS'])
    expect(resolveAllowedMethods('/api/auth/exchange')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/forms/lead')).toEqual(['POST', 'OPTIONS'])
    expect(resolveAllowedMethods('/api/auth/refresh')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/auth/revoke')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/auth/revoke-all')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/auth/google')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/auth/google/callback')).toEqual(['GET'])
  })

  test('auth route classifier covers extracted auth routes only', () => {
    expect(isAuthRoute('/api/auth/login')).toBe(true)
    expect(isAuthRoute('/api/auth/exchange')).toBe(true)
    expect(isAuthRoute('/api/auth/google/callback')).toBe(true)
    expect(isAuthRoute('/api/demo')).toBe(false)
    expect(isAuthRoute('/api/workspace/status')).toBe(false)
  })

  test('demo route classifier covers public form intake routes', () => {
    expect(isDemoRoute('/api/demo')).toBe(true)
    expect(isDemoRoute('/api/forms/lead')).toBe(true)
    expect(isDemoRoute('/api/events/pageview')).toBe(true)
    expect(isDemoRoute('/api/auth/login')).toBe(false)
    expect(isDemoRoute('/api/demo/extra')).toBe(false)
  })

  test('system route classifier covers health, metrics, and robots only', () => {
    expect(isSystemRoute('/health')).toBe(true)
    expect(isSystemRoute('/api/metrics')).toBe(true)
    expect(isSystemRoute('/robots.txt')).toBe(true)
    expect(isSystemRoute('/api/workspace/status')).toBe(false)
  })

  test('admin routes resolve allowed methods, including dynamic items', () => {
    expect(resolveAllowedMethods('/api/admin/setup')).toBeNull()
    expect(resolveAllowedMethods('/api/config')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/clients')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/admin/validate')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/admin/rotate')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/admin/workspaces')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/admin/workspaces/reconcile')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/admin/workspaces/budget')).toEqual(['GET', 'PUT'])
    expect(resolveAllowedMethods('/api/admin/workspaces/acme-co/deactivate')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/admin/integrations/google/calendar')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/admin/impersonate')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/admin/impersonate/exit')).toEqual(['POST'])
  })

  test('workspace, data, content, and session routes resolve allowed methods', () => {
    expect(resolveAllowedMethods('/api/workspace/status')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/workspace/ws-ticket')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/workspace/onboard')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/workspace/credentials')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/workspace/available')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/workspace/switch')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/workspace/budget')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/voice/narrate')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/content-calendar')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/content-calendar/14')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/content')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/content/content_123')).toEqual(['GET', 'PATCH', 'DELETE'])
    expect(resolveAllowedMethods('/api/memory')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/data/lead-dispositions')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/data/lead-dispositions/sync')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/data/lead-dispositions/42')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/crm/pipeline')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/crm/contacts')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/crm/contacts/contact_1')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/crm/contacts/contact_1/merge')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/crm/deals')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/crm/deals/deal_1')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/crm/owners')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/crm/activities')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/crm/backfill')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/sessions/00000000-0000-4000-8000-000000000000')).toEqual(['DELETE'])
  })

  test('integration and intel routes resolve allowed methods', () => {
    expect(resolveAllowedMethods('/api/integrations/google/calendar/connect')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/integrations/google/calendar/events')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/integrations/google/calendar/freebusy')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/wordpress/connect')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/adcp/status')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/integrations/adcp/connect')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/integrations/adcp/disconnect')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/google/cloud/bootstrap')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/meta/realtime/stream')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/integrations/meta/settings')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/integrations/meta/campaigns')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/meta/campaigns/120000000')).toEqual(['PATCH'])
    expect(resolveAllowedMethods('/api/integrations/meta/campaigns/120000000/pause')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/meta-pages/publish')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/integrations/google-ads/briefs')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/integrations/google-ads/briefs/brief_123')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/integrations/google-ads/briefs/brief_123/apply')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/intel/markets')).toEqual(['GET'])
    expect(resolveAllowedMethods('/api/intel/drive-time-matrix')).toEqual(['POST'])
    expect(resolveAllowedMethods('/api/intel/pins')).toEqual(['GET', 'POST'])
    expect(resolveAllowedMethods('/api/intel/pins/42')).toEqual(['PATCH', 'DELETE'])
    expect(resolveAllowedMethods('/api/intel/chat')).toEqual(['POST'])
  })

  test('factory-backed ad platform route classifier covers generated routes only', () => {
    expect(isAdPlatformIntegrationRoute('/api/integrations/tiktok/status')).toBe(true)
    expect(isAdPlatformIntegrationRoute('/api/integrations/pinterest/callback')).toBe(true)
    expect(isAdPlatformIntegrationRoute('/api/integrations/meta-pages/disconnect')).toBe(true)
    expect(isAdPlatformIntegrationRoute('/api/integrations/meta-pages/publish')).toBe(false)
    expect(isAdPlatformIntegrationRoute('/api/integrations/google-ads/briefs')).toBe(false)
  })

  test('extracted integration route classifiers cover WordPress, AdSense, ADCP, Google Ads briefs, Google Apps, Google Cloud, Meta Pages custom, and Meta Ads only', () => {
    expect(isWordPressIntegrationRoute('/api/integrations/wordpress/status')).toBe(true)
    expect(isWordPressIntegrationRoute('/api/integrations/wordpress/connect')).toBe(true)
    expect(isWordPressIntegrationRoute('/api/integrations/google/adsense/status')).toBe(false)
    expect(isGoogleAdSenseIntegrationRoute('/api/integrations/google/adsense/status')).toBe(true)
    expect(isGoogleAdSenseIntegrationRoute('/api/integrations/google/adsense/earnings')).toBe(true)
    expect(isGoogleAdSenseIntegrationRoute('/api/integrations/wordpress/status')).toBe(false)
    expect(isAdcpIntegrationRoute('/api/integrations/adcp/status')).toBe(true)
    expect(isAdcpIntegrationRoute('/api/integrations/adcp/connect')).toBe(true)
    expect(isAdcpIntegrationRoute('/api/integrations/meta/status')).toBe(false)
    expect(isGoogleAdsBriefRoute('/api/integrations/google-ads/briefs')).toBe(true)
    expect(isGoogleAdsBriefRoute('/api/integrations/google-ads/briefs/brief_123/apply')).toBe(true)
    expect(isGoogleAdsBriefRoute('/api/integrations/google/apps/connect')).toBe(false)
    expect(isGoogleAppsIntegrationRoute('/api/integrations/google/apps/connect')).toBe(true)
    expect(isGoogleAppsIntegrationRoute('/api/integrations/google/calendar/events')).toBe(true)
    expect(isGoogleAppsIntegrationRoute('/api/integrations/google/cloud/status')).toBe(false)
    expect(isGoogleCloudIntegrationRoute('/api/integrations/google/cloud/status')).toBe(true)
    expect(isGoogleCloudIntegrationRoute('/api/integrations/google/cloud/bootstrap')).toBe(true)
    expect(isGoogleCloudIntegrationRoute('/api/integrations/google/adsense/status')).toBe(false)
    expect(isMetaPagesCustomRoute('/api/integrations/meta-pages/active-page')).toBe(true)
    expect(isMetaPagesCustomRoute('/api/integrations/meta-pages/publish')).toBe(true)
    expect(isMetaPagesCustomRoute('/api/integrations/meta/status')).toBe(false)
    expect(isMetaAdsRoute('/api/integrations/meta/status')).toBe(true)
    expect(isMetaAdsRoute('/api/integrations/meta/realtime/stream')).toBe(true)
    expect(isMetaAdsRoute('/api/integrations/meta/campaigns/120000000/pause')).toBe(true)
    expect(isMetaAdsRoute('/api/integrations/meta-pages/publish')).toBe(false)
  })

  test('RBAC route classifiers cover integration mutations and data export reads', () => {
    expect(isIntegrationMutationRoute('/api/integrations/google/calendar/connect', 'GET')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/google/calendar/callback', 'GET')).toBe(false)
    expect(isIntegrationMutationRoute('/api/integrations/google/calendar/events', 'POST')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/google-ads/briefs/brief-1/apply', 'POST')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/meta/campaigns', 'POST')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/meta/campaigns/120000000', 'PATCH')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/meta/campaigns/120000000/pause', 'POST')).toBe(true)
    expect(isIntegrationMutationRoute('/api/integrations/google/calendar/events', 'GET')).toBe(false)
    expect(isDataExportRoute('/api/content', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/memory', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/crm/pipeline', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/crm/contacts', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/crm/deals', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/crm/owners', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/crm/activities', 'GET')).toBe(true)
    expect(isDataExportRoute('/api/content', 'POST')).toBe(false)
    expect(isDataMutationRoute('/api/crm/deals', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/deals/deal_1', 'PATCH')).toBe(true)
    expect(isDataMutationRoute('/api/crm/contacts', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/contacts/contact_1', 'PATCH')).toBe(true)
    expect(isDataMutationRoute('/api/crm/contacts/contact_1/merge', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/activities', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/pipeline', 'GET')).toBe(false)
  })

  test('workspace data route classifier covers extracted data/content/session routes', () => {
    expect(isWorkspaceDataRoute('/api/memory')).toBe(true)
    expect(isWorkspaceDataRoute('/api/content-calendar')).toBe(true)
    expect(isWorkspaceDataRoute('/api/content-calendar/14')).toBe(true)
    expect(isWorkspaceDataRoute('/api/content/content_123')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/pipeline')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/contacts')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/contacts/contact_1')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/contacts/contact_1/merge')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/deals')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/deals/deal_1')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/owners')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/activities')).toBe(true)
    expect(isWorkspaceDataRoute('/api/crm/backfill')).toBe(true)
    expect(isWorkspaceDataRoute('/api/data/landing-pages/metrics')).toBe(true)
    expect(isWorkspaceDataRoute('/api/data/lead-dispositions')).toBe(true)
    expect(isWorkspaceDataRoute('/api/data/lead-dispositions/42')).toBe(true)
    expect(isWorkspaceDataRoute('/api/sessions/00000000-0000-4000-8000-000000000000')).toBe(true)
    expect(isWorkspaceDataRoute('/api/workflows')).toBe(false)
  })

  test('workspace switcher route classifier covers extracted switch routes only', () => {
    expect(isWorkspaceSwitcherRoute('/api/workspace/available')).toBe(true)
    expect(isWorkspaceSwitcherRoute('/api/workspace/switch')).toBe(true)
    expect(isWorkspaceSwitcherRoute('/api/workspace/status')).toBe(false)
    expect(isWorkspaceSwitcherRoute('/api/workspace/onboard')).toBe(false)
  })

  test('workspace utility route classifier covers extracted utility routes only', () => {
    expect(isWorkspaceUtilityRoute('/api/workspace/status')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/budget')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/ws-ticket')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/tool-approvals')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/voice/narrate')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/onboard')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/credentials')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/seats')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/seats/seat-1')).toBe(true)
    expect(isWorkspaceUtilityRoute('/api/workspace/available')).toBe(false)
    expect(isWorkspaceUtilityRoute('/api/content')).toBe(false)
  })

  test('public webhook route classifier covers only extracted public webhooks', () => {
    expect(isPublicWebhookRoute('/api/webhooks/meta')).toBe(true)
    expect(isPublicWebhookRoute('/api/webhooks/notion')).toBe(true)
    expect(isPublicWebhookRoute('/api/webhooks/pipedrive/client-a')).toBe(false)
    expect(isPublicWebhookRoute('/api/webhooks/custom-webhook')).toBe(false)
  })

  test('auth login preserves CSRF failure contract before credential checks', async () => {
    const res = await handleAuthRoute(
      '/api/auth/login',
      new Request('http://nxflo.local/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'owner@nxflo.local', password: 'correct horse battery staple' }),
      }),
      new URL('http://nxflo.local/api/auth/login'),
      authDeps({
        wantsBearerAuthMode: () => false,
        validateCookieCsrf: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('auth login issues seeded session after credential success', async () => {
    const seededWorkspace = {
      ...workspace('owner'),
      client: 'client-owner',
      email: 'owner@nxflo.local',
    }
    const seededSession = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      accessTokenExpiresInMs: 30_000,
      refreshTokenExpiresInMs: 60_000,
      sessionId: 'session-owner',
    }
    let credentialEmail = ''
    let credentialPassword = ''
    let issuedWorkspace: WorkspaceRecord | undefined

    const res = await handleAuthRoute(
      '/api/auth/login',
      new Request('http://nxflo.local/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: ' Owner@Example.COM ',
          password: 'valid-password',
        }),
      }),
      new URL('http://nxflo.local/api/auth/login'),
      authDeps({
        authenticateWithPassword: async (email, password) => {
          credentialEmail = email
          credentialPassword = password
          return { workspace: seededWorkspace }
        },
        issueWorkspaceSession: async workspace => {
          issuedWorkspace = workspace
          return seededSession
        },
        buildSessionAuthHttpResponse: (_req, session, workspaceRecord) => sendJson({
          client: workspaceRecord.client,
          email: workspaceRecord.email,
          sessionId: session.sessionId,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(credentialEmail).toBe(' Owner@Example.COM ')
    expect(credentialPassword).toBe('valid-password')
    expect(issuedWorkspace).toBe(seededWorkspace)
    expect(await json(res!)).toEqual({
      client: 'client-owner',
      email: 'owner@nxflo.local',
      sessionId: 'session-owner',
    })
  })

  test('demo route preserves CORS preflight contract', async () => {
    const res = await handleDemoRoute(
      '/api/demo',
      new Request('http://nxflo.local/api/demo', { method: 'OPTIONS' }),
      demoDeps({ corsPreflight: () => new Response(null, { status: 204 }) }),
    )

    expect(res?.status).toBe(204)
  })

  test('pageview route records first-party landing page analytics', async () => {
    process.env.NXFLO_PAGEVIEW_ALLOWED_HOSTS = 'www.example.com'
    try {
      const tasks: Promise<void>[] = []
      const views: Array<{ client: string; pageUrl?: string | null; sourceIdPrefix?: string | null }> = []
      const res = await handleDemoRoute(
        '/api/events/pageview',
        new Request('http://nxflo.local/api/events/pageview', {
          method: 'POST',
          body: JSON.stringify({
            workspace_client: 'Client A',
            pageUrl: 'https://www.example.com/launch?utm_source=meta',
            pageTitle: 'Launch Page',
            source_id_prefix: 'client_a_site',
            visitorId: 'visitor-1',
            sessionId: 'session-1',
            utm_source: 'meta',
          }),
          headers: {
            'content-type': 'application/json',
            referer: 'https://www.example.com/launch',
            'user-agent': 'route-contract-test',
          },
        }),
        demoDeps({
          logLandingPageView: async input => {
            views.push({
              client: input.client,
              pageUrl: input.pageUrl,
              sourceIdPrefix: input.sourceIdPrefix,
            })
          },
          runBackgroundTask: task => {
            tasks.push(task)
          },
        }),
      )
      await Promise.all(tasks)

      expect(res?.status).toBe(200)
      const body = await json(res!) as { ok: boolean; event_id: string }
      expect(body.ok).toBe(true)
      expect(typeof body.event_id).toBe('string')
      expect(body.event_id.length).toBeGreaterThan(0)
      expect(views).toEqual([
        {
          client: 'client-a',
          pageUrl: 'https://www.example.com/launch?utm_source=meta',
          sourceIdPrefix: 'client_a_site',
        },
      ])
    } finally {
      delete process.env.NXFLO_PAGEVIEW_ALLOWED_HOSTS
    }
  })

  test('robots route preserves text response contract', async () => {
    const res = await handleSystemRoute(
      '/robots.txt',
      new Request('http://nxflo.local/robots.txt'),
      systemDeps(),
    )

    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toContain('text/plain')
    expect(await res?.text()).toContain('Disallow: /api/')
  })

  test('health route reports degraded Postgres status with 503', async () => {
    const res = await handleSystemRoute(
      '/health',
      new Request('http://nxflo.local/health'),
      systemDeps({
        checkPostgresHealth: async () => ({ enabled: true, ok: false, error: 'down' }),
      }),
    )

    expect(res?.status).toBe(503)
    expect(await json(res!)).toEqual({
      status: 'degraded',
      service: 'nxflo-daemon',
      timestamp: '2026-05-13T00:00:05.000Z',
      uptimeMs: 5_000,
      postgres: { enabled: true, ok: false, error: 'down' },
      features: { safe: true },
    })
  })

  test('metrics route preserves admin guard before snapshots', async () => {
    let readMetrics = false
    const res = await handleMetricsRoute(
      '/api/metrics',
      new Request('http://nxflo.local/api/metrics'),
      metricsDeps({
        requireAdmin: async () => sendJson({ error: 'Unauthorized' }, 401),
        getRequestMetricsSnapshot: () => {
          readMetrics = true
          return {}
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(readMetrics).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('metrics route returns request, safety, and Postgres snapshots after admin guard', async () => {
    const res = await handleMetricsRoute(
      '/api/metrics',
      new Request('http://nxflo.local/api/metrics'),
      metricsDeps({
        getRequestMetricsSnapshot: () => ({ totalRequests: 7 }),
        getSafetyMetricsSnapshot: () => ({ invites: { issued: 2 } }),
        getPostgresPoolStats: () => ({ idleCount: 1 }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      metrics: { totalRequests: 7 },
      safety: { invites: { issued: 2 } },
      postgres: { idleCount: 1 },
    })
  })

  test('demo route rejects invalid email before saving', async () => {
    let saved = false
    const res = await handleDemoRoute(
      '/api/demo',
      new Request('http://nxflo.local/api/demo', {
        method: 'POST',
        body: JSON.stringify({ email: 'not-an-email' }),
        headers: { 'content-type': 'application/json' },
      }),
      demoDeps({
        saveDemoLead: async input => {
          saved = true
          return {
            ...input,
            id: 1,
            createdAt: new Date('2026-05-13T00:00:00.000Z').toISOString(),
            status: 'new',
          }
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(saved).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Valid email required.' })
  })

  test('demo route saves normalized lead payloads and keeps background integrations optional', async () => {
    let savedEmail = ''
    let savedUtm: Record<string, string> | undefined
    const res = await handleDemoRoute(
      '/api/demo',
      new Request('http://nxflo.local/api/demo', {
        method: 'POST',
        body: JSON.stringify({
          email: ' Lead@Example.COM ',
          name: 'Ada Lovelace',
          company: 'Analytical Engines LLC',
          utm_source: 'launch',
          ignored: 'value',
        }),
        headers: {
          'content-type': 'application/json',
          referer: 'https://nxflo.io/',
          'user-agent': 'route-contract-test',
        },
      }),
      demoDeps({
        saveDemoLead: async input => {
          savedEmail = input.email
          savedUtm = input.utm
          return {
            ...input,
            id: 123,
            createdAt: new Date('2026-05-13T00:00:00.000Z').toISOString(),
            status: 'new',
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true })
    expect(savedEmail).toBe('lead@example.com')
    expect(savedUtm).toEqual({ utm_source: 'launch' })
  })

  test('public form route mirrors phone-only website leads into CRM intake', async () => {
    const tasks: Promise<void>[] = []
    const upserts: Array<{ client: string; source: string; sourceId: string; phone: string | null }> = []
    const mirrored: Array<{ sourceId: string; phone: string | null }> = []
    const pushed: Array<{ client: string; sourceId: string; message: string }> = []
    let demoSaved = false
    const res = await handleDemoRoute(
      '/api/forms/lead',
      new Request('http://nxflo.local/api/forms/lead', {
        method: 'POST',
        body: JSON.stringify({
          submission_id: 'landing-form-1',
          name: 'Grace Hopper',
          phone: '314-555-0123',
          company: 'Flow Ops',
          message: 'Need automation help.',
          utm_source: 'campaign',
        }),
        headers: {
          'content-type': 'application/json',
          referer: 'https://nxflo.io/contact',
        },
      }),
      demoDeps({
        saveDemoLead: async input => {
          demoSaved = true
          return {
            ...input,
            id: 1,
            createdAt: new Date('2026-05-13T00:00:00.000Z').toISOString(),
            status: 'new',
          }
        },
        upsertLeadDisposition: async input => {
          upserts.push({
            client: input.client,
            source: input.source,
            sourceId: input.sourceId,
            phone: input.phone,
          })
          return {
            ...leadDispositionRow(),
            client: input.client,
            source: input.source,
            sourceId: input.sourceId,
            contactName: input.contactName,
            phone: input.phone,
            company: input.company,
          }
        },
        upsertCrmFromLeadDisposition: async row => {
          mirrored.push({ sourceId: row.sourceId, phone: row.phone })
          return {}
        },
        broadcastToClient: (client, msg) => {
          if (msg.type === 'crm_lead_created') {
            pushed.push({ client, sourceId: msg.lead.sourceId, message: msg.message })
          }
          return 1
        },
        runBackgroundTask: task => {
          tasks.push(task)
        },
      }),
    )
    await Promise.all(tasks)

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true })
    expect(demoSaved).toBe(false)
    expect(upserts).toEqual([
      {
        client: 'nxflo',
        source: 'website_form',
        sourceId: 'nxflo_site:landing-form-1',
        phone: '314-555-0123',
      },
    ])
    expect(mirrored).toEqual([
      {
        sourceId: 'nxflo_site:landing-form-1',
        phone: '314-555-0123',
      },
    ])
    expect(pushed).toEqual([
      {
        client: 'nxflo',
        sourceId: 'nxflo_site:landing-form-1',
        message: 'Grace Hopper from Flow Ops',
      },
    ])
  })

  test('public form route mirrors leads into the requested workspace CRM', async () => {
    const tasks: Promise<void>[] = []
    const upserts: Array<{ client: string; sourceId: string | undefined }> = []
    const capiStatusClients: string[] = []
    const pushed: Array<{ client: string; sourceId: string }> = []
    const res = await handleDemoRoute(
      '/api/forms/lead',
      new Request('http://nxflo.local/api/forms/lead', {
        method: 'POST',
        body: JSON.stringify({
          workspace_client: ' Client A ',
          source_id_prefix: 'client_a_site',
          submission_id: 'landing-form-2',
          name: 'Katherine Johnson',
          email: 'kat@example.com',
          company: 'Orbital Ops',
        }),
        headers: {
          'content-type': 'application/json',
          referer: 'https://client.example/contact',
        },
      }),
      demoDeps({
        getMetaCAPIStatus: async client => {
          capiStatusClients.push(client)
          return { connected: false }
        },
        upsertLeadDisposition: async input => {
          upserts.push({ client: input.client, sourceId: input.sourceId })
          return {
            ...leadDispositionRow(),
            client: input.client,
            source: input.source,
            sourceId: input.sourceId,
            contactName: input.contactName,
            email: input.email,
            company: input.company,
          }
        },
        upsertCrmFromLeadDisposition: async () => ({}),
        broadcastToClient: (client, msg) => {
          if (msg.type === 'crm_lead_created') {
            pushed.push({ client, sourceId: msg.lead.sourceId })
          }
          return 1
        },
        runBackgroundTask: task => {
          tasks.push(task)
        },
      }),
    )
    await Promise.all(tasks)

    expect(res?.status).toBe(200)
    expect(upserts).toEqual([{ client: 'client-a', sourceId: 'client_a_site:landing-form-2' }])
    expect(pushed).toEqual([{ client: 'client-a', sourceId: 'client_a_site:landing-form-2' }])
    expect(capiStatusClients).toEqual(['client-a'])
  })

  test('demo route dispatches Meta CAPI and email notifications after lead persistence', async () => {
    const tasks: Promise<void>[] = []
    const capiEvents: Array<{ client: string; eventName: string; eventId?: string; userData: Record<string, unknown>; customData: Record<string, unknown> }> = []
    const capiLogs: Array<{ event: string; details?: Record<string, unknown> }> = []
    const renderedInputs: Array<{ leadId?: number; email: string; name?: string; source?: string }> = []
    const emails: Array<{ to?: string; subject?: string; replyTo?: string }> = []
    const res = await handleDemoRoute(
      '/api/demo',
      new Request('http://nxflo.local/api/demo', {
        method: 'POST',
        body: JSON.stringify({
          workspace_client: 'Client A',
          email: ' Lead@Example.COM ',
          name: 'Ada Lovelace',
          phone: '314-555-0100',
          company: 'Analytical Engines LLC',
          role: 'Founder',
          spend: '$10k',
          utm_source: 'launch',
          fbp: 'fbp-value',
          fbc: 'fbc-value',
        }),
        headers: {
          'content-type': 'application/json',
          referer: 'https://nxflo.io/demo',
          'user-agent': 'route-contract-test',
        },
      }),
      demoDeps({
        requestIp: () => '198.51.100.8',
        getMetaCAPIStatus: async () => ({ connected: true, pixelId: 'pixel-1' }),
        sendMetaCAPIEvent: async (client, params) => {
          capiEvents.push({
            client,
            eventName: params.eventName,
            eventId: params.eventId,
            userData: params.userData ?? {},
            customData: params.customData ?? {},
          })
          return { success: true, eventsReceived: 1, fbTraceId: 'trace-1' }
        },
        logEvent: (_level, event, details) => {
          if (event.startsWith('demo_lead_capi_')) capiLogs.push({ event, details })
        },
        isEmailEnabled: () => true,
        renderLeadNotificationEmail: input => {
          renderedInputs.push({
            leadId: input.leadId,
            email: input.email,
            name: input.name,
            source: input.source,
          })
          return { subject: 'New lead from Ada', html: '<p>Ada</p>', text: 'Ada' }
        },
        sendEmail: async message => {
          emails.push({
            to: message.to,
            subject: message.subject,
            replyTo: message.replyTo,
          })
          return { ok: true, id: 'email-id' }
        },
        runBackgroundTask: task => {
          tasks.push(task)
        },
      }),
    )
    await Promise.all(tasks)

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true })
    expect(capiEvents).toEqual([
      {
        client: 'client-a',
        eventName: 'Lead',
        eventId: 'demo_lead_42',
        userData: {
          email: 'lead@example.com',
          phone: '314-555-0100',
          firstName: 'Ada',
          lastName: 'Lovelace',
          externalId: 'lead@example.com',
          clientIpAddress: '198.51.100.8',
          clientUserAgent: 'route-contract-test',
          fbp: 'fbp-value',
          fbc: 'fbc-value',
        },
        customData: {
          client: 'client-a',
          lead_source: 'launch',
          source_id_prefix: 'client-a_site',
          landing_page: 'https://nxflo.io/demo',
          company: 'Analytical Engines LLC',
          role: 'Founder',
          spend: '$10k',
        },
      },
    ])
    expect(capiLogs).toEqual([
      {
        event: 'demo_lead_capi_sent',
        details: {
          client: 'client-a',
          email: 'lead@example.com',
          sourceId: 'client-a_site:demo_lead_42',
          eventId: 'demo_lead_42',
          eventsReceived: 1,
          fbTraceId: 'trace-1',
        },
      },
    ])
    expect(renderedInputs).toEqual([
      {
        leadId: 42,
        email: 'lead@example.com',
        name: 'Ada Lovelace',
        source: 'launch',
      },
    ])
    expect(emails).toEqual([
      {
        to: 'ops@example.com',
        subject: 'New lead from Ada',
        replyTo: 'lead@example.com',
      },
    ])
  })

  test('demo route rate limit short-circuits before request parsing', async () => {
    const res = await handleDemoRoute(
      '/api/demo',
      new Request('http://nxflo.local/api/demo', {
        method: 'POST',
        body: '{broken',
        headers: { 'content-type': 'application/json' },
      }),
      demoDeps({ isRateLimited: () => true }),
    )

    expect(res?.status).toBe(429)
    expect(await json(res!)).toEqual({ error: 'Too many requests. Try again shortly.' })
  })

  test('auth exchange preserves missing token validation contract', async () => {
    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps(),
    )

    expect(res?.status).toBe(400)
    expect(await json(res!)).toEqual({ error: 'inviteToken, seatInviteToken, or workspaceToken required' })
  })

  test('auth exchange consumes invite tokens and issues seeded session', async () => {
    const seededWorkspace = {
      ...workspace('owner'),
      client: 'invited-client',
      email: 'invited@nxflo.local',
    }
    let consumedInvite = ''
    let validatedLegacy = false

    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({
          inviteToken: ' invite-token ',
          workspaceToken: 'legacy-token',
        }),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps({
        consumeWorkspaceInvite: async token => {
          consumedInvite = token
          return seededWorkspace
        },
        validateToken: async () => {
          validatedLegacy = true
          return null
        },
        issueWorkspaceSession: async workspace => ({
          accessToken: 'invite-access',
          refreshToken: 'invite-refresh',
          accessTokenExpiresInMs: 30_000,
          refreshTokenExpiresInMs: 60_000,
          sessionId: `session-${workspace.client}`,
        }),
        buildSessionAuthHttpResponse: (_req, session, workspaceRecord) => sendJson({
          client: workspaceRecord.client,
          sessionId: session.sessionId,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(consumedInvite).toBe('invite-token')
    expect(validatedLegacy).toBe(false)
    expect(await json(res!)).toEqual({
      client: 'invited-client',
      sessionId: 'session-invited-client',
    })
  })

  test('auth exchange consumes seat invite token with password and issues user session', async () => {
    const seededWorkspace = {
      ...workspace('operator'),
      client: 'seat-client',
      email: 'seat@nxflo.local',
    }
    let consumedSeatInvite: { token: string; password: string } | undefined
    let sessionOptions: unknown

    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({
          seatInviteToken: ' seat-invite-token ',
          password: 'long-enough-password',
        }),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps({
        consumeSeatInvite: async (token, password) => {
          consumedSeatInvite = { token, password }
          return {
            workspace: seededWorkspace,
            user: {
              id: 'seat-user',
              workspaceToken: seededWorkspace.token,
              client: seededWorkspace.client,
              email: 'seat@nxflo.local',
              role: 'operator',
              status: 'active',
              createdAt: '2026-05-13T00:00:00.000Z',
              updatedAt: '2026-05-13T00:00:00.000Z',
            },
          }
        },
        issueWorkspaceSession: async (_workspace, options) => {
          sessionOptions = options
          return {
            accessToken: 'seat-access',
            refreshToken: 'seat-refresh',
            accessTokenExpiresInMs: 30_000,
            refreshTokenExpiresInMs: 60_000,
            sessionId: 'session-seat',
          }
        },
        buildSessionAuthHttpResponse: (_req, session, workspaceRecord) => sendJson({
          client: workspaceRecord.client,
          role: workspaceRecord.role,
          sessionId: session.sessionId,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(consumedSeatInvite).toEqual({
      token: 'seat-invite-token',
      password: 'long-enough-password',
    })
    expect(sessionOptions).toMatchObject({ user: { id: 'seat-user' } })
    expect(await json(res!)).toEqual({
      client: 'seat-client',
      role: 'operator',
      sessionId: 'session-seat',
    })
  })

  test('auth exchange rejects short seat invite password before consuming invite', async () => {
    let consumed = false
    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({
          seatInviteToken: 'seat-invite-token',
          password: 'short',
        }),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps({
        consumeSeatInvite: async () => {
          consumed = true
          return null
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(consumed).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Password must be at least 12 characters.' })
  })

  test('auth exchange preserves legacy workspace-token fallback when enabled', async () => {
    const seededWorkspace = {
      ...workspace('owner'),
      client: 'legacy-client',
      email: 'legacy@nxflo.local',
    }
    let validatedToken = ''

    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({ workspaceToken: ' legacy-token ' }),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps({
        validateToken: async token => {
          validatedToken = token
          return seededWorkspace
        },
        buildSessionAuthHttpResponse: (_req, session, workspaceRecord) => sendJson({
          client: workspaceRecord.client,
          sessionId: session.sessionId,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(validatedToken).toBe('legacy-token')
    expect(await json(res!)).toEqual({
      client: 'legacy-client',
      sessionId: 'session-legacy-client',
    })
  })

  test('auth exchange blocks legacy workspace-token fallback when disabled', async () => {
    let validatedLegacy = false

    const res = await handleAuthRoute(
      '/api/auth/exchange',
      new Request('http://nxflo.local/api/auth/exchange', {
        method: 'POST',
        body: JSON.stringify({ workspaceToken: 'legacy-token' }),
      }),
      new URL('http://nxflo.local/api/auth/exchange'),
      authDeps({
        isLegacyWorkspaceTokenExchangeEnabled: () => false,
        validateToken: async () => {
          validatedLegacy = true
          return workspace('owner')
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(validatedLegacy).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('auth signup preserves CORS preflight contract', async () => {
    const res = await handleAuthRoute(
      '/api/auth/signup',
      new Request('http://nxflo.local/api/auth/signup', { method: 'OPTIONS' }),
      new URL('http://nxflo.local/api/auth/signup'),
      authDeps(),
    )

    expect(res?.status).toBe(204)
  })

  test('WordPress integration routes preserve unauthorized contract', async () => {
    const res = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/status',
      new Request('http://nxflo.local/api/integrations/wordpress/status'),
      new URL('http://nxflo.local/api/integrations/wordpress/status'),
      wordpressDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('WordPress integration mutations preserve CSRF failure contract before storage work', async () => {
    const res = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/connect',
      new Request('http://nxflo.local/api/integrations/wordpress/connect', {
        method: 'POST',
        body: JSON.stringify({
          base_url: 'https://example.com',
          username: 'editor',
          app_password: 'secret',
        }),
      }),
      new URL('http://nxflo.local/api/integrations/wordpress/connect'),
      wordpressDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('WordPress status returns connected account details from provider status', async () => {
    const res = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/status',
      new Request('http://nxflo.local/api/integrations/wordpress/status'),
      new URL('http://nxflo.local/api/integrations/wordpress/status'),
      wordpressDeps({
        getConnectionStatus: async () => ({
          connected: true,
          siteName: 'Example Editorial',
          baseUrl: 'https://example.com',
          username: 'editor',
          userCapabilities: { edit_pages: true, manage_options: false },
          connectedAt: '2026-05-13T00:00:00.000Z',
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      connected: true,
      account: 'Example Editorial',
      baseUrl: 'https://example.com',
      username: 'editor',
      capabilities: { edit_pages: true, manage_options: false },
      connectedAt: '2026-05-13T00:00:00.000Z',
    })
  })

  test('WordPress connect saves normalized credentials and audits success', async () => {
    const saved: Array<{ client: string; baseUrl: string; username: string; scopes?: string[] }> = []
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []
    const res = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/connect',
      new Request('http://nxflo.local/api/integrations/wordpress/connect', {
        method: 'POST',
        body: JSON.stringify({
          base_url: 'https://example.com/',
          username: 'editor',
          app_password: 'secret',
        }),
      }),
      new URL('http://nxflo.local/api/integrations/wordpress/connect'),
      wordpressDeps({
        saveCredentials: async (client, creds) => {
          saved.push({
            client,
            baseUrl: creds.base_url,
            username: creds.username,
            scopes: creds.scopes,
          })
        },
        getConnectionStatus: async () => ({
          connected: true,
          siteName: 'Example Editorial',
          baseUrl: 'https://example.com',
        }),
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(saved).toEqual([
      {
        client: 'client-owner',
        baseUrl: 'https://example.com',
        username: 'editor',
        scopes: ['read', 'write'],
      },
    ])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'wordpress',
        action: 'connect.succeeded',
        payload: {
          account: 'Example Editorial',
          baseUrl: 'https://example.com',
        },
      },
    ])
    expect(await json(res!)).toEqual({ connected: true, account: 'Example Editorial' })
  })

  test('WordPress pages and audit success paths preserve provider response shapes', async () => {
    const pageQueries: Array<{ client: string; type?: string; perPage?: number }> = []
    const auditQueries: Array<{ client: string; maxUrls?: number }> = []
    const deps = wordpressDeps({
      listPages: async (client, opts) => {
        pageQueries.push({ client, type: opts.type, perPage: opts.perPage })
        return [
          {
            id: 10,
            slug: 'hello-world',
            link: 'https://example.com/hello-world',
            title: 'Hello World',
            status: 'publish',
            type: 'post',
          },
        ]
      },
      auditSchema: async (client, opts) => {
        auditQueries.push({ client, maxUrls: opts.maxUrls })
        const row = {
          url: 'https://example.com/hello-world',
          status: 200,
          faqPageCount: 1,
          howToCount: 0,
          productCount: 0,
          articleCount: 1,
          jsonLdBlocks: 2,
        }
        return { rows: [row], duplicates: [row], scanned: 4 }
      },
    })

    const pagesRes = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/pages',
      new Request('http://nxflo.local/api/integrations/wordpress/pages?type=posts&perPage=2'),
      new URL('http://nxflo.local/api/integrations/wordpress/pages?type=posts&perPage=2'),
      deps,
    )
    const auditRes = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/audit',
      new Request('http://nxflo.local/api/integrations/wordpress/audit?maxUrls=4'),
      new URL('http://nxflo.local/api/integrations/wordpress/audit?maxUrls=4'),
      deps,
    )

    expect(pagesRes?.status).toBe(200)
    expect(auditRes?.status).toBe(200)
    expect(pageQueries).toEqual([{ client: 'client-owner', type: 'posts', perPage: 2 }])
    expect(auditQueries).toEqual([{ client: 'client-owner', maxUrls: 4 }])
    expect(await json(pagesRes!)).toEqual({
      pages: [
        {
          id: 10,
          slug: 'hello-world',
          link: 'https://example.com/hello-world',
          title: 'Hello World',
          status: 'publish',
          type: 'post',
        },
      ],
    })
    expect(await json(auditRes!)).toEqual({
      scanned: 4,
      duplicates: [
        {
          url: 'https://example.com/hello-world',
          status: 200,
          faqPageCount: 1,
          howToCount: 0,
          productCount: 0,
          articleCount: 1,
          jsonLdBlocks: 2,
        },
      ],
      totalRows: 1,
    })
  })

  test('WordPress disconnect deletes credentials and audits removal', async () => {
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []
    const res = await handleWordPressIntegrationRoute(
      '/api/integrations/wordpress/disconnect',
      new Request('http://nxflo.local/api/integrations/wordpress/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/wordpress/disconnect'),
      wordpressDeps({
        deleteCredentials: async client => client === 'client-owner',
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'wordpress',
        action: 'disconnect',
        payload: { removed: true },
      },
    ])
    expect(await json(res!)).toEqual({ disconnected: true })
  })

  test('AdSense integration routes preserve unauthorized contract', async () => {
    const res = await handleGoogleAdSenseIntegrationRoute(
      '/api/integrations/google/adsense/status',
      new Request('http://nxflo.local/api/integrations/google/adsense/status'),
      new URL('http://nxflo.local/api/integrations/google/adsense/status'),
      googleAdSenseDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('ADCP integration routes preserve unauthorized contract', async () => {
    const res = await handleAdcpIntegrationRoute(
      '/api/integrations/adcp/status',
      new Request('http://nxflo.local/api/integrations/adcp/status'),
      new URL('http://nxflo.local/api/integrations/adcp/status'),
      adcpDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('ADCP integration mutations preserve CSRF failure before config work', async () => {
    const res = await handleAdcpIntegrationRoute(
      '/api/integrations/adcp/disconnect',
      new Request('http://nxflo.local/api/integrations/adcp/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/adcp/disconnect'),
      adcpDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('factory-backed ad platform routes preserve unauthorized contract', async () => {
    const res = await handleAdPlatformIntegrationRoute(
      '/api/integrations/tiktok/status',
      new Request('http://nxflo.local/api/integrations/tiktok/status'),
      new URL('http://nxflo.local/api/integrations/tiktok/status'),
      adPlatformDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('factory-backed ad platform disconnect preserves CSRF failure before provider work', async () => {
    const res = await handleAdPlatformIntegrationRoute(
      '/api/integrations/snapchat/disconnect',
      new Request('http://nxflo.local/api/integrations/snapchat/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/snapchat/disconnect'),
      adPlatformDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('factory-backed ad platform connect redirects to provider auth with issued state', async () => {
    const issued: Array<{ client: string; returnTo: string; apps: string[]; flow: string }> = []
    const audits: Array<{ client: string; platform: string; action: string; actor?: string; payload?: Record<string, unknown> }> = []
    const res = await handleAdPlatformIntegrationRoute(
      '/api/integrations/tiktok/connect',
      new Request('http://nxflo.local/api/integrations/tiktok/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings%3Ftab%3Dintegrations'),
      new URL('http://nxflo.local/api/integrations/tiktok/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings%3Ftab%3Dintegrations'),
      adPlatformDeps({
        platformDefs: [adPlatformDef()],
        issueState: (client, returnTo, apps, flow) => {
          issued.push({ client, returnTo, apps, flow })
          return 'state-tiktok'
        },
        logIntegrationAudit: (client, platform, action, payload, actor) => {
          audits.push({ client, platform, action, payload, actor })
        },
      }),
    )

    const location = new URL(res!.headers.get('location')!)
    expect(res?.status).toBe(302)
    expect(location.origin + location.pathname).toBe('https://ads.example/tiktok/oauth')
    expect(location.searchParams.get('state')).toBe('state-tiktok')
    expect(location.searchParams.get('redirect_uri')).toBe('http://nxflo.local/api/integrations/tiktok/callback')
    expect(issued).toEqual([
      {
        client: 'client-owner',
        returnTo: 'http://nxflo.local/settings?tab=integrations',
        apps: ['tiktok'],
        flow: 'ad_platform_tiktok',
      },
    ])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'tiktok',
        action: 'connect.initiated',
        actor: 'workspace_user',
        payload: { platform: 'tiktok', label: 'TikTok Ads' },
      },
    ])
  })

  test('factory-backed ad platform callback exchanges code and redirects to connected return target', async () => {
    const exchanges: Array<{ client: string; code: string; redirectUri: string }> = []
    const audits: Array<{ client: string; platform: string; action: string; actor?: string; payload?: Record<string, unknown> }> = []
    const res = await handleAdPlatformIntegrationRoute(
      '/api/integrations/tiktok/callback',
      new Request('http://nxflo.local/api/integrations/tiktok/callback?state=state-tiktok&auth_code=oauth-code'),
      new URL('http://nxflo.local/api/integrations/tiktok/callback?state=state-tiktok&auth_code=oauth-code'),
      adPlatformDeps({
        platformDefs: [
          adPlatformDef({
            exchangeCode: async (client, code, redirectUri) => {
              exchanges.push({ client, code, redirectUri })
              return { connected: true }
            },
          }),
        ],
        consumeState: (state, flow) => {
          if (state !== 'state-tiktok' || flow !== 'ad_platform_tiktok') return null
          return { client: 'client-owner', returnTo: 'http://nxflo.local/settings?tab=integrations' }
        },
        withRedirectParams: withParams,
        logIntegrationAudit: (client, platform, action, payload, actor) => {
          audits.push({ client, platform, action, payload, actor })
        },
      }),
    )

    expect(res?.status).toBe(302)
    expect(res?.headers.get('location')).toBe('http://nxflo.local/settings?tab=integrations&tiktok=connected')
    expect(exchanges).toEqual([
      {
        client: 'client-owner',
        code: 'oauth-code',
        redirectUri: 'http://nxflo.local/api/integrations/tiktok/callback',
      },
    ])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'tiktok',
        action: 'connect.succeeded',
        actor: 'oauth_callback',
        payload: { platform: 'tiktok', label: 'TikTok Ads' },
      },
    ])
  })

  test('factory-backed ad platform disconnect calls provider and audits success', async () => {
    const disconnects: string[] = []
    const audits: Array<{ client: string; platform: string; action: string; actor?: string; payload?: Record<string, unknown> }> = []
    const res = await handleAdPlatformIntegrationRoute(
      '/api/integrations/tiktok/disconnect',
      new Request('http://nxflo.local/api/integrations/tiktok/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/tiktok/disconnect'),
      adPlatformDeps({
        platformDefs: [
          adPlatformDef({
            disconnect: async client => {
              disconnects.push(client)
              return true
            },
          }),
        ],
        logIntegrationAudit: (client, platform, action, payload, actor) => {
          audits.push({ client, platform, action, payload, actor })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(disconnects).toEqual(['client-owner'])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'tiktok',
        action: 'disconnect',
        actor: 'workspace_user',
        payload: { platform: 'tiktok', label: 'TikTok Ads', ok: true },
      },
    ])
    expect(await json(res!)).toEqual({ ok: true })
  })

  test('Google Ads brief routes preserve unauthorized contract', async () => {
    const res = await handleGoogleAdsBriefRoute(
      '/api/integrations/google-ads/briefs',
      new Request('http://nxflo.local/api/integrations/google-ads/briefs'),
      new URL('http://nxflo.local/api/integrations/google-ads/briefs'),
      googleAdsBriefDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('Google Ads brief apply preserves CSRF failure before loading briefs', async () => {
    const res = await handleGoogleAdsBriefRoute(
      '/api/integrations/google-ads/briefs/brief_123/apply',
      new Request('http://nxflo.local/api/integrations/google-ads/briefs/brief_123/apply', {
        method: 'POST',
      }),
      new URL('http://nxflo.local/api/integrations/google-ads/briefs/brief_123/apply'),
      googleAdsBriefDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('Google Apps integration routes preserve unauthorized contract', async () => {
    const res = await handleGoogleAppsIntegrationRoute(
      '/api/integrations/google/apps/status',
      new Request('http://nxflo.local/api/integrations/google/apps/status'),
      new URL('http://nxflo.local/api/integrations/google/apps/status'),
      googleAppsDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('Google Apps integration mutations preserve CSRF failure contract before calendar work', async () => {
    const res = await handleGoogleAppsIntegrationRoute(
      '/api/integrations/google/calendar/events',
      new Request('http://nxflo.local/api/integrations/google/calendar/events', {
        method: 'POST',
        body: JSON.stringify({ summary: 'Safety review' }),
      }),
      new URL('http://nxflo.local/api/integrations/google/calendar/events'),
      googleAppsDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('Google Apps connect request returns auth URL and signed redirect link', async () => {
    let stateInput: { client: string; returnTo: string | undefined; apps: string[] } | undefined
    let ticketInput: { client: string; returnTo: string | undefined; apps: string[] } | undefined

    const res = await handleGoogleAppsIntegrationRoute(
      '/api/integrations/google/apps/connect',
      new Request('http://nxflo.local/api/integrations/google/apps/connect', {
        method: 'POST',
        body: JSON.stringify({
          returnTo: 'http://nxflo.local/settings?tab=integrations',
          apps: ['calendar', 'sheets'],
        }),
      }),
      new URL('http://nxflo.local/api/integrations/google/apps/connect'),
      googleAppsDeps({
        issueState: (client, returnTo, apps) => {
          stateInput = { client, returnTo, apps }
          return 'state-google-apps'
        },
        issueConnectTicket: (client, returnTo, apps) => {
          ticketInput = { client, returnTo, apps }
          return 'ticket-google-apps'
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(stateInput).toEqual({
      client: 'client-owner',
      returnTo: 'http://nxflo.local/settings?tab=integrations',
      apps: ['calendar', 'sheets'],
    })
    expect(ticketInput).toEqual(stateInput)
    const body = await json<{
      authUrl: string
      redirectLink: string
      returnTo: string
      apps: string[]
    }>(res!)
    const authUrl = new URL(body.authUrl)
    expect(authUrl.origin).toBe('https://accounts.example')
    expect(authUrl.searchParams.get('state')).toBe('state-google-apps')
    expect(authUrl.searchParams.get('redirect_uri')).toBe('http://nxflo.local/api/integrations/google/calendar/callback')
    expect(authUrl.searchParams.get('apps')).toBe('calendar,sheets')
    expect(body.redirectLink).toBe('http://nxflo.local/api/integrations/google/apps/connect?ticket=ticket-google-apps')
    expect(body.returnTo).toBe('http://nxflo.local/settings?tab=integrations')
    expect(body.apps).toEqual(['calendar', 'sheets'])
  })

  test('Google Apps callback exchanges code and redirects to connected return target', async () => {
    let exchangeInput: { client: string; code: string; redirectUri: string; apps: unknown } | undefined
    let auditClient = ''

    const res = await handleGoogleAppsIntegrationRoute(
      '/api/integrations/google/apps/callback',
      new Request('http://nxflo.local/api/integrations/google/apps/callback?state=state-google-apps&code=oauth-code'),
      new URL('http://nxflo.local/api/integrations/google/apps/callback?state=state-google-apps&code=oauth-code'),
      googleAppsDeps({
        consumeState: state => (
          state === 'state-google-apps'
            ? {
                client: 'client-owner',
                returnTo: 'http://nxflo.local/settings?tab=integrations',
                apps: ['calendar', 'sheets'],
              }
            : null
        ),
        exchangeGoogleCalendarCode: async (client, code, redirectUri, opts) => {
          exchangeInput = { client, code, redirectUri, apps: opts?.requestedApps }
          return {
            connected: true,
            email: 'owner@example.com',
            hasRefreshToken: true,
          }
        },
        appendCalendarAuditEvent: async client => {
          auditClient = client
        },
        withRedirectParams: (target, params) => `${target}&${new URLSearchParams(params)}`,
      }),
    )

    expect(res?.status).toBe(302)
    expect(exchangeInput).toEqual({
      client: 'client-owner',
      code: 'oauth-code',
      redirectUri: 'http://nxflo.local/api/integrations/google/calendar/callback',
      apps: ['calendar', 'sheets'],
    })
    expect(auditClient).toBe('client-owner')
    expect(res?.headers.get('location')).toBe('http://nxflo.local/settings?tab=integrations&gcal=connected')
  })

  test('Google Cloud integration routes preserve unauthorized contract', async () => {
    const res = await handleGoogleCloudIntegrationRoute(
      '/api/integrations/google/cloud/status',
      new Request('http://nxflo.local/api/integrations/google/cloud/status'),
      new URL('http://nxflo.local/api/integrations/google/cloud/status'),
      googleCloudDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('Google Cloud integration mutations preserve CSRF failure contract before cloud work', async () => {
    const res = await handleGoogleCloudIntegrationRoute(
      '/api/integrations/google/cloud/bootstrap',
      new Request('http://nxflo.local/api/integrations/google/cloud/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ projectId: 'client-prod' }),
      }),
      new URL('http://nxflo.local/api/integrations/google/cloud/bootstrap'),
      googleCloudDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('Google Cloud connect redirects to provider auth with issued state', async () => {
    let stateInput: { client: string; returnTo: string | undefined; apps: string[]; flow?: string } | undefined

    const res = await handleGoogleCloudIntegrationRoute(
      '/api/integrations/google/cloud/connect',
      new Request('http://nxflo.local/api/integrations/google/cloud/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings'),
      new URL('http://nxflo.local/api/integrations/google/cloud/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings'),
      googleCloudDeps({
        issueState: (client, returnTo, apps, flow) => {
          stateInput = { client, returnTo, apps, flow }
          return 'state-google-cloud'
        },
      }),
    )

    expect(res?.status).toBe(302)
    expect(stateInput).toEqual({
      client: 'client-owner',
      returnTo: 'http://nxflo.local/settings',
      apps: ['cloud'],
      flow: 'google_cloud',
    })
    const location = new URL(res?.headers.get('location') ?? '')
    expect(location.origin).toBe('https://accounts.example')
    expect(location.searchParams.get('state')).toBe('state-google-cloud')
    expect(location.searchParams.get('redirect_uri')).toBe('http://nxflo.local/api/integrations/google/cloud/callback')
  })

  test('Google Cloud callback exchanges code and redirects to connected return target', async () => {
    let exchangeInput: { client: string; code: string; redirectUri: string } | undefined

    const res = await handleGoogleCloudIntegrationRoute(
      '/api/integrations/google/cloud/callback',
      new Request('http://nxflo.local/api/integrations/google/cloud/callback?state=state-google-cloud&code=cloud-code'),
      new URL('http://nxflo.local/api/integrations/google/cloud/callback?state=state-google-cloud&code=cloud-code'),
      googleCloudDeps({
        consumeState: (state, flow) => (
          state === 'state-google-cloud' && flow === 'google_cloud'
            ? {
                client: 'client-owner',
                returnTo: 'http://nxflo.local/settings?tab=integrations',
                apps: ['cloud'],
              }
            : null
        ),
        exchangeGoogleCloudCode: async (client, code, redirectUri) => {
          exchangeInput = { client, code, redirectUri }
          return {
            connected: true,
            email: 'owner@example.com',
            hasRefreshToken: true,
            grantedScopes: ['https://www.googleapis.com/auth/cloud-platform'],
          }
        },
        withRedirectParams: (target, params) => `${target}&${new URLSearchParams(params)}`,
      }),
    )

    expect(res?.status).toBe(302)
    expect(exchangeInput).toEqual({
      client: 'client-owner',
      code: 'cloud-code',
      redirectUri: 'http://nxflo.local/api/integrations/google/cloud/callback',
    })
    expect(res?.headers.get('location')).toBe('http://nxflo.local/settings?tab=integrations&gcloud=connected')
  })

  test('Meta Pages custom routes preserve unauthorized contract', async () => {
    const res = await handleMetaPagesCustomRoute(
      '/api/integrations/meta-pages/active-page',
      new Request('http://nxflo.local/api/integrations/meta-pages/active-page', { method: 'POST' }),
      metaPagesCustomDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('Meta Pages custom mutations preserve CSRF failure before provider work', async () => {
    const res = await handleMetaPagesCustomRoute(
      '/api/integrations/meta-pages/publish',
      new Request('http://nxflo.local/api/integrations/meta-pages/publish', {
        method: 'POST',
        body: JSON.stringify({
          imageUrl: 'https://cdn.example.com/post.png',
          caption: 'Launch',
          targets: ['facebook'],
        }),
      }),
      metaPagesCustomDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('Meta Pages active page saves selected page and returns provider status', async () => {
    const selections: Array<{ client: string; pageId: string }> = []
    const res = await handleMetaPagesCustomRoute(
      '/api/integrations/meta-pages/active-page',
      new Request('http://nxflo.local/api/integrations/meta-pages/active-page', {
        method: 'POST',
        body: JSON.stringify({ pageId: ' page-123 ' }),
      }),
      metaPagesCustomDeps({
        setActivePageId: async (client, pageId) => {
          selections.push({ client, pageId })
          return {
            connected: true,
            userId: 'user-1',
            userName: 'Owner',
            activePageId: pageId,
            pages: [
              {
                pageId,
                pageName: 'Main Page',
                category: 'Local business',
                igUserId: 'ig-1',
                igUsername: 'mainpage',
              },
            ],
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(selections).toEqual([{ client: 'client-owner', pageId: 'page-123' }])
    expect(await json(res!)).toEqual({
      connected: true,
      userId: 'user-1',
      userName: 'Owner',
      activePageId: 'page-123',
      pages: [
        {
          pageId: 'page-123',
          pageName: 'Main Page',
          category: 'Local business',
          igUserId: 'ig-1',
          igUsername: 'mainpage',
        },
      ],
    })
  })

  test('Meta Pages publish trims payload and returns provider results', async () => {
    const publishes: Array<{ client: string; imageUrl: string; caption: string; targets: string[] }> = []
    const res = await handleMetaPagesCustomRoute(
      '/api/integrations/meta-pages/publish',
      new Request('http://nxflo.local/api/integrations/meta-pages/publish', {
        method: 'POST',
        body: JSON.stringify({
          imageUrl: ' https://cdn.example.com/post.png ',
          caption: ' Launch copy ',
          targets: ['facebook', 'linkedin', 'instagram'],
        }),
      }),
      metaPagesCustomDeps({
        publishContent: async (client, input) => {
          publishes.push({
            client,
            imageUrl: input.imageUrl,
            caption: input.caption,
            targets: input.targets,
          })
          return [
            { target: 'facebook', id: 'fb-post-1', permalink: 'https://facebook.com/fb-post-1' },
            { target: 'instagram', id: 'ig-post-1', permalink: 'https://instagram.com/p/ig-post-1' },
          ]
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(publishes).toEqual([
      {
        client: 'client-owner',
        imageUrl: 'https://cdn.example.com/post.png',
        caption: 'Launch copy',
        targets: ['facebook', 'instagram'],
      },
    ])
    expect(await json(res!)).toEqual({
      ok: true,
      results: [
        { target: 'facebook', id: 'fb-post-1', permalink: 'https://facebook.com/fb-post-1' },
        { target: 'instagram', id: 'ig-post-1', permalink: 'https://instagram.com/p/ig-post-1' },
      ],
    })
  })

  test('Meta Ads routes preserve unauthorized contract', async () => {
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/status',
      new Request('http://nxflo.local/api/integrations/meta/status'),
      new URL('http://nxflo.local/api/integrations/meta/status'),
      metaAdsDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('Meta Ads mutations preserve CSRF failure before provider work', async () => {
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/disconnect',
      new Request('http://nxflo.local/api/integrations/meta/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/meta/disconnect'),
      metaAdsDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'Missing CSRF header.',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Missing CSRF header.' })
  })

  test('Meta Ads status returns provider connection details', async () => {
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/status',
      new Request('http://nxflo.local/api/integrations/meta/status'),
      new URL('http://nxflo.local/api/integrations/meta/status'),
      metaAdsDeps({
        getConnectionStatus: async () => ({
          connected: true,
          configured: true,
          appId: '1234567890123456',
          adAccountId: 'act_123',
          graphApiVersion: 'v19.0',
          techProviderTokenConfigured: true,
          userId: 'user-1',
          userName: 'Owner',
          email: 'owner@example.com',
          adAccounts: [
            { id: 'act_123', name: 'Main Account', currency: 'USD', status: 1 },
          ],
          connectedAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z',
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      connected: true,
      configured: true,
      appId: '1234567890123456',
      adAccountId: 'act_123',
      graphApiVersion: 'v19.0',
      techProviderTokenConfigured: true,
      userId: 'user-1',
      userName: 'Owner',
      email: 'owner@example.com',
      adAccounts: [
        { id: 'act_123', name: 'Main Account', currency: 'USD', status: 1 },
      ],
      connectedAt: '2026-05-13T00:00:00.000Z',
      updatedAt: '2026-05-13T00:00:00.000Z',
    })
  })

  test('Meta Ads metrics selects requested account and normalizes insight numbers', async () => {
    const insightCalls: Array<{ client: string; adAccountId: string; datePreset?: string }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/metrics',
      new Request('http://nxflo.local/api/integrations/meta/metrics?adAccountId=456&datePreset=last_30d'),
      new URL('http://nxflo.local/api/integrations/meta/metrics?adAccountId=456&datePreset=last_30d'),
      metaAdsDeps({
        getConnectionStatus: async () => ({
          connected: true,
          adAccounts: [
            { id: 'act_123', name: 'Backup Account', currency: 'USD', status: 2 },
            { id: 'act_456', name: 'Main Account', currency: 'USD', status: 1 },
          ],
        }),
        getAdAccountInsights: async (client, adAccountId, datePreset) => {
          insightCalls.push({ client, adAccountId, datePreset })
          return [{
            spend: '42.50',
            impressions: '1000',
            reach: '800',
            clicks: '30',
            ctr: '3.0',
            cpc: '1.41',
            cpm: '42.5',
            frequency: '1.25',
          }]
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(insightCalls).toEqual([
      { client: 'client-owner', adAccountId: 'act_456', datePreset: 'last_30d' },
    ])
    expect(await json(res!)).toEqual({
      connected: true,
      datePreset: 'last_30d',
      adAccount: { id: 'act_456', name: 'Main Account', currency: 'USD', status: 1 },
      metrics: {
        spend: 42.5,
        impressions: 1000,
        reach: 800,
        clicks: 30,
        ctr: 3,
        cpc: 1.41,
        cpm: 42.5,
        frequency: 1.25,
      },
    })
  })

  test('Meta Ads metrics falls back to stored preferred account', async () => {
    const insightCalls: Array<{ client: string; adAccountId: string; datePreset?: string }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/metrics',
      new Request('http://nxflo.local/api/integrations/meta/metrics'),
      new URL('http://nxflo.local/api/integrations/meta/metrics'),
      metaAdsDeps({
        getConnectionStatus: async () => ({
          connected: true,
          adAccountId: 'act_789',
          adAccounts: [
            { id: 'act_456', name: 'Active Account', currency: 'USD', status: 1 },
            { id: 'act_789', name: 'Preferred Account', currency: 'USD', status: 2 },
          ],
        }),
        getAdAccountInsights: async (client, adAccountId, datePreset) => {
          insightCalls.push({ client, adAccountId, datePreset })
          return [{ spend: '7.00' }]
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(insightCalls).toEqual([
      { client: 'client-owner', adAccountId: 'act_789', datePreset: 'last_7d' },
    ])
    expect((await json(res!)).adAccount).toEqual({
      id: 'act_789',
      name: 'Preferred Account',
      currency: 'USD',
      status: 2,
    })
  })

  test('Meta Ads settings update persists preferred ad account behind CSRF', async () => {
    const updates: Array<{ client: string; adAccountId: string }> = []
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/settings',
      new Request('http://nxflo.local/api/integrations/meta/settings', {
        method: 'PATCH',
        body: JSON.stringify({ adAccountId: '789' }),
      }),
      new URL('http://nxflo.local/api/integrations/meta/settings'),
      metaAdsDeps({
        setPreferredAdAccount: async (client, adAccountId) => {
          updates.push({ client, adAccountId })
          return {
            connected: true,
            adAccountId: 'act_789',
            adAccounts: [
              { id: 'act_789', name: 'Preferred Account', currency: 'USD', status: 1 },
            ],
          }
        },
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updates).toEqual([{ client: 'client-owner', adAccountId: '789' }])
    expect(audits).toEqual([{
      client: 'client-owner',
      platform: 'meta',
      action: 'settings.update',
      payload: { adAccountId: 'act_789' },
    }])
    expect(await json(res!)).toEqual({
      ok: true,
      adAccountId: 'act_789',
      status: {
        connected: true,
        adAccountId: 'act_789',
        adAccounts: [
          { id: 'act_789', name: 'Preferred Account', currency: 'USD', status: 1 },
        ],
      },
    })
  })

  test('Meta Ads connect redirects to provider auth with issued state', async () => {
    const issued: Array<{ client: string; returnTo: string | undefined; apps: string[]; flow?: string }> = []
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/connect',
      new Request('http://nxflo.local/api/integrations/meta/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings%3Ftab%3Dintegrations'),
      new URL('http://nxflo.local/api/integrations/meta/connect?returnTo=http%3A%2F%2Fnxflo.local%2Fsettings%3Ftab%3Dintegrations'),
      metaAdsDeps({
        issueState: (client, returnTo, apps, flow) => {
          issued.push({ client, returnTo, apps, flow })
          return 'state-meta'
        },
        getOAuthRedirectUri: publicUrl => `${publicUrl}/api/integrations/meta/callback`,
        getAuthUrl: (state, redirectUri) => {
          const params = new URLSearchParams({ state, redirect_uri: redirectUri })
          return `https://facebook.example/oauth?${params}`
        },
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    const location = new URL(res!.headers.get('location')!)
    expect(res?.status).toBe(302)
    expect(location.origin + location.pathname).toBe('https://facebook.example/oauth')
    expect(location.searchParams.get('state')).toBe('state-meta')
    expect(location.searchParams.get('redirect_uri')).toBe('http://nxflo.local/api/integrations/meta/callback')
    expect(issued).toEqual([
      {
        client: 'client-owner',
        returnTo: 'http://nxflo.local/settings?tab=integrations',
        apps: ['meta'],
        flow: 'meta_ads',
      },
    ])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'meta',
        action: 'connect.initiated',
        payload: undefined,
      },
    ])
  })

  test('Meta Ads callback exchanges code and redirects to connected return target', async () => {
    const exchanges: Array<{ client: string; code: string; redirectUri: string }> = []
    const audits: Array<{ client: string; platform: string; action: string; actor?: string; payload?: Record<string, unknown> }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/callback',
      new Request('http://nxflo.local/api/integrations/meta/callback?state=state-meta&code=oauth-code'),
      new URL('http://nxflo.local/api/integrations/meta/callback?state=state-meta&code=oauth-code'),
      metaAdsDeps({
        consumeState: (state, flow) => {
          if (state !== 'state-meta' || flow !== 'meta_ads') return null
          return { client: 'client-owner', returnTo: 'http://nxflo.local/settings?tab=integrations' }
        },
        getOAuthRedirectUri: publicUrl => `${publicUrl}/api/integrations/meta/callback`,
        exchangeCode: async (client, code, redirectUri) => {
          exchanges.push({ client, code, redirectUri })
          return { connected: true }
        },
        withRedirectParams: withParams,
        logIntegrationAudit: (client, platform, action, payload, actor) => {
          audits.push({ client, platform, action, payload, actor })
        },
      }),
    )

    expect(res?.status).toBe(302)
    expect(res?.headers.get('location')).toBe('http://nxflo.local/settings?tab=integrations&meta=connected')
    expect(exchanges).toEqual([
      {
        client: 'client-owner',
        code: 'oauth-code',
        redirectUri: 'http://nxflo.local/api/integrations/meta/callback',
      },
    ])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'meta',
        action: 'connect.succeeded',
        actor: 'oauth_callback',
        payload: {},
      },
    ])
  })

  test('Meta Ads campaign create requires confirmation and audits approved writes', async () => {
    const creates: Array<{ client: string; input: Record<string, unknown> }> = []
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []

    const missingConfirm = await handleMetaAdsRoute(
      '/api/integrations/meta/campaigns',
      new Request('http://nxflo.local/api/integrations/meta/campaigns', {
        method: 'POST',
        body: JSON.stringify({ adAccountId: 'act_456', name: 'Leads', objective: 'OUTCOME_LEADS', idempotencyKey: 'lead-create-1' }),
      }),
      new URL('http://nxflo.local/api/integrations/meta/campaigns'),
      metaAdsDeps(),
    )
    expect(missingConfirm?.status).toBe(400)

    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/campaigns',
      new Request('http://nxflo.local/api/integrations/meta/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          confirm: true,
          adAccountId: 'act_456',
          name: 'Leads',
          objective: 'OUTCOME_LEADS',
          idempotencyKey: 'lead-create-1',
          dailyBudgetCents: 5000,
        }),
      }),
      new URL('http://nxflo.local/api/integrations/meta/campaigns'),
      metaAdsDeps({
        createCampaign: async (client, input) => {
          creates.push({ client, input })
          return {
            ok: true,
            id: '120000000',
            raw: { id: '120000000' },
            campaign: { id: '120000000', name: input.name, status: 'PAUSED' },
          }
        },
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(creates).toEqual([{
      client: 'client-owner',
      input: {
        adAccountId: 'act_456',
        name: 'Leads',
        objective: 'OUTCOME_LEADS',
        idempotencyKey: 'lead-create-1',
        specialAdCategories: undefined,
        dailyBudgetCents: 5000,
        lifetimeBudgetCents: undefined,
        startTime: undefined,
        stopTime: undefined,
      },
    }])
    expect(audits).toEqual([{
      client: 'client-owner',
      platform: 'meta',
      action: 'campaign.create',
      payload: {
        adAccountId: 'act_456',
        campaignId: '120000000',
        idempotencyKey: 'lead-create-1',
        replayed: false,
      },
    }])
    expect(await json(res!)).toEqual({
      ok: true,
      result: {
        ok: true,
        id: '120000000',
        raw: { id: '120000000' },
        campaign: { id: '120000000', name: 'Leads', status: 'PAUSED' },
      },
    })
  })

  test('Meta Ads campaign update and pause are confirmed write routes', async () => {
    const updates: Array<{ client: string; input: Record<string, unknown> }> = []
    const pauses: Array<{ client: string; campaignId: string }> = []
    const audits: string[] = []
    const deps = metaAdsDeps({
      updateCampaign: async (client, input) => {
        updates.push({ client, input })
        return {
          ok: true,
          id: input.campaignId,
          raw: { success: true },
          campaign: { id: input.campaignId, status: input.status },
        }
      },
      pauseCampaign: async (client, campaignId) => {
        pauses.push({ client, campaignId })
        return {
          ok: true,
          id: campaignId,
          raw: { success: true },
          campaign: { id: campaignId, status: 'PAUSED' },
        }
      },
      logIntegrationAudit: (client, platform, action) => {
        audits.push(`${client}:${platform}:${action}`)
      },
    })

    const updateRes = await handleMetaAdsRoute(
      '/api/integrations/meta/campaigns/120000000',
      new Request('http://nxflo.local/api/integrations/meta/campaigns/120000000', {
        method: 'PATCH',
        body: JSON.stringify({ confirm: true, status: 'PAUSED' }),
      }),
      new URL('http://nxflo.local/api/integrations/meta/campaigns/120000000'),
      deps,
    )
    const pauseRes = await handleMetaAdsRoute(
      '/api/integrations/meta/campaigns/120000000/pause',
      new Request('http://nxflo.local/api/integrations/meta/campaigns/120000000/pause', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      }),
      new URL('http://nxflo.local/api/integrations/meta/campaigns/120000000/pause'),
      deps,
    )

    expect(updateRes?.status).toBe(200)
    expect(pauseRes?.status).toBe(200)
    expect(updates).toEqual([{ client: 'client-owner', input: { campaignId: '120000000', name: undefined, status: 'PAUSED', dailyBudgetCents: undefined, lifetimeBudgetCents: undefined, startTime: undefined, stopTime: undefined } }])
    expect(pauses).toEqual([{ client: 'client-owner', campaignId: '120000000' }])
    expect(audits).toEqual([
      'client-owner:meta:campaign.update',
      'client-owner:meta:campaign.pause',
    ])
  })

  test('Meta Ads realtime snapshot strips CAPI PII fields and returns stats', async () => {
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/realtime',
      new Request('http://nxflo.local/api/integrations/meta/realtime?adAccountId=act_456'),
      new URL('http://nxflo.local/api/integrations/meta/realtime?adAccountId=act_456'),
      metaAdsDeps({
        getConnectionStatus: async () => ({
          connected: true,
          adAccounts: [
            { id: 'act_456', name: 'Main Account', currency: 'USD', status: 1 },
          ],
        }),
        getRealtimeSnapshot: async () => ({
          campaigns: [],
          todayInsights: { spend: '12.00', impressions: '300' },
          fetchedAt: '2026-05-13T00:00:00.000Z',
        }),
        isPostgresStorageEnabled: () => true,
        getRecentCAPIEvents: async () => [
          {
            id: 7,
            client: 'client-owner',
            platform: 'meta',
            eventName: 'Lead',
            actionSource: 'website',
            eventData: { url: 'https://example.com/form' },
            userData: { em: 'hashed-email' },
            customData: { value: 99, currency: ' usd ', email: 'raw@example.com' },
            fbTraceId: 'trace-1',
            success: true,
            error: null,
            userZip: '63101',
            createdAt: '2026-05-13T00:00:00.000Z',
          },
        ],
        getCAPIEventStats: async () => ({
          total: 1,
          byEvent: { Lead: 1 },
          successRate: 1,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      connected: true,
      adAccount: { id: 'act_456', name: 'Main Account', currency: 'USD', status: 1 },
      snapshot: {
        campaigns: [],
        todayInsights: { spend: '12.00', impressions: '300' },
        fetchedAt: '2026-05-13T00:00:00.000Z',
      },
      capiEvents: {
        available: true,
        recent: [
          {
            id: 7,
            client: 'client-owner',
            platform: 'meta',
            eventName: 'Lead',
            actionSource: 'website',
            fbTraceId: 'trace-1',
            success: true,
            error: null,
            userZip: '63101',
            createdAt: '2026-05-13T00:00:00.000Z',
            customData: { value: 99, currency: 'USD' },
          },
        ],
        todayStats: {
          total: 1,
          byEvent: { Lead: 1 },
          successRate: 1,
        },
      },
    })
  })

  test('Meta Ads disconnect calls provider and audits removal', async () => {
    const disconnects: string[] = []
    const audits: Array<{ client: string; platform: string; action: string; payload?: Record<string, unknown> }> = []
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/disconnect',
      new Request('http://nxflo.local/api/integrations/meta/disconnect', { method: 'POST' }),
      new URL('http://nxflo.local/api/integrations/meta/disconnect'),
      metaAdsDeps({
        disconnect: async client => {
          disconnects.push(client)
          return true
        },
        logIntegrationAudit: (client, platform, action, payload) => {
          audits.push({ client, platform, action, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(disconnects).toEqual(['client-owner'])
    expect(audits).toEqual([
      {
        client: 'client-owner',
        platform: 'meta',
        action: 'disconnect',
        payload: { ok: true },
      },
    ])
    expect(await json(res!)).toEqual({ ok: true })
  })

  test('Meta Ads deletion callback remains public and validates confirmation code', async () => {
    const res = await handleMetaAdsRoute(
      '/api/integrations/meta/deletion',
      new Request('http://nxflo.local/api/integrations/meta/deletion'),
      new URL('http://nxflo.local/api/integrations/meta/deletion'),
      metaAdsDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(400)
    expect(await json(res!)).toEqual({ error: 'confirmation code required' })
  })

  test('admin route classifier and unauthorized contract stay stable', async () => {
    expect(isAdminRoute('/api/config')).toBe(true)
    expect(isAdminRoute('/api/clients')).toBe(true)
    expect(isAdminRoute('/api/admin/workspaces/acme-co/deactivate')).toBe(true)
    expect(isAdminRoute('/api/workspace/status')).toBe(false)

    const res = await handleAdminRoute(
      '/api/admin/validate',
      new Request('http://nxflo.local/api/admin/validate'),
      new URL('http://nxflo.local/api/admin/validate'),
      adminDeps({ requireAdmin: async () => sendJson({ error: 'Unauthorized' }, 401) }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('admin setup route validates bootstrap and request body before mutation', async () => {
    const res = await handleAdminRoute(
      '/api/admin/setup',
      new Request('http://nxflo.local/api/admin/setup', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
      new URL('http://nxflo.local/api/admin/setup'),
      adminDeps({
        validateBootstrapRequest: () => ({ ok: false, status: 403, error: 'Bootstrap token required. Provide X-Bootstrap-Token.' }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Bootstrap token required. Provide X-Bootstrap-Token.' })
  })

  test('intel route classifier and market catalog contract stay stable', async () => {
    expect(isIntelRoute('/api/intel')).toBe(true)
    expect(isIntelRoute('/api/intel/markets')).toBe(true)
    expect(isIntelRoute('/api/integrations/meta/realtime')).toBe(false)

    const res = await handleIntelRoute(
      '/api/intel/markets',
      new Request('http://nxflo.local/api/intel/markets'),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
      },
    )
    expect(res?.status).toBe(200)
    const body = await json<{ data?: { markets?: unknown[]; verticals?: unknown[]; orsConfigured?: boolean } }>(res!)
    expect(Array.isArray(body.data?.markets)).toBe(true)
    expect(Array.isArray(body.data?.verticals)).toBe(true)
    expect(typeof body.data?.orsConfigured).toBe('boolean')
  })

  test('authorized intel route keeps superuser guard before CSRF and route handling', async () => {
    let checkedCsrf = false
    const res = await handleAuthorizedIntelRoute(
      '/api/intel/markets',
      new Request('http://nxflo.local/api/intel/markets'),
      authorizedIntelDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: {
            ...workspace('owner'),
            isSuperuser: false,
          },
          source: 'cookie',
        }),
        requireCookieCsrfIfNeeded: () => {
          checkedCsrf = true
          return { ok: true }
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(checkedCsrf).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('authorized intel route applies cookie CSRF before superuser success paths', async () => {
    const res = await handleAuthorizedIntelRoute(
      '/api/intel/markets',
      new Request('http://nxflo.local/api/intel/markets'),
      authorizedIntelDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('authorized intel route delegates superuser market catalog success path', async () => {
    const res = await handleAuthorizedIntelRoute(
      '/api/intel/markets',
      new Request('http://nxflo.local/api/intel/markets'),
      authorizedIntelDeps(),
    )

    expect(res?.status).toBe(200)
    const body = await json<{ data?: { markets?: unknown[]; verticals?: unknown[] } }>(res!)
    expect(Array.isArray(body.data?.markets)).toBe(true)
    expect(Array.isArray(body.data?.verticals)).toBe(true)
  })

  test('static fallback only serves clean SPA routes and rejects scanner/file paths', () => {
    expect(shouldServeStaticSpaFallback('/')).toBe(true)
    expect(shouldServeStaticSpaFallback('/login')).toBe(true)
    expect(shouldServeStaticSpaFallback('/chat')).toBe(true)
    expect(shouldServeStaticSpaFallback('/intel/auto/sioux-falls')).toBe(true)
    expect(shouldServeStaticSpaFallback('/main.js')).toBe(false)
    expect(shouldServeStaticSpaFallback('/logo-128.png')).toBe(false)
    expect(shouldServeStaticSpaFallback('/.env')).toBe(false)
    expect(shouldServeStaticSpaFallback('/wp-admin')).toBe(false)
  })

  test('static asset headers preserve MIME and cache contracts', () => {
    expect(staticAssetHeadersForPath('/main.js')).toEqual({
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store, must-revalidate',
    })
    expect(staticAssetHeadersForPath('/main-a1b2c3d4.js')).toEqual({
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
    expect(staticAssetHeadersForPath('/nxflo-tracker.js')).toEqual({
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store, must-revalidate',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Timing-Allow-Origin': '*',
    })
    expect(staticAssetHeadersForPath('/intel/data/sd/counties.geojson')).toEqual({
      'Content-Type': 'application/geo+json; charset=utf-8',
      'Cache-Control': 'public, max-age=604800, must-revalidate',
    })
    expect(staticAssetHeadersForPath('/logo-128.png')).toEqual({
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store, must-revalidate',
    })
  })

  test('static HTML assets receive a deploy-version cache buster', () => {
    const html = [
      '<link rel="stylesheet" href="/tailwind.css" />',
      '<link rel="stylesheet" href="/main.css" />',
      '<script src="/datalayer.js" defer></script>',
      '<script type="module" src="/main.js"></script>',
    ].join('\n')

    expect(versionStaticAssetUrls(html, 'nxflo-app-00041-xyz')).toContain('/main.js?v=nxflo-app-00041-xyz')
    expect(versionStaticAssetUrls(html, 'nxflo-app-00041-xyz')).toContain('/main.css?v=nxflo-app-00041-xyz')
    expect(versionStaticAssetUrls(html, 'nxflo-app-00041-xyz')).toContain('/tailwind.css?v=nxflo-app-00041-xyz')
    expect(versionStaticAssetUrls(html, 'nxflo-app-00041-xyz')).toContain('/datalayer.js?v=nxflo-app-00041-xyz')
  })

  test('workflow node catalog exposes policy metadata contract', async () => {
    const res = await handleWorkflowRoute('/api/workflows/nodes', new Request('http://nxflo.local/api/workflows/nodes'), {
      client: 'route-contract',
      sendJson,
      logEvent: () => undefined,
    })
    expect(res?.status).toBe(200)
    const body = await json<{ policy?: { version?: string }; nodes?: unknown[] }>(res!)
    expect(body.policy?.version).toBe(CURRENT_WORKFLOW_POLICY_VERSION)
    expect(Array.isArray(body.nodes)).toBe(true)
  })

  test('authorized workflow route preserves unauthorized contract before CSRF', async () => {
    let checkedCsrf = false
    const res = await handleAuthorizedWorkflowRoute(
      '/api/workflows/nodes',
      new Request('http://nxflo.local/api/workflows/nodes'),
      authorizedWorkflowDeps({
        getWorkspaceAuthContext: async () => null,
        requireCookieCsrfIfNeeded: () => {
          checkedCsrf = true
          return { ok: true }
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(checkedCsrf).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('authorized workflow route applies cookie CSRF before node catalog reads', async () => {
    const res = await handleAuthorizedWorkflowRoute(
      '/api/workflows/nodes',
      new Request('http://nxflo.local/api/workflows/nodes'),
      authorizedWorkflowDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('authorized workflow route delegates permissions with authenticated workspace context', async () => {
    let permissionClient = ''
    const res = await handleAuthorizedWorkflowRoute(
      '/api/workflows',
      new Request('http://nxflo.local/api/workflows', {
        method: 'POST',
        body: JSON.stringify({ name: 'Forbidden workflow', nodes: [], edges: [] }),
      }),
      authorizedWorkflowDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: {
            ...workspace('analyst'),
            client: 'analyst-client',
          },
          source: 'cookie',
        }),
        hasPermission: (_permission, auth) => {
          permissionClient = auth.workspace.client
          return false
        },
      }),
    )

    expect(res?.status).toBe(403)
    expect(permissionClient).toBe('analyst-client')
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('workflow mutations are forbidden without workflow edit permission', async () => {
    const res = await handleWorkflowRoute(
      '/api/workflows',
      new Request('http://nxflo.local/api/workflows', {
        method: 'POST',
        body: JSON.stringify({ name: 'Forbidden workflow', nodes: [], edges: [] }),
      }),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
        hasPermission: permission => permission !== 'workflow_edit',
      },
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('scheduled agent creation is forbidden without workflow edit permission', async () => {
    const res = await handleWorkflowRoute(
      '/api/workflows/scheduled-agent',
      new Request('http://nxflo.local/api/workflows/scheduled-agent', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Daily agent',
          prompt: 'Summarize workspace status.',
          cron: '0 9 * * *',
        }),
      }),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
        hasPermission: permission => permission !== 'workflow_edit',
      },
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('scheduled agent route creates a read-only cron workflow', async () => {
    const res = await handleWorkflowRoute(
      '/api/workflows/scheduled-agent',
      new Request('http://nxflo.local/api/workflows/scheduled-agent', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Daily agent',
          prompt: 'Summarize workspace status.',
          agentType: 'researcher',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.5,
          cron: '0 9 * * *',
          enabled: true,
        }),
      }),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
      },
    )

    expect(res?.status).toBe(201)
    const body = await json<{ workflow: { enabled: boolean; nextRunAt?: string | null; nodes: Array<{ type: string; data: Record<string, unknown> }>; lastPolicyFailures?: string[] } }>(res!)
    expect(body.workflow.enabled).toBe(true)
    expect(body.workflow.nextRunAt).toBeTruthy()
    expect(body.workflow.lastPolicyFailures).toEqual([])
    expect(body.workflow.nodes.map(node => node.type)).toEqual(['schedule_trigger', 'agent_call'])
    expect(body.workflow.nodes[0].data).toEqual({ cron: '0 9 * * *' })
    expect(body.workflow.nodes[1].data.toolMode).toBe('read_only')
    expect(body.workflow.nodes[1].data.budgetCeilingUsd).toBe(0.5)
  })

  test('workflow results endpoint returns sanitized scheduled agent output', async () => {
    const client = `route-results-${randomUUID()}`
    const workflowId = `wf-results-${randomUUID()}`
    const startedAt = new Date().toISOString()
    await upsertWorkflow({
      id: workflowId,
      client,
      name: 'Daily digest',
      nodes: [
        { id: 'schedule', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '0 9 * * *' } },
        { id: 'agent', type: 'agent_call', position: { x: 0, y: 100 }, data: { toolMode: 'read_only', budgetCeilingUsd: 0.25 } },
      ],
      edges: [{ id: 'schedule-agent', source: 'schedule', target: 'agent' }],
      enabled: true,
      nextRunAt: null,
    })
    const run = await createRun({
      id: `run-results-${randomUUID()}`,
      client,
      workflowId,
      trigger: 'schedule',
      triggerData: { source: 'scheduler' },
    })
    await updateRun(run.id, {
      status: 'success',
      nodeOutputs: {
        agent: {
          text: 'Fresh result',
          apiKey: 'sk-live-secret',
        },
      },
      trace: [
        {
          id: 'trace-agent',
          nodeId: 'agent',
          nodeType: 'agent_call',
          label: 'Agent task',
          status: 'success',
          startedAt,
          completedAt: startedAt,
          durationMs: 12,
          output: {
            text: 'Fresh result',
            token: 'secret-token',
            nested: { password: 'do-not-show' },
          },
        },
      ],
      completed: true,
    })

    const res = await handleWorkflowRoute(
      '/api/workflows/results',
      new Request('http://nxflo.local/api/workflows/results?limit=10'),
      {
        client,
        sendJson,
        logEvent: () => undefined,
      },
    )

    expect(res?.status).toBe(200)
    const body = await json<{
      results: Array<{
        workflowName: string
        status: string
        traceSummary: Array<{ nodeType: string; label: string }>
        agentOutput: { text?: string; token?: string; nested?: { password?: string } }
      }>
    }>(res!)
    expect(body.results).toHaveLength(1)
    expect(body.results[0].workflowName).toBe('Daily digest')
    expect(body.results[0].status).toBe('success')
    expect(body.results[0].traceSummary).toEqual([{ nodeId: 'agent', nodeType: 'agent_call', label: 'Agent task', status: 'success', durationMs: 12, error: null }])
    expect(body.results[0].agentOutput.text).toBe('Fresh result')
    expect(body.results[0].agentOutput.token).toBe('[redacted]')
    expect(body.results[0].agentOutput.nested?.password).toBe('[redacted]')
  })

  test('workflow results endpoint filters by status and requires run permission', async () => {
    const forbidden = await handleWorkflowRoute(
      '/api/workflows/results',
      new Request('http://nxflo.local/api/workflows/results?status=success'),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
        hasPermission: permission => permission !== 'workflow_run',
      },
    )
    expect(forbidden?.status).toBe(403)

    const invalid = await handleWorkflowRoute(
      '/api/workflows/results',
      new Request('http://nxflo.local/api/workflows/results?status=bad'),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
      },
    )
    expect(invalid?.status).toBe(400)
  })

  test('manual workflow runs are forbidden without workflow run permission', async () => {
    const res = await handleWorkflowRoute(
      '/api/workflows/wf-1/run',
      new Request('http://nxflo.local/api/workflows/wf-1/run', { method: 'POST' }),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
        hasPermission: permission => permission !== 'workflow_run',
      },
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('workflow cancel route preserves response shape when run is not active', async () => {
    const now = new Date().toISOString()
    await upsertWorkflow({
      id: 'route-contract-workflow',
      client: 'route-contract',
      name: 'Route contract workflow',
      nodes: [{ id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
      enabled: true,
      nextRunAt: null,
    })

    const res = await handleWorkflowRoute(
      '/api/workflows/route-contract-workflow/runs/not-active/cancel',
      new Request('http://nxflo.local/api/workflows/route-contract-workflow/runs/not-active/cancel', { method: 'POST' }),
      {
        client: 'route-contract',
        sendJson,
        logEvent: () => undefined,
      },
    )
    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true, runId: 'not-active', cancelled: false })
    expect(now).toBeTruthy()
  })

  test('workspace data routes preserve unauthorized contract', async () => {
    const res = await handleWorkspaceDataRoute(
      '/api/memory',
      new Request('http://nxflo.local/api/memory'),
      new URL('http://nxflo.local/api/memory'),
      workspaceDataDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('workspace memory route lists only the authenticated workspace memory', async () => {
    let listedClient = ''
    let listedType = ''
    const res = await handleWorkspaceDataRoute(
      '/api/memory',
      new Request('http://nxflo.local/api/memory?type=brand'),
      new URL('http://nxflo.local/api/memory?type=brand'),
      workspaceDataDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: { ...workspace('owner'), client: 'client-a', displayName: 'Client A' },
          source: 'cookie',
        }),
        listClientMemoryFiles: async (client, typeFilter) => {
          listedClient = client
          listedType = typeFilter ?? ''
          return [{
            fileName: 'brand_voice.md',
            name: 'brand_voice',
            type: 'brand',
            content: 'Client A voice',
            summary: 'Client A voice',
            updatedAt: '2026-05-13T00:00:00.000Z',
          }]
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(listedClient).toBe('client-a')
    expect(listedType).toBe('brand')
    expect(await json(res!)).toEqual({
      client: 'client-a',
      displayName: 'Client A',
      files: [{
        fileName: 'brand_voice.md',
        name: 'brand_voice',
        type: 'brand',
        content: 'Client A voice',
        summary: 'Client A voice',
        updatedAt: '2026-05-13T00:00:00.000Z',
      }],
    })
  })

  test('workspace data mutations preserve CSRF failure contract before storage work', async () => {
    const res = await handleWorkspaceDataRoute(
      '/api/content/item_123',
      new Request('http://nxflo.local/api/content/item_123', {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Updated' }),
      }),
      new URL('http://nxflo.local/api/content/item_123'),
      workspaceDataDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('workspace content calendar patch writes validated fields and returns the updated entry', async () => {
    let updatedClient = ''
    let updatedDay = 0
    let updatedPatch: unknown
    const entry = {
      id: 3,
      day: 3,
      scheduledDate: '2026-05-15',
      title: 'Launch update',
      hook: null,
      series: 'Launch',
      platform: 'LinkedIn',
      postType: 'post',
      status: 'ready' as const,
      hashtags: '#launch',
      notes: 'Ship it',
      body: 'Post body',
      updatedAt: '2026-05-13T00:00:00.000Z',
    }

    const res = await handleWorkspaceDataRoute(
      '/api/content-calendar/3',
      new Request('http://nxflo.local/api/content-calendar/3', {
        method: 'PATCH',
        body: JSON.stringify({
          title: 'Launch update',
          status: 'ready',
          hook: null,
          hashtags: '#launch',
          notes: 'Ship it',
          body: 'Post body',
        }),
      }),
      new URL('http://nxflo.local/api/content-calendar/3'),
      workspaceDataDeps({
        updateContentCalendarEntry: async (client, day, patch) => {
          updatedClient = client
          updatedDay = day
          updatedPatch = patch
          return entry
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updatedClient).toBe('client-owner')
    expect(updatedDay).toBe(3)
    expect(updatedPatch).toEqual({
      title: 'Launch update',
      status: 'ready',
      hook: null,
      hashtags: '#launch',
      notes: 'Ship it',
      body: 'Post body',
    })
    expect(await json(res!)).toEqual({ entry })
  })

  test('workspace content item patch trims names and returns the updated item', async () => {
    let updatedClient = ''
    let updatedId = ''
    let updatedPatch: unknown
    const item = {
      id: 'item_123',
      name: 'Revised Asset',
      type: 'campaign',
      content: 'Full content',
      notes: 'Better notes',
      savedAt: '2026-05-13T00:00:00.000Z',
      preview: 'Full content',
    }

    const res = await handleWorkspaceDataRoute(
      '/api/content/item_123',
      new Request('http://nxflo.local/api/content/item_123', {
        method: 'PATCH',
        body: JSON.stringify({
          name: ' Revised Asset ',
          notes: 'Better notes',
        }),
      }),
      new URL('http://nxflo.local/api/content/item_123'),
      workspaceDataDeps({
        updateContentMetadataInDb: async (client, id, patch) => {
          updatedClient = client
          updatedId = id
          updatedPatch = patch
          return item
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updatedClient).toBe('client-owner')
    expect(updatedId).toBe('item_123')
    expect(updatedPatch).toEqual({
      name: 'Revised Asset',
      notes: 'Better notes',
    })
    expect(await json(res!)).toEqual({ item })
  })

  test('workspace content item delete removes the requested item', async () => {
    let deletedClient = ''
    let deletedId = ''

    const res = await handleWorkspaceDataRoute(
      '/api/content/item_123',
      new Request('http://nxflo.local/api/content/item_123', { method: 'DELETE' }),
      new URL('http://nxflo.local/api/content/item_123'),
      workspaceDataDeps({
        deleteContentFromDb: async (client, id) => {
          deletedClient = client
          deletedId = id
          return true
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(deletedClient).toBe('client-owner')
    expect(deletedId).toBe('item_123')
    expect(await json(res!)).toEqual({ ok: true })
  })

  test('workspace CRM pipeline route returns stage columns with deal rows', async () => {
    const board = {
      client: 'client-owner',
      pipeline: {
        id: 'pipeline-1',
        client: 'client-owner',
        name: 'CRM Pipeline',
        isDefault: true,
        position: 0,
        metadata: {},
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      },
      stages: [
        {
          id: 'stage-new',
          client: 'client-owner',
          pipelineId: 'pipeline-1',
          key: 'new',
          name: 'New',
          disposition: 'new' as const,
          position: 0,
          probability: 5,
          terminalStatus: null,
          metadata: {},
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z',
          deals: [
            {
              id: 'deal-1',
              client: 'client-owner',
              title: 'Tile removal',
              contactId: 'contact-1',
              companyId: null,
              ownerUserId: null,
              ownerName: null,
              ownerEmail: null,
              pipelineId: 'pipeline-1',
              stageId: 'stage-new',
              status: 'open' as const,
              value: 1200,
              currency: 'USD',
              source: 'pipedrive',
              sourceId: 'deal:1',
              submittedAt: '2026-05-13T00:00:00.000Z',
              expectedCloseAt: null,
              notes: null,
              customFields: {},
              raw: {},
              metadata: {},
              createdAt: '2026-05-13T00:00:00.000Z',
              updatedAt: '2026-05-13T00:00:00.000Z',
              contact: { id: 'contact-1', displayName: 'Ada Lovelace', email: 'ada@example.com', phone: null },
              company: null,
              owner: null,
            },
          ],
        },
      ],
    }

    const res = await handleWorkspaceDataRoute(
      '/api/crm/pipeline',
      new Request('http://nxflo.local/api/crm/pipeline'),
      new URL('http://nxflo.local/api/crm/pipeline'),
      workspaceDataDeps({ listCrmPipeline: async () => board }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual(board)
  })

  test('workspace landing page metrics route is scoped to the authenticated workspace', async () => {
    let calledClient = ''
    let calledLimit = 0
    let calledSince = ''
    const metric = {
      key: '/launch',
      pageUrl: 'https://nxflo.io/launch',
      pagePath: '/launch',
      pageTitle: 'Launch',
      views: 10,
      uniqueVisitors: 8,
      leads: 2,
      wonLeads: 1,
      openLeads: 1,
      lostLeads: 0,
      pipelineValue: 5000,
      conversionRate: 0.2,
      capiEvents: 2,
      capiSuccesses: 2,
      lastViewAt: '2026-05-13T01:00:00.000Z',
      lastLeadAt: '2026-05-13T02:00:00.000Z',
    }
    const totals = {
      views: 10,
      uniqueVisitors: 8,
      leads: 2,
      wonLeads: 1,
      openLeads: 1,
      lostLeads: 0,
      pipelineValue: 5000,
      conversionRate: 0.2,
      capiEvents: 2,
      capiSuccesses: 2,
    }

    const res = await handleWorkspaceDataRoute(
      '/api/data/landing-pages/metrics',
      new Request('http://nxflo.local/api/data/landing-pages/metrics?days=7&limit=2'),
      new URL('http://nxflo.local/api/data/landing-pages/metrics?days=7&limit=2'),
      workspaceDataDeps({
        listLandingPageMetrics: async (client, opts) => {
          calledClient = client
          calledLimit = opts.limit ?? 0
          calledSince = opts.since ?? ''
          return { client, since: calledSince, rows: [metric], totals }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(calledClient).toBe('client-owner')
    expect(calledLimit).toBe(2)
    expect(calledSince.includes('T')).toBe(true)
    expect(await json(res!)).toEqual({
      client: 'client-owner',
      days: 7,
      since: calledSince,
      rows: [metric],
      totals,
    })
  })

  test('workspace CRM backfill requires CSRF and returns import counts', async () => {
    let backfilledClient = ''

    const res = await handleWorkspaceDataRoute(
      '/api/crm/backfill',
      new Request('http://nxflo.local/api/crm/backfill', { method: 'POST' }),
      new URL('http://nxflo.local/api/crm/backfill'),
      workspaceDataDeps({
        backfillCrmFromLeadDispositions: async client => {
          backfilledClient = client
          return { client, scanned: 4, imported: 4 }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(backfilledClient).toBe('client-owner')
    expect(await json(res!)).toEqual({ result: { client: 'client-owner', scanned: 4, imported: 4 } })
  })

  test('workspace CRM owners lists active seat owners for assignment', async () => {
    const owners = [
      { id: 'seat-1', email: 'owner@example.com', displayName: 'Owner User', role: 'owner' },
    ]

    const res = await handleWorkspaceDataRoute(
      '/api/crm/owners',
      new Request('http://nxflo.local/api/crm/owners'),
      new URL('http://nxflo.local/api/crm/owners'),
      workspaceDataDeps({ listCrmOwners: async () => owners }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ client: 'client-owner', owners })
  })

  test('workspace CRM deal create validates and returns the created deal', async () => {
    let createdClient = ''
    let createdInput: unknown
    const created = crmDeal({ id: 'deal-created', title: 'Manual deal', value: 2500 })

    const res = await handleWorkspaceDataRoute(
      '/api/crm/deals',
      new Request('http://nxflo.local/api/crm/deals', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Manual deal',
          displayName: 'Grace Hopper',
          email: 'grace@example.com',
          companyName: 'Compilers Inc',
          ownerUserId: 'seat-1',
          customFields: { priority: 'high', budget: 2500 },
          value: '2500',
          stageId: 'stage-new',
        }),
      }),
      new URL('http://nxflo.local/api/crm/deals'),
      workspaceDataDeps({
        createCrmDeal: async (client, input) => {
          createdClient = client
          createdInput = input
          return created
        },
      }),
    )

    expect(res?.status).toBe(201)
    expect(createdClient).toBe('client-owner')
    expect(createdInput).toEqual({
      title: 'Manual deal',
      displayName: 'Grace Hopper',
      email: 'grace@example.com',
      companyName: 'Compilers Inc',
      ownerUserId: 'seat-1',
      customFields: { priority: 'high', budget: 2500 },
      value: 2500,
      stageId: 'stage-new',
      currency: undefined,
      notes: undefined,
      phone: undefined,
      firstName: undefined,
      lastName: undefined,
      contactId: undefined,
      companyId: undefined,
      address: undefined,
      city: undefined,
      state: undefined,
      zip: undefined,
    })
    expect(await json(res!)).toEqual({ deal: created })
  })

  test('workspace CRM deal patch writes stage and nullable notes', async () => {
    let updatedClient = ''
    let updatedId = ''
    let updatedPatch: unknown
    const updated = crmDeal({ id: 'deal-42', stageId: 'stage-won', status: 'won', notes: null })

    const res = await handleWorkspaceDataRoute(
      '/api/crm/deals/deal-42',
      new Request('http://nxflo.local/api/crm/deals/deal-42', {
        method: 'PATCH',
        body: JSON.stringify({ stageId: 'stage-won', notes: null }),
      }),
      new URL('http://nxflo.local/api/crm/deals/deal-42'),
      workspaceDataDeps({
        updateCrmDeal: async (client, id, patch) => {
          updatedClient = client
          updatedId = id
          updatedPatch = patch
          return updated
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updatedClient).toBe('client-owner')
    expect(updatedId).toBe('deal-42')
    expect(updatedPatch).toEqual({ stageId: 'stage-won', notes: null })
    expect(await json(res!)).toEqual({ deal: updated })
  })

  test('CRM deal patch fires deal.won conversion once on open→won transition', async () => {
    const fired: Array<{ client: string; event: string; payload: Record<string, unknown> }> = []
    const res = await handleWorkspaceDataRoute(
      '/api/crm/deals/deal-42',
      new Request('http://nxflo.local/api/crm/deals/deal-42', {
        method: 'PATCH',
        body: JSON.stringify({ stageId: 'stage-won' }),
      }),
      new URL('http://nxflo.local/api/crm/deals/deal-42'),
      workspaceDataDeps({
        getCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'open' }),
        updateCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'won', value: 1500 }),
        fireOutboundWebhooksForEvent: async (client, event, payload) => {
          fired.push({ client, event, payload })
          return { matched: 1, ok: 1 }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(fired).toHaveLength(1)
    expect(fired[0].client).toBe('client-owner')
    expect(fired[0].event).toBe('deal.won')
    expect(fired[0].payload).toMatchObject({
      source: 'widget_purchase',
      event_id: 'purchase_deal-42',
      deal_id: 'deal-42',
      value: 1500,
      currency: 'USD',
      email: 'ada@example.com',
    })
  })

  test('CRM deal patch does NOT fire deal.won when the deal was already won', async () => {
    const fired: unknown[] = []
    const res = await handleWorkspaceDataRoute(
      '/api/crm/deals/deal-42',
      new Request('http://nxflo.local/api/crm/deals/deal-42', {
        method: 'PATCH',
        body: JSON.stringify({ value: 2000 }),
      }),
      new URL('http://nxflo.local/api/crm/deals/deal-42'),
      workspaceDataDeps({
        getCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'won' }),
        updateCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'won', value: 2000 }),
        fireOutboundWebhooksForEvent: async (...args) => {
          fired.push(args)
          return { matched: 0, ok: 0 }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(fired).toHaveLength(0)
  })

  test('CRM deal patch does NOT fire deal.won when the new status is not won', async () => {
    const fired: unknown[] = []
    const res = await handleWorkspaceDataRoute(
      '/api/crm/deals/deal-42',
      new Request('http://nxflo.local/api/crm/deals/deal-42', {
        method: 'PATCH',
        body: JSON.stringify({ stageId: 'stage-lost' }),
      }),
      new URL('http://nxflo.local/api/crm/deals/deal-42'),
      workspaceDataDeps({
        getCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'open' }),
        updateCrmDeal: async () => crmDeal({ id: 'deal-42', status: 'lost' }),
        fireOutboundWebhooksForEvent: async (...args) => {
          fired.push(args)
          return { matched: 0, ok: 0 }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(fired).toHaveLength(0)
  })

  test('workspace CRM contact and activity create routes return created records', async () => {
    const contactRes = await handleWorkspaceDataRoute(
      '/api/crm/contacts',
      new Request('http://nxflo.local/api/crm/contacts', {
        method: 'POST',
        body: JSON.stringify({
          displayName: 'Ada Lovelace',
          email: 'ada@example.com',
          ownerUserId: 'seat-1',
          customFields: { segment: 'vip' },
        }),
      }),
      new URL('http://nxflo.local/api/crm/contacts'),
      workspaceDataDeps(),
    )

    const activityRes = await handleWorkspaceDataRoute(
      '/api/crm/activities',
      new Request('http://nxflo.local/api/crm/activities', {
        method: 'POST',
        body: JSON.stringify({ dealId: 'deal-1', subject: 'Note', body: 'Called client' }),
      }),
      new URL('http://nxflo.local/api/crm/activities'),
      workspaceDataDeps(),
    )

    expect(contactRes?.status).toBe(201)
    expect(activityRes?.status).toBe(201)
    const contactBody = await json<{ contact: { email: string | null; displayName: string | null; ownerUserId: string | null; customFields: Record<string, unknown> } }>(contactRes!)
    const activityBody = await json<{ activity: { dealId: string | null; subject: string; body: string | null } }>(activityRes!)
    expect(contactBody.contact.email).toBe('ada@example.com')
    expect(contactBody.contact.displayName).toBe('Ada Lovelace')
    expect(contactBody.contact.ownerUserId).toBe('seat-1')
    expect(contactBody.contact.customFields).toEqual({ segment: 'vip' })
    expect(activityBody.activity.dealId).toBe('deal-1')
    expect(activityBody.activity.subject).toBe('Note')
    expect(activityBody.activity.body).toBe('Called client')
  })

  test('workspace CRM contact patch updates editable fields', async () => {
    let updatedClient = ''
    let updatedId = ''
    let updatedPatch: unknown

    const res = await handleWorkspaceDataRoute(
      '/api/crm/contacts/contact-1',
      new Request('http://nxflo.local/api/crm/contacts/contact-1', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: 'Ada Byron',
          email: 'ada.byron@example.com',
          title: 'Founder',
          ownerUserId: 'seat-1',
          customFields: { region: 'west' },
        }),
      }),
      new URL('http://nxflo.local/api/crm/contacts/contact-1'),
      workspaceDataDeps({
        updateCrmContact: async (client, id, patch) => {
          updatedClient = client
          updatedId = id
          updatedPatch = patch
          return {
            id,
            client,
            email: patch.email ?? null,
            phone: patch.phone ?? null,
            firstName: patch.firstName ?? null,
            lastName: patch.lastName ?? null,
            displayName: patch.displayName ?? null,
            companyId: null,
            ownerUserId: patch.ownerUserId ?? null,
            ownerName: null,
            ownerEmail: null,
            title: patch.title ?? null,
            address: patch.address ?? null,
            city: patch.city ?? null,
            state: patch.state ?? null,
            zip: patch.zip ?? null,
            country: null,
            source: 'nxflo',
            customFields: patch.customFields ?? {},
            raw: {},
            metadata: {},
            createdAt: '2026-05-13T00:00:00.000Z',
            updatedAt: '2026-05-13T00:00:00.000Z',
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updatedClient).toBe('client-owner')
    expect(updatedId).toBe('contact-1')
    expect(updatedPatch).toEqual({
      displayName: 'Ada Byron',
      email: 'ada.byron@example.com',
      title: 'Founder',
      ownerUserId: 'seat-1',
      customFields: { region: 'west' },
    })
    const body = await json<{ contact: { email: string | null; displayName: string | null; title: string | null } }>(res!)
    expect(body.contact.email).toBe('ada.byron@example.com')
    expect(body.contact.displayName).toBe('Ada Byron')
    expect(body.contact.title).toBe('Founder')
  })

  test('workspace CRM contact merge moves the requested duplicate into target', async () => {
    let mergedClient = ''
    let targetId = ''
    let sourceId = ''
    const target = crmContact({ id: 'contact-target', displayName: 'Ada Byron' })
    const source = crmContact({ id: 'contact-source', displayName: 'Ada Duplicate', email: 'ada.dup@example.com' })

    const res = await handleWorkspaceDataRoute(
      '/api/crm/contacts/contact-target/merge',
      new Request('http://nxflo.local/api/crm/contacts/contact-target/merge', {
        method: 'POST',
        body: JSON.stringify({ sourceContactId: 'contact-source' }),
      }),
      new URL('http://nxflo.local/api/crm/contacts/contact-target/merge'),
      workspaceDataDeps({
        mergeCrmContacts: async (client, targetContactId, sourceContactId) => {
          mergedClient = client
          targetId = targetContactId
          sourceId = sourceContactId
          return {
            target,
            merged: source,
            movedDeals: 2,
            movedActivities: 3,
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(mergedClient).toBe('client-owner')
    expect(targetId).toBe('contact-target')
    expect(sourceId).toBe('contact-source')
    expect(await json(res!)).toEqual({
      result: {
        target,
        merged: source,
        movedDeals: 2,
        movedActivities: 3,
      },
    })
  })

  test('workspace lead disposition sync returns provider result and refreshed rows', async () => {
    const row = leadDispositionRow({ id: 7, disposition: 'contacted' })
    const result = {
      client: 'client-owner',
      imported: 2,
      scanned: 5,
      sources: { deals: 1, leads: 1 },
      warnings: [],
    }
    let mirroredClient = ''

    const res = await handleWorkspaceDataRoute(
      '/api/data/lead-dispositions/sync',
      new Request('http://nxflo.local/api/data/lead-dispositions/sync', { method: 'POST' }),
      new URL('http://nxflo.local/api/data/lead-dispositions/sync'),
      workspaceDataDeps({
        syncPipedriveLeadDispositions: async () => result,
        listLeadDispositions: async () => [row],
        backfillCrmFromLeadDispositions: async client => {
          mirroredClient = client
          return { client, scanned: 1, imported: 1 }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(mirroredClient).toBe('client-owner')
    expect(await json(res!)).toEqual({
      result,
      rows: [row],
      statuses: ['new', 'contacted', 'estimate_scheduled', 'estimate_sent', 'won', 'lost', 'spam', 'open'],
    })
  })

  test('workspace lead disposition patch writes disposition and nullable notes', async () => {
    let updatedClient = ''
    let updatedId = 0
    let updatedPatch: unknown
    let mirroredLeadId = 0
    const row = leadDispositionRow({ id: 42, disposition: 'won', notes: null })

    const res = await handleWorkspaceDataRoute(
      '/api/data/lead-dispositions/42',
      new Request('http://nxflo.local/api/data/lead-dispositions/42', {
        method: 'PATCH',
        body: JSON.stringify({ disposition: 'won', notes: null }),
      }),
      new URL('http://nxflo.local/api/data/lead-dispositions/42'),
      workspaceDataDeps({
        updateLeadDisposition: async (client, id, patch) => {
          updatedClient = client
          updatedId = id
          updatedPatch = patch
          return row
        },
        upsertCrmFromLeadDisposition: async leadRow => {
          mirroredLeadId = leadRow.id
          return {
            company: null,
            contact: null,
            deal: {
              id: 'deal-42',
              client: leadRow.client,
              title: 'Deal',
              contactId: null,
              companyId: null,
              ownerUserId: null,
              ownerName: null,
              ownerEmail: null,
              pipelineId: 'pipeline-1',
              stageId: 'stage-won',
              status: 'won',
              value: null,
              currency: null,
              source: leadRow.source,
              sourceId: leadRow.sourceId,
              submittedAt: leadRow.submittedAt,
              expectedCloseAt: null,
              notes: leadRow.notes,
              customFields: {},
              raw: {},
              metadata: {},
              createdAt: '2026-05-13T00:00:00.000Z',
              updatedAt: '2026-05-13T00:00:00.000Z',
            },
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(updatedClient).toBe('client-owner')
    expect(updatedId).toBe(42)
    expect(updatedPatch).toEqual({ disposition: 'won', notes: null })
    expect(mirroredLeadId).toBe(42)
    expect(await json(res!)).toEqual({ row })
  })

  test('workspace session delete checks ownership before deleting and logging', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000000'
    let checkedSession = ''
    let deletedSession = ''
    let loggedDetails: Record<string, unknown> | undefined

    const res = await handleWorkspaceDataRoute(
      `/api/sessions/${sessionId}`,
      new Request(`http://nxflo.local/api/sessions/${sessionId}`, { method: 'DELETE' }),
      new URL(`http://nxflo.local/api/sessions/${sessionId}`),
      workspaceDataDeps({
        sessionBelongsToClient: async (_client, id) => {
          checkedSession = id
          return true
        },
        deleteSession: async (_client, id) => {
          deletedSession = id
          return true
        },
        logEvent: (_level, _event, details) => {
          loggedDetails = details
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(checkedSession).toBe(sessionId)
    expect(deletedSession).toBe(sessionId)
    expect(loggedDetails).toEqual({ client: 'client-owner', sessionId })
    expect(await json(res!)).toEqual({ ok: true })
  })

  test('workspace switcher routes preserve unauthorized contract', async () => {
    const res = await handleWorkspaceSwitcherRoute(
      '/api/workspace/available',
      new Request('http://nxflo.local/api/workspace/available'),
      workspaceSwitcherDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('workspace available returns active same-owner workspaces sorted by display name', async () => {
    const res = await handleWorkspaceSwitcherRoute(
      '/api/workspace/available',
      new Request('http://nxflo.local/api/workspace/available'),
      workspaceSwitcherDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: {
            ...workspace('owner'),
            client: 'current-client',
            displayName: 'Current Workspace',
            email: 'Owner@Example.COM',
          },
          source: 'cookie',
        }),
        listWorkspaces: async () => [
          {
            ...workspace('owner'),
            client: 'z-client',
            displayName: 'Zeta Workspace',
            email: 'owner@example.com',
          },
          {
            ...workspace('owner'),
            client: 'a-client',
            displayName: 'Alpha Workspace',
            email: ' OWNER@example.com ',
          },
          {
            ...workspace('owner'),
            client: 'inactive-client',
            displayName: 'Inactive Workspace',
            active: false,
            email: 'owner@example.com',
          },
          {
            ...workspace('owner'),
            client: 'other-owner-client',
            displayName: 'Other Owner Workspace',
            email: 'other@example.com',
          },
          {
            ...workspace('owner'),
            client: 'a-client',
            displayName: 'Alpha Duplicate',
            email: 'owner@example.com',
          },
        ],
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      current: {
        client: 'current-client',
        displayName: 'Current Workspace',
      },
      available: [
        { client: 'a-client', displayName: 'Alpha Workspace' },
        { client: 'z-client', displayName: 'Zeta Workspace' },
      ],
    })
  })

  test('workspace switch mutation preserves CSRF failure before session issuance', async () => {
    const res = await handleWorkspaceSwitcherRoute(
      '/api/workspace/switch',
      new Request('http://nxflo.local/api/workspace/switch', {
        method: 'POST',
        body: JSON.stringify({ client: 'next-client' }),
      }),
      workspaceSwitcherDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('workspace switch issues a seeded session for an active workspace with the same owner email', async () => {
    const targetWorkspace = {
      ...workspace('owner'),
      client: 'target-client',
      displayName: 'Target Workspace',
      email: 'owner@example.com',
    }
    let issuedWorkspace: WorkspaceRecord | undefined

    const res = await handleWorkspaceSwitcherRoute(
      '/api/workspace/switch',
      new Request('http://nxflo.local/api/workspace/switch', {
        method: 'POST',
        body: JSON.stringify({ client: ' TARGET-CLIENT ' }),
      }),
      workspaceSwitcherDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: {
            ...workspace('owner'),
            client: 'current-client',
            displayName: 'Current Workspace',
            email: ' Owner@Example.COM ',
          },
          source: 'cookie',
        }),
        getWorkspaceByClient: async client => (
          client === 'target-client' ? targetWorkspace : null
        ),
        issueWorkspaceSession: async workspace => {
          issuedWorkspace = workspace
          return {
            accessToken: 'switch-access',
            refreshToken: 'switch-refresh',
            accessTokenExpiresInMs: 30_000,
            refreshTokenExpiresInMs: 60_000,
            sessionId: 'switch-session',
          }
        },
        buildSessionAuthHttpResponse: (_req, session, workspaceRecord) => sendJson({
          client: workspaceRecord.client,
          displayName: workspaceRecord.displayName,
          sessionId: session.sessionId,
        }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(issuedWorkspace).toBe(targetWorkspace)
    expect(await json(res!)).toEqual({
      client: 'target-client',
      displayName: 'Target Workspace',
      sessionId: 'switch-session',
    })
  })

  test('workspace utility routes preserve unauthorized contract', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/status',
      new Request('http://nxflo.local/api/workspace/status'),
      workspaceUtilitiesDeps({ getWorkspaceAuthContext: async () => null }),
    )

    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('workspace status returns role, permissions, billing, and impersonation payload', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/status',
      new Request('http://nxflo.local/api/workspace/status'),
      workspaceUtilitiesDeps({
        getWorkspaceAuthContext: async () => ({
          workspace: {
            ...workspace('analyst'),
            client: 'target-client',
            displayName: 'Target Workspace',
            email: 'owner@nxflo.local',
            isSuperuser: false,
          },
          accessToken: 'access-token',
          source: 'cookie',
          impersonation: {
            originalClient: 'operator',
            originalDisplayName: 'Operator Workspace',
          },
          user: {
            id: 'user-1',
            email: 'analyst@nxflo.local',
            role: 'analyst',
            status: 'active',
          },
          effectiveRole: 'analyst',
        }),
        isOnboarded: async () => false,
        normalizeWorkspaceRole: () => 'normalized-analyst',
        workspacePermissionsFor: () => ['chat:use', 'data:read'],
        getWorkspaceBillingStatus: () => ({ status: 'trialing' }),
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      onboarded: false,
      client: 'target-client',
      displayName: 'Target Workspace',
      email: 'owner@nxflo.local',
      features: { feedback: false },
      role: 'normalized-analyst',
      permissions: ['chat:use', 'data:read'],
      user: {
        id: 'user-1',
        email: 'analyst@nxflo.local',
        role: 'analyst',
        status: 'active',
      },
      effectiveRole: 'analyst',
      isSuperuser: false,
      billing: { status: 'trialing' },
      impersonating: {
        originalClient: 'operator',
        originalDisplayName: 'Operator Workspace',
      },
    })
  })

  test('workspace feedback 404s when the capture flag is off', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/feedback',
      new Request('http://nxflo.local/api/workspace/feedback', {
        method: 'POST',
        body: JSON.stringify({ sessionId: 's1', messageIndex: 0, rating: 1 }),
      }),
      workspaceUtilitiesDeps(),
    )
    expect(res?.status).toBe(404)
  })

  test('workspace feedback accepts a vote and rejects bad ratings when enabled', async () => {
    process.env.NXFLO_FEEDBACK_CAPTURE = '1'
    try {
      const ok = await handleWorkspaceUtilityRoute(
        '/api/workspace/feedback',
        new Request('http://nxflo.local/api/workspace/feedback', {
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', messageIndex: 4, rating: -1, comment: 'off-topic' }),
        }),
        workspaceUtilitiesDeps(),
      )
      expect(ok?.status).toBe(200)
      expect(await json(ok!)).toEqual({ ok: true, inserted: true })

      const badRating = await handleWorkspaceUtilityRoute(
        '/api/workspace/feedback',
        new Request('http://nxflo.local/api/workspace/feedback', {
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', messageIndex: 4, rating: 5 }),
        }),
        workspaceUtilitiesDeps(),
      )
      expect(badRating?.status).toBe(400)

      const badIndex = await handleWorkspaceUtilityRoute(
        '/api/workspace/feedback',
        new Request('http://nxflo.local/api/workspace/feedback', {
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', messageIndex: -2, rating: 1 }),
        }),
        workspaceUtilitiesDeps(),
      )
      expect(badIndex?.status).toBe(400)
    } finally {
      delete process.env.NXFLO_FEEDBACK_CAPTURE
    }
  })

  test('workspace seats require seat management permission', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats',
      new Request('http://nxflo.local/api/workspace/seats'),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['workflow_run'],
      }),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('workspace seats list returns public seat records', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats',
      new Request('http://nxflo.local/api/workspace/seats'),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['seat_manage'],
        listWorkspaceSeats: async () => [{
          id: 'seat-1',
          workspaceToken: 'token-owner',
          client: 'client-owner',
          email: 'owner@nxflo.local',
          displayName: 'Owner',
          role: 'owner',
          status: 'active',
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z',
        }],
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      seats: [{
        id: 'seat-1',
        email: 'owner@nxflo.local',
        displayName: 'Owner',
        role: 'owner',
        status: 'active',
        createdAt: '2026-05-13T00:00:00.000Z',
        updatedAt: '2026-05-13T00:00:00.000Z',
      }],
    })
  })

  test('workspace seat invite validates role before creating invite', async () => {
    let invited = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats',
      new Request('http://nxflo.local/api/workspace/seats', {
        method: 'POST',
        body: JSON.stringify({ email: 'new@nxflo.local', role: 'super-admin' }),
      }),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['seat_manage'],
        issueWorkspaceSeatInvite: async () => {
          invited = true
          throw new Error('should not invite')
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(invited).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Valid role required' })
  })

  test('workspace seat invite returns one-time setup link', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats',
      new Request('http://nxflo.local/api/workspace/seats', {
        method: 'POST',
        body: JSON.stringify({ email: ' New@NXFLO.local ', role: 'operator' }),
      }),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['seat_manage'],
      }),
    )

    expect(res?.status).toBe(201)
    expect(await json(res!)).toMatchObject({
      seat: {
        id: 'seat-user-id',
        email: 'new@nxflo.local',
        role: 'operator',
        status: 'invited',
      },
      inviteUrl: 'http://nxflo.local/login#seatInvite=seat-invite-token',
      expiresAt: '2026-05-27T00:00:00.000Z',
    })
  })

  test('workspace seat patch blocks disabling the active user seat', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats/seat-self',
      new Request('http://nxflo.local/api/workspace/seats/seat-self', {
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled' }),
      }),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['seat_manage'],
        getWorkspaceAuthContext: async () => ({
          workspace: workspace('owner'),
          accessToken: 'access-token',
          source: 'cookie',
          user: {
            id: 'seat-self',
            email: 'owner@nxflo.local',
            role: 'owner',
            status: 'active',
          },
          effectiveRole: 'owner',
        }),
        listWorkspaceSeats: async () => [{
          id: 'seat-self',
          workspaceToken: 'token-owner',
          client: 'client-owner',
          email: 'owner@nxflo.local',
          role: 'owner',
          status: 'active',
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z',
        }],
      }),
    )

    expect(res?.status).toBe(400)
    expect(await json(res!)).toEqual({ error: 'You cannot disable your own seat.' })
  })

  test('workspace seat patch updates role for workspace seat', async () => {
    let patch: unknown
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/seats/seat-2',
      new Request('http://nxflo.local/api/workspace/seats/seat-2', {
        method: 'PATCH',
        body: JSON.stringify({ role: 'analyst' }),
      }),
      workspaceUtilitiesDeps({
        workspacePermissionsFor: () => ['seat_manage'],
        listWorkspaceSeats: async () => [{
          id: 'seat-2',
          workspaceToken: 'token-owner',
          client: 'client-owner',
          email: 'teammate@nxflo.local',
          role: 'operator',
          status: 'active',
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z',
        }],
        updateWorkspaceSeat: async (_id, nextPatch) => {
          patch = nextPatch
          return {
            id: 'seat-2',
            workspaceToken: 'token-owner',
            client: 'client-owner',
            email: 'teammate@nxflo.local',
            role: 'analyst',
            status: 'active',
            createdAt: '2026-05-13T00:00:00.000Z',
            updatedAt: '2026-05-13T00:01:00.000Z',
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(patch).toEqual({ role: 'analyst' })
    expect(await json(res!)).toMatchObject({
      seat: {
        id: 'seat-2',
        role: 'analyst',
        status: 'active',
      },
    })
  })

  test('workspace websocket ticket preserves CSRF failure before issuing ticket', async () => {
    let issued = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/ws-ticket',
      new Request('http://nxflo.local/api/workspace/ws-ticket'),
      workspaceUtilitiesDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
        issueWorkspaceWsTicket: async () => {
          issued = true
          return { ticket: 'ticket' }
        },
      }),
    )

    expect(res?.status).toBe(403)
    expect(issued).toBe(false)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('workspace websocket ticket returns issued ticket and configured TTL', async () => {
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/ws-ticket',
      new Request('http://nxflo.local/api/workspace/ws-ticket'),
      workspaceUtilitiesDeps({
        issueWorkspaceWsTicket: async accessToken => (
          accessToken === 'access-token' ? { ticket: 'issued-ticket' } : null
        ),
        workspaceWsTicketTtlMs: 45_000,
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({
      ticket: 'issued-ticket',
      expiresInMs: 45_000,
    })
  })

  test('tool approval route validates tool before approval creation', async () => {
    let created = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/tool-approvals',
      new Request('http://nxflo.local/api/tool-approvals', {
        method: 'POST',
        body: JSON.stringify({ tool: 'missing_tool', input: {} }),
      }),
      workspaceUtilitiesDeps({
        createToolApproval: () => {
          created = true
          return {
            approvalId: 'approval-id',
            expiresAt: new Date('2026-05-13T00:10:00.000Z').toISOString(),
            ttlMs: 600_000,
          }
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(created).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Unknown tool: missing_tool' })
  })

  test('tool approval route creates approval with parsed tool input', async () => {
    let approvalInput: Record<string, unknown> | undefined
    let approvalDisplay: string | undefined
    const res = await handleWorkspaceUtilityRoute(
      '/api/tool-approvals',
      new Request('http://nxflo.local/api/tool-approvals', {
        method: 'POST',
        body: JSON.stringify({
          tool: 'webhook_send',
          input: { url: 'https://example.com/hook' },
          display: 'Send webhook',
        }),
      }),
      workspaceUtilitiesDeps({
        getTool: () => ({
          inputSchema: {
            safeParse: input => ({
              success: true,
              data: { ...input, parsed: true },
            }),
          },
        }),
        requiresServerToolApproval: () => true,
        createToolApproval: (_client, _toolName, input, display) => {
          approvalInput = input
          approvalDisplay = display
          return {
            approvalId: 'approval-123',
            expiresAt: '2026-05-13T00:10:00.000Z',
            ttlMs: 600_000,
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(approvalInput).toEqual({ url: 'https://example.com/hook', parsed: true })
    expect(approvalDisplay).toBe('Send webhook')
    expect(await json(res!)).toEqual({
      required: true,
      approvalId: 'approval-123',
      expiresAt: '2026-05-13T00:10:00.000Z',
      ttlMs: 600_000,
    })
  })

  test('voice narration preserves CSRF failure before synthesis', async () => {
    let synthesized = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/voice/narrate',
      new Request('http://nxflo.local/api/voice/narrate', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, text: 'Read this response.' }),
      }),
      workspaceUtilitiesDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
        synthesizeVoice: async () => {
          synthesized = true
          throw new Error('should not synthesize')
        },
      }),
    )

    expect(res?.status).toBe(403)
    expect(synthesized).toBe(false)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('voice narration requires explicit confirmation before synthesis', async () => {
    let synthesized = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/voice/narrate',
      new Request('http://nxflo.local/api/voice/narrate', {
        method: 'POST',
        body: JSON.stringify({ text: 'Read this response.' }),
      }),
      workspaceUtilitiesDeps({
        synthesizeVoice: async () => {
          synthesized = true
          throw new Error('should not synthesize')
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(synthesized).toBe(false)
    expect(await json(res!)).toEqual({ error: 'confirm: true is required for voice generation.' })
  })

  test('voice narration rejects oversized text before synthesis', async () => {
    let synthesized = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/voice/narrate',
      new Request('http://nxflo.local/api/voice/narrate', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, text: 'x'.repeat(4_001) }),
      }),
      workspaceUtilitiesDeps({
        synthesizeVoice: async () => {
          synthesized = true
          throw new Error('should not synthesize')
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(synthesized).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Text must be 4000 characters or less.' })
  })

  test('voice narration returns synthesized audio with metadata headers', async () => {
    let synthesizedInput: unknown
    const res = await handleWorkspaceUtilityRoute(
      '/api/voice/narrate',
      new Request('http://nxflo.local/api/voice/narrate', {
        method: 'POST',
        body: JSON.stringify({
          confirm: true,
          text: '  Read this response.  ',
          voice: 'rachel',
          model: 'eleven_flash_v2_5',
          stability: 0.4,
          similarityBoost: 0.8,
        }),
      }),
      workspaceUtilitiesDeps({
        synthesizeVoice: async input => {
          synthesizedInput = input
          return {
            audio: Buffer.from('voice-bytes'),
            sizeBytes: 11,
            voiceId: 'voice-rachel',
            modelId: 'eleven_flash_v2_5',
            contentType: 'audio/mpeg',
          }
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toBe('audio/mpeg')
    expect(res?.headers.get('x-nxflo-voice-id')).toBe('voice-rachel')
    expect(res?.headers.get('x-nxflo-voice-model')).toBe('eleven_flash_v2_5')
    expect(res?.headers.get('x-nxflo-voice-characters')).toBe('19')
    expect(Buffer.from(await res!.arrayBuffer()).toString()).toBe('voice-bytes')
    expect(synthesizedInput).toEqual({
      text: 'Read this response.',
      voiceId: 'rachel',
      modelId: 'eleven_flash_v2_5',
      stability: 0.4,
      similarityBoost: 0.8,
      style: undefined,
    })
  })

  test('workspace onboarding preserves CSRF failure before memory writes', async () => {
    let saved = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/onboard',
      new Request('http://nxflo.local/api/workspace/onboard', {
        method: 'POST',
        body: JSON.stringify({ brandName: 'NXFLO' }),
      }),
      workspaceUtilitiesDeps({
        requireCookieCsrfIfNeeded: () => ({
          ok: false,
          status: 403,
          error: 'CSRF check failed',
        }),
        saveMemoryFile: async () => {
          saved = true
        },
      }),
    )

    expect(res?.status).toBe(403)
    expect(saved).toBe(false)
    expect(await json(res!)).toEqual({ error: 'CSRF check failed' })
  })

  test('workspace onboarding writes expected memory files', async () => {
    const writes: Array<{ name: string; content: string; type: string }> = []
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/onboard',
      new Request('http://nxflo.local/api/workspace/onboard', {
        method: 'POST',
        body: JSON.stringify({
          brandName: 'NXFLO',
          industry: 'Marketing ops',
          audience: 'Founder operators',
          voice: 'Direct',
          voiceNotes: 'Short and practical',
          goals: ['Launch', 'Retain'],
          competitors: 'Legacy agencies',
        }),
      }),
      workspaceUtilitiesDeps({
        saveMemoryFile: async (_client, name, content, type) => {
          writes.push({ name, content, type })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true })
    expect(writes).toEqual([
      { name: 'brand_overview', content: 'Brand: NXFLO\nIndustry: Marketing ops', type: 'brand' },
      { name: 'target_audience', content: 'Founder operators', type: 'audience' },
      { name: 'brand_voice', content: 'Tone: Direct\n\nShort and practical', type: 'brand' },
      { name: 'goals_channels', content: 'Marketing goals and channels:\nLaunch, Retain', type: 'reference' },
      { name: 'competitive_landscape', content: 'Legacy agencies', type: 'reference' },
    ])
  })

  test('workspace credentials validate email before hashing and saving', async () => {
    let hashed = false
    let saved = false
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/credentials',
      new Request('http://nxflo.local/api/workspace/credentials', {
        method: 'POST',
        body: JSON.stringify({ email: 'bad-email', password: 'valid-password' }),
      }),
      workspaceUtilitiesDeps({
        hashPassword: async () => {
          hashed = true
          return 'hash'
        },
        saveWorkspace: async () => {
          saved = true
        },
      }),
    )

    expect(res?.status).toBe(400)
    expect(hashed).toBe(false)
    expect(saved).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Valid email required' })
  })

  test('workspace credentials hash password and save normalized email', async () => {
    let hashedPassword = ''
    let savedWorkspace: unknown
    let syncedWorkspace: unknown
    const res = await handleWorkspaceUtilityRoute(
      '/api/workspace/credentials',
      new Request('http://nxflo.local/api/workspace/credentials', {
        method: 'POST',
        body: JSON.stringify({
          email: ' Owner@Example.COM ',
          password: 'valid-password',
        }),
      }),
      workspaceUtilitiesDeps({
        hashPassword: async password => {
          hashedPassword = password
          return 'hashed-password'
        },
        saveWorkspace: async workspace => {
          savedWorkspace = workspace
        },
        syncWorkspaceCredentialSeat: async (workspace) => {
          syncedWorkspace = workspace
          return null
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(hashedPassword).toBe('valid-password')
    expect(savedWorkspace).toMatchObject({
      email: 'owner@example.com',
      passwordHash: 'hashed-password',
    })
    expect(syncedWorkspace).toMatchObject({
      email: 'owner@example.com',
      passwordHash: 'hashed-password',
    })
    expect(await json(res!)).toEqual({
      ok: true,
      email: 'owner@example.com',
      client: 'client-owner',
      displayName: 'Route Contract Workspace',
    })
  })

  test('Meta webhook verification preserves text challenge contract', async () => {
    const url = new URL('http://nxflo.local/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-token&hub.challenge=challenge-123')
    const res = await handlePublicWebhookRoute(
      '/api/webhooks/meta',
      new Request(url),
      url,
      publicWebhookDeps(),
    )

    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toContain('text/plain')
    expect(await res?.text()).toBe('challenge-123')
  })

  test('Meta webhook verification rejects mismatched tokens', async () => {
    const url = new URL('http://nxflo.local/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge-123')
    const res = await handlePublicWebhookRoute(
      '/api/webhooks/meta',
      new Request(url),
      url,
      publicWebhookDeps(),
    )

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Verification failed' })
  })

  test('Notion webhook verification preserves token echo contract', async () => {
    const url = new URL('http://nxflo.local/api/webhooks/notion')
    const res = await handlePublicWebhookRoute(
      '/api/webhooks/notion',
      new Request(url, {
        method: 'POST',
        body: JSON.stringify({ verification_token: 'notion-token' }),
      }),
      url,
      publicWebhookDeps(),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ verification_token: 'notion-token' })
  })

  test('public webhook methods not owned by the extracted handler keep falling through', async () => {
    const url = new URL('http://nxflo.local/api/webhooks/notion')
    const res = await handlePublicWebhookRoute(
      '/api/webhooks/notion',
      new Request(url),
      url,
      publicWebhookDeps(),
    )

    expect(res).toBeNull()
  })

  test('generic inbound webhook requires a shared secret before tenant lookup', async () => {
    let listedClients = false
    const res = await handleInboundWebhookRoute(
      '/api/webhooks/custom-webhook',
      new Request('http://nxflo.local/api/webhooks/custom-webhook', {
        method: 'POST',
        body: JSON.stringify({ kind: 'inventory.changed' }),
      }),
      inboundWebhookDeps({
        listClients: async () => {
          listedClients = true
          return ['client-owner']
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(listedClients).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Webhook secret required' })
  })

  test('generic inbound webhook rejects invalid tenant secrets without dispatching workflows', async () => {
    let dispatched = false
    const res = await handleInboundWebhookRoute(
      '/api/webhooks/custom-webhook',
      new Request('http://nxflo.local/api/webhooks/custom-webhook', {
        method: 'POST',
        headers: { 'x-webhook-secret': 'wrong-secret' },
        body: JSON.stringify({ kind: 'inventory.changed' }),
      }),
      inboundWebhookDeps({
        dispatchWebhookWorkflows: () => {
          dispatched = true
        },
      }),
    )

    expect(res?.status).toBe(401)
    expect(dispatched).toBe(false)
    expect(await json(res!)).toEqual({ error: 'Invalid webhook ID or secret' })
  })

  test('generic inbound webhook validates tenant secret and dispatches workflow payload', async () => {
    const validations: Array<{ client: string; webhookId: string; secret: string }> = []
    const dispatches: Array<{ webhookId: string; client: string; payload: Record<string, unknown> }> = []
    const res = await handleInboundWebhookRoute(
      '/api/webhooks/custom-webhook',
      new Request('http://nxflo.local/api/webhooks/custom-webhook', {
        method: 'POST',
        headers: { 'x-webhook-secret': 'secret' },
        body: JSON.stringify({ kind: 'inventory.changed', eventId: 'evt-1' }),
      }),
      inboundWebhookDeps({
        validateInboundWebhook: async (client, webhookId, secret) => {
          validations.push({ client, webhookId, secret })
          if (client !== 'client-owner') return null
          return inboundWebhookConfig({ id: webhookId, secret })
        },
        dispatchWebhookWorkflows: (webhookId, client, payload) => {
          dispatches.push({ webhookId, client, payload })
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(validations).toEqual([
      { client: 'client-a', webhookId: 'custom-webhook', secret: 'secret' },
      { client: 'client-owner', webhookId: 'custom-webhook', secret: 'secret' },
    ])
    expect(dispatches).toEqual([
      {
        webhookId: 'custom-webhook',
        client: 'client-owner',
        payload: { kind: 'inventory.changed', eventId: 'evt-1' },
      },
    ])
    expect(await json(res!)).toEqual({ ok: true, webhookId: 'custom-webhook', received: true })
  })

  test('generic inbound webhook mirrors lead-like payloads into CRM intake', async () => {
    let resolveMirror!: () => void
    const mirroredPromise = new Promise<void>(resolve => {
      resolveMirror = resolve
    })
    const upserts: Array<{ client: string; source: string; sourceId: string; email: string | null }> = []
    const mirrored: Array<{ client: string; sourceId: string; email: string | null }> = []
    const res = await handleInboundWebhookRoute(
      '/api/webhooks/custom-webhook',
      new Request('http://nxflo.local/api/webhooks/custom-webhook', {
        method: 'POST',
        headers: { 'x-webhook-secret': 'secret' },
        body: JSON.stringify({
          submission_id: 'webhook-form-1',
          email: 'lead@example.com',
          name: 'Website Lead',
          form_name: 'Contact form',
        }),
      }),
      inboundWebhookDeps({
        upsertLeadDisposition: async input => {
          upserts.push({
            client: input.client,
            source: input.source,
            sourceId: input.sourceId,
            email: input.email,
          })
          return {
            ...leadDispositionRow(),
            client: input.client,
            source: input.source,
            sourceId: input.sourceId,
            email: input.email,
          }
        },
        upsertCrmFromLeadDisposition: async row => {
          mirrored.push({ client: row.client, sourceId: row.sourceId, email: row.email })
          resolveMirror()
          return {}
        },
      }),
    )

    expect(res?.status).toBe(200)
    expect(await json(res!)).toEqual({ ok: true, webhookId: 'custom-webhook', received: true })
    await Promise.race([
      mirroredPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('webhook CRM mirror timed out')), 100)),
    ])
    expect(upserts).toEqual([
      {
        client: 'client-owner',
        source: 'inbound_webhook',
        sourceId: 'custom-webhook:webhook-form-1',
        email: 'lead@example.com',
      },
    ])
    expect(mirrored).toEqual([
      {
        client: 'client-owner',
        sourceId: 'custom-webhook:webhook-form-1',
        email: 'lead@example.com',
      },
    ])
  })

  test('billing status preserves unauthorized contract', async () => {
    const res = await handleBillingRoute('/api/billing/status', new Request('http://nxflo.local/api/billing/status'), {
      sendJson,
      logEvent: () => undefined,
      unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
      getWorkspaceAuthContext: async () => null,
      requireCookieCsrfIfNeeded: () => ({ ok: true }),
      buildDefaultGoogleReturnUrl: () => 'http://nxflo.local/',
      normalizeGoogleReturnUrl: (_value, fallback) => fallback,
      withRedirectParams: rawUrl => rawUrl,
      saveWorkspaceBillingPatch: async (workspace) => workspace,
      getWorkspaceByClient: async () => null,
      getWorkspaceByStripeCustomerId: async () => null,
    })
    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })

  test('billing status is forbidden for workspaces without billing access', async () => {
    const analyst = workspace('analyst')
    const res = await handleBillingRoute('/api/billing/status', new Request('http://nxflo.local/api/billing/status'), {
      sendJson,
      logEvent: () => undefined,
      unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
      getWorkspaceAuthContext: async () => ({ workspace: analyst, source: 'cookie' }),
      requireCookieCsrfIfNeeded: () => ({ ok: true }),
      hasPermission: hasWorkspacePermission,
      buildDefaultGoogleReturnUrl: () => 'http://nxflo.local/',
      normalizeGoogleReturnUrl: (_value, fallback) => fallback,
      withRedirectParams: rawUrl => rawUrl,
      saveWorkspaceBillingPatch: async (workspace) => workspace,
      getWorkspaceByClient: async () => null,
      getWorkspaceByStripeCustomerId: async () => null,
    })

    expect(res?.status).toBe(403)
    expect(await json(res!)).toEqual({ error: 'Forbidden' })
  })

  test('billing-only workspace can read billing status without broader app permissions', async () => {
    const billingOnly = workspace('billing-only')
    const res = await handleBillingRoute('/api/billing/status', new Request('http://nxflo.local/api/billing/status'), {
      sendJson,
      logEvent: () => undefined,
      unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
      getWorkspaceAuthContext: async () => ({ workspace: billingOnly, source: 'cookie' }),
      requireCookieCsrfIfNeeded: () => ({ ok: true }),
      hasPermission: hasWorkspacePermission,
      buildDefaultGoogleReturnUrl: () => 'http://nxflo.local/',
      normalizeGoogleReturnUrl: (_value, fallback) => fallback,
      withRedirectParams: rawUrl => rawUrl,
      saveWorkspaceBillingPatch: async (workspace) => workspace,
      getWorkspaceByClient: async () => null,
      getWorkspaceByStripeCustomerId: async () => null,
    })

    expect(res?.status).toBe(200)
  })

  test('websocket upgrade without ticket preserves unauthorized contract', async () => {
    const res = await handleWebSocketUpgradeRoute('/ws', new URL('http://nxflo.local/ws'), {
      unauthorized: () => sendJson({ error: 'Unauthorized' }, 401),
      upgrade: () => true,
    })
    expect(res?.status).toBe(401)
    expect(await json(res!)).toEqual({ error: 'Unauthorized' })
  })
})
