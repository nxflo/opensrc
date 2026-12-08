import { createHash } from 'crypto'
import { withDbClient, withDbSession, type DbSessionClient } from './connection.js'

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

export interface LeadDispositionInput {
  client: string
  source: string
  sourceId?: string
  submittedAt?: string | null
  contactName?: string | null
  firstName?: string | null
  lastName?: string | null
  email?: string | null
  phone?: string | null
  company?: string | null
  service?: string | null
  projectType?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
  message?: string | null
  landingPage?: string | null
  referer?: string | null
  utm?: Record<string, string> | null
  disposition?: LeadDispositionStatus | null
  stageId?: string | null
  stageName?: string | null
  pipelineId?: string | null
  dealValue?: number | null
  currency?: string | null
  raw?: Record<string, unknown> | null
  metadata?: Record<string, unknown> | null
  notes?: string | null
}

export interface SanitizedLeadDispositionInput extends LeadDispositionInput {
  source: string
  sourceId: string
  disposition: LeadDispositionStatus
  raw: Record<string, unknown>
  metadata: Record<string, unknown>
}

export interface LeadDispositionRow {
  id: number
  client: string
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

interface DbLeadDispositionRow {
  id: number
  client: string
  source: string
  source_id: string
  submitted_at: string | null
  contact_name: string | null
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  company: string | null
  service: string | null
  project_type: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  message: string | null
  landing_page: string | null
  referer: string | null
  utm: Record<string, string> | null
  disposition: string
  stage_id: string | null
  stage_name: string | null
  pipeline_id: string | null
  deal_value: string | number | null
  currency: string | null
  raw: Record<string, unknown>
  metadata: Record<string, unknown>
  notes: string | null
  created_at: string
  updated_at: string
}

const STATUS_SET = new Set<string>(LEAD_DISPOSITION_STATUSES)

function text(v: unknown, max = 1000): string | null {
  if (v == null) return null
  if (typeof v === 'string') {
    const s = v.trim()
    return s ? s.slice(0, max) : null
  }
  if (typeof v === 'number' || typeof v === 'boolean') {
    const s = String(v).trim()
    return s ? s.slice(0, max) : null
  }
  return null
}

function numberValue(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Number(v.replace(/[$,]/g, '').trim())
    if (Number.isFinite(n)) return n
  }
  return null
}

