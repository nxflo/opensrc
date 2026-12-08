import { deleteSession, sessionBelongsToClient } from '../../../core/session/storage.js'
import { syncPipedriveLeadDispositions } from '../../../core/integrations/pipedrive.js'
import { fireOutboundWebhooksForEvent } from '../../../core/integrations/webhooks.js'
import {
  backfillCrmFromLeadDispositions,
  createCrmActivity,
  createCrmContact,
  createCrmDeal,
  deleteContentFromDb,
  getContentFromDb,
  getCrmDeal,
  isPostgresStorageEnabled,
  LEAD_DISPOSITION_STATUSES,
  listContentCalendarFromDb,
  listContentFromDb,
  listCrmActivities,
  listCrmContacts,
  listCrmDeals,
  listCrmOwners,
  listCrmPipeline,
  listLandingPageMetrics,
  listLeadDispositions,
  mergeCrmContacts,
  updateContentCalendarEntry,
  updateContentMetadataInDb,
  updateCrmContact,
  updateCrmDeal,
  updateLeadDisposition,
  upsertCrmFromLeadDisposition,
} from '../../../core/storage/postgresStorage.js'
import type {
  ContentCalendarStatus,
  CrmActivityCreateInput,
  CrmContactCreateInput,
  CrmContactUpdateInput,
  CrmDealCreateInput,
  CrmDealStatus,
  CrmDealUpdateInput,
  CrmDealWithRelations,
  LeadDispositionStatus,
} from '../../../core/storage/postgresStorage.js'
import type { DbMemoryFile } from '../../../core/storage/postgres/connection.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

type LogLevel = 'info' | 'warn' | 'error'
type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
}

interface WorkspaceDataRouteDeps {
  sendJson: JsonResponse
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  createCrmActivity: typeof createCrmActivity
  createCrmContact: typeof createCrmContact
  createCrmDeal: typeof createCrmDeal
  mergeCrmContacts: typeof mergeCrmContacts
  updateCrmContact: typeof updateCrmContact
  deleteContentFromDb: typeof deleteContentFromDb
  deleteSession: typeof deleteSession
  getContentFromDb: typeof getContentFromDb
  isPostgresStorageEnabled: typeof isPostgresStorageEnabled
  listContentCalendarFromDb: typeof listContentCalendarFromDb
  listContentFromDb: typeof listContentFromDb
  listCrmActivities: typeof listCrmActivities
  listCrmContacts: typeof listCrmContacts
  listCrmDeals: typeof listCrmDeals
  listCrmOwners: typeof listCrmOwners
  listCrmPipeline: typeof listCrmPipeline
  listLandingPageMetrics: typeof listLandingPageMetrics
  listLeadDispositions: typeof listLeadDispositions
  listClientMemoryFiles: (client: string, typeFilter?: string) => Promise<DbMemoryFile[]>
  sessionBelongsToClient: typeof sessionBelongsToClient
  syncPipedriveLeadDispositions: typeof syncPipedriveLeadDispositions
  backfillCrmFromLeadDispositions: typeof backfillCrmFromLeadDispositions
  updateContentCalendarEntry: typeof updateContentCalendarEntry
  updateContentMetadataInDb: typeof updateContentMetadataInDb
  updateCrmDeal: typeof updateCrmDeal
  getCrmDeal: typeof getCrmDeal
  fireOutboundWebhooksForEvent: typeof fireOutboundWebhooksForEvent
  updateLeadDisposition: typeof updateLeadDisposition
  upsertCrmFromLeadDisposition: typeof upsertCrmFromLeadDisposition
}

export const CONTENT_CALENDAR_ENTRY_ROUTE = /^\/api\/content-calendar\/\d+$/
export const CONTENT_ITEM_ROUTE = /^\/api\/content\/[A-Za-z0-9_.-]+$/
export const CRM_CONTACT_ITEM_ROUTE = /^\/api\/crm\/contacts\/[A-Za-z0-9_.-]+$/
export const CRM_CONTACT_MERGE_ROUTE = /^\/api\/crm\/contacts\/[A-Za-z0-9_.-]+\/merge$/
export const CRM_DEAL_ITEM_ROUTE = /^\/api\/crm\/deals\/[A-Za-z0-9_.-]+$/
export const LEAD_DISPOSITION_ITEM_ROUTE = /^\/api\/data\/lead-dispositions\/\d+$/
export const SESSION_ITEM_ROUTE = /^\/api\/sessions\/[0-9a-fA-F-]{36}$/

