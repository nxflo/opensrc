// Lightweight wrappers for the data browser. Reuses workspace-scoped
// endpoints; SSE for the ticker.

const HEADERS = { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' } as const

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: { ...HEADERS, ...(init?.headers ?? {}) },
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json() as { error?: unknown }
      if (typeof body.error === 'string' && body.error.trim()) detail = body.error.trim()
    } catch {
      // Fall back to statusText when the server did not return a JSON error.
    }
    throw new Error(`${res.status}: ${detail}`)
  }
  return res.json() as Promise<T>
}

// ── CAPI events (Meta realtime endpoint) ───────────────────────────
// Shape of /api/integrations/meta/realtime — verified in
// src/apps/daemon/webServer.ts line ~3337. capiEvents is a wrapper object
// with `recent: CapiEvent[]` inside; whole field is null when Meta isn't
// connected. NEVER treat capiEvents as an array directly.

export interface CapiEvent {
  id: number
  eventName: string
  platform: string
  actionSource: string
  success: boolean
  error?: string | null
  createdAt: string
  userZip?: string | null
  customData?: Record<string, unknown>
}

export interface CapiEventsBlock {
  available: boolean
  recent: CapiEvent[]
  todayStats?: { count?: number; events?: Record<string, number> } | null
}

export interface MetaRealtimePayload {
  connected: boolean
  message?: string
  warnings?: string[]
  adAccount?: { id: string; name?: string } | null
  snapshot?: unknown
  capiEvents: CapiEventsBlock | null
}

export const LEAD_DISPOSITION_STATUSES = [
  'new',
  'contacted',
  'estimate_scheduled',
  'estimate_sent',
  'won',
  'lost',
  'spam',
  'open',
] as const

export type LeadDispositionStatus = typeof LEAD_DISPOSITION_STATUSES[number]
export type CrmCustomFields = Record<string, string | number | boolean | null>