function dateText(v: unknown): string | null {
  const s = text(v, 120)
  if (!s) return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

function objectValue(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

function firstArrayObject(v: unknown): Record<string, unknown> | null {
  return Array.isArray(v) ? objectValue(v[0]) : null
}

function primaryArrayValue(v: unknown): string | null {
  if (!Array.isArray(v)) return null
  const rows = v.map(objectValue).filter((row): row is Record<string, unknown> => Boolean(row))
  const primary = rows.find(row => row.primary === true) ?? rows[0]
  return text(primary?.value, 240)
}

function field(input: Record<string, unknown>, keys: string[], max = 1000): string | null {
  for (const key of keys) {
    const direct = text(input[key], max)
    if (direct) return direct
  }
  const wanted = new Set(keys.map(key => key.toLowerCase()))
  for (const [key, value] of Object.entries(input)) {
    if (!wanted.has(key.toLowerCase())) continue
    const direct = text(value, max)
    if (direct) return direct
  }
  return null
}

function safeWebhookKey(key: unknown): string | null {
  const s = text(key, 120)
  if (!s) return null
  const safe = s
    .replace(/[\s/]+/g, '_')
    .replace(/[^a-zA-Z0-9_.:-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80)
  return safe || null
}

function safeWebhookScalar(value: unknown): string | number | boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  return text(value, 2000)
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (value == null) return null
  const scalar = safeWebhookScalar(value)
  if (scalar != null) return scalar
  if (depth >= 4) return null
  if (Array.isArray(value)) {
    return value
      .slice(0, 60)
      .map(item => sanitizeJsonValue(item, depth + 1))
      .filter(item => item !== null)
  }
  const obj = objectValue(value)
  if (!obj) return null
  const out: Record<string, unknown> = {}
  for (const [key, nested] of Object.entries(obj).slice(0, 120)) {
    const safeKey = safeWebhookKey(key)
    if (!safeKey) continue
    const safeValue = sanitizeJsonValue(nested, depth + 1)
    if (safeValue !== null) out[safeKey] = safeValue
  }
  return out
}

function sanitizeJsonRecord(value: unknown): Record<string, unknown> {
  const cleaned = sanitizeJsonValue(value)
  return objectValue(cleaned) ?? {}
}

function addSafeWebhookField(target: Record<string, unknown>, key: unknown, value: unknown): void {
  if (Object.keys(target).length >= 120) return
  const safeKey = safeWebhookKey(key)
  if (!safeKey) return
  const scalar = safeWebhookScalar(value)
  if (scalar != null) target[safeKey] = scalar
}

function addSafeWebhookFieldGroup(target: Record<string, unknown>, value: unknown): void {
  const obj = objectValue(value)
  if (obj) {
    for (const [key, nestedValue] of Object.entries(obj)) {
      addSafeWebhookField(target, key, nestedValue)
    }
    return
  }
  if (!Array.isArray(value)) return
  for (const row of value.slice(0, 80)) {
    const fieldObj = objectValue(row)
    if (!fieldObj) continue
    const key = field(fieldObj, ['name', 'label', 'key', 'id'], 120)
    const fieldValue = fieldObj.value ?? fieldObj.answer ?? fieldObj.text
    addSafeWebhookField(target, key, fieldValue)
  }
}

export function sanitizeUnknownWebhookLeadPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (['fields', 'form_fields', 'answers', 'data'].includes(key)) {
      addSafeWebhookFieldGroup(safe, value)
      continue
    }
    addSafeWebhookField(safe, key, value)
  }
  return safe
}

function sourceId(input: LeadDispositionInput): string {
  if (input.sourceId?.trim()) return input.sourceId.trim().slice(0, 240)
  const stable = JSON.stringify({
    client: input.client,
    source: input.source,
    submittedAt: input.submittedAt,
    email: input.email,
    phone: input.phone,
    name: input.contactName,
    message: input.message,
    rawId: input.raw?.id ?? input.raw?.submission_id ?? input.raw?.lead_id,
  })
  return createHash('sha256').update(stable).digest('hex')
}

function sanitizeSource(source: unknown): string {
  return (text(source, 80) ?? 'website_form')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    || 'website_form'
}

function normalizeStatus(value: unknown): LeadDispositionStatus {
  const s = text(value, 80)?.toLowerCase().replace(/[\s-]+/g, '_') ?? ''
  return STATUS_SET.has(s) ? s as LeadDispositionStatus : 'new'
}

export function sanitizeLeadDispositionInput(input: LeadDispositionInput): SanitizedLeadDispositionInput {
  // Storage safety boundary: external CRM/form data is reduced to bounded
  // scalars plus recursively bounded JSON before parameterized SQL writes.
  return {
    client: text(input.client, 120) ?? '',
    source: sanitizeSource(input.source),
    sourceId: sourceId(input),
    submittedAt: dateText(input.submittedAt),
    contactName: text(input.contactName, 240),
    firstName: text(input.firstName, 120),
    lastName: text(input.lastName, 120),
    email: text(input.email, 240)?.toLowerCase() ?? null,
    phone: text(input.phone, 80),
    company: text(input.company, 240),
    service: text(input.service, 240),
    projectType: text(input.projectType, 240),
    address: text(input.address, 400),
    city: text(input.city, 160),
    state: text(input.state, 80),
    zip: text(input.zip, 40),
    message: text(input.message, 4000),
    landingPage: text(input.landingPage, 1000),
    referer: text(input.referer, 1000),
    utm: input.utm ?? null,
    disposition: normalizeStatus(input.disposition),
    stageId: text(input.stageId, 80),
    stageName: text(input.stageName, 180),
    pipelineId: text(input.pipelineId, 80),
    dealValue: input.dealValue ?? null,
    currency: text(input.currency, 16),
    raw: sanitizeJsonRecord(input.raw ?? {}),
    metadata: sanitizeJsonRecord(input.metadata ?? {}),
    notes: text(input.notes, 4000),
  }
}