const ALLOWED_CONTENT_CALENDAR_STATUSES: readonly ContentCalendarStatus[] = [
  'draft',
  'ready',
  'scheduled',
  'published',
  'boosted',
]

export function isWorkspaceDataRoute(pathname: string): boolean {
  return pathname === '/api/memory'
    || pathname === '/api/content-calendar'
    || pathname === '/api/content'
    || pathname === '/api/crm/activities'
    || pathname === '/api/crm/backfill'
    || pathname === '/api/crm/contacts'
    || CRM_CONTACT_ITEM_ROUTE.test(pathname)
    || CRM_CONTACT_MERGE_ROUTE.test(pathname)
    || pathname === '/api/crm/deals'
    || pathname === '/api/crm/owners'
    || pathname === '/api/crm/pipeline'
    || pathname === '/api/data/landing-pages/metrics'
    || pathname === '/api/data/lead-dispositions'
    || pathname === '/api/data/lead-dispositions/sync'
    || CONTENT_CALENDAR_ENTRY_ROUTE.test(pathname)
    || CONTENT_ITEM_ROUTE.test(pathname)
    || CRM_DEAL_ITEM_ROUTE.test(pathname)
    || LEAD_DISPOSITION_ITEM_ROUTE.test(pathname)
    || SESSION_ITEM_ROUTE.test(pathname)
}

export async function handleWorkspaceDataRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response | null> {
  if (!isWorkspaceDataRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/memory' && req.method === 'GET') {
    return handleMemoryList(auth, url, deps)
  }

  if (pathname === '/api/content-calendar' && req.method === 'GET') {
    return handleContentCalendarList(auth, deps)
  }

  if (CONTENT_CALENDAR_ENTRY_ROUTE.test(pathname) && req.method === 'PATCH') {
    return handleContentCalendarUpdate(pathname, req, auth, deps)
  }

  if (pathname === '/api/content' && req.method === 'GET') {
    return handleContentList(auth, deps)
  }

  if (pathname === '/api/crm/pipeline' && req.method === 'GET') {
    return handleCrmPipeline(auth, deps)
  }

  if (pathname === '/api/crm/contacts' && req.method === 'GET') {
    return handleCrmContacts(auth, url, deps)
  }

  if (pathname === '/api/crm/owners' && req.method === 'GET') {
    return handleCrmOwners(auth, deps)
  }

  if (pathname === '/api/crm/contacts' && req.method === 'POST') {
    return handleCrmContactCreate(req, auth, deps)
  }

  if (CRM_CONTACT_ITEM_ROUTE.test(pathname) && req.method === 'PATCH') {
    return handleCrmContactUpdate(pathname, req, auth, deps)
  }

  if (CRM_CONTACT_MERGE_ROUTE.test(pathname) && req.method === 'POST') {
    return handleCrmContactMerge(pathname, req, auth, deps)
  }

  if (pathname === '/api/crm/deals' && req.method === 'GET') {
    return handleCrmDeals(auth, url, deps)
  }

  if (pathname === '/api/crm/deals' && req.method === 'POST') {
    return handleCrmDealCreate(req, auth, deps)
  }

  if (CRM_DEAL_ITEM_ROUTE.test(pathname) && req.method === 'PATCH') {
    return handleCrmDealUpdate(pathname, req, auth, deps)
  }

  if (pathname === '/api/crm/activities' && req.method === 'GET') {
    return handleCrmActivities(auth, url, deps)
  }

  if (pathname === '/api/crm/activities' && req.method === 'POST') {
    return handleCrmActivityCreate(req, auth, deps)
  }

  if (pathname === '/api/crm/backfill' && req.method === 'POST') {
    return handleCrmBackfill(req, auth, deps)
  }

  if (CONTENT_ITEM_ROUTE.test(pathname)) {
    return handleContentItem(pathname, req, auth, deps)
  }

  if (pathname === '/api/data/lead-dispositions' && req.method === 'GET') {
    return handleLeadDispositionList(auth, url, deps)
  }

  if (pathname === '/api/data/landing-pages/metrics' && req.method === 'GET') {
    return handleLandingPageMetrics(auth, url, deps)
  }

  if (pathname === '/api/data/lead-dispositions/sync' && req.method === 'POST') {
    return handleLeadDispositionSync(req, auth, deps)
  }

  if (LEAD_DISPOSITION_ITEM_ROUTE.test(pathname) && req.method === 'PATCH') {
    return handleLeadDispositionUpdate(pathname, req, auth, deps)
  }

  if (SESSION_ITEM_ROUTE.test(pathname) && req.method === 'DELETE') {
    return handleSessionDelete(pathname, req, auth, deps)
  }

  return null
}

