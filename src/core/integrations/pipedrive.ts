import { createHmac, timingSafeEqual } from 'crypto'
import { loadToken, saveToken, deleteToken } from './adPlatformBase.js'
import { invalidateManifestCache } from './manifest.js'
import { sendMetaCAPIEvent } from './capi/meta.js'
import { sendGA4Event } from './capi/ga4.js'
import type { CAPIEventName, CAPISendResult } from './capi/types.js'
import {
  leadDispositionFromPipedrive,
  sanitizeLeadDispositionInput,
  upsertSanitizedLeadDisposition,
} from '../storage/postgres/leadDispositions.js'
import { upsertCrmFromLeadDisposition } from '../storage/postgres/crm.js'

const PLATFORM = 'pipedrive'

// ── Config persistence ────────────────────────────────────────────────

export interface PipedriveConfig {
  apiToken: string
  companyDomain: string
  webhookSecret?: string
  fieldMap?: PipedriveFieldMap
  /** The workspace's website, sent as the CAPI event_source_url on fanned-out leads; omitted when unset. */
  eventSourceUrl?: string
  connectedAt: string
  updatedAt: string
}

export interface PipedriveFieldMap {
  // Pipedrive custom-field keys (40-char hashes) for the values we want to
  // forward. These are set per-account in Pipedrive — admin must populate
  // via the Pipedrive UI and copy the field key into config.
  emailKey?: string
  phoneKey?: string
  gclidKey?: string
  fbpKey?: string
  fbcKey?: string
  ga4ClientIdKey?: string
  sourceKey?: string
  valueKey?: string
}

export async function savePipedriveConfig(client: string, config: PipedriveConfig): Promise<void> {
  await saveToken(client, PLATFORM, {
    accessToken: config.apiToken,
    connectedAt: config.connectedAt,
    updatedAt: config.updatedAt,
    extra: {
      companyDomain: config.companyDomain,
      webhookSecret: config.webhookSecret,
      fieldMap: config.fieldMap,
      eventSourceUrl: config.eventSourceUrl,
    },
  })
  invalidateManifestCache(client)
}