export function inferDisposition(input: {
  status?: unknown
  stageName?: unknown
  stageId?: unknown
  wonTime?: unknown
  lostTime?: unknown
  lostReason?: unknown
}): LeadDispositionStatus {
  const status = text(input.status, 120)?.toLowerCase() ?? ''
  const stage = text(input.stageName, 160)?.toLowerCase() ?? ''
  const stageId = text(input.stageId, 80)?.toLowerCase() ?? ''
  if (status === 'won' || input.wonTime) return 'won'
  if (status === 'lost' || input.lostTime || input.lostReason) return 'lost'
  if (/spam|test|junk|duplicate/.test(stage)) return 'spam'
  if (/estimate|appointment|walk.?through|site.?visit|scheduled|booked/.test(stage)) return 'estimate_scheduled'
  if (/quote|proposal|bid|sent|estimate sent/.test(stage)) return 'estimate_sent'
  if (/contact|called|text|sms|emailed|follow.?up/.test(stage)) return 'contacted'
  if (/new|lead/.test(stage) || stageId === '20') return 'new'
  return 'open'
}

function rowToLeadDisposition(row: DbLeadDispositionRow): LeadDispositionRow {
  return {
    id: row.id,
    client: row.client,
    source: row.source,
    sourceId: row.source_id,
    submittedAt: row.submitted_at,
    contactName: row.contact_name,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    company: row.company,
    service: row.service,
    projectType: row.project_type,
    address: row.address,
    city: row.city,
    state: row.state,
    zip: row.zip,
    message: row.message,
    landingPage: row.landing_page,
    referer: row.referer,
    utm: row.utm,
    disposition: STATUS_SET.has(row.disposition) ? row.disposition as LeadDispositionStatus : 'new',
    stageId: row.stage_id,
    stageName: row.stage_name,
    pipelineId: row.pipeline_id,
    dealValue: row.deal_value == null ? null : Number(row.deal_value),
    currency: row.currency,
    raw: row.raw ?? {},
    metadata: row.metadata ?? {},
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function leadDispositionFromFormPayload(
  client: string,
  payload: Record<string, unknown>,
  opts: { source?: string; sourceIdPrefix?: string } = {},
): LeadDispositionInput {
  const firstName = field(payload, ['first_name', 'firstName', 'fname'], 120)
  const lastName = field(payload, ['last_name', 'lastName', 'lname'], 120)
  const nameFromParts = [firstName, lastName].filter(Boolean).join(' ').trim()
  const contactName = (field(payload, ['name', 'full_name', 'fullName', 'contact_name', 'contactName'], 240)
    ?? nameFromParts
  ) || null
  const source = opts.source ?? 'website_form'
  const explicitId = field(payload, ['submission_id', 'submissionId', 'entry_id', 'entryId', 'id', 'lead_id', 'leadId'], 200)
  const utm: Record<string, string> = {}
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid', 'msclkid']) {
    const v = text(payload[key], 240)
    if (v) utm[key] = v
  }
  return {
    client,
    source,
    sourceId: explicitId ? `${opts.sourceIdPrefix ?? source}:${explicitId}` : undefined,
    submittedAt: dateText(field(payload, ['submitted_at', 'submittedAt', 'created_at', 'createdAt', 'date'], 80)),
    contactName,
    firstName,
    lastName,
    email: field(payload, ['email', 'email_address', 'emailAddress'], 240)?.toLowerCase() ?? null,
    phone: field(payload, ['phone', 'phone_number', 'phoneNumber', 'mobile'], 80),
    company: field(payload, ['company', 'organization', 'business'], 240),
    service: field(payload, ['service', 'service_type', 'serviceType', 'job_type', 'jobType'], 240),
    projectType: field(payload, ['project_type', 'projectType', 'flooring_type', 'flooringType'], 240),
    address: field(payload, ['address', 'street', 'street_address', 'streetAddress'], 400),
    city: field(payload, ['city'], 160),
    state: field(payload, ['state', 'region'], 80),
    zip: field(payload, ['zip', 'zipcode', 'zip_code', 'postal_code', 'postalCode'], 40),
    message: field(payload, ['message', 'comments', 'notes', 'description', 'details'], 4000),
    landingPage: field(payload, ['landing_page', 'landingPage', 'page_url', 'pageUrl', 'url'], 1000),
    referer: field(payload, ['referer', 'referrer'], 1000),
    utm: Object.keys(utm).length > 0 ? utm : null,
    disposition: normalizeStatus(payload.disposition ?? payload.status),
    dealValue: numberValue(payload.value ?? payload.deal_value ?? payload.estimated_value),
    currency: field(payload, ['currency'], 16),
    raw: payload,
    metadata: { intake: 'form_payload' },
  }
}

export function leadDispositionFromPipedrive(
  client: string,
  meta: { entity: string; action: string; id: string; timestamp?: string },
  lead: {
    leadId: string
    email?: string
    phone?: string
    firstName?: string
    lastName?: string
    source?: string
    value?: number
    currency?: string
    raw: Record<string, unknown>
  },
  opts: { stageName?: string | null } = {},
): LeadDispositionInput {
  const raw = lead.raw
  const person = objectValue(raw.person) ?? objectValue(raw.person_id)
  const org = objectValue(raw.organization) ?? objectValue(raw.org_id)
  const firstName = text(raw.first_name, 120) ?? lead.firstName ?? null
  const lastName = text(raw.last_name, 120) ?? lead.lastName ?? null
  const nameFromParts = [firstName, lastName].filter(Boolean).join(' ').trim()
  const contactName = (text(raw.person_name, 240)
    ?? text(person?.name, 240)
    ?? nameFromParts
  ) || text(raw.title, 240)
  const stageName = opts.stageName
    ?? text(raw.stage_name, 180)
    ?? text(objectValue(raw.stage)?.name, 180)
  const status = raw.status
  const source = text(raw.source_name, 120) ?? lead.source ?? 'pipedrive'
  const utm: Record<string, string> = {}
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid']) {
    const v = text(raw[key], 240)
    if (v) utm[key] = v
  }

  return {
    client,
    source: 'pipedrive',
    sourceId: `${meta.entity}:${meta.id}`,
    submittedAt: dateText(raw.add_time) ?? dateText(raw.created_at) ?? dateText(meta.timestamp),
    contactName,
    firstName,
    lastName,
    email: (lead.email ?? primaryArrayValue(raw.email) ?? primaryArrayValue(person?.email) ?? null)?.toLowerCase() ?? null,
    phone: lead.phone ?? primaryArrayValue(raw.phone) ?? primaryArrayValue(person?.phone) ?? null,
    company: text(raw.org_name, 240) ?? text(org?.name, 240),
    service: text(raw.service, 240) ?? text(raw.service_type, 240) ?? source,
    projectType: text(raw.project_type, 240) ?? text(raw.flooring_type, 240),
    address: text(raw.address, 400) ?? text(person?.address, 400) ?? text(org?.address, 400),
    city: text(raw.city, 160),
    state: text(raw.state, 80),
    zip: text(raw.zip, 40) ?? text(raw.postal_code, 40),
    message: text(raw.notes, 4000) ?? text(raw.description, 4000) ?? text(raw.title, 4000),
    landingPage: text(raw.landing_page, 1000) ?? text(raw.url, 1000),
    referer: text(raw.referer, 1000) ?? text(raw.referrer, 1000),
    utm: Object.keys(utm).length > 0 ? utm : null,
    disposition: inferDisposition({
      status,
      stageName,
      stageId: raw.stage_id,
      wonTime: raw.won_time,
      lostTime: raw.lost_time,
      lostReason: raw.lost_reason,
    }),
    stageId: text(raw.stage_id, 80),
    stageName,
    pipelineId: text(raw.pipeline_id, 80),
    dealValue: lead.value ?? numberValue(raw.value ?? objectValue(raw.value)?.amount),
    currency: lead.currency ?? text(raw.currency, 16) ?? text(objectValue(raw.value)?.currency, 16),
    raw,
    metadata: {
      intake: 'pipedrive',
      pipedriveEntity: meta.entity,
      pipedriveAction: meta.action,
      originalSource: source,
      owner: text(raw.owner_name, 240) ?? text(objectValue(raw.owner_id)?.name, 240),
    },
  }
}