async function handleMemoryList(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  try {
    const typeFilter = url.searchParams.get('type')?.trim() ?? ''
    const files = await deps.listClientMemoryFiles(auth.workspace.client, typeFilter)
    return deps.sendJson({
      client: auth.workspace.client,
      displayName: auth.workspace.displayName,
      files: files.map(file => ({
        fileName: file.fileName,
        name: file.name,
        type: file.type,
        content: file.content,
        summary: file.summary,
        updatedAt: file.updatedAt,
      })),
    })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load memory.' }, 500)
  }
}

async function handleContentCalendarList(
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  try {
    const entries = await deps.listContentCalendarFromDb(auth.workspace.client)
    return deps.sendJson({ client: auth.workspace.client, entries })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load content calendar.' }, 500)
  }
}

async function handleContentCalendarUpdate(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const day = Number(pathname.split('/').pop())
  if (!Number.isFinite(day) || day < 1) return deps.sendJson({ error: 'Invalid day.' }, 400)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const patch = buildContentCalendarPatch(body, deps.sendJson)
    if (patch instanceof Response) return patch
    const updated = await deps.updateContentCalendarEntry(auth.workspace.client, day, patch)
    if (!updated) return deps.sendJson({ error: 'Entry not found.' }, 404)
    return deps.sendJson({ entry: updated })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to update entry.' }, 500)
  }
}

async function handleContentList(
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  try {
    const items = await deps.listContentFromDb(auth.workspace.client)
    return deps.sendJson({ client: auth.workspace.client, items })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to list content.' }, 500)
  }
}

async function handleContentItem(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response | null> {
  const id = pathname.split('/').pop() ?? ''

  if (req.method === 'GET') {
    return handleContentItemGet(id, auth, deps)
  }

  if (req.method === 'PATCH') {
    return handleContentItemUpdate(id, req, auth, deps)
  }

  if (req.method === 'DELETE') {
    return handleContentItemDelete(id, req, auth, deps)
  }

  return null
}

async function handleContentItemGet(
  id: string,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  try {
    const item = await deps.getContentFromDb(auth.workspace.client, id)
    if (!item) return deps.sendJson({ error: 'Not found.' }, 404)
    return deps.sendJson({ item })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load content item.' }, 500)
  }
}

async function handleContentItemUpdate(
  id: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const patch = buildContentPatch(body, deps.sendJson)
    if (patch instanceof Response) return patch
    const updated = await deps.updateContentMetadataInDb(auth.workspace.client, id, patch)
    if (!updated) return deps.sendJson({ error: 'Not found.' }, 404)
    return deps.sendJson({ item: updated })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to update content item.' }, 500)
  }
}

async function handleContentItemDelete(
  id: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  try {
    const ok = await deps.deleteContentFromDb(auth.workspace.client, id)
    if (!ok) return deps.sendJson({ error: 'Not found.' }, 404)
    return deps.sendJson({ ok: true })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to delete content item.' }, 500)
  }
}

async function handleCrmPipeline(
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)
  }

  try {
    const board = await deps.listCrmPipeline(client)
    return deps.sendJson(board)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load CRM pipeline.' }, 500)
  }
}

async function handleCrmContacts(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ client, contacts: [] })
  }

  try {
    const contacts = await deps.listCrmContacts(client, parseLimit(url, 250))
    return deps.sendJson({ client, contacts })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load CRM contacts.' }, 500)
  }
}