export interface LeadDispositionRow {
  id: number
  source: string
  sourceId: string
  submittedAt: string | null
  contactName: string | null
  firstName: string | null
  lastName: string | null
  email: string | null
  phone: string | null
  company: string | null
  service: string | null
  projectType: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  message: string | null
  landingPage: string | null
  referer: string | null
  utm: Record<string, string> | null
  disposition: LeadDispositionStatus
  stageId: string | null
  stageName: string | null
  pipelineId: string | null
  dealValue: number | null
  currency: string | null
  raw: Record<string, unknown>
  metadata: Record<string, unknown>
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface LeadDispositionsPayload {
  client: string
  statuses: readonly LeadDispositionStatus[]
  rows: LeadDispositionRow[]
}

export interface LeadDispositionSyncPayload {
  result: {
    client: string
    imported: number
    scanned: number
    sources: { deals: number; leads: number }
    warnings: string[]
  }
  statuses: readonly LeadDispositionStatus[]
  rows: LeadDispositionRow[]
}

export interface CrmDeal {
  id: string
  client: string
  title: string
  contactId: string | null
  companyId: string | null
  ownerUserId: string | null
  ownerName: string | null
  ownerEmail: string | null
  pipelineId: string
  stageId: string
  status: 'open' | 'won' | 'lost' | 'spam'
  value: number | null
  currency: string | null
  source: string | null
  sourceId: string | null
  submittedAt: string | null
  expectedCloseAt: string | null
  notes: string | null
  customFields: CrmCustomFields
  raw?: Record<string, unknown>
  metadata?: Record<string, unknown>
  createdAt: string
  updatedAt: string
  contact?: { id: string; displayName: string | null; email: string | null; phone: string | null } | null
  company?: { id: string; name: string } | null
  owner?: { id: string; displayName: string | null; email: string } | null
}

export interface CrmStage {
  id: string
  key: string
  name: string
  disposition: LeadDispositionStatus | null
  position: number
  probability: number
  terminalStatus: 'open' | 'won' | 'lost' | 'spam' | null
  deals: CrmDeal[]
}

export interface CrmPipelinePayload {
  client: string
  pipeline: {
    id: string
    name: string
    isDefault: boolean
    position: number
  }
  stages: CrmStage[]
}

export interface CrmContact {
  id: string
  client: string
  email: string | null
  phone: string | null
  firstName: string | null
  lastName: string | null
  displayName: string | null
  companyId: string | null
  ownerUserId: string | null
  ownerName: string | null
  ownerEmail: string | null
  title: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  source: string | null
  customFields: CrmCustomFields
  createdAt: string
  updatedAt: string
}

export interface CrmOwner {
  id: string
  email: string
  displayName: string | null
  role: string
}

export interface CrmContactMergeResult {
  target: CrmContact
  merged: CrmContact
  movedDeals: number
  movedActivities: number
}

export interface CrmActivity {
  id: number
  client: string
  contactId: string | null
  companyId: string | null
  dealId: string | null
  type: string
  subject: string
  body: string | null
  status: string
  dueAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface LandingPageMetric {
  key: string
  pageUrl: string | null
  pagePath: string
  pageTitle: string | null
  views: number
  uniqueVisitors: number
  leads: number
  wonLeads: number
  openLeads: number
  lostLeads: number
  pipelineValue: number
  conversionRate: number | null
  capiEvents: number
  capiSuccesses: number
  lastViewAt: string | null
  lastLeadAt: string | null
}

export interface LandingPageMetricsPayload {
  client: string
  days: number
  since: string
  rows: LandingPageMetric[]
  totals: {
    views: number
    uniqueVisitors: number
    leads: number
    wonLeads: number
    openLeads: number
    lostLeads: number
    pipelineValue: number
    conversionRate: number | null
    capiEvents: number
    capiSuccesses: number
  }
}

export interface CrmContactInput {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  displayName?: string | null
  companyName?: string | null
  ownerUserId?: string | null
  customFields?: CrmCustomFields | null
  title?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
}

export interface CrmContactPatch extends CrmContactInput {}

export interface CrmDealInput extends CrmContactInput {
  title: string
  contactId?: string | null
  companyId?: string | null
  stageId?: string | null
  value?: number | null
  currency?: string | null
  notes?: string | null
}

export interface CrmDealPatch {
  title?: string
  stageId?: string
  status?: 'open' | 'won' | 'lost' | 'spam'
  ownerUserId?: string | null
  value?: number | null
  currency?: string | null
  notes?: string | null
  customFields?: CrmCustomFields | null
}

export interface CrmActivityInput {
  dealId?: string | null
  contactId?: string | null
  companyId?: string | null
  type?: string | null
  subject: string
  body?: string | null
  status?: string | null
  dueAt?: string | null
}

export const dataApi = {
  metaRealtime: () => request<MetaRealtimePayload>('/api/integrations/meta/realtime'),
  crmPipeline: () => request<CrmPipelinePayload>('/api/crm/pipeline'),
  crmContacts: (limit = 250) => request<{ client: string; contacts: CrmContact[] }>(`/api/crm/contacts?limit=${limit}`),
  crmOwners: () => request<{ client: string; owners: CrmOwner[] }>('/api/crm/owners'),
  crmBackfill: () => request<{ result: { client: string; scanned: number; imported: number } }>('/api/crm/backfill', { method: 'POST' }),
  createCrmContact: (input: CrmContactInput) =>
    request<{ contact: CrmContact }>('/api/crm/contacts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateCrmContact: (id: string, patch: CrmContactPatch) =>
    request<{ contact: CrmContact }>(`/api/crm/contacts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  mergeCrmContacts: (targetId: string, sourceContactId: string) =>
    request<{ result: CrmContactMergeResult }>(`/api/crm/contacts/${encodeURIComponent(targetId)}/merge`, {
      method: 'POST',
      body: JSON.stringify({ sourceContactId }),
    }),
  createCrmDeal: (input: CrmDealInput) =>
    request<{ deal: CrmDeal }>('/api/crm/deals', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateCrmDeal: (id: string, patch: CrmDealPatch) =>
    request<{ deal: CrmDeal }>(`/api/crm/deals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  createCrmActivity: (input: CrmActivityInput) =>
    request<{ activity: CrmActivity }>('/api/crm/activities', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  crmActivities: (limit = 250) => request<{ client: string; activities: CrmActivity[] }>(`/api/crm/activities?limit=${limit}`),
  landingPageMetrics: (days = 30, limit = 50) =>
    request<LandingPageMetricsPayload>(`/api/data/landing-pages/metrics?days=${days}&limit=${limit}`),
  leadDispositions: () => request<LeadDispositionsPayload>('/api/data/lead-dispositions'),
  syncLeadDispositions: () => request<LeadDispositionSyncPayload>('/api/data/lead-dispositions/sync', { method: 'POST' }),
  updateLeadDisposition: (id: number, patch: { disposition?: LeadDispositionStatus; notes?: string | null }) =>
    request<{ row: LeadDispositionRow }>(`/api/data/lead-dispositions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
}

// Always returns a CapiEvent[] no matter what state the response is in —
// this is the only function callers should use to extract the event list.
export function extractCapiEvents(payload: MetaRealtimePayload | null): CapiEvent[] {
  if (!payload) return []
  if (!payload.capiEvents) return []
  if (!Array.isArray(payload.capiEvents.recent)) return []
  return payload.capiEvents.recent
}