export async function upsertLeadDisposition(input: LeadDispositionInput): Promise<LeadDispositionRow | null> {
  return upsertSanitizedLeadDisposition(sanitizeLeadDispositionInput(input))
}

export async function upsertSanitizedLeadDisposition(input: SanitizedLeadDispositionInput): Promise<LeadDispositionRow | null> {
  const normalized = input
  if (!normalized.client) throw new Error('client required')
  try {
    return await upsertLeadDispositionWithConstraint(normalized)
  } catch (err) {
    if (!isMissingOnConflictConstraint(err)) throw err
    return upsertLeadDispositionWithSourceLock(normalized)
  }
}

function isMissingOnConflictConstraint(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const maybePgError = err as Error & { code?: unknown }
  const code = typeof maybePgError.code === 'string' ? maybePgError.code : ''
  return code === '42P10' || err.message.includes('there is no unique or exclusion constraint')
}

async function upsertLeadDispositionWithConstraint(normalized: SanitizedLeadDispositionInput): Promise<LeadDispositionRow | null> {
  const rows = await withDbClient(async db => {
    const result = await db.query<DbLeadDispositionRow>(
      `INSERT INTO nxflo_lead_dispositions (
         client, source, source_id, submitted_at, contact_name, first_name, last_name,
         email, phone, company, service, project_type, address, city, state, zip,
         message, landing_page, referer, utm, disposition, stage_id, stage_name,
         pipeline_id, deal_value, currency, raw, metadata, notes
       )
       VALUES (
         $1, $2, $3, NULLIF($4, '')::timestamptz, $5, $6, $7,
         $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23,
        $24, $25, $26, $27, $28, $29
       )
       ON CONFLICT (client, source, source_id) DO UPDATE SET
         submitted_at = COALESCE(EXCLUDED.submitted_at, nxflo_lead_dispositions.submitted_at),
         contact_name = COALESCE(EXCLUDED.contact_name, nxflo_lead_dispositions.contact_name),
         first_name = COALESCE(EXCLUDED.first_name, nxflo_lead_dispositions.first_name),
         last_name = COALESCE(EXCLUDED.last_name, nxflo_lead_dispositions.last_name),
         email = COALESCE(EXCLUDED.email, nxflo_lead_dispositions.email),
         phone = COALESCE(EXCLUDED.phone, nxflo_lead_dispositions.phone),
         company = COALESCE(EXCLUDED.company, nxflo_lead_dispositions.company),
         service = COALESCE(EXCLUDED.service, nxflo_lead_dispositions.service),
         project_type = COALESCE(EXCLUDED.project_type, nxflo_lead_dispositions.project_type),
         address = COALESCE(EXCLUDED.address, nxflo_lead_dispositions.address),
         city = COALESCE(EXCLUDED.city, nxflo_lead_dispositions.city),
         state = COALESCE(EXCLUDED.state, nxflo_lead_dispositions.state),
         zip = COALESCE(EXCLUDED.zip, nxflo_lead_dispositions.zip),
         message = COALESCE(EXCLUDED.message, nxflo_lead_dispositions.message),
         landing_page = COALESCE(EXCLUDED.landing_page, nxflo_lead_dispositions.landing_page),
         referer = COALESCE(EXCLUDED.referer, nxflo_lead_dispositions.referer),
         utm = COALESCE(EXCLUDED.utm, nxflo_lead_dispositions.utm),
         disposition = EXCLUDED.disposition,
         stage_id = COALESCE(EXCLUDED.stage_id, nxflo_lead_dispositions.stage_id),
         stage_name = COALESCE(EXCLUDED.stage_name, nxflo_lead_dispositions.stage_name),
         pipeline_id = COALESCE(EXCLUDED.pipeline_id, nxflo_lead_dispositions.pipeline_id),
         deal_value = COALESCE(EXCLUDED.deal_value, nxflo_lead_dispositions.deal_value),
         currency = COALESCE(EXCLUDED.currency, nxflo_lead_dispositions.currency),
         raw = COALESCE(EXCLUDED.raw, '{}'::jsonb),
         metadata = COALESCE(EXCLUDED.metadata, '{}'::jsonb),
         notes = COALESCE(EXCLUDED.notes, nxflo_lead_dispositions.notes),
         updated_at = NOW()
       RETURNING *`,
      leadDispositionParams(normalized),
    )
    return result.rows
  })
  return rows[0] ? rowToLeadDisposition(rows[0]) : null
}