async function handleCrmOwners(
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ client, owners: [] })
  }

  try {
    const owners = await deps.listCrmOwners(client)
    return deps.sendJson({ client, owners })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load CRM owners.' }, 500)
  }
}

async function handleCrmContactCreate(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const input = buildCrmContactCreateInput(body, deps.sendJson)
    if (input instanceof Response) return input
    const contact = await deps.createCrmContact(auth.workspace.client, input)
    return deps.sendJson({ contact }, 201)
  } catch (err) {
    return crmWriteError(err, 'Failed to create CRM contact.', deps)
  }
}

async function handleCrmContactUpdate(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  const id = pathname.split('/').pop() ?? ''
  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const patch = buildCrmContactPatch(body, deps.sendJson)
    if (patch instanceof Response) return patch
    const contact = await deps.updateCrmContact(auth.workspace.client, id, patch)
    if (!contact) return deps.sendJson({ error: 'CRM contact not found.' }, 404)
    return deps.sendJson({ contact })
  } catch (err) {
    return crmWriteError(err, 'Failed to update CRM contact.', deps)
  }
}

async function handleCrmContactMerge(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  const parts = pathname.split('/')
  const targetId = parts[parts.length - 2] ?? ''
  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const sourceContactId = trimString(body.sourceContactId, 120)
    if (!sourceContactId) return deps.sendJson({ error: 'sourceContactId is required.' }, 400)
    const result = await deps.mergeCrmContacts(auth.workspace.client, targetId, sourceContactId)
    if (!result) return deps.sendJson({ error: 'CRM contact not found.' }, 404)
    return deps.sendJson({ result })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to merge CRM contacts.'
    const status = message.includes('different CRM contacts') ? 400 : 500
    return deps.sendJson({ error: message }, status)
  }
}

async function handleCrmDeals(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ client, deals: [] })
  }

  try {
    const deals = await deps.listCrmDeals(client, parseLimit(url, 250))
    return deps.sendJson({ client, deals })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load CRM deals.' }, 500)
  }
}

async function handleCrmDealCreate(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const input = buildCrmDealCreateInput(body, deps.sendJson)
    if (input instanceof Response) return input
    const deal = await deps.createCrmDeal(auth.workspace.client, input)
    return deps.sendJson({ deal }, 201)
  } catch (err) {
    return crmWriteError(err, 'Failed to create CRM deal.', deps)
  }
}

/**
 * Fire-and-forget Purchase conversion when a CRM deal transitions to won.
 * Opt-in per client: only clients with an outbound webhook subscribed to
 * 'deal.won' receive it (e.g. a client's lead-fanout `widget_purchase` branch fires Meta
 * CAPI Purchase + GA4 purchase). The deterministic `event_id` lets the
 * downstream dedup any re-fire. Never throws into the request path — a failed or
 * SSRF-blocked webhook must not fail the CRM write.
 */
function fireDealWonConversion(
  client: string,
  deal: CrmDealWithRelations,
  deps: Pick<WorkspaceDataRouteDeps, 'fireOutboundWebhooksForEvent' | 'logEvent'>,
): void {
  void deps
    .fireOutboundWebhooksForEvent(client, 'deal.won', {
      source: 'widget_purchase',
      event_id: `purchase_${deal.id}`,
      deal_id: deal.id,
      value: deal.value ?? null,
      currency: deal.currency ?? 'USD',
      email: deal.contact?.email ?? '',
      phone: deal.contact?.phone ?? '',
      title: deal.title ?? '',
    })
    .then(res => {
      if (res.matched > 0) {
        deps.logEvent('info', 'crm_deal_won_conversion_fired', {
          client, dealId: deal.id, matched: res.matched, ok: res.ok,
        })
      }
    })
    .catch(() => {
      // Best-effort: outbound webhook failure must not affect the CRM update.
    })
}

