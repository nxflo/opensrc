import { getPublicUrl } from '../../../shared/config/deployment.js'

type JsonResponse = (data: unknown, status?: number) => Response

interface HealthStatus {
  enabled: boolean
  ok: boolean
}

interface SystemRouteDeps {
  sendJson: JsonResponse
  withHeaders: (response: Response) => Response
  methodNotAllowed: (allowedMethods: readonly string[]) => Response
  checkPostgresHealth: () => Promise<HealthStatus>
  getFeatureFlagSnapshot: () => unknown
  serverStartedAtMs: number
  now: () => number
}

interface MetricsRouteDeps {
  sendJson: JsonResponse
  requireAdmin: (req: Request) => Promise<Response | unknown>
  getRequestMetricsSnapshot: () => unknown
  getSafetyMetricsSnapshot: () => unknown
  getPostgresPoolStats: () => unknown
}

const ROBOTS_ROUTE = '/robots.txt'
const HEALTH_ROUTE = '/health'
const METRICS_ROUTE = '/api/metrics'
const SYSTEM_ROUTES = new Set([ROBOTS_ROUTE, HEALTH_ROUTE, METRICS_ROUTE])
const ROBOTS_BODY = `User-agent: *\nDisallow: /api/\nDisallow: /admin\n\nUser-agent: facebookexternalhit\nAllow: /\n\nUser-agent: Twitterbot\nAllow: /\n\nSitemap: ${getPublicUrl()}/sitemap.xml\n`

export function isSystemRoute(pathname: string): boolean {
  return SYSTEM_ROUTES.has(pathname)
}

export async function handleSystemRoute(
  pathname: string,
  req: Request,
  deps: SystemRouteDeps,
): Promise<Response | null> {
  if (pathname === ROBOTS_ROUTE) return handleRobots(deps)
  if (pathname === HEALTH_ROUTE) return handleHealth(req, deps)
  return null
}

export async function handleMetricsRoute(
  pathname: string,
  req: Request,
  deps: MetricsRouteDeps,
): Promise<Response | null> {
  if (pathname !== METRICS_ROUTE || req.method !== 'GET') return null

  const adminCheck = await deps.requireAdmin(req)
  if (adminCheck instanceof Response) return adminCheck

  return deps.sendJson({
    metrics: deps.getRequestMetricsSnapshot(),
    safety: deps.getSafetyMetricsSnapshot(),
    postgres: deps.getPostgresPoolStats(),
  })
}

function handleRobots(deps: SystemRouteDeps): Response {
  return deps.withHeaders(new Response(ROBOTS_BODY, {
    headers: { 'Content-Type': 'text/plain' },
  }))
}

async function handleHealth(
  req: Request,
  deps: SystemRouteDeps,
): Promise<Response> {
  if (req.method !== 'GET') return deps.methodNotAllowed(['GET'])

  const dbHealth = await deps.checkPostgresHealth()
  const statusCode = dbHealth.enabled && !dbHealth.ok ? 503 : 200
  return deps.sendJson({
    status: statusCode === 200 ? 'healthy' : 'degraded',
    service: 'nxflo-daemon',
    timestamp: new Date(deps.now()).toISOString(),
    uptimeMs: deps.now() - deps.serverStartedAtMs,
    postgres: dbHealth,
    features: deps.getFeatureFlagSnapshot(),
  }, statusCode)
}