async function upsertLeadDispositionWithSourceLock(normalized: SanitizedLeadDispositionInput): Promise<LeadDispositionRow | null> {
  const row = await withDbSession(async db => {
    await db.query('BEGIN')
    try {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [leadDispositionLockKey(normalized)])
      const updated = await updateExistingLeadDisposition(db, normalized)
      const result = updated ?? await insertLeadDisposition(db, normalized)
      await db.query('COMMIT')
      return result
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {})
      throw err
    }
  })
  return row ? rowToLeadDisposition(row) : null
}

function leadDispositionLockKey(input: SanitizedLeadDispositionInput): string {
  return `lead-disposition:${input.client}:${input.source}:${input.sourceId}`
}

async function updateExistingLeadDisposition(
  db: DbSessionClient,
  normalized: SanitizedLeadDispositionInput,
): Promise<DbLeadDispositionRow | null> {
  const result = await db.query<DbLeadDispositionRow>(
    `UPDATE nxflo_lead_dispositions
     SET submitted_at = COALESCE(NULLIF($4, '')::timestamptz, submitted_at),
         contact_name = COALESCE($5, contact_name),
         first_name = COALESCE($6, first_name),
         last_name = COALESCE($7, last_name),
         email = COALESCE($8, email),
         phone = COALESCE($9, phone),
         company = COALESCE($10, company),
         service = COALESCE($11, service),
         project_type = COALESCE($12, project_type),
         address = COALESCE($13, address),
         city = COALESCE($14, city),
         state = COALESCE($15, state),
         zip = COALESCE($16, zip),
         message = COALESCE($17, message),
         landing_page = COALESCE($18, landing_page),
         referer = COALESCE($19, referer),
         utm = COALESCE($20::jsonb, utm),
         disposition = $21,
         stage_id = COALESCE($22, stage_id),
         stage_name = COALESCE($23, stage_name),
         pipeline_id = COALESCE($24, pipeline_id),
         deal_value = COALESCE($25::numeric, deal_value),
         currency = COALESCE($26, currency),
         raw = COALESCE($27::jsonb, '{}'::jsonb),
         metadata = COALESCE($28::jsonb, '{}'::jsonb),
         notes = COALESCE($29, notes),
         updated_at = NOW()
     WHERE id = (
       SELECT id
       FROM nxflo_lead_dispositions
       WHERE client = $1 AND source = $2 AND source_id = $3
       ORDER BY updated_at DESC, id DESC
       LIMIT 1
     )
     RETURNING *`,
    leadDispositionParams(normalized),
  )
  return result.rows[0] ?? null
}