async function handleCrmDealUpdate(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  const id = pathname.split('/').pop() ?? ''
  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const patch = buildCrmDealPatch(body, deps.sendJson)
    if (patch instanceof Response) return patch
    // Capture prior status so we only fire the Purchase conversion on the
    // open -> won transition, not on every later edit of an already-won deal.
    const before = await deps.getCrmDeal(auth.workspace.client, id)
    const deal = await deps.updateCrmDeal(auth.workspace.client, id, patch)
    if (!deal) return deps.sendJson({ error: 'CRM deal not found.' }, 404)
    if (deal.status === 'won' && before?.status !== 'won') {
      fireDealWonConversion(auth.workspace.client, deal, deps)
    }
    return deps.sendJson({ deal })
  } catch (err) {
    return crmWriteError(err, 'Failed to update CRM deal.', deps)
  }
}

async function handleCrmActivities(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ client, activities: [] })
  }

  try {
    const activities = await deps.listCrmActivities(client, parseLimit(url, 250))
    return deps.sendJson({ client, activities })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load CRM activities.' }, 500)
  }
}

async function handleCrmActivityCreate(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!deps.isPostgresStorageEnabled()) return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const input = buildCrmActivityCreateInput(body, deps.sendJson)
    if (input instanceof Response) return input
    const activity = await deps.createCrmActivity(auth.workspace.client, input)
    return deps.sendJson({ activity }, 201)
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to create CRM activity.' }, 500)
  }
}

async function handleCrmBackfill(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ error: 'CRM storage is not configured for this environment.' }, 503)
  }

  try {
    const result = await deps.backfillCrmFromLeadDispositions(client, { limit: 1000 })
    return deps.sendJson({ result })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to backfill CRM records.' }, 500)
  }
}

async function handleLeadDispositionList(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ client, statuses: LEAD_DISPOSITION_STATUSES, rows: [] })
  }

  try {
    const rows = await deps.listLeadDispositions(client, parseLimit(url, 250))
    return deps.sendJson({ client, statuses: LEAD_DISPOSITION_STATUSES, rows })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load lead dispositions.' }, 500)
  }
}

async function handleLandingPageMetrics(
  auth: WorkspaceAuthContext,
  url: URL,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const client = auth.workspace.client
  const days = parseDays(url, 30)
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({
      client,
      days,
      since,
      rows: [],
      totals: emptyLandingPageTotals(),
    })
  }

  try {
    const result = await deps.listLandingPageMetrics(client, {
      since,
      limit: parseLimit(url, 50),
    })
    return deps.sendJson({ ...result, days })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to load landing page metrics.' }, 500)
  }
}

async function handleLeadDispositionSync(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({
      result: {
        client,
        imported: 0,
        scanned: 0,
        sources: { deals: 0, leads: 0 },
        warnings: ['Lead disposition storage is not configured for this environment.'],
      },
      rows: [],
      statuses: LEAD_DISPOSITION_STATUSES,
    })
  }

  try {
    const result = await deps.syncPipedriveLeadDispositions(client)
    await deps.backfillCrmFromLeadDispositions(client, { limit: 1000 }).catch(err => {
      deps.logEvent('warn', 'crm_backfill_after_lead_sync_failed', {
        client,
        error: err instanceof Error ? err.message : String(err),
      })
    })
    const rows = await deps.listLeadDispositions(client, 250)
    return deps.sendJson({ result, rows, statuses: LEAD_DISPOSITION_STATUSES })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to sync Pipedrive leads.' }, 500)
  }
}

async function handleLeadDispositionUpdate(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const client = auth.workspace.client
  if (!deps.isPostgresStorageEnabled()) {
    return deps.sendJson({ error: 'Lead disposition storage is not configured for this environment.' }, 503)
  }

  const id = Number(pathname.split('/').pop())
  if (!Number.isFinite(id) || id < 1) return deps.sendJson({ error: 'Invalid lead row id.' }, 400)

  try {
    const body = await readJsonObject(req)
    if (!body) return deps.sendJson({ error: 'Invalid JSON body.' }, 400)
    const patch = buildLeadDispositionPatch(body, deps.sendJson)
    if (patch instanceof Response) return patch
    const row = await deps.updateLeadDisposition(client, id, patch)
    if (!row) return deps.sendJson({ error: 'Lead row not found.' }, 404)
    await deps.upsertCrmFromLeadDisposition(row).catch(err => {
      deps.logEvent('warn', 'crm_mirror_after_lead_update_failed', {
        client,
        id,
        error: err instanceof Error ? err.message : String(err),
      })
    })
    return deps.sendJson({ row })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to update lead disposition.' }, 500)
  }
}

