import type { DaemonRouteStepDeps } from './routeSteps.js'

type CoreRouteDeps = Pick<
  DaemonRouteStepDeps,
  | 'metrics'
  | 'websocket'
  | 'admin'
  | 'demo'
  | 'pixel'
  | 'knowledge'
  | 'widgetChat'
  | 'widgetBooking'
  | 'bookings'
  | 'auth'
  | 'billing'
  | 'dataExportGuard'
  | 'intel'
  | 'workflow'
  | 'apiNotFound'
  | 'static'
>

export interface CoreRouteDepsInput {
  sendJson: CoreRouteDeps['auth']['sendJson']
  corsJson: CoreRouteDeps['auth']['corsJson']
  sendCorsJson: CoreRouteDeps['demo']['sendCorsJson']
  corsPreflight: CoreRouteDeps['auth']['corsPreflight']
  // Lead-capture CORS (first-party + external client sites) — demo group only.
  leadCorsJson: CoreRouteDeps['demo']['sendCorsJson']
  leadCorsPreflight: CoreRouteDeps['demo']['corsPreflight']
  // Widget chat CORS (credential-less, open to any origin) — widget group only.
  widgetCorsJson: CoreRouteDeps['widgetChat']['sendCorsJson']
  widgetCorsPreflight: CoreRouteDeps['widgetChat']['corsPreflight']
  applyCors: CoreRouteDeps['auth']['applyCors']
  logEvent: CoreRouteDeps['auth']['logEvent']
  unauthorized: CoreRouteDeps['auth']['unauthorized']
  withHeaders: CoreRouteDeps['auth']['withHeaders']
  serveHtml: CoreRouteDeps['auth']['serveHtml']
  publicUrl: string
  requestIp: CoreRouteDeps['auth']['requestIp']
  requestIpForRequest: CoreRouteDeps['demo']['requestIp']
  isRateLimited: CoreRouteDeps['auth']['isRateLimited']
  isLoginLimited: CoreRouteDeps['auth']['isLoginLimited']
  wantsBearerAuthMode: CoreRouteDeps['auth']['wantsBearerAuthMode']
  validateCookieCsrf: CoreRouteDeps['auth']['validateCookieCsrf']
  requireCookieCsrfIfNeeded: CoreRouteDeps['auth']['requireCookieCsrfIfNeeded']
  getRefreshTokenFromRequest: CoreRouteDeps['auth']['getRefreshTokenFromRequest']
  getWorkspaceAuthContext: CoreRouteDeps['auth']['getWorkspaceAuthContext']
  getCookie: CoreRouteDeps['auth']['getCookie']
  authenticateWithPassword: CoreRouteDeps['auth']['authenticateWithPassword']
  consumeWorkspaceInvite: CoreRouteDeps['auth']['consumeWorkspaceInvite']
  consumeSeatInvite: CoreRouteDeps['auth']['consumeSeatInvite']
  issueWorkspaceSession: CoreRouteDeps['auth']['issueWorkspaceSession']
  isLegacyWorkspaceTokenExchangeEnabled: CoreRouteDeps['auth']['isLegacyWorkspaceTokenExchangeEnabled']
  validateToken: CoreRouteDeps['auth']['validateToken']
  impersonationCookieName: string
  clearSessionCookies: CoreRouteDeps['auth']['clearSessionCookies']
  appendSessionCookies: CoreRouteDeps['auth']['appendSessionCookies']
  buildSessionAuthHttpResponse: CoreRouteDeps['auth']['buildSessionAuthHttpResponse']
  closeWebSocketsForSession: CoreRouteDeps['auth']['closeWebSocketsForSession']
  closeWebSocketsForClient: CoreRouteDeps['auth']['closeWebSocketsForClient']
  getRequestMetricsSnapshot: CoreRouteDeps['metrics']['getRequestMetricsSnapshot']
  getSafetyMetricsSnapshot: CoreRouteDeps['metrics']['getSafetyMetricsSnapshot']
  getPostgresPoolStats: CoreRouteDeps['metrics']['getPostgresPoolStats']
  requireAdmin: CoreRouteDeps['metrics']['requireAdmin']
  upgrade: CoreRouteDeps['websocket']['upgrade']
  validateBootstrapRequest: CoreRouteDeps['admin']['validateBootstrapRequest']
  getWorkspaceByClient: CoreRouteDeps['admin']['getWorkspaceByClient']
  appendImpersonationCookie: CoreRouteDeps['admin']['appendImpersonationCookie']
  clearImpersonationCookie: CoreRouteDeps['admin']['clearImpersonationCookie']
  buildDefaultGoogleReturnUrl: CoreRouteDeps['admin']['buildDefaultGoogleReturnUrl']
  issueGoogleConnectTicket: CoreRouteDeps['admin']['issueGoogleConnectTicket']
  buildGoogleCalendarConnectLink: CoreRouteDeps['admin']['buildGoogleCalendarConnectLink']
  onWorkspaceDeactivated: NonNullable<CoreRouteDeps['admin']['onWorkspaceDeactivated']>
  onAuthSessionRevoked: NonNullable<CoreRouteDeps['admin']['onAuthSessionRevoked']>
  saveDemoLead: CoreRouteDeps['demo']['saveDemoLead']
  logLandingPageView: NonNullable<CoreRouteDeps['demo']['logLandingPageView']>
  getMetaCAPIStatus: CoreRouteDeps['demo']['getMetaCAPIStatus']
  sendMetaCAPIEvent: CoreRouteDeps['demo']['sendMetaCAPIEvent']
  isEmailEnabled: CoreRouteDeps['demo']['isEmailEnabled']
  renderLeadNotificationEmail: CoreRouteDeps['demo']['renderLeadNotificationEmail']
  sendEmail: CoreRouteDeps['demo']['sendEmail']
  upsertLeadDisposition: NonNullable<CoreRouteDeps['demo']['upsertLeadDisposition']>
  upsertCrmFromLeadDisposition: NonNullable<CoreRouteDeps['demo']['upsertCrmFromLeadDisposition']>
  createCrmActivity: CoreRouteDeps['widgetBooking']['createCrmActivity']
  broadcastToClient?: CoreRouteDeps['demo']['broadcastToClient']
  now: CoreRouteDeps['demo']['now']
  notificationRecipient?: string
  normalizeGoogleReturnUrl: CoreRouteDeps['billing']['normalizeGoogleReturnUrl']
  withRedirectParams: CoreRouteDeps['billing']['withRedirectParams']
  saveWorkspaceBillingPatch: CoreRouteDeps['billing']['saveWorkspaceBillingPatch']
  getWorkspaceByStripeCustomerId: CoreRouteDeps['billing']['getWorkspaceByStripeCustomerId']
  billingHasPermission: NonNullable<CoreRouteDeps['billing']['hasPermission']>
  requireWorkspacePermission: CoreRouteDeps['dataExportGuard']['requireWorkspacePermission']
  workflowHasPermission: CoreRouteDeps['workflow']['hasPermission']
}