async function insertLeadDisposition(
  db: DbSessionClient,
  normalized: SanitizedLeadDispositionInput,
): Promise<DbLeadDispositionRow | null> {
  const result = await db.query<DbLeadDispositionRow>(
    `INSERT INTO nxflo_lead_dispositions (
       client, source, source_id, submitted_at, contact_name, first_name, last_name,
       email, phone, company, service, project_type, address, city, state, zip,
       message, landing_page, referer, utm, disposition, stage_id, stage_name,
       pipeline_id, deal_value, currency, raw, metadata, notes
     )
     VALUES (
       $1, $2, $3, NULLIF($4, '')::timestamptz, $5, $6, $7,
       $8, $9, $10, $11, $12, $13, $14, $15, $16,
       $17, $18, $19, $20, $21, $22, $23,
       $24, $25, $26, $27, $28, $29
     )
     RETURNING *`,
    leadDispositionParams(normalized),
  )
  return result.rows[0] ?? null
}

function leadDispositionParams(normalized: SanitizedLeadDispositionInput): unknown[] {
  return [
    normalized.client,
    normalized.source,
    normalized.sourceId,
    normalized.submittedAt ?? null,
    normalized.contactName,
    normalized.firstName,
    normalized.lastName,
    normalized.email,
    normalized.phone,
    normalized.company,
    normalized.service,
    normalized.projectType,
    normalized.address,
    normalized.city,
    normalized.state,
    normalized.zip,
    normalized.message,
    normalized.landingPage,
    normalized.referer,
    normalized.utm ? JSON.stringify(normalized.utm) : null,
    normalized.disposition,
    normalized.stageId,
    normalized.stageName,
    normalized.pipelineId,
    normalized.dealValue ?? null,
    normalized.currency,
    JSON.stringify(normalized.raw ?? {}),
    JSON.stringify(normalized.metadata ?? {}),
    normalized.notes,
  ]
}