async function handleSessionDelete(
  pathname: string,
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceDataRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const sessionId = pathname.split('/').pop() ?? ''
  try {
    const owns = await deps.sessionBelongsToClient(auth.workspace.client, sessionId)
    if (!owns) return deps.sendJson({ error: 'Not found.' }, 404)
    const ok = await deps.deleteSession(auth.workspace.client, sessionId)
    if (!ok) return deps.sendJson({ error: 'Not found.' }, 404)
    deps.logEvent('info', 'session_deleted', { client: auth.workspace.client, sessionId })
    return deps.sendJson({ ok: true })
  } catch (err) {
    return deps.sendJson({ error: err instanceof Error ? err.message : 'Failed to delete session.' }, 500)
  }
}

async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return null
  return body as Record<string, unknown>
}

function parseLimit(url: URL, fallback: number): number {
  const raw = Number(url.searchParams.get('limit') ?? fallback)
  if (!Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(1000, Math.floor(raw)))
}

function parseDays(url: URL, fallback: number): number {
  const raw = Number(url.searchParams.get('days') ?? fallback)
  if (!Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(365, Math.floor(raw)))
}

function emptyLandingPageTotals() {
  return {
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
  }
}

function crmWriteError(err: unknown, fallback: string, deps: Pick<WorkspaceDataRouteDeps, 'sendJson'>): Response {
  const message = err instanceof Error ? err.message : fallback
  const isClientError = message.includes('CRM owner') || message.includes('CRM custom fields')
  return deps.sendJson({ error: message }, isClientError ? 400 : 500)
}

function trimString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function nullableString(value: unknown, max: number): string | null | undefined {
  if (value === null) return null
  if (typeof value === 'undefined') return undefined
  return trimString(value, max)
}

function nullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value === 'undefined') return undefined
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[$,]/g, '').trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function hasBodyField(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key)
}

function readCrmCustomFields(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): Record<string, unknown> | Response | undefined {
  if (!hasBodyField(body, 'customFields')) return undefined
  const value = body.customFields
  if (value === null || typeof value === 'undefined') return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return sendJson({ error: 'customFields must be an object.' }, 400)
  }

  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 20) return sendJson({ error: 'customFields supports up to 20 fields.' }, 400)

  const customFields: Record<string, unknown> = {}
  for (const [rawKey, rawValue] of entries) {
    const key = trimString(rawKey, 60)
    if (!key) continue
    if (typeof rawValue === 'string') customFields[key] = rawValue.slice(0, 500)
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) customFields[key] = rawValue
    if (typeof rawValue === 'boolean' || rawValue === null) customFields[key] = rawValue
  }
  return customFields
}

