import type { WorkspaceRecord } from '../../core/auth/workspaces.js'
import type { DaemonRouteStepDeps } from './routeSteps.js'

type IntegrationRouteDeps = Pick<
  DaemonRouteStepDeps,
  | 'integrationMutationGuard'
  | 'wordpress'
  | 'googleAdSense'
  | 'googleApps'
  | 'googleCloud'
  | 'adPlatform'
  | 'adcp'
  | 'googleAi'
  | 'googleAdsBrief'
  | 'metaPagesCustom'
  | 'metaAds'
>
type WorkspaceAuthSource = 'bearer' | 'cookie'
type WorkspaceAuthContext = {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}
type OAuthStateMeta = {
  client: string
  returnTo?: string
  apps?: string[]
}
type IntegrationAuditAction =
  | 'connect.initiated'
  | 'connect.succeeded'
  | 'connect.failed'
  | 'disconnect'
  | 'settings.update'
  | 'campaign.create'
  | 'campaign.update'
  | 'campaign.pause'
type IntegrationAuditLogger = (
  client: string,
  platform: string,
  action: IntegrationAuditAction,
  payload?: Record<string, unknown>,
  actor?: string,
) => void

export interface IntegrationRouteDepsInput {
  sendJson: IntegrationRouteDeps['wordpress']['sendJson']
  unauthorized: IntegrationRouteDeps['wordpress']['unauthorized']
  redirect: IntegrationRouteDeps['googleApps']['redirect']
  serveHtml: IntegrationRouteDeps['googleApps']['serveHtml']
  withHeaders: IntegrationRouteDeps['googleAdsBrief']['withHeaders']
  publicUrl: string
  escapeHtml: IntegrationRouteDeps['googleApps']['escapeHtml']
  buildConnectLink: IntegrationRouteDeps['googleApps']['buildConnectLink']
  buildDefaultReturnUrl: IntegrationRouteDeps['googleApps']['buildDefaultReturnUrl']
  normalizeReturnUrl: IntegrationRouteDeps['googleApps']['normalizeReturnUrl']
  withRedirectParams: IntegrationRouteDeps['googleApps']['withRedirectParams']
  appendCalendarAuditEvent: IntegrationRouteDeps['googleApps']['appendCalendarAuditEvent']
  exchangeGoogleCalendarCode: IntegrationRouteDeps['googleApps']['exchangeGoogleCalendarCode']
  getGoogleCalendarAuthUrl: IntegrationRouteDeps['googleApps']['getGoogleCalendarAuthUrl']
  exchangeGoogleCloudCode: IntegrationRouteDeps['googleCloud']['exchangeGoogleCloudCode']
  getGoogleCloudAuthUrl: IntegrationRouteDeps['googleCloud']['getGoogleCloudAuthUrl']
  issueState: (client: string, returnTo: string | undefined, apps: string[], flow?: string) => string
  consumeGoogleAppsState: (state: string) => OAuthStateMeta | null
  consumeStateForFlow: (state: string, flow: string) => OAuthStateMeta | null
  issueConnectTicket: IntegrationRouteDeps['googleApps']['issueConnectTicket']
  consumeConnectTicket: IntegrationRouteDeps['googleApps']['consumeConnectTicket']
  getWorkspaceByClient: IntegrationRouteDeps['googleApps']['getWorkspaceByClient']
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: IntegrationRouteDeps['wordpress']['requireCookieCsrfIfNeeded']
  requireWorkspacePermission: IntegrationRouteDeps['integrationMutationGuard']['requireWorkspacePermission']
  requestIp: IntegrationRouteDeps['googleApps']['requestIp']
  getAuthSource: IntegrationRouteDeps['adPlatform']['getAuthSource']
  logEvent: IntegrationRouteDeps['googleApps']['logEvent']
  logIntegrationAudit: IntegrationAuditLogger
}

export function createIntegrationRouteDeps(input: IntegrationRouteDepsInput): IntegrationRouteDeps {
  const authDeps = {
    sendJson: input.sendJson,
    unauthorized: input.unauthorized,
    getWorkspaceAuthContext: input.getWorkspaceAuthContext,
  }
  const csrfDeps = {
    ...authDeps,
    requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
  }
  const redirectDeps = {
    redirect: input.redirect,
    serveHtml: input.serveHtml,
    publicUrl: input.publicUrl,
    escapeHtml: input.escapeHtml,
    buildDefaultReturnUrl: input.buildDefaultReturnUrl,
    normalizeReturnUrl: input.normalizeReturnUrl,
    withRedirectParams: input.withRedirectParams,
  }
  const oauthStateDeps = {
    issueState: input.issueState,
    consumeState: input.consumeStateForFlow,
  }

  return {
    integrationMutationGuard: {
      getWorkspaceAuthContext: input.getWorkspaceAuthContext,
      unauthorized: input.unauthorized,
      requireWorkspacePermission: input.requireWorkspacePermission,
    },
    wordpress: {
      ...csrfDeps,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    googleAdSense: authDeps,
    googleApps: {
      ...csrfDeps,
      ...redirectDeps,
      buildConnectLink: input.buildConnectLink,
      appendCalendarAuditEvent: input.appendCalendarAuditEvent,
      exchangeGoogleCalendarCode: input.exchangeGoogleCalendarCode,
      getGoogleCalendarAuthUrl: input.getGoogleCalendarAuthUrl,
      issueState: input.issueState,
      consumeState: input.consumeGoogleAppsState,
      issueConnectTicket: input.issueConnectTicket,
      consumeConnectTicket: input.consumeConnectTicket,
      getWorkspaceByClient: input.getWorkspaceByClient,
      requestIp: input.requestIp,
      logEvent: input.logEvent,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    googleCloud: {
      ...csrfDeps,
      ...redirectDeps,
      exchangeGoogleCloudCode: input.exchangeGoogleCloudCode,
      getGoogleCloudAuthUrl: input.getGoogleCloudAuthUrl,
      ...oauthStateDeps,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    adPlatform: {
      ...csrfDeps,
      ...redirectDeps,
      ...oauthStateDeps,
      getAuthSource: input.getAuthSource,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    adcp: {
      ...csrfDeps,
      ...redirectDeps,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    googleAi: {
      ...csrfDeps,
      logIntegrationAudit: input.logIntegrationAudit,
    },
    googleAdsBrief: {
      ...csrfDeps,
      withHeaders: input.withHeaders,
    },
    metaPagesCustom: csrfDeps,
    metaAds: {
      ...csrfDeps,
      ...redirectDeps,
      withHeaders: input.withHeaders,
      ...oauthStateDeps,
      logEvent: input.logEvent,
      logIntegrationAudit: input.logIntegrationAudit,
    },
  }
}