export async function listLeadDispositions(client: string, limit = 250): Promise<LeadDispositionRow[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)))
  const rows = await withDbClient(async db => {
    const result = await db.query<DbLeadDispositionRow>(
      `SELECT *
       FROM nxflo_lead_dispositions
       WHERE client = $1
       ORDER BY COALESCE(submitted_at, created_at) DESC, id DESC
       LIMIT $2`,
      [client, safeLimit],
    )
    return result.rows
  })
  return rows.map(rowToLeadDisposition)
}

export async function updateLeadDisposition(
  client: string,
  id: number,
  patch: { disposition?: LeadDispositionStatus; notes?: string | null },
): Promise<LeadDispositionRow | null> {
  const hasDisposition = Boolean(patch.disposition)
  const hasNotes = Object.prototype.hasOwnProperty.call(patch, 'notes')
  if (!hasDisposition && !hasNotes) return null
  if (patch.disposition) {
    if (!STATUS_SET.has(patch.disposition)) throw new Error('Invalid lead disposition.')
  }
  const rows = await withDbClient(async db => {
    const result = await db.query<DbLeadDispositionRow>(
      `UPDATE nxflo_lead_dispositions
       SET disposition = COALESCE($3, disposition),
           notes = CASE WHEN $4 THEN $5 ELSE notes END,
           updated_at = NOW()
       WHERE client = $1 AND id = $2
       RETURNING *`,
      [client, id, patch.disposition ?? null, hasNotes, hasNotes ? text(patch.notes, 4000) : null],
    )
    return result.rows
  })
  return rows[0] ? rowToLeadDisposition(rows[0]) : null
}

export function leadDispositionFromUnknownWebhook(
  client: string,
  webhookId: string,
  payload: Record<string, unknown>,
): LeadDispositionInput | null {
  const safePayload = sanitizeUnknownWebhookLeadPayload(payload)
  const hasLeadSignal = Boolean(
    field(safePayload, ['email', 'email_address', 'emailAddress']) ||
    field(safePayload, ['phone', 'phone_number', 'phoneNumber', 'mobile']) ||
    /lead|form|contact|quote|estimate/i.test([
      safePayload.form_name,
      safePayload.formName,
      safePayload.form_id,
      safePayload.source,
      safePayload.type,
      safePayload.event,
    ].map(value => text(value, 120)).filter(Boolean).join(' ')),
  )
  if (!hasLeadSignal) return null
  return leadDispositionFromFormPayload(client, safePayload, {
    source: 'inbound_webhook',
    sourceIdPrefix: webhookId,
  })
}
