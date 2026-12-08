import { handleMetricsRoute } from './routes/system.js'
import { handleWebSocketUpgradeRoute } from './routes/websocket.js'
import { handleAdminRoute, isAdminRoute } from './routes/admin.js'
import { handleDemoRoute, isDemoRoute } from './routes/demo.js'
import { handlePixelRoute, isPixelRoute } from './routes/pixel.js'
import { handleKnowledgeRetrieveRoute, isKnowledgeRetrieveRoute } from './routes/knowledge.js'
import { handleWidgetChatRoute, isWidgetChatRoute } from './routes/widgetChat.js'
import { handleWidgetBookingRoute, isWidgetBookingRoute } from './routes/widgetBooking.js'
import { handleBookingsRoute, isBookingsRoute } from './routes/bookings.js'
import { handleAuthRoute, isAuthRoute } from './routes/auth.js'
import { handleBillingRoute, isBillingRoute } from './routes/billing.js'
import {
  handleWorkspaceUtilityRoute,
  isWorkspaceUtilityRoute,
} from './routes/workspaceUtilities.js'
import {
  handleWordPressIntegrationRoute,
  isWordPressIntegrationRoute,
} from './routes/integrationsWordpress.js'
import {
  handleGoogleAdSenseIntegrationRoute,
  isGoogleAdSenseIntegrationRoute,
} from './routes/integrationsGoogleAdSense.js'
import {
  handleGoogleAppsIntegrationRoute,
  isGoogleAppsIntegrationRoute,
} from './routes/integrationsGoogleApps.js'
import {
  handleGoogleCloudIntegrationRoute,
  isGoogleCloudIntegrationRoute,
} from './routes/integrationsGoogleCloud.js'
import {
  handleAdPlatformIntegrationRoute,
  isAdPlatformIntegrationRoute,
} from './routes/integrationsAdPlatforms.js'
import {
  handleAdcpIntegrationRoute,
  isAdcpIntegrationRoute,
} from './routes/integrationsAdcp.js'
import {
  handleGoogleAiIntegrationRoute,
  isGoogleAiIntegrationRoute,
} from './routes/integrationsGoogleAi.js'
import {
  handleGoogleAdsBriefRoute,
  isGoogleAdsBriefRoute,
} from './routes/integrationsGoogleAdsBriefs.js'
import {
  handleMetaPagesCustomRoute,
  isMetaPagesCustomRoute,
} from './routes/integrationsMetaPagesCustom.js'
import {
  handleMetaAdsRoute,
  isMetaAdsRoute,
} from './routes/integrationsMetaAds.js'
import {
  handleWorkspaceFilesRoute,
  isWorkspaceFilesRoute,
} from './routes/workspaceFiles.js'
import {
  handleWorkspaceSwitcherRoute,
  isWorkspaceSwitcherRoute,
} from './routes/workspaceSwitcher.js'
import { handleWorkspaceDataRoute } from './routes/workspaceData.js'
import {
  handleInboundWebhookRoute,
  handlePublicWebhookRoute,
  isPublicWebhookRoute,
} from './routes/webhooks.js'
import { handleStripeWebhookRoute } from './routes/stripeWebhook.js'
import { handleBooqableWebhookRoute } from './routes/booqableWebhook.js'
import { handlePipedriveWebhookRoute } from './routes/pipedriveWebhook.js'
import { handleAuthorizedIntelRoute } from './routes/intel.js'
import { handleAuthorizedWorkflowRoute } from './routes/workflows.js'
import { serveStaticAsset } from './routes/static.js'
import {
  isDataExportRoute,
  isDataMutationRoute,
  isIntegrationMutationRoute,
} from './routeAccessGuards.js'
import type {
  DaemonRouteStep,
  DaemonRouteStepName,
} from './routeDispatcher.js'
import type { WorkspaceRecord } from '../../core/auth/workspaces.js'
import type { WorkspacePermission } from '../../core/auth/rbac.js'

type JsonResponse = (data: unknown, status?: number) => Response

export interface DaemonRouteStepContext {
  pathname: string
  req: Request
  url: URL
}

export interface RoutePermissionAuthContext {
  workspace: WorkspaceRecord
}

interface RoutePermissionGuardDeps {
  getWorkspaceAuthContext: (req: Request) => Promise<RoutePermissionAuthContext | null>
  requireWorkspacePermission: (
    auth: RoutePermissionAuthContext,
    permission: WorkspacePermission,
  ) => Response | null
  unauthorized: () => Response
}