export function createCoreRouteDeps(input: CoreRouteDepsInput): CoreRouteDeps {
  const workspaceAuthDeps = {
    getWorkspaceAuthContext: input.getWorkspaceAuthContext,
    unauthorized: input.unauthorized,
  }
  const csrfAuthDeps = {
    ...workspaceAuthDeps,
    requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
  }

  return {
    metrics: {
      sendJson: input.sendJson,
      requireAdmin: input.requireAdmin,
      getRequestMetricsSnapshot: input.getRequestMetricsSnapshot,
      getSafetyMetricsSnapshot: input.getSafetyMetricsSnapshot,
      getPostgresPoolStats: input.getPostgresPoolStats,
    },
    websocket: {
      unauthorized: input.unauthorized,
      upgrade: input.upgrade,
    },
    admin: {
      sendJson: input.sendJson,
      publicUrl: input.publicUrl,
      requestIp: input.requestIp,
      logEvent: input.logEvent,
      unauthorized: input.unauthorized,
      requireAdmin: input.requireAdmin,
      validateBootstrapRequest: input.validateBootstrapRequest,
      getWorkspaceAuthContext: input.getWorkspaceAuthContext,
      requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
      validateCookieCsrf: input.validateCookieCsrf,
      getWorkspaceByClient: input.getWorkspaceByClient,
      getCookie: input.getCookie,
      impersonationCookieName: input.impersonationCookieName,
      appendImpersonationCookie: input.appendImpersonationCookie,
      clearImpersonationCookie: input.clearImpersonationCookie,
      buildDefaultGoogleReturnUrl: input.buildDefaultGoogleReturnUrl,
      issueGoogleConnectTicket: input.issueGoogleConnectTicket,
      buildGoogleCalendarConnectLink: input.buildGoogleCalendarConnectLink,
      onWorkspaceDeactivated: input.onWorkspaceDeactivated,
      onAuthSessionRevoked: input.onAuthSessionRevoked,
    },
    demo: {
      sendJson: input.sendJson,
      sendCorsJson: input.leadCorsJson,
      corsPreflight: input.leadCorsPreflight,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
      saveDemoLead: input.saveDemoLead,
      logLandingPageView: input.logLandingPageView,
      getMetaCAPIStatus: input.getMetaCAPIStatus,
      sendMetaCAPIEvent: input.sendMetaCAPIEvent,
      isEmailEnabled: input.isEmailEnabled,
      renderLeadNotificationEmail: input.renderLeadNotificationEmail,
      sendEmail: input.sendEmail,
      upsertLeadDisposition: input.upsertLeadDisposition,
      upsertCrmFromLeadDisposition: input.upsertCrmFromLeadDisposition,
      broadcastToClient: input.broadcastToClient,
      leadClient: 'nxflo',
      now: input.now,
      notificationRecipient: input.notificationRecipient,
    },
    widgetChat: {
      sendJson: input.sendJson,
      sendCorsJson: input.widgetCorsJson,
      corsPreflight: input.widgetCorsPreflight,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
    },
    knowledge: {
      sendJson: input.sendJson,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
    },
    pixel: {
      sendJson: input.sendJson,
      sendCorsJson: input.widgetCorsJson,
      corsPreflight: input.widgetCorsPreflight,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
      getWorkspaceAuthContext: input.getWorkspaceAuthContext,
      unauthorized: input.unauthorized,
      publicUrl: input.publicUrl,
    },
    widgetBooking: {
      sendCorsJson: input.widgetCorsJson,
      corsPreflight: input.widgetCorsPreflight,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
      getMetaCAPIStatus: input.getMetaCAPIStatus,
      sendMetaCAPIEvent: input.sendMetaCAPIEvent,
      isEmailEnabled: input.isEmailEnabled,
      sendEmail: input.sendEmail,
      upsertLeadDisposition: input.upsertLeadDisposition,
      upsertCrmFromLeadDisposition: input.upsertCrmFromLeadDisposition,
      createCrmActivity: input.createCrmActivity,
      notificationRecipient: input.notificationRecipient,
    },
    bookings: {
      sendJson: input.sendJson,
      sendCorsJson: input.sendCorsJson,
      corsPreflight: input.corsPreflight,
      requestIp: input.requestIpForRequest,
      isRateLimited: input.isRateLimited,
      logEvent: input.logEvent,
    },
    auth: {
      sendJson: input.sendJson,
      corsJson: input.corsJson,
      corsPreflight: input.corsPreflight,
      applyCors: input.applyCors,
      logEvent: input.logEvent,
      unauthorized: input.unauthorized,
      withHeaders: input.withHeaders,
      serveHtml: input.serveHtml,
      requestIp: input.requestIp,
      isRateLimited: input.isRateLimited,
      isLoginLimited: input.isLoginLimited,
      wantsBearerAuthMode: input.wantsBearerAuthMode,
      validateCookieCsrf: input.validateCookieCsrf,
      requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
      getRefreshTokenFromRequest: input.getRefreshTokenFromRequest,
      getWorkspaceAuthContext: input.getWorkspaceAuthContext,
      getCookie: input.getCookie,
      authenticateWithPassword: input.authenticateWithPassword,
      consumeWorkspaceInvite: input.consumeWorkspaceInvite,
      consumeSeatInvite: input.consumeSeatInvite,
      issueWorkspaceSession: input.issueWorkspaceSession,
      isLegacyWorkspaceTokenExchangeEnabled: input.isLegacyWorkspaceTokenExchangeEnabled,
      validateToken: input.validateToken,
      impersonationCookieName: input.impersonationCookieName,
      clearSessionCookies: input.clearSessionCookies,
      clearImpersonationCookie: input.clearImpersonationCookie,
      appendSessionCookies: input.appendSessionCookies,
      buildSessionAuthHttpResponse: input.buildSessionAuthHttpResponse,
      closeWebSocketsForSession: input.closeWebSocketsForSession,
      closeWebSocketsForClient: input.closeWebSocketsForClient,
      publicUrl: input.publicUrl,
    },
    billing: {
      sendJson: input.sendJson,
      logEvent: input.logEvent,
      unauthorized: input.unauthorized,
      getWorkspaceAuthContext: input.getWorkspaceAuthContext,
      requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
      buildDefaultGoogleReturnUrl: input.buildDefaultGoogleReturnUrl,
      normalizeGoogleReturnUrl: input.normalizeGoogleReturnUrl,
      withRedirectParams: input.withRedirectParams,
      saveWorkspaceBillingPatch: input.saveWorkspaceBillingPatch,
      getWorkspaceByClient: input.getWorkspaceByClient,
      getWorkspaceByStripeCustomerId: input.getWorkspaceByStripeCustomerId,
      hasPermission: input.billingHasPermission,
    },
    dataExportGuard: {
      ...workspaceAuthDeps,
      requireWorkspacePermission: input.requireWorkspacePermission,
    },
    intel: {
      sendJson: input.sendJson,
      logEvent: input.logEvent,
      ...csrfAuthDeps,
    },
    workflow: {
      sendJson: input.sendJson,
      logEvent: input.logEvent,
      hasPermission: input.workflowHasPermission,
      ...csrfAuthDeps,
    },
    apiNotFound: {
      sendJson: input.sendJson,
    },
    static: {
      serveHtml: input.serveHtml,
      withHeaders: input.withHeaders,
    },
  }
}
