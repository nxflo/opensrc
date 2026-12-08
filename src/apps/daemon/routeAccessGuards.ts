import { isWorkspaceFilesMutation } from './routes/workspaceFiles.js'

export function isIntegrationMutationRoute(pathname: string, method: string): boolean {
  if (!pathname.startsWith('/api/integrations/')) return false
  if (pathname.endsWith('/callback')) return false
  if (pathname.endsWith('/connect')) return true
  if (pathname.endsWith('/disconnect')) return true
  if (pathname === '/api/integrations/google/calendar/events' && method === 'POST') return true
  if (pathname === '/api/integrations/meta/campaigns' && method === 'POST') return true
  if (/^\/api\/integrations\/meta\/campaigns\/[^/]+$/.test(pathname) && method === 'PATCH') return true
  if (/^\/api\/integrations\/meta\/campaigns\/[^/]+\/pause$/.test(pathname) && method === 'POST') return true
  if (method === 'POST' && (
    pathname.endsWith('/bootstrap') ||
    pathname.endsWith('/sync') ||
    pathname.endsWith('/active-page') ||
    pathname.endsWith('/publish') ||
    pathname.endsWith('/apply')
  )) return true
  return false
}

export function isDataExportRoute(pathname: string, method: string): boolean {
  if (method !== 'GET') return false
  return pathname === '/api/content'
    || pathname === '/api/content-calendar'
    || pathname === '/api/crm/activities'
    || pathname === '/api/crm/contacts'
    || pathname === '/api/crm/deals'
    || pathname === '/api/crm/owners'
    || pathname === '/api/crm/pipeline'
    || pathname === '/api/memory'
    || pathname === '/api/data/lead-dispositions'
}

// Mirrors the mutating routes dispatched in routes/workspaceData.ts. Patterns are
// intentionally broad ([^/]+) so the data_write gate fails closed if a handler's
// id pattern drifts. (Phase 3 will source these from one place so the two can't
// diverge.) Session DELETE is owner-scoped and deliberately NOT gated here.
export function isDataMutationRoute(pathname: string, method: string): boolean {
  // Workspace file store writes (PUT/POST/DELETE) — nxflo v3 Phase 1a.
  if (pathname.startsWith('/api/files/')) {
    return isWorkspaceFilesMutation(pathname, method)
  }

  // Content library item edit/delete — the only other DELETE that mutates workspace data.
  if (/^\/api\/content\/[^/]+$/.test(pathname)) {
    return method === 'PATCH' || method === 'DELETE'
  }

  if (method !== 'POST' && method !== 'PATCH') return false

  // CRM writes
  if (pathname === '/api/crm/activities') return true
  if (pathname === '/api/crm/contacts') return true
  if (/^\/api\/crm\/contacts\/[^/]+$/.test(pathname)) return true
  if (/^\/api\/crm\/contacts\/[^/]+\/merge$/.test(pathname)) return method === 'POST'
  if (pathname === '/api/crm/deals') return true
  if (/^\/api\/crm\/deals\/[^/]+$/.test(pathname)) return true
  if (pathname === '/api/crm/backfill') return method === 'POST'

  // Content calendar entry edit
  if (/^\/api\/content-calendar\/[^/]+$/.test(pathname)) return method === 'PATCH'

  // Lead disposition writes (sync + per-item update)
  if (pathname === '/api/data/lead-dispositions/sync') return method === 'POST'
  if (/^\/api\/data\/lead-dispositions\/[^/]+$/.test(pathname)) return method === 'PATCH'

  return false
}