export interface DaemonRouteStepDeps {
  metrics: Parameters<typeof handleMetricsRoute>[2]
  websocket: Parameters<typeof handleWebSocketUpgradeRoute>[2]
  admin: Parameters<typeof handleAdminRoute>[3]
  demo: Parameters<typeof handleDemoRoute>[2]
  pixel: Parameters<typeof handlePixelRoute>[2]
  knowledge: Parameters<typeof handleKnowledgeRetrieveRoute>[2]
  widgetChat: Parameters<typeof handleWidgetChatRoute>[2]
  widgetBooking: Parameters<typeof handleWidgetBookingRoute>[2]
  bookings: Parameters<typeof handleBookingsRoute>[2]
  auth: Parameters<typeof handleAuthRoute>[3]
  billing: Parameters<typeof handleBillingRoute>[2]
  workspaceUtility: Parameters<typeof handleWorkspaceUtilityRoute>[2]
  integrationMutationGuard: RoutePermissionGuardDeps
  dataExportGuard: RoutePermissionGuardDeps
  wordpress: Parameters<typeof handleWordPressIntegrationRoute>[3]
  googleAdSense: Parameters<typeof handleGoogleAdSenseIntegrationRoute>[3]
  googleApps: Parameters<typeof handleGoogleAppsIntegrationRoute>[3]
  googleCloud: Parameters<typeof handleGoogleCloudIntegrationRoute>[3]
  adPlatform: Parameters<typeof handleAdPlatformIntegrationRoute>[3]
  adcp: Parameters<typeof handleAdcpIntegrationRoute>[3]
  googleAi: Parameters<typeof handleGoogleAiIntegrationRoute>[3]
  googleAdsBrief: Parameters<typeof handleGoogleAdsBriefRoute>[3]
  metaPagesCustom: Parameters<typeof handleMetaPagesCustomRoute>[2]
  metaAds: Parameters<typeof handleMetaAdsRoute>[3]
  workspaceFiles: Parameters<typeof handleWorkspaceFilesRoute>[3]
  workspaceSwitcher: Parameters<typeof handleWorkspaceSwitcherRoute>[2]
  workspaceData: Parameters<typeof handleWorkspaceDataRoute>[3]
  publicWebhook: Parameters<typeof handlePublicWebhookRoute>[3]
  stripeWebhook: Parameters<typeof handleStripeWebhookRoute>[2]
  booqableWebhook: Parameters<typeof handleBooqableWebhookRoute>[2]
  pipedriveWebhook: Parameters<typeof handlePipedriveWebhookRoute>[2]
  genericWebhook: Parameters<typeof handleInboundWebhookRoute>[2]
  intel: Parameters<typeof handleAuthorizedIntelRoute>[2]
  workflow: Parameters<typeof handleAuthorizedWorkflowRoute>[2]
  apiNotFound: {
    sendJson: JsonResponse
  }
  static: Parameters<typeof serveStaticAsset>[1]
}

interface DaemonRouteStepFactory {
  name: DaemonRouteStepName
  create: (context: DaemonRouteStepContext, deps: DaemonRouteStepDeps) => DaemonRouteStep
}

async function guardWorkspacePermission(
  req: Request,
  deps: RoutePermissionGuardDeps,
  permission: WorkspacePermission,
): Promise<Response | null> {
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()
  return deps.requireWorkspacePermission(auth, permission)
}