export async function loadPipedriveConfig(client: string): Promise<PipedriveConfig | null> {
  const record = await loadToken(client, PLATFORM)
  if (!record?.accessToken) return null
  const extra = (record.extra ?? {}) as Record<string, unknown>
  return {
    apiToken: record.accessToken,
    companyDomain: String(extra.companyDomain ?? ''),
    webhookSecret: extra.webhookSecret as string | undefined,
    fieldMap: (extra.fieldMap as PipedriveFieldMap | undefined) ?? undefined,
    eventSourceUrl: typeof extra.eventSourceUrl === 'string' && extra.eventSourceUrl.trim()
      ? extra.eventSourceUrl.trim()
      : undefined,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function disconnectPipedrive(client: string): Promise<boolean> {
  const deleted = await deleteToken(client, PLATFORM)
  invalidateManifestCache(client)
  return deleted
}

// ── Webhook auth ──────────────────────────────────────────────────────

/**
 * Pipedrive webhooks v2 authenticate either via:
 *   (a) HTTP Basic auth (username/password set when registering the webhook), or
 *   (b) HMAC-SHA256 signature in `x-pipedrive-signature` (if signing secret set).
 *
 * We prefer (b) when configured. (a) is checked at the webserver layer.
 */
export function verifyPipedriveSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
  // Pipedrive sends the hex digest directly (no scheme prefix).
  if (signatureHeader.length !== expected.length) return false
  try {
    return timingSafeEqual(Buffer.from(signatureHeader, 'utf8'), Buffer.from(expected, 'utf8'))
  } catch {
    return false
  }
}

// ── Event parsing ─────────────────────────────────────────────────────

export type PipedriveEntity = 'lead' | 'deal' | 'person' | 'activity' | 'organization'
export type PipedriveAction = 'create' | 'change' | 'delete' | 'merge'

export interface PipedriveEventMeta {
  entity: PipedriveEntity
  action: PipedriveAction
  id: string
  companyId?: string
  userId?: string
  timestamp?: string
}

export interface NormalizedLead {
  leadId: string
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  gclid?: string
  fbp?: string
  fbc?: string
  ga4ClientId?: string
  source?: string
  value?: number
  currency?: string
  raw: Record<string, unknown>
}

interface PipedriveWebhookPayload {
  meta?: {
    entity?: string
    action?: string
    id?: string | number
    company_id?: string | number
    user_id?: string | number
    timestamp?: string
  }
  data?: Record<string, unknown>
  previous?: Record<string, unknown>
}

export function parsePipedriveWebhook(body: string): {
  meta: PipedriveEventMeta
  data: Record<string, unknown>
} | null {
  let payload: PipedriveWebhookPayload
  try {
    payload = JSON.parse(body) as PipedriveWebhookPayload
  } catch {
    return null
  }

  const meta = payload.meta
  if (!meta?.entity || !meta?.action || meta.id === undefined) return null

  const entity = meta.entity as PipedriveEntity
  const action = meta.action as PipedriveAction

  return {
    meta: {
      entity,
      action,
      id: String(meta.id),
      companyId: meta.company_id !== undefined ? String(meta.company_id) : undefined,
      userId: meta.user_id !== undefined ? String(meta.user_id) : undefined,
      timestamp: meta.timestamp,
    },
    data: payload.data ?? {},
  }
}

export function normalizeLead(
  data: Record<string, unknown>,
  fieldMap: PipedriveFieldMap = {},
): NormalizedLead {
  const get = (key?: string) => (key ? (data[key] as string | undefined) : undefined)

  // Pipedrive person email/phone are arrays of `{ value, primary, label }`.
  const person = (data.person ?? {}) as Record<string, unknown>
  const emails = (data.email ?? person.email) as Array<{ value?: string; primary?: boolean }> | undefined
  const phones = (data.phone ?? person.phone) as Array<{ value?: string; primary?: boolean }> | undefined
  const primaryEmail =
    emails?.find(e => e.primary)?.value ??
    emails?.[0]?.value ??
    get(fieldMap.emailKey)
  const primaryPhone =
    phones?.find(p => p.primary)?.value ??
    phones?.[0]?.value ??
    get(fieldMap.phoneKey)

  const valueRaw = get(fieldMap.valueKey)
  const value = valueRaw ? Number(valueRaw) : undefined

  // Lead value can also be on the deal/lead itself as `value: { amount, currency }`.
  const valueObj = data.value as { amount?: number; currency?: string } | undefined

  return {
    leadId: String(data.id ?? ''),
    email: primaryEmail,
    phone: primaryPhone,
    firstName: data.first_name as string | undefined,
    lastName: data.last_name as string | undefined,
    gclid: get(fieldMap.gclidKey),
    fbp: get(fieldMap.fbpKey),
    fbc: get(fieldMap.fbcKey),
    ga4ClientId: get(fieldMap.ga4ClientIdKey),
    source: get(fieldMap.sourceKey) ?? (data.source_name as string | undefined),
    value: Number.isFinite(value) ? value : valueObj?.amount,
    currency: valueObj?.currency,
    raw: data,
  }
}

// ── Fan-out ───────────────────────────────────────────────────────────

export interface FanOutResult {
  meta: CAPISendResult | { skipped: true; reason: string }
  ga4: { success: boolean; error?: string } | { skipped: true; reason: string }
}

/**
 * Map a Pipedrive entity+action to a Meta CAPI event name.
 * `lead.create` and `deal.create` both trigger `Lead`. `deal.change` to
 * a "won" stage triggers `Purchase`. Adjust as your stage logic matures.
 */
export function eventNameFor(
  meta: PipedriveEventMeta,
  isWon = false,
): CAPIEventName | null {
  if (meta.entity === 'lead' && meta.action === 'create') return 'Lead'
  if (meta.entity === 'deal' && meta.action === 'create') return 'Lead'
  if (meta.entity === 'deal' && meta.action === 'change' && isWon) return 'Purchase'
  return null
}

export async function fanOutLead(
  client: string,
  meta: PipedriveEventMeta,
  lead: NormalizedLead,
  opts: { eventName?: CAPIEventName; eventSourceUrl?: string } = {},
): Promise<FanOutResult> {
  const eventName = opts.eventName ?? eventNameFor(meta)
  if (!eventName) {
    return {
      meta: { skipped: true, reason: `no event mapping for ${meta.entity}.${meta.action}` },
      ga4: { skipped: true, reason: `no event mapping for ${meta.entity}.${meta.action}` },
    }
  }

  // Stable event id for dedup with browser pixel (if it also fires Lead).
  const eventId = `pd_${meta.entity}_${meta.id}_${meta.action}`

  const metaResult = await sendMetaCAPIEvent(client, {
    eventName,
    actionSource: 'system_generated',
    eventSourceUrl: opts.eventSourceUrl,
    eventId,
    value: lead.value,
    currency: lead.currency,
    userData: {
      email: lead.email,
      phone: lead.phone,
      firstName: lead.firstName,
      lastName: lead.lastName,
      externalId: lead.leadId || undefined,
      fbp: lead.fbp,
      fbc: lead.fbc,
    },
    customData: {
      lead_source: lead.source ?? 'pipedrive',
      pipedrive_entity: meta.entity,
      pipedrive_action: meta.action,
    },
  })

  // GA4 needs a client_id. Use the captured one if available, else fall back
  // to a deterministic id from the lead — it won't link sessions, but at
  // least the event lands and contributes to conversion counts.
  const ga4Result = lead.ga4ClientId || lead.leadId
    ? await sendGA4Event(client, {
        clientId: lead.ga4ClientId ?? `pd.${lead.leadId}`,
        events: [
          {
            name: eventName === 'Purchase' ? 'purchase' : 'generate_lead',
            params: {
              currency: lead.currency ?? 'USD',
              value: lead.value ?? 0,
              source: lead.source ?? 'pipedrive',
            },
          },
        ],
      })
    : { skipped: true as const, reason: 'no ga4ClientId or leadId for client_id' }

  return { meta: metaResult, ga4: ga4Result }
}

// ── Lead disposition sync ─────────────────────────────────────────────

interface PipedriveListResponse {
  success?: boolean
  data?: unknown
  additional_data?: {
    pagination?: {
      start?: number
      limit?: number
      more_items_in_collection?: boolean
      next_start?: number
    }
  }
}

export interface PipedriveDispositionSyncResult {
  client: string
  imported: number
  scanned: number
  sources: { deals: number; leads: number }
  warnings: string[]
}

function pipedriveBaseUrl(config: PipedriveConfig): string {
  const domain = config.companyDomain
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim()
  if (!domain) throw new Error('Pipedrive company domain missing.')
  return `https://${domain}.pipedrive.com/api/v1`
}

async function pipedriveGet(config: PipedriveConfig, path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<PipedriveListResponse> {
  const url = new URL(`${pipedriveBaseUrl(config)}${path}`)
  url.searchParams.set('api_token', config.apiToken)
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    url.searchParams.set(key, String(value))
  }
  const res = await fetch(url)
  if (!res.ok) {
    let msg = ''
    try { msg = (await res.json() as { error?: string; error_info?: string }).error ?? '' } catch { /* ignore */ }
    throw new Error(msg || `Pipedrive ${path} failed with HTTP ${res.status}`)
  }
  return await res.json() as PipedriveListResponse
}

async function listPipedriveItems(
  config: PipedriveConfig,
  path: string,
  params: Record<string, string | number | boolean | undefined>,
  maxItems: number,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  let start = 0
  while (out.length < maxItems) {
    const payload = await pipedriveGet(config, path, { ...params, start, limit: Math.min(500, maxItems - out.length) })
    const rows = Array.isArray(payload.data) ? payload.data.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object' && !Array.isArray(row))) : []
    out.push(...rows)
    const pagination = payload.additional_data?.pagination
    if (!pagination?.more_items_in_collection) break
    const nextStart = Number(pagination.next_start)
    if (!Number.isFinite(nextStart) || nextStart === start) break
    start = nextStart
  }
  return out
}

async function loadStageNames(config: PipedriveConfig): Promise<Map<string, string>> {
  try {
    const payload = await pipedriveGet(config, '/stages')
    const rows = Array.isArray(payload.data) ? payload.data : []
    const map = new Map<string, string>()
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const obj = row as Record<string, unknown>
      if (obj.id == null || typeof obj.name !== 'string') continue
      map.set(String(obj.id), obj.name)
    }
    return map
  } catch {
    return new Map()
  }
}