function buildCrmContactCreateInput(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmContactCreateInput | Response {
  const customFields = readCrmCustomFields(body, sendJson)
  if (customFields instanceof Response) return customFields
  const input: CrmContactCreateInput = {
    email: nullableString(body.email, 320),
    phone: nullableString(body.phone, 80),
    firstName: nullableString(body.firstName, 120),
    lastName: nullableString(body.lastName, 120),
    displayName: nullableString(body.displayName, 240),
    companyName: nullableString(body.companyName, 240),
    title: nullableString(body.title, 180),
    address: nullableString(body.address, 500),
    city: nullableString(body.city, 160),
    state: nullableString(body.state, 80),
    zip: nullableString(body.zip, 40),
    ownerUserId: nullableString(body.ownerUserId, 120),
    customFields,
  }
  const hasIdentity = Boolean(input.email || input.phone || input.firstName || input.lastName || input.displayName)
  return hasIdentity ? input : sendJson({ error: 'Contact name, email, or phone is required.' }, 400)
}

function buildCrmContactPatch(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmContactUpdateInput | Response {
  const patch: CrmContactUpdateInput = {}
  const editableFields = [
    'email',
    'phone',
    'firstName',
    'lastName',
    'displayName',
    'companyName',
    'ownerUserId',
    'customFields',
    'title',
    'address',
    'city',
    'state',
    'zip',
  ] as const
  const hasEditableField = editableFields.some(key => hasBodyField(body, key))
  if (!hasEditableField) return sendJson({ error: 'At least one contact field is required.' }, 400)
  const customFields = readCrmCustomFields(body, sendJson)
  if (customFields instanceof Response) return customFields
  if (hasBodyField(body, 'email')) patch.email = nullableString(body.email, 320)
  if (hasBodyField(body, 'phone')) patch.phone = nullableString(body.phone, 80)
  if (hasBodyField(body, 'firstName')) patch.firstName = nullableString(body.firstName, 120)
  if (hasBodyField(body, 'lastName')) patch.lastName = nullableString(body.lastName, 120)
  if (hasBodyField(body, 'displayName')) patch.displayName = nullableString(body.displayName, 240)
  if (hasBodyField(body, 'companyName')) patch.companyName = nullableString(body.companyName, 240)
  if (hasBodyField(body, 'ownerUserId')) patch.ownerUserId = nullableString(body.ownerUserId, 120)
  if (typeof customFields !== 'undefined') patch.customFields = customFields
  if (hasBodyField(body, 'title')) patch.title = nullableString(body.title, 180)
  if (hasBodyField(body, 'address')) patch.address = nullableString(body.address, 500)
  if (hasBodyField(body, 'city')) patch.city = nullableString(body.city, 160)
  if (hasBodyField(body, 'state')) patch.state = nullableString(body.state, 80)
  if (hasBodyField(body, 'zip')) patch.zip = nullableString(body.zip, 40)
  return patch
}

function buildCrmDealCreateInput(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmDealCreateInput | Response {
  const title = trimString(body.title, 240)
  if (!title) return sendJson({ error: 'Deal title is required.' }, 400)
  const value = nullableNumber(body.value)
  const contactInput = buildCrmContactCreateInputAllowEmpty(body, sendJson)
  if (contactInput instanceof Response) return contactInput
  if (typeof body.value !== 'undefined' && typeof value === 'undefined') {
    return sendJson({ error: 'Deal value must be a number.' }, 400)
  }
  return {
    ...contactInput,
    title,
    contactId: nullableString(body.contactId, 120),
    companyId: nullableString(body.companyId, 120),
    stageId: nullableString(body.stageId, 120),
    value,
    currency: nullableString(body.currency, 16),
    notes: nullableString(body.notes, 4000),
  }
}

function buildCrmContactCreateInputAllowEmpty(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmContactCreateInput | Response {
  const customFields = readCrmCustomFields(body, sendJson)
  if (customFields instanceof Response) return customFields
  return {
    email: nullableString(body.email, 320),
    phone: nullableString(body.phone, 80),
    firstName: nullableString(body.firstName, 120),
    lastName: nullableString(body.lastName, 120),
    displayName: nullableString(body.displayName, 240),
    companyName: nullableString(body.companyName, 240),
    title: nullableString(body.title, 180),
    address: nullableString(body.address, 500),
    city: nullableString(body.city, 160),
    state: nullableString(body.state, 80),
    zip: nullableString(body.zip, 40),
    ownerUserId: nullableString(body.ownerUserId, 120),
    customFields,
  }
}

function buildCrmDealPatch(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmDealUpdateInput | Response {
  const patch: CrmDealUpdateInput = {}
  const title = nullableString(body.title, 240)
  const stageId = nullableString(body.stageId, 120)
  const status = nullableString(body.status, 40)
  const value = nullableNumber(body.value)
  const currency = nullableString(body.currency, 16)
  const notes = nullableString(body.notes, 4000)
  const ownerUserId = nullableString(body.ownerUserId, 120)
  const customFields = readCrmCustomFields(body, sendJson)
  if (customFields instanceof Response) return customFields

  if (typeof body.title !== 'undefined') {
    if (!title) return sendJson({ error: 'Deal title cannot be empty.' }, 400)
    patch.title = title
  }
  if (typeof body.stageId !== 'undefined') {
    if (!stageId) return sendJson({ error: 'stageId cannot be empty.' }, 400)
    patch.stageId = stageId
  }
  if (typeof body.status !== 'undefined') {
    if (!isCrmDealStatus(status)) return sendJson({ error: 'Invalid deal status.' }, 400)
    patch.status = status
  }
  if (typeof body.value !== 'undefined') {
    if (typeof value === 'undefined') return sendJson({ error: 'Deal value must be a number.' }, 400)
    patch.value = value
  }
  if (typeof body.currency !== 'undefined') patch.currency = currency
  if (typeof body.notes !== 'undefined') patch.notes = notes
  if (typeof body.ownerUserId !== 'undefined') patch.ownerUserId = ownerUserId
  if (typeof customFields !== 'undefined') patch.customFields = customFields
  if (Object.keys(patch).length === 0) return sendJson({ error: 'No updatable fields provided.' }, 400)
  return patch
}

function isCrmDealStatus(value: string | null | undefined): value is CrmDealStatus {
  return value === 'open' || value === 'won' || value === 'lost' || value === 'spam'
}

function buildCrmActivityCreateInput(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): CrmActivityCreateInput | Response {
  const subject = trimString(body.subject, 240)
  if (!subject) return sendJson({ error: 'Activity subject is required.' }, 400)
  return {
    dealId: nullableString(body.dealId, 120),
    contactId: nullableString(body.contactId, 120),
    companyId: nullableString(body.companyId, 120),
    type: nullableString(body.type, 40),
    subject,
    body: nullableString(body.body, 4000),
    status: nullableString(body.status, 40),
    dueAt: nullableString(body.dueAt, 80),
  }
}

function buildContentCalendarPatch(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): Parameters<typeof updateContentCalendarEntry>[2] | Response {
  const patch: Parameters<typeof updateContentCalendarEntry>[2] = {}
  if (typeof body.status === 'string') {
    if (!(ALLOWED_CONTENT_CALENDAR_STATUSES as readonly string[]).includes(body.status)) {
      return sendJson({
        error: `Invalid status. Allowed: ${ALLOWED_CONTENT_CALENDAR_STATUSES.join(', ')}`,
      }, 400)
    }
    patch.status = body.status as ContentCalendarStatus
  }
  if (typeof body.title === 'string') patch.title = body.title
  if (typeof body.hook === 'string' || body.hook === null) patch.hook = body.hook as string | null
  if (typeof body.hashtags === 'string' || body.hashtags === null) patch.hashtags = body.hashtags as string | null
  if (typeof body.notes === 'string' || body.notes === null) patch.notes = body.notes as string | null
  if (typeof body.body === 'string' || body.body === null) patch.body = body.body as string | null
  if (Object.keys(patch).length === 0) return sendJson({ error: 'No updatable fields provided.' }, 400)
  return patch
}

function buildContentPatch(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): { name?: string; notes?: string } | Response {
  const patch: { name?: string; notes?: string } = {}
  if (typeof body.name === 'string') {
    const trimmed = body.name.trim()
    if (!trimmed) return sendJson({ error: 'name cannot be empty.' }, 400)
    if (trimmed.length > 300) return sendJson({ error: 'name too long.' }, 400)
    patch.name = trimmed
  }
  if (typeof body.notes === 'string') {
    if (body.notes.length > 4000) return sendJson({ error: 'notes too long.' }, 400)
    patch.notes = body.notes
  }
  if (Object.keys(patch).length === 0) return sendJson({ error: 'No updatable fields provided.' }, 400)
  return patch
}

function buildLeadDispositionPatch(
  body: Record<string, unknown>,
  sendJson: JsonResponse,
): { disposition?: LeadDispositionStatus; notes?: string | null } | Response {
  const patch: { disposition?: LeadDispositionStatus; notes?: string | null } = {}
  if (typeof body.disposition === 'string') {
    if (!(LEAD_DISPOSITION_STATUSES as readonly string[]).includes(body.disposition)) {
      return sendJson({ error: `Invalid disposition. Allowed: ${LEAD_DISPOSITION_STATUSES.join(', ')}` }, 400)
    }
    patch.disposition = body.disposition as LeadDispositionStatus
  }
  if (typeof body.notes === 'string' || body.notes === null) patch.notes = body.notes as string | null
  if (Object.keys(patch).length === 0) return sendJson({ error: 'No updatable fields provided.' }, 400)
  return patch
}