export const DAEMON_ROUTE_STEP_FACTORIES = [
  {
    name: 'metrics',
    create: ({ pathname, req }, deps) => ({
      name: 'metrics',
      handle: () => handleMetricsRoute(pathname, req, deps.metrics),
    }),
  },
  {
    name: 'websocket',
    create: ({ pathname, url }, deps) => ({
      name: 'websocket',
      handle: () => handleWebSocketUpgradeRoute(pathname, url, deps.websocket),
    }),
  },
  {
    name: 'admin',
    create: ({ pathname, req, url }, deps) => ({
      name: 'admin',
      handle: () => {
        if (!isAdminRoute(pathname)) return null
        return handleAdminRoute(pathname, req, url, deps.admin)
      },
    }),
  },
  {
    name: 'demo',
    create: ({ pathname, req }, deps) => ({
      name: 'demo',
      handle: () => {
        if (!isDemoRoute(pathname)) return null
        return handleDemoRoute(pathname, req, deps.demo)
      },
    }),
  },
  {
    name: 'pixel',
    create: ({ pathname, req }, deps) => ({
      name: 'pixel',
      handle: () => {
        if (!isPixelRoute(pathname)) return null
        return handlePixelRoute(pathname, req, deps.pixel)
      },
    }),
  },
  {
    name: 'knowledge',
    create: ({ pathname, req }, deps) => ({
      name: 'knowledge',
      handle: () => {
        if (!isKnowledgeRetrieveRoute(pathname)) return null
        return handleKnowledgeRetrieveRoute(pathname, req, deps.knowledge)
      },
    }),
  },
  {
    name: 'widget-chat',
    create: ({ pathname, req }, deps) => ({
      name: 'widget-chat',
      handle: () => {
        if (!isWidgetChatRoute(pathname)) return null
        return handleWidgetChatRoute(pathname, req, deps.widgetChat)
      },
    }),
  },
  {
    name: 'widget-booking',
    create: ({ pathname, req }, deps) => ({
      name: 'widget-booking',
      handle: () => {
        if (!isWidgetBookingRoute(pathname)) return null
        return handleWidgetBookingRoute(pathname, req, deps.widgetBooking)
      },
    }),
  },
  {
    name: 'bookings',
    create: ({ pathname, req }, deps) => ({
      name: 'bookings',
      handle: () => {
        if (!isBookingsRoute(pathname)) return null
        return handleBookingsRoute(pathname, req, deps.bookings)
      },
    }),
  },
  {
    name: 'auth',
    create: ({ pathname, req, url }, deps) => ({
      name: 'auth',
      handle: () => {
        if (!isAuthRoute(pathname)) return null
        return handleAuthRoute(pathname, req, url, deps.auth)
      },
    }),
  },
  {
    name: 'billing',
    create: ({ pathname, req }, deps) => ({
      name: 'billing',
      handle: () => {
        if (!isBillingRoute(pathname)) return null
        return handleBillingRoute(pathname, req, deps.billing)
      },
    }),
  },
  {
    name: 'workspace-utility',
    create: ({ pathname, req }, deps) => ({
      name: 'workspace-utility',
      handle: () => {
        if (!isWorkspaceUtilityRoute(pathname)) return null
        return handleWorkspaceUtilityRoute(pathname, req, deps.workspaceUtility)
      },
    }),
  },
  {
    name: 'integration-mutation-guard',
    create: ({ pathname, req, url }, deps) => ({
      name: 'integration-mutation-guard',
      handle: () => {
        if (!isIntegrationMutationRoute(pathname, req.method) || url.searchParams.has('ticket')) return null
        return guardWorkspacePermission(req, deps.integrationMutationGuard, 'integration_connect')
      },
    }),
  },
  {
    name: 'data-export-guard',
    create: ({ pathname, req }, deps) => ({
      name: 'data-export-guard',
      handle: () => {
        if (!isDataExportRoute(pathname, req.method)) return null
        return guardWorkspacePermission(req, deps.dataExportGuard, 'data_export')
      },
    }),
  },
  {
    name: 'data-mutation-guard',
    create: ({ pathname, req }, deps) => ({
      name: 'data-mutation-guard',
      handle: () => {
        if (!isDataMutationRoute(pathname, req.method)) return null
        return guardWorkspacePermission(req, deps.dataExportGuard, 'data_write')
      },
    }),
  },
  {
    name: 'wordpress',
    create: ({ pathname, req, url }, deps) => ({
      name: 'wordpress',
      handle: () => {
        if (!isWordPressIntegrationRoute(pathname)) return null
        return handleWordPressIntegrationRoute(pathname, req, url, deps.wordpress)
      },
    }),
  },
  {
    name: 'google-adsense',
    create: ({ pathname, req, url }, deps) => ({
      name: 'google-adsense',
      handle: () => {
        if (!isGoogleAdSenseIntegrationRoute(pathname)) return null
        return handleGoogleAdSenseIntegrationRoute(pathname, req, url, deps.googleAdSense)
      },
    }),
  },
  {
    name: 'google-apps',
    create: ({ pathname, req, url }, deps) => ({
      name: 'google-apps',
      handle: () => {
        if (!isGoogleAppsIntegrationRoute(pathname)) return null
        return handleGoogleAppsIntegrationRoute(pathname, req, url, deps.googleApps)
      },
    }),
  },
  {
    name: 'google-cloud',
    create: ({ pathname, req, url }, deps) => ({
      name: 'google-cloud',
      handle: () => {
        if (!isGoogleCloudIntegrationRoute(pathname)) return null
        return handleGoogleCloudIntegrationRoute(pathname, req, url, deps.googleCloud)
      },
    }),
  },
  {
    name: 'ad-platform',
    create: ({ pathname, req, url }, deps) => ({
      name: 'ad-platform',
      handle: () => {
        if (!isAdPlatformIntegrationRoute(pathname)) return null
        return handleAdPlatformIntegrationRoute(pathname, req, url, deps.adPlatform)
      },
    }),
  },
  {
    name: 'adcp',
    create: ({ pathname, req, url }, deps) => ({
      name: 'adcp',
      handle: () => {
        if (!isAdcpIntegrationRoute(pathname)) return null
        return handleAdcpIntegrationRoute(pathname, req, url, deps.adcp)
      },
    }),
  },
  {
    name: 'google-ai',
    create: ({ pathname, req, url }, deps) => ({
      name: 'google-ai',
      handle: () => {
        if (!isGoogleAiIntegrationRoute(pathname)) return null
        return handleGoogleAiIntegrationRoute(pathname, req, url, deps.googleAi)
      },
    }),
  },
  {
    name: 'google-ads-brief',
    create: ({ pathname, req, url }, deps) => ({
      name: 'google-ads-brief',
      handle: () => {
        if (!isGoogleAdsBriefRoute(pathname)) return null
        return handleGoogleAdsBriefRoute(pathname, req, url, deps.googleAdsBrief)
      },
    }),
  },
  {
    name: 'meta-pages-custom',
    create: ({ pathname, req }, deps) => ({
      name: 'meta-pages-custom',
      handle: () => {
        if (!isMetaPagesCustomRoute(pathname)) return null
        return handleMetaPagesCustomRoute(pathname, req, deps.metaPagesCustom)
      },
    }),
  },
  {
    name: 'meta-ads',
    create: ({ pathname, req, url }, deps) => ({
      name: 'meta-ads',
      handle: () => {
        if (!isMetaAdsRoute(pathname)) return null
        return handleMetaAdsRoute(pathname, req, url, deps.metaAds)
      },
    }),
  },
  {
    name: 'workspace-files',
    create: ({ pathname, req, url }, deps) => ({
      name: 'workspace-files',
      handle: () => {
        if (!isWorkspaceFilesRoute(pathname)) return null
        return handleWorkspaceFilesRoute(pathname, req, url, deps.workspaceFiles)
      },
    }),
  },
  {
    name: 'workspace-switcher',
    create: ({ pathname, req }, deps) => ({
      name: 'workspace-switcher',
      handle: () => {
        if (!isWorkspaceSwitcherRoute(pathname)) return null
        return handleWorkspaceSwitcherRoute(pathname, req, deps.workspaceSwitcher)
      },
    }),
  },
  {
    name: 'workspace-data',
    create: ({ pathname, req, url }, deps) => ({
      name: 'workspace-data',
      handle: () => handleWorkspaceDataRoute(pathname, req, url, deps.workspaceData),
    }),
  },
  {
    name: 'public-webhook',
    create: ({ pathname, req, url }, deps) => ({
      name: 'public-webhook',
      handle: () => {
        if (!isPublicWebhookRoute(pathname)) return null
        return handlePublicWebhookRoute(pathname, req, url, deps.publicWebhook)
      },
    }),
  },
  {
    name: 'stripe-webhook',
    create: ({ pathname, req }, deps) => ({
      name: 'stripe-webhook',
      handle: () => handleStripeWebhookRoute(pathname, req, deps.stripeWebhook),
    }),
  },
  {
    name: 'booqable-webhook',
    create: ({ pathname, req }, deps) => ({
      name: 'booqable-webhook',
      handle: () => handleBooqableWebhookRoute(pathname, req, deps.booqableWebhook),
    }),
  },
  {
    name: 'pipedrive-webhook',
    create: ({ pathname, req }, deps) => ({
      name: 'pipedrive-webhook',
      handle: () => handlePipedriveWebhookRoute(pathname, req, deps.pipedriveWebhook),
    }),
  },
  {
    name: 'generic-webhook',
    create: ({ pathname, req }, deps) => ({
      name: 'generic-webhook',
      handle: () => handleInboundWebhookRoute(pathname, req, deps.genericWebhook),
    }),
  },
  {
    name: 'intel',
    create: ({ pathname, req }, deps) => ({
      name: 'intel',
      handle: () => handleAuthorizedIntelRoute(pathname, req, deps.intel),
    }),
  },
  {
    name: 'workflow',
    create: ({ pathname, req }, deps) => ({
      name: 'workflow',
      handle: () => handleAuthorizedWorkflowRoute(pathname, req, deps.workflow),
    }),
  },
  {
    name: 'api-not-found',
    create: ({ pathname }, deps) => ({
      name: 'api-not-found',
      handle: () => {
        if (pathname !== '/api' && !pathname.startsWith('/api/')) return null
        return deps.apiNotFound.sendJson({ error: 'Not found' }, 404)
      },
    }),
  },
  {
    name: 'static',
    create: ({ pathname }, deps) => ({
      name: 'static',
      handle: () => serveStaticAsset(pathname, deps.static),
    }),
  },
] satisfies readonly DaemonRouteStepFactory[]

export function createDaemonRouteSteps(
  context: DaemonRouteStepContext,
  deps: DaemonRouteStepDeps,
): DaemonRouteStep[] {
  return DAEMON_ROUTE_STEP_FACTORIES.map(factory => factory.create(context, deps))
}
