export type RouteStepResult = Response | null | undefined

export const DAEMON_ROUTE_STEP_NAMES = [
  'metrics',
  'websocket',
  'admin',
  'demo',
  'pixel',
  'knowledge',
  'widget-chat',
  'widget-booking',
  'bookings',
  'auth',
  'billing',
  'workspace-utility',
  'integration-mutation-guard',
  'data-export-guard',
  'data-mutation-guard',
  'wordpress',
  'google-adsense',
  'google-apps',
  'google-cloud',
  'ad-platform',
  'adcp',
  'google-ai',
  'google-ads-brief',
  'meta-pages-custom',
  'meta-ads',
  'workspace-files',
  'workspace-switcher',
  'workspace-data',
  'public-webhook',
  'stripe-webhook',
  'booqable-webhook',
  'pipedrive-webhook',
  'generic-webhook',
  'intel',
  'workflow',
  'api-not-found',
  'static',
] as const

export type DaemonRouteStepName = typeof DAEMON_ROUTE_STEP_NAMES[number]

export interface RouteStep<Name extends string = string> {
  name: Name
  handle: () => RouteStepResult | Promise<RouteStepResult>
}

export type DaemonRouteStep = RouteStep<DaemonRouteStepName>

export interface RouteDispatchResult {
  name: string
  response: Response | undefined
}

export async function dispatchDaemonRoute(steps: readonly RouteStep[]): Promise<RouteDispatchResult | null> {
  for (const step of steps) {
    const response = await step.handle()
    if (response !== null) {
      return {
        name: step.name,
        response,
      }
    }
  }
  return null
}