function itemId(row: Record<string, unknown>): string {
  const id = row.id ?? row.lead_id ?? row.uuid
  return id == null ? '' : String(id)
}

export async function syncPipedriveLeadDispositions(
  client: string,
  opts: { maxItems?: number } = {},
): Promise<PipedriveDispositionSyncResult> {
  const config = await loadPipedriveConfig(client)
  if (!config) throw new Error('Pipedrive is not configured for this workspace.')
  const maxItems = Math.max(1, Math.min(2000, Math.floor(opts.maxItems ?? 1000)))
  const warnings: string[] = []
  const stageNames = await loadStageNames(config)
  let imported = 0
  let scanned = 0
  let dealsCount = 0
  let leadsCount = 0

  const upsertItem = async (entity: 'deal' | 'lead', row: Record<string, unknown>) => {
    const id = itemId(row)
    if (!id) return
    scanned += 1
    if (entity === 'deal') dealsCount += 1
    if (entity === 'lead') leadsCount += 1
    const lead = normalizeLead(row, config.fieldMap)
    const stageId = row.stage_id == null ? undefined : String(row.stage_id)
    const saved = await upsertSanitizedLeadDisposition(sanitizeLeadDispositionInput(leadDispositionFromPipedrive(
      client,
      { entity, action: 'change', id, timestamp: typeof row.update_time === 'string' ? row.update_time : undefined },
      { ...lead, leadId: lead.leadId || id },
      { stageName: stageId ? stageNames.get(stageId) ?? null : null },
    )))
    if (!saved) return
    imported += 1
    await upsertCrmFromLeadDisposition(saved).catch(err => {
      warnings.push(`CRM mirror skipped for ${entity}:${id}: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  try {
    const deals = await listPipedriveItems(config, '/deals', { status: 'all_not_deleted' }, maxItems)
    for (const deal of deals) await upsertItem('deal', deal)
  } catch (err) {
    warnings.push(`deals sync skipped: ${err instanceof Error ? err.message : String(err)}`)
  }

  try {
    const remaining = Math.max(0, maxItems - scanned)
    if (remaining > 0) {
      const leads = await listPipedriveItems(config, '/leads', {}, remaining)
      for (const lead of leads) await upsertItem('lead', lead)
    }
  } catch (err) {
    warnings.push(`leads sync skipped: ${err instanceof Error ? err.message : String(err)}`)
  }

  return {
    client,
    imported,
    scanned,
    sources: { deals: dealsCount, leads: leadsCount },
    warnings,
  }
}
