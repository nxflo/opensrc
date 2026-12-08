import { createHash, randomUUID } from 'crypto'
import { normalizeClientKey, withDbClient, withDbSession } from './connection.js'
import {
  LEAD_DISPOSITION_STATUSES,
  listLeadDispositions,
  type LeadDispositionRow,
  type LeadDispositionStatus,
} from './leadDispositions.js'

type QueryClient = {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount?: number | null }>
}

type JsonRecord = Record<string, unknown>
export type CrmDealStatus = 'open' | 'won' | 'lost' | 'spam'

export interface CrmOwnerRow {
  id: string
  email: string
  displayName: string | null
  role: string
}

export interface CrmCompanyRow {
  id: string
  client: string
  name: string
  domain: string | null
  website: string | null
  phone: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  country: string | null
  raw: JsonRecord
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmContactRow {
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
  country: string | null
  source: string | null
  customFields: JsonRecord
  raw: JsonRecord
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmPipelineRow {
  id: string
  client: string
  name: string
  isDefault: boolean
  position: number
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmStageRow {
  id: string
  client: string
  pipelineId: string
  key: string
  name: string
  disposition: LeadDispositionStatus | null
  position: number
  probability: number
  terminalStatus: CrmDealStatus | null
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmDealRow {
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
  status: CrmDealStatus
  value: number | null
  currency: string | null
  source: string | null
  sourceId: string | null
  submittedAt: string | null
  expectedCloseAt: string | null
  notes: string | null
  customFields: JsonRecord
  raw: JsonRecord
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmDealWithRelations extends CrmDealRow {
  contact: Pick<CrmContactRow, 'id' | 'displayName' | 'email' | 'phone'> | null
  company: Pick<CrmCompanyRow, 'id' | 'name'> | null
  owner: Pick<CrmOwnerRow, 'id' | 'displayName' | 'email'> | null
}

export interface CrmStageWithDeals extends CrmStageRow {
  deals: CrmDealWithRelations[]
}

export interface CrmPipelineBoard {
  client: string
  pipeline: CrmPipelineRow
  stages: CrmStageWithDeals[]
}

export interface CrmActivityRow {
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
  source: string | null
  sourceId: string | null
  metadata: JsonRecord
  createdAt: string
  updatedAt: string
}

export interface CrmBackfillResult {
  client: string
  scanned: number
  imported: number
}

export interface CrmLeadUpsertResult {
  company: CrmCompanyRow | null
  contact: CrmContactRow | null
  deal: CrmDealRow
}

export interface CrmContactMergeResult {
  target: CrmContactRow
  merged: CrmContactRow
  movedDeals: number
  movedActivities: number
}

export interface CrmContactCreateInput {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  displayName?: string | null
  companyName?: string | null
  ownerUserId?: string | null
  customFields?: JsonRecord | null
  title?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
}

export interface CrmContactUpdateInput extends CrmContactCreateInput {}

export interface CrmDealCreateInput extends CrmContactCreateInput {
  title: string
  contactId?: string | null
  companyId?: string | null
  stageId?: string | null
  value?: number | null
  currency?: string | null
  notes?: string | null
}

export interface CrmDealUpdateInput {
  title?: string
  stageId?: string
  status?: CrmDealStatus
  ownerUserId?: string | null
  value?: number | null
  currency?: string | null
  notes?: string | null
  customFields?: JsonRecord | null
}

export interface CrmActivityCreateInput {
  dealId?: string | null
  contactId?: string | null
  companyId?: string | null
  type?: string | null
  subject: string
  body?: string | null
  status?: string | null
  dueAt?: string | null
}

interface DbCrmCompanyRow {
  id: string
  client: string
  name: string
  domain: string | null
  website: string | null
  phone: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  country: string | null
  raw: JsonRecord
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

interface DbCrmOwnerRow {
  id: string
  email: string
  display_name: string | null
  role: string
}

interface DbCrmContactRow {
  id: string
  client: string
  email: string | null
  phone: string | null
  first_name: string | null
  last_name: string | null
  display_name: string | null
  company_id: string | null
  owner_user_id: string | null
  owner_display_name?: string | null
  owner_email?: string | null
  title: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  country: string | null
  source: string | null
  custom_fields: JsonRecord
  raw: JsonRecord
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

interface DbCrmPipelineRow {
  id: string
  client: string
  name: string
  is_default: boolean
  position: number
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

interface DbCrmStageRow {
  id: string
  client: string
  pipeline_id: string
  key: string
  name: string
  disposition: string | null
  position: number
  probability: number
  terminal_status: string | null
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

interface DbCrmDealRow {
  id: string
  client: string
  title: string
  contact_id: string | null
  company_id: string | null
  owner_user_id: string | null
  owner_display_name?: string | null
  owner_email?: string | null
  pipeline_id: string
  stage_id: string
  status: CrmDealStatus
  value: string | number | null
  currency: string | null
  source: string | null
  source_id: string | null
  submitted_at: string | null
  expected_close_at: string | null
  notes: string | null
  custom_fields: JsonRecord
  raw: JsonRecord
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

interface DbCrmDealRelationRow extends DbCrmDealRow {
  contact_display_name: string | null
  contact_email: string | null
  contact_phone: string | null
  company_name: string | null
}

interface DbCrmActivityRow {
  id: number
  client: string
  contact_id: string | null
  company_id: string | null
  deal_id: string | null
  type: string
  subject: string
  body: string | null
  status: string
  due_at: string | null
  completed_at: string | null
  source: string | null
  source_id: string | null
  metadata: JsonRecord
  created_at: string
  updated_at: string
}

const DEFAULT_PIPELINE_NAME = 'CRM Pipeline'
const STAGE_PROBABILITY: Record<LeadDispositionStatus, number> = {
  new: 5,
  open: 10,
  contacted: 25,
  estimate_scheduled: 50,
  estimate_sent: 70,
  won: 100,
  lost: 0,
  spam: 0,
}
const STAGE_NAMES: Record<LeadDispositionStatus, string> = {
  new: 'New',
  open: 'Open',
  contacted: 'Contacted',
  estimate_scheduled: 'Estimate Scheduled',
  estimate_sent: 'Estimate Sent',
  won: 'Won',
  lost: 'Lost',
  spam: 'Spam',
}
const DEFAULT_STAGE_ORDER: readonly LeadDispositionStatus[] = [
  'new',
  'open',
  'contacted',
  'estimate_scheduled',
  'estimate_sent',
  'won',
  'lost',
  'spam',
]
const STATUS_SET = new Set<string>(LEAD_DISPOSITION_STATUSES)
const CUSTOM_FIELD_LIMIT = 20
const CUSTOM_FIELD_KEY_LIMIT = 60
const CUSTOM_FIELD_STRING_LIMIT = 500

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function text(value: unknown, max = 1000): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed.slice(0, max) : null
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    const trimmed = String(value).trim()
    return trimmed ? trimmed.slice(0, max) : null
  }
  return null
}

function json(value: unknown): JsonRecord {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonRecord
  return {}
}

function sanitizeCustomFields(value: unknown): JsonRecord {
  if (value === null || typeof value === 'undefined') return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('CRM custom fields must be an object.')
  }

  const sanitized: JsonRecord = {}
  const entries = Object.entries(value as Record<string, unknown>)
  for (const [rawKey, rawValue] of entries.slice(0, CUSTOM_FIELD_LIMIT)) {
    const key = text(rawKey, CUSTOM_FIELD_KEY_LIMIT)
    if (!key) continue
    if (typeof rawValue === 'string') {
      sanitized[key] = rawValue.slice(0, CUSTOM_FIELD_STRING_LIMIT)
      continue
    }
    if (typeof rawValue === 'number') {
      if (Number.isFinite(rawValue)) sanitized[key] = rawValue
      continue
    }
    if (typeof rawValue === 'boolean' || rawValue === null) {
      sanitized[key] = rawValue
    }
  }
  return sanitized
}

function addMergedContactIds(target: Set<string>, value: unknown): void {
  if (!Array.isArray(value)) return
  for (const id of value) {
    if (typeof id === 'string' && id.trim()) target.add(id.trim())
  }
}

function money(value: string | number | null): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function stableHash(parts: readonly unknown[]): string {
  return createHash('sha256')
    .update(parts.map(part => String(part ?? '')).join('\u001f'))
    .digest('hex')
}

function stableId(prefix: string, parts: readonly unknown[]): string {
  return `${prefix}_${stableHash(parts).slice(0, 24)}`
}

function normalizeEmail(email: string | null): string | null {
  const normalized = text(email, 320)?.toLowerCase() ?? null
  return normalized?.includes('@') ? normalized : null
}

function normalizePhone(phone: string | null): string | null {
  const trimmed = text(phone, 80)
  if (!trimmed) return null
  const normalized = trimmed.replace(/[^\d+]/g, '')
  return normalized || trimmed
}

function displayNameForLead(row: LeadDispositionRow): string {
  const firstLast = [row.firstName, row.lastName].map(part => text(part, 120)).filter(Boolean).join(' ')
  return text(row.contactName, 240)
    ?? text(firstLast, 240)
    ?? normalizeEmail(row.email)
    ?? normalizePhone(row.phone)
    ?? text(row.company, 240)
    ?? 'Unknown Contact'
}

function dealTitleForLead(row: LeadDispositionRow, displayName: string): string {
  return text(row.service, 180)
    ?? text(row.projectType, 180)
    ?? text(row.company, 180)
    ?? `Lead from ${displayName}`
}

function stageTerminalStatus(disposition: LeadDispositionStatus): CrmDealStatus | null {
  if (disposition === 'won') return 'won'
  if (disposition === 'lost') return 'lost'
  if (disposition === 'spam') return 'spam'
  return null
}

function dealStatus(disposition: LeadDispositionStatus): CrmDealStatus {
  return stageTerminalStatus(disposition) ?? 'open'
}

function stageIdFor(client: string, pipelineId: string, disposition: LeadDispositionStatus): string {
  return stableId('stage', [client, pipelineId, disposition])
}

function isLeadDispositionStatus(value: string | null): value is LeadDispositionStatus {
  return Boolean(value && STATUS_SET.has(value))
}

function rowToCompany(row: DbCrmCompanyRow): CrmCompanyRow {
  return {
    id: row.id,
    client: row.client,
    name: row.name,
    domain: row.domain,
    website: row.website,
    phone: row.phone,
    address: row.address,
    city: row.city,
    state: row.state,
    zip: row.zip,
    country: row.country,
    raw: json(row.raw),
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToContact(row: DbCrmContactRow): CrmContactRow {
  return {
    id: row.id,
    client: row.client,
    email: row.email,
    phone: row.phone,
    firstName: row.first_name,
    lastName: row.last_name,
    displayName: row.display_name,
    companyId: row.company_id,
    ownerUserId: row.owner_user_id,
    ownerName: row.owner_display_name ?? null,
    ownerEmail: row.owner_email ?? null,
    title: row.title,
    address: row.address,
    city: row.city,
    state: row.state,
    zip: row.zip,
    country: row.country,
    source: row.source,
    customFields: json(row.custom_fields),
    raw: json(row.raw),
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToPipeline(row: DbCrmPipelineRow): CrmPipelineRow {
  return {
    id: row.id,
    client: row.client,
    name: row.name,
    isDefault: row.is_default,
    position: row.position,
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToStage(row: DbCrmStageRow): CrmStageRow {
  return {
    id: row.id,
    client: row.client,
    pipelineId: row.pipeline_id,
    key: row.key,
    name: row.name,
    disposition: isLeadDispositionStatus(row.disposition) ? row.disposition : null,
    position: row.position,
    probability: row.probability,
    terminalStatus: row.terminal_status as CrmDealStatus | null,
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToDeal(row: DbCrmDealRow): CrmDealRow {
  return {
    id: row.id,
    client: row.client,
    title: row.title,
    contactId: row.contact_id,
    companyId: row.company_id,
    ownerUserId: row.owner_user_id,
    ownerName: row.owner_display_name ?? null,
    ownerEmail: row.owner_email ?? null,
    pipelineId: row.pipeline_id,
    stageId: row.stage_id,
    status: row.status,
    value: money(row.value),
    currency: row.currency,
    source: row.source,
    sourceId: row.source_id,
    submittedAt: row.submitted_at,
    expectedCloseAt: row.expected_close_at,
    notes: row.notes,
    customFields: json(row.custom_fields),
    raw: json(row.raw),
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToDealWithRelations(row: DbCrmDealRelationRow): CrmDealWithRelations {
  const deal = rowToDeal(row)
  return {
    ...deal,
    contact: deal.contactId
      ? {
        id: deal.contactId,
        displayName: row.contact_display_name,
        email: row.contact_email,
        phone: row.contact_phone,
      }
      : null,
    company: deal.companyId ? { id: deal.companyId, name: row.company_name ?? '' } : null,
    owner: deal.ownerUserId
      ? {
        id: deal.ownerUserId,
        displayName: deal.ownerName,
        email: deal.ownerEmail ?? '',
      }
      : null,
  }
}

function rowToActivity(row: DbCrmActivityRow): CrmActivityRow {
  return {
    id: row.id,
    client: row.client,
    contactId: row.contact_id,
    companyId: row.company_id,
    dealId: row.deal_id,
    type: row.type,
    subject: row.subject,
    body: row.body,
    status: row.status,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    source: row.source,
    sourceId: row.source_id,
    metadata: json(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function contactDisplayName(input: CrmContactCreateInput): string | null {
  const explicit = text(input.displayName, 240)
  if (explicit) return explicit
  const joined = [text(input.firstName, 120), text(input.lastName, 120)].filter(Boolean).join(' ')
  if (joined) return joined
  return normalizeEmail(input.email ?? null) ?? normalizePhone(input.phone ?? null)
}

function contactKey(client: string, input: CrmContactCreateInput): string {
  const email = normalizeEmail(input.email ?? null)
  if (email) return stableId('contact', [client, 'email', email])
  const phone = normalizePhone(input.phone ?? null)
  if (phone) return stableId('contact', [client, 'phone', phone])
  return `contact_${randomUUID()}`
}

function validateDealStatus(status: string | undefined): CrmDealStatus | null {
  if (!status) return null
  if (status === 'open' || status === 'won' || status === 'lost' || status === 'spam') return status
  throw new Error('Invalid deal status.')
}

function rowToOwner(row: DbCrmOwnerRow): CrmOwnerRow {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  }
}

async function resolveOwnerUserId(
  db: QueryClient,
  client: string,
  ownerUserId: string | null | undefined,
): Promise<string | null> {
  const ownerId = text(ownerUserId, 120)
  if (!ownerId) return null
  const result = await db.query<{ id: string }>(
    `SELECT id
     FROM nxflo_workspace_users
     WHERE client = $1 AND id = $2 AND status = 'active'
     LIMIT 1`,
    [client, ownerId],
  )
  if (result.rows[0]) return result.rows[0].id
  throw new Error('CRM owner not found.')
}

async function upsertManualCompany(
  db: QueryClient,
  client: string,
  input: Pick<CrmContactCreateInput, 'companyName' | 'phone' | 'address' | 'city' | 'state' | 'zip'>,
): Promise<CrmCompanyRow | null> {
  const name = text(input.companyName, 240)
  if (!name) return null
  const id = stableId('company', [client, name.toLowerCase()])
  const result = await db.query<DbCrmCompanyRow>(
    `INSERT INTO nxflo_crm_companies (
       id, client, name, phone, address, city, state, zip, raw, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{}', $9)
     ON CONFLICT (id) DO UPDATE SET
       phone = COALESCE(EXCLUDED.phone, nxflo_crm_companies.phone),
       address = COALESCE(EXCLUDED.address, nxflo_crm_companies.address),
       city = COALESCE(EXCLUDED.city, nxflo_crm_companies.city),
       state = COALESCE(EXCLUDED.state, nxflo_crm_companies.state),
       zip = COALESCE(EXCLUDED.zip, nxflo_crm_companies.zip),
       metadata = nxflo_crm_companies.metadata || EXCLUDED.metadata,
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      client,
      name,
      normalizePhone(input.phone ?? null),
      text(input.address, 500),
      text(input.city, 160),
      text(input.state, 80),
      text(input.zip, 40),
      JSON.stringify({ intake: 'manual' }),
    ],
  )
  return rowToCompany(result.rows[0])
}

async function loadCompanyById(db: QueryClient, client: string, id: string | null | undefined): Promise<CrmCompanyRow | null> {
  const companyId = text(id, 120)
  if (!companyId) return null
  const result = await db.query<DbCrmCompanyRow>(
    `SELECT *
     FROM nxflo_crm_companies
     WHERE client = $1 AND id = $2
     LIMIT 1`,
    [client, companyId],
  )
  return result.rows[0] ? rowToCompany(result.rows[0]) : null
}

async function loadContactById(db: QueryClient, client: string, id: string | null | undefined): Promise<CrmContactRow | null> {
  const contactId = text(id, 120)
  if (!contactId) return null
  const result = await db.query<DbCrmContactRow>(
    `SELECT *
     FROM nxflo_crm_contacts
     WHERE client = $1 AND id = $2
     LIMIT 1`,
    [client, contactId],
  )
  return result.rows[0] ? rowToContact(result.rows[0]) : null
}

async function loadContactByIdForUpdate(
  db: QueryClient,
  client: string,
  id: string | null | undefined,
): Promise<CrmContactRow | null> {
  const contactId = text(id, 120)
  if (!contactId) return null
  const result = await db.query<DbCrmContactRow>(
    `SELECT *
     FROM nxflo_crm_contacts
     WHERE client = $1 AND id = $2
     LIMIT 1
     FOR UPDATE`,
    [client, contactId],
  )
  return result.rows[0] ? rowToContact(result.rows[0]) : null
}

async function createOrUpdateManualContact(
  db: QueryClient,
  client: string,
  input: CrmContactCreateInput,
  company: CrmCompanyRow | null,
): Promise<CrmContactRow> {
  const displayName = contactDisplayName(input)
  if (!displayName && !input.email && !input.phone) {
    throw new Error('Contact name, email, or phone is required.')
  }
  const id = contactKey(client, input)
  const ownerUserId = await resolveOwnerUserId(db, client, input.ownerUserId)
  const customFields = sanitizeCustomFields(input.customFields)
  const result = await db.query<DbCrmContactRow>(
    `INSERT INTO nxflo_crm_contacts (
       id, client, email, phone, first_name, last_name, display_name, company_id,
       owner_user_id, title, address, city, state, zip, source, custom_fields, raw, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'nxflo', $15, '{}', $16)
     ON CONFLICT (id) DO UPDATE SET
       email = COALESCE(EXCLUDED.email, nxflo_crm_contacts.email),
       phone = COALESCE(EXCLUDED.phone, nxflo_crm_contacts.phone),
       first_name = COALESCE(EXCLUDED.first_name, nxflo_crm_contacts.first_name),
       last_name = COALESCE(EXCLUDED.last_name, nxflo_crm_contacts.last_name),
       display_name = COALESCE(EXCLUDED.display_name, nxflo_crm_contacts.display_name),
       company_id = COALESCE(EXCLUDED.company_id, nxflo_crm_contacts.company_id),
       owner_user_id = COALESCE(EXCLUDED.owner_user_id, nxflo_crm_contacts.owner_user_id),
       title = COALESCE(EXCLUDED.title, nxflo_crm_contacts.title),
       address = COALESCE(EXCLUDED.address, nxflo_crm_contacts.address),
       city = COALESCE(EXCLUDED.city, nxflo_crm_contacts.city),
       state = COALESCE(EXCLUDED.state, nxflo_crm_contacts.state),
       zip = COALESCE(EXCLUDED.zip, nxflo_crm_contacts.zip),
       custom_fields = nxflo_crm_contacts.custom_fields || EXCLUDED.custom_fields,
       metadata = nxflo_crm_contacts.metadata || EXCLUDED.metadata,
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      client,
      normalizeEmail(input.email ?? null),
      normalizePhone(input.phone ?? null),
      text(input.firstName, 120),
      text(input.lastName, 120),
      displayName,
      company?.id ?? null,
      ownerUserId,
      text(input.title, 180),
      text(input.address, 500),
      text(input.city, 160),
      text(input.state, 80),
      text(input.zip, 40),
      JSON.stringify(customFields),
      JSON.stringify({ intake: 'manual' }),
    ],
  )
  return rowToContact(result.rows[0])
}

async function loadDefaultStage(
  db: QueryClient,
  client: string,
  stageId?: string | null,
): Promise<{ pipeline: CrmPipelineRow; stage: CrmStageRow }> {
  const { pipeline, stages } = await ensureDefaultPipeline(db, client)
  if (!stageId) {
    const firstStage = stages.find(stage => stage.key === 'new') ?? stages[0]
    return { pipeline, stage: firstStage }
  }
  const stage = stages.find(row => row.id === stageId)
  if (stage) return { pipeline, stage }
  const result = await db.query<DbCrmStageRow>(
    `SELECT *
     FROM nxflo_crm_stages
     WHERE client = $1 AND id = $2
     LIMIT 1`,
    [client, stageId],
  )
  if (!result.rows[0]) throw new Error('CRM stage not found.')
  return { pipeline, stage: rowToStage(result.rows[0]) }
}

async function loadCrmDealById(db: QueryClient, client: string, id: string): Promise<CrmDealWithRelations | null> {
  const result = await db.query<DbCrmDealRelationRow>(
    `SELECT
       d.*,
       c.display_name AS contact_display_name,
       c.email AS contact_email,
       c.phone AS contact_phone,
       co.name AS company_name,
       owner.display_name AS owner_display_name,
       owner.email AS owner_email
     FROM nxflo_crm_deals d
     LEFT JOIN nxflo_crm_contacts c ON c.id = d.contact_id
     LEFT JOIN nxflo_crm_companies co ON co.id = d.company_id
     LEFT JOIN nxflo_workspace_users owner ON owner.id = d.owner_user_id AND owner.client = d.client
     WHERE d.client = $1 AND d.id = $2
     LIMIT 1`,
    [client, id],
  )
  return result.rows[0] ? rowToDealWithRelations(result.rows[0]) : null
}

async function ensureDefaultPipeline(db: QueryClient, client: string): Promise<{ pipeline: CrmPipelineRow; stages: CrmStageRow[] }> {
  const pipelineId = stableId('pipeline', [client, 'default'])
  const pipelineResult = await db.query<DbCrmPipelineRow>(
    `INSERT INTO nxflo_crm_pipelines (id, client, name, is_default, position, metadata)
     VALUES ($1, $2, $3, true, 0, $4)
     ON CONFLICT (id) DO UPDATE SET
       is_default = true,
       updated_at = NOW()
     RETURNING *`,
    [pipelineId, client, DEFAULT_PIPELINE_NAME, JSON.stringify({ source: 'nxflo_default' })],
  )
  const pipeline = rowToPipeline(pipelineResult.rows[0])
  const stages: CrmStageRow[] = []

  for (const [position, disposition] of DEFAULT_STAGE_ORDER.entries()) {
    const stageResult = await db.query<DbCrmStageRow>(
      `INSERT INTO nxflo_crm_stages (
         id, client, pipeline_id, key, name, disposition, position, probability, terminal_status, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         disposition = EXCLUDED.disposition,
         position = EXCLUDED.position,
         probability = EXCLUDED.probability,
         terminal_status = EXCLUDED.terminal_status,
         updated_at = NOW()
       RETURNING *`,
      [
        stageIdFor(client, pipeline.id, disposition),
        client,
        pipeline.id,
        disposition,
        STAGE_NAMES[disposition],
        disposition,
        position,
        STAGE_PROBABILITY[disposition],
        stageTerminalStatus(disposition),
        JSON.stringify({ source: 'lead_disposition' }),
      ],
    )
    stages.push(rowToStage(stageResult.rows[0]))
  }

  return { pipeline, stages }
}

async function upsertCompany(db: QueryClient, client: string, row: LeadDispositionRow): Promise<CrmCompanyRow | null> {
  const name = text(row.company, 240)
  if (!name) return null
  const id = stableId('company', [client, name.toLowerCase()])
  const result = await db.query<DbCrmCompanyRow>(
    `INSERT INTO nxflo_crm_companies (
       id, client, name, phone, address, city, state, zip, raw, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (id) DO UPDATE SET
       phone = COALESCE(EXCLUDED.phone, nxflo_crm_companies.phone),
       address = COALESCE(EXCLUDED.address, nxflo_crm_companies.address),
       city = COALESCE(EXCLUDED.city, nxflo_crm_companies.city),
       state = COALESCE(EXCLUDED.state, nxflo_crm_companies.state),
       zip = COALESCE(EXCLUDED.zip, nxflo_crm_companies.zip),
       raw = EXCLUDED.raw,
       metadata = nxflo_crm_companies.metadata || EXCLUDED.metadata,
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      client,
      name,
      normalizePhone(row.phone),
      text(row.address, 500),
      text(row.city, 160),
      text(row.state, 80),
      text(row.zip, 40),
      JSON.stringify({ leadDispositionId: row.id, source: row.source, sourceId: row.sourceId }),
      JSON.stringify({ intake: 'lead_disposition' }),
    ],
  )
  return rowToCompany(result.rows[0])
}

async function upsertContact(
  db: QueryClient,
  client: string,
  row: LeadDispositionRow,
  company: CrmCompanyRow | null,
): Promise<CrmContactRow | null> {
  const email = normalizeEmail(row.email)
  const phone = normalizePhone(row.phone)
  const displayName = displayNameForLead(row)
  let key = ['source', row.source, row.sourceId]
  if (phone) key = ['phone', phone]
  if (email) key = ['email', email]
  const id = stableId('contact', [client, ...key])
  const result = await db.query<DbCrmContactRow>(
    `INSERT INTO nxflo_crm_contacts (
       id, client, email, phone, first_name, last_name, display_name, company_id,
       address, city, state, zip, source, raw, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (id) DO UPDATE SET
       email = COALESCE(EXCLUDED.email, nxflo_crm_contacts.email),
       phone = COALESCE(EXCLUDED.phone, nxflo_crm_contacts.phone),
       first_name = COALESCE(EXCLUDED.first_name, nxflo_crm_contacts.first_name),
       last_name = COALESCE(EXCLUDED.last_name, nxflo_crm_contacts.last_name),
       display_name = COALESCE(EXCLUDED.display_name, nxflo_crm_contacts.display_name),
       company_id = COALESCE(EXCLUDED.company_id, nxflo_crm_contacts.company_id),
       address = COALESCE(EXCLUDED.address, nxflo_crm_contacts.address),
       city = COALESCE(EXCLUDED.city, nxflo_crm_contacts.city),
       state = COALESCE(EXCLUDED.state, nxflo_crm_contacts.state),
       zip = COALESCE(EXCLUDED.zip, nxflo_crm_contacts.zip),
       source = COALESCE(EXCLUDED.source, nxflo_crm_contacts.source),
       raw = EXCLUDED.raw,
       metadata = nxflo_crm_contacts.metadata || EXCLUDED.metadata,
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      client,
      email,
      phone,
      text(row.firstName, 120),
      text(row.lastName, 120),
      displayName,
      company?.id ?? null,
      text(row.address, 500),
      text(row.city, 160),
      text(row.state, 80),
      text(row.zip, 40),
      text(row.source, 80),
      JSON.stringify({ leadDispositionId: row.id, source: row.source, sourceId: row.sourceId }),
      JSON.stringify({ intake: 'lead_disposition' }),
    ],
  )
  return rowToContact(result.rows[0])
}

async function upsertDeal(
  db: QueryClient,
  client: string,
  row: LeadDispositionRow,
  contact: CrmContactRow | null,
  company: CrmCompanyRow | null,
  pipeline: CrmPipelineRow,
): Promise<CrmDealRow> {
  const disposition = row.disposition
  const displayName = contact?.displayName ?? displayNameForLead(row)
  const stageId = stageIdFor(client, pipeline.id, disposition)
  const id = stableId('deal', [client, row.source, row.sourceId])
  const result = await db.query<DbCrmDealRow>(
    `INSERT INTO nxflo_crm_deals (
       id, client, title, contact_id, company_id, pipeline_id, stage_id, status,
       value, currency, source, source_id, submitted_at, notes, raw, metadata
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12, NULLIF($13, '')::timestamptz, $14, $15, $16
     )
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       contact_id = COALESCE(EXCLUDED.contact_id, nxflo_crm_deals.contact_id),
       company_id = COALESCE(EXCLUDED.company_id, nxflo_crm_deals.company_id),
       pipeline_id = EXCLUDED.pipeline_id,
       stage_id = EXCLUDED.stage_id,
       status = EXCLUDED.status,
       value = COALESCE(EXCLUDED.value, nxflo_crm_deals.value),
       currency = COALESCE(EXCLUDED.currency, nxflo_crm_deals.currency),
       submitted_at = COALESCE(EXCLUDED.submitted_at, nxflo_crm_deals.submitted_at),
       notes = COALESCE(EXCLUDED.notes, nxflo_crm_deals.notes),
       raw = EXCLUDED.raw,
       metadata = nxflo_crm_deals.metadata || EXCLUDED.metadata,
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      client,
      dealTitleForLead(row, displayName),
      contact?.id ?? null,
      company?.id ?? null,
      pipeline.id,
      stageId,
      dealStatus(disposition),
      row.dealValue ?? null,
      text(row.currency, 16),
      text(row.source, 80),
      text(row.sourceId, 180),
      row.submittedAt ?? null,
      text(row.notes, 4000),
      JSON.stringify(row.raw ?? {}),
      JSON.stringify({
        ...row.metadata,
        leadDispositionId: row.id,
        disposition,
        service: row.service,
        projectType: row.projectType,
      }),
    ],
  )
  return rowToDeal(result.rows[0])
}

async function upsertDealExternalLink(db: QueryClient, deal: CrmDealRow): Promise<void> {
  if (!deal.source || !deal.sourceId) return
  await db.query(
    `INSERT INTO nxflo_crm_external_links (
       client, entity_type, entity_id, provider, external_id, metadata
     )
     VALUES ($1, 'deal', $2, $3, $4, $5)
     ON CONFLICT (client, provider, external_id, entity_type) DO UPDATE SET
       entity_id = EXCLUDED.entity_id,
       metadata = nxflo_crm_external_links.metadata || EXCLUDED.metadata,
       updated_at = NOW()`,
    [
      deal.client,
      deal.id,
      deal.source,
      deal.sourceId,
      JSON.stringify({ mirroredFrom: 'nxflo_lead_dispositions' }),
    ],
  )
}

async function upsertDealTimelineEvent(db: QueryClient, row: LeadDispositionRow, deal: CrmDealRow): Promise<void> {
  await db.query(
    `INSERT INTO nxflo_crm_timeline_events (
       client, entity_type, entity_id, event_type, summary, payload, source, source_id, occurred_at
     )
     VALUES (
       $1, 'deal', $2, 'lead_disposition.upserted', $3, $4, $5, $6,
       COALESCE(NULLIF($7, '')::timestamptz, NOW())
     )
     ON CONFLICT (client, source, source_id, event_type)
     WHERE source IS NOT NULL AND source_id IS NOT NULL
     DO UPDATE SET
       entity_id = EXCLUDED.entity_id,
       summary = EXCLUDED.summary,
       payload = EXCLUDED.payload,
       occurred_at = EXCLUDED.occurred_at`,
    [
      deal.client,
      deal.id,
      `Lead disposition mirrored as ${row.disposition}`,
      JSON.stringify({ leadDispositionId: row.id, disposition: row.disposition }),
      row.source,
      row.sourceId,
      row.submittedAt ?? row.updatedAt,
    ],
  )
}

export async function upsertCrmFromLeadDisposition(row: LeadDispositionRow): Promise<CrmLeadUpsertResult> {
  const client = normalizeClientKey(row.client)
  return withDbClient(async db => {
    const { pipeline } = await ensureDefaultPipeline(db, client)
    const company = await upsertCompany(db, client, row)
    const contact = await upsertContact(db, client, row, company)
    const deal = await upsertDeal(db, client, row, contact, company, pipeline)
    await upsertDealExternalLink(db, deal)
    await upsertDealTimelineEvent(db, row, deal)
    return { company, contact, deal }
  })
}

export async function backfillCrmFromLeadDispositions(
  client: string,
  opts: { limit?: number } = {},
): Promise<CrmBackfillResult> {
  const normalizedClient = normalizeClientKey(client)
  const limit = Math.max(1, Math.min(2000, Math.floor(opts.limit ?? 1000)))
  const rows = await listLeadDispositions(normalizedClient, limit)
  let imported = 0
  for (const row of rows) {
    await upsertCrmFromLeadDisposition(row)
    imported += 1
  }
  return { client: normalizedClient, scanned: rows.length, imported }
}

export async function listCrmPipeline(client: string): Promise<CrmPipelineBoard> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const { pipeline, stages } = await ensureDefaultPipeline(db, normalizedClient)
    const dealsResult = await db.query<DbCrmDealRelationRow>(
      `SELECT
         d.*,
         c.display_name AS contact_display_name,
         c.email AS contact_email,
         c.phone AS contact_phone,
         co.name AS company_name,
         owner.display_name AS owner_display_name,
         owner.email AS owner_email
       FROM nxflo_crm_deals d
       LEFT JOIN nxflo_crm_contacts c ON c.id = d.contact_id
       LEFT JOIN nxflo_crm_companies co ON co.id = d.company_id
       LEFT JOIN nxflo_workspace_users owner ON owner.id = d.owner_user_id AND owner.client = d.client
       WHERE d.client = $1 AND d.pipeline_id = $2
       ORDER BY d.updated_at DESC
       LIMIT 500`,
      [normalizedClient, pipeline.id],
    )
    const dealsByStage = new Map<string, CrmDealWithRelations[]>()
    for (const deal of dealsResult.rows.map(rowToDealWithRelations)) {
      const existing = dealsByStage.get(deal.stageId) ?? []
      existing.push(deal)
      dealsByStage.set(deal.stageId, existing)
    }
    return {
      client: normalizedClient,
      pipeline,
      stages: stages.map(stage => ({
        ...stage,
        deals: dealsByStage.get(stage.id) ?? [],
      })),
    }
  })
}

export async function listCrmContacts(client: string, limit = 250): Promise<CrmContactRow[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)))
  return withDbClient(async db => {
    const result = await db.query<DbCrmContactRow>(
      `SELECT
         c.*,
         owner.display_name AS owner_display_name,
         owner.email AS owner_email
       FROM nxflo_crm_contacts c
       LEFT JOIN nxflo_workspace_users owner ON owner.id = c.owner_user_id AND owner.client = c.client
       WHERE c.client = $1
       ORDER BY c.updated_at DESC
       LIMIT $2`,
      [normalizeClientKey(client), safeLimit],
    )
    return result.rows.map(rowToContact)
  })
}

export async function listCrmDeals(client: string, limit = 250): Promise<CrmDealWithRelations[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)))
  return withDbClient(async db => {
    const result = await db.query<DbCrmDealRelationRow>(
      `SELECT
         d.*,
         c.display_name AS contact_display_name,
         c.email AS contact_email,
         c.phone AS contact_phone,
         co.name AS company_name,
         owner.display_name AS owner_display_name,
         owner.email AS owner_email
       FROM nxflo_crm_deals d
       LEFT JOIN nxflo_crm_contacts c ON c.id = d.contact_id
       LEFT JOIN nxflo_crm_companies co ON co.id = d.company_id
       LEFT JOIN nxflo_workspace_users owner ON owner.id = d.owner_user_id AND owner.client = d.client
       WHERE d.client = $1
       ORDER BY d.updated_at DESC
       LIMIT $2`,
      [normalizeClientKey(client), safeLimit],
    )
    return result.rows.map(rowToDealWithRelations)
  })
}

export async function listCrmOwners(client: string): Promise<CrmOwnerRow[]> {
  return withDbClient(async db => {
    const result = await db.query<DbCrmOwnerRow>(
      `SELECT id, email, display_name, role
       FROM nxflo_workspace_users
       WHERE client = $1 AND status = 'active'
       ORDER BY lower(COALESCE(display_name, email)), created_at ASC`,
      [normalizeClientKey(client)],
    )
    return result.rows.map(rowToOwner)
  })
}

export async function listCrmActivities(client: string, limit = 250): Promise<CrmActivityRow[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)))
  return withDbClient(async db => {
    const result = await db.query<DbCrmActivityRow>(
      `SELECT *
       FROM nxflo_crm_activities
       WHERE client = $1
       ORDER BY COALESCE(due_at, created_at) DESC, id DESC
       LIMIT $2`,
      [normalizeClientKey(client), safeLimit],
    )
    return result.rows.map(rowToActivity)
  })
}

export async function createCrmContact(
  client: string,
  input: CrmContactCreateInput,
): Promise<CrmContactRow> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const company = await upsertManualCompany(db, normalizedClient, input)
    return createOrUpdateManualContact(db, normalizedClient, input, company)
  })
}

export async function updateCrmContact(
  client: string,
  id: string,
  patch: CrmContactUpdateInput,
): Promise<CrmContactRow | null> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const contactId = text(id, 120)
    if (!contactId) return null
    const hasEmail = hasOwn(patch, 'email')
    const hasPhone = hasOwn(patch, 'phone')
    const hasFirstName = hasOwn(patch, 'firstName')
    const hasLastName = hasOwn(patch, 'lastName')
    const hasDisplayName = hasOwn(patch, 'displayName')
    const hasCompanyName = hasOwn(patch, 'companyName')
    const hasOwnerUserId = hasOwn(patch, 'ownerUserId')
    const hasCustomFields = hasOwn(patch, 'customFields')
    const hasTitle = hasOwn(patch, 'title')
    const hasAddress = hasOwn(patch, 'address')
    const hasCity = hasOwn(patch, 'city')
    const hasState = hasOwn(patch, 'state')
    const hasZip = hasOwn(patch, 'zip')
    const company = hasCompanyName && patch.companyName ? await upsertManualCompany(db, normalizedClient, patch) : null
    const ownerUserId = hasOwnerUserId
      ? await resolveOwnerUserId(db, normalizedClient, patch.ownerUserId)
      : null
    const customFields = hasCustomFields ? sanitizeCustomFields(patch.customFields) : {}
    const result = await db.query<DbCrmContactRow>(
      `UPDATE nxflo_crm_contacts
       SET email = CASE WHEN $3 THEN $4 ELSE email END,
           phone = CASE WHEN $5 THEN $6 ELSE phone END,
           first_name = CASE WHEN $7 THEN $8 ELSE first_name END,
           last_name = CASE WHEN $9 THEN $10 ELSE last_name END,
           display_name = CASE WHEN $11 THEN $12 ELSE display_name END,
           company_id = CASE WHEN $13 THEN $14 ELSE company_id END,
           title = CASE WHEN $15 THEN $16 ELSE title END,
           address = CASE WHEN $17 THEN $18 ELSE address END,
           city = CASE WHEN $19 THEN $20 ELSE city END,
           state = CASE WHEN $21 THEN $22 ELSE state END,
           zip = CASE WHEN $23 THEN $24 ELSE zip END,
           owner_user_id = CASE WHEN $25 THEN $26 ELSE owner_user_id END,
           custom_fields = CASE WHEN $27 THEN $28::jsonb ELSE custom_fields END,
           updated_at = NOW()
       WHERE client = $1 AND id = $2
       RETURNING *`,
      [
        normalizedClient,
        contactId,
        hasEmail,
        hasEmail ? normalizeEmail(patch.email ?? null) : null,
        hasPhone,
        hasPhone ? normalizePhone(patch.phone ?? null) : null,
        hasFirstName,
        hasFirstName ? text(patch.firstName, 120) : null,
        hasLastName,
        hasLastName ? text(patch.lastName, 120) : null,
        hasDisplayName,
        hasDisplayName ? text(patch.displayName, 240) : null,
        hasCompanyName,
        hasCompanyName ? company?.id ?? null : null,
        hasTitle,
        hasTitle ? text(patch.title, 180) : null,
        hasAddress,
        hasAddress ? text(patch.address, 500) : null,
        hasCity,
        hasCity ? text(patch.city, 160) : null,
        hasState,
        hasState ? text(patch.state, 80) : null,
        hasZip,
        hasZip ? text(patch.zip, 40) : null,
        hasOwnerUserId,
        ownerUserId,
        hasCustomFields,
        JSON.stringify(customFields),
      ],
    )
    return result.rows[0] ? rowToContact(result.rows[0]) : null
  })
}

export async function mergeCrmContacts(
  client: string,
  targetId: string,
  sourceId: string,
): Promise<CrmContactMergeResult | null> {
  const normalizedClient = normalizeClientKey(client)
  const targetContactId = text(targetId, 120)
  const sourceContactId = text(sourceId, 120)
  if (!targetContactId || !sourceContactId) return null
  if (targetContactId === sourceContactId) {
    throw new Error('Choose two different CRM contacts to merge.')
  }

  return withDbSession(async db => {
    await db.query('BEGIN')
    try {
      const target = await loadContactByIdForUpdate(db, normalizedClient, targetContactId)
      const source = await loadContactByIdForUpdate(db, normalizedClient, sourceContactId)
      if (!target || !source) {
        await db.query('ROLLBACK')
        return null
      }

      const dealsResult = await db.query(
        `UPDATE nxflo_crm_deals
         SET contact_id = $2,
             updated_at = NOW()
         WHERE client = $1 AND contact_id = $3`,
        [normalizedClient, target.id, source.id],
      )
      const activitiesResult = await db.query(
        `UPDATE nxflo_crm_activities
         SET contact_id = $2,
             updated_at = NOW()
         WHERE client = $1 AND contact_id = $3`,
        [normalizedClient, target.id, source.id],
      )
      await db.query(
        `UPDATE nxflo_crm_external_links
         SET entity_id = $2,
             updated_at = NOW()
         WHERE client = $1 AND entity_type = 'contact' AND entity_id = $3`,
        [normalizedClient, target.id, source.id],
      )
      await db.query(
        `UPDATE nxflo_crm_timeline_events
         SET entity_id = $2
         WHERE client = $1 AND entity_type = 'contact' AND entity_id = $3`,
        [normalizedClient, target.id, source.id],
      )
      await db.query(
        `UPDATE nxflo_crm_contacts
         SET email = NULL,
             phone = NULL,
             updated_at = NOW()
         WHERE client = $1 AND id = $2`,
        [normalizedClient, source.id],
      )

      const mergedIds = new Set<string>()
      addMergedContactIds(mergedIds, target.metadata.mergedContactIds)
      addMergedContactIds(mergedIds, source.metadata.mergedContactIds)
      mergedIds.add(source.id)

      const metadataPatch = {
        mergedContactIds: Array.from(mergedIds),
        lastMergedAt: new Date().toISOString(),
        lastMergedContactId: source.id,
      }
      const updatedTargetResult = await db.query<DbCrmContactRow>(
        `UPDATE nxflo_crm_contacts
         SET email = COALESCE(email, $3),
             phone = COALESCE(phone, $4),
             first_name = COALESCE(first_name, $5),
             last_name = COALESCE(last_name, $6),
             display_name = COALESCE(display_name, $7),
             company_id = COALESCE(company_id, $8),
             title = COALESCE(title, $9),
             address = COALESCE(address, $10),
             city = COALESCE(city, $11),
             state = COALESCE(state, $12),
             zip = COALESCE(zip, $13),
             owner_user_id = COALESCE(owner_user_id, $14),
             custom_fields = custom_fields || $15::jsonb,
             metadata = metadata || $16::jsonb,
             updated_at = NOW()
         WHERE client = $1 AND id = $2
         RETURNING *`,
        [
          normalizedClient,
          target.id,
          source.email,
          source.phone,
          source.firstName,
          source.lastName,
          source.displayName,
          source.companyId,
          source.title,
          source.address,
          source.city,
          source.state,
          source.zip,
          source.ownerUserId,
          JSON.stringify(source.customFields),
          JSON.stringify(metadataPatch),
        ],
      )
      const updatedTarget = updatedTargetResult.rows[0] ? rowToContact(updatedTargetResult.rows[0]) : null
      if (!updatedTarget) {
        await db.query('ROLLBACK')
        return null
      }

      await appendContactTimelineEvent(db, updatedTarget, 'contact.merged', 'Contact merged locally', {
        sourceContactId: source.id,
        movedDeals: dealsResult.rowCount ?? 0,
        movedActivities: activitiesResult.rowCount ?? 0,
      })
      await db.query(
        `DELETE FROM nxflo_crm_contacts
         WHERE client = $1 AND id = $2`,
        [normalizedClient, source.id],
      )
      await db.query('COMMIT')
      return {
        target: updatedTarget,
        merged: source,
        movedDeals: dealsResult.rowCount ?? 0,
        movedActivities: activitiesResult.rowCount ?? 0,
      }
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {})
      throw err
    }
  })
}

export async function createCrmDeal(
  client: string,
  input: CrmDealCreateInput,
): Promise<CrmDealWithRelations> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const title = text(input.title, 240)
    if (!title) throw new Error('Deal title is required.')
    const { pipeline, stage } = await loadDefaultStage(db, normalizedClient, input.stageId)
    const explicitCompany = await loadCompanyById(db, normalizedClient, input.companyId)
    const company = explicitCompany ?? await upsertManualCompany(db, normalizedClient, input)
    const explicitContact = await loadContactById(db, normalizedClient, input.contactId)
    const contact = explicitContact ?? await createOptionalDealContact(db, normalizedClient, input, company)
    const requestedOwner = hasOwn(input, 'ownerUserId') ? input.ownerUserId : contact?.ownerUserId ?? null
    const ownerUserId = await resolveOwnerUserId(db, normalizedClient, requestedOwner)
    const customFields = sanitizeCustomFields(input.customFields)
    const dealId = `deal_${randomUUID()}`
    const status = stage.terminalStatus ?? 'open'
    const result = await db.query<DbCrmDealRow>(
      `INSERT INTO nxflo_crm_deals (
         id, client, title, contact_id, company_id, owner_user_id, pipeline_id, stage_id, status,
         value, currency, source, source_id, notes, custom_fields, raw, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'nxflo', $1, $12, $13, '{}', $14)
       RETURNING *`,
      [
        dealId,
        normalizedClient,
        title,
        contact?.id ?? null,
        company?.id ?? contact?.companyId ?? null,
        ownerUserId,
        pipeline.id,
        stage.id,
        status,
        input.value ?? null,
        text(input.currency, 16),
        text(input.notes, 4000),
        JSON.stringify(customFields),
        JSON.stringify({ intake: 'manual' }),
      ],
    )
    await appendDealTimelineEvent(db, rowToDeal(result.rows[0]), 'deal.created', 'Deal created locally', {
      stageId: stage.id,
    })
    const deal = await loadCrmDealById(db, normalizedClient, dealId)
    if (!deal) throw new Error('Created deal could not be loaded.')
    return deal
  })
}

async function createOptionalDealContact(
  db: QueryClient,
  client: string,
  input: CrmContactCreateInput,
  company: CrmCompanyRow | null,
): Promise<CrmContactRow | null> {
  const hasContact = Boolean(
    input.email ||
    input.phone ||
    input.firstName ||
    input.lastName ||
    input.displayName,
  )
  if (!hasContact) return null
  return createOrUpdateManualContact(db, client, input, company)
}

/** Load a single deal (with contact/company/owner relations) by id, or null. */
export async function getCrmDeal(client: string, id: string): Promise<CrmDealWithRelations | null> {
  const normalizedClient = normalizeClientKey(client)
  const dealId = text(id, 120)
  if (!dealId) return null
  return withDbClient(db => loadCrmDealById(db, normalizedClient, dealId))
}

export async function updateCrmDeal(
  client: string,
  id: string,
  patch: CrmDealUpdateInput,
): Promise<CrmDealWithRelations | null> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const dealId = text(id, 120)
    if (!dealId) return null
    const stage = patch.stageId ? (await loadDefaultStage(db, normalizedClient, patch.stageId)).stage : null
    const status = validateDealStatus(patch.status) ?? stage?.terminalStatus ?? (stage ? 'open' : null)
    const hasValue = hasOwn(patch, 'value')
    const hasCurrency = hasOwn(patch, 'currency')
    const hasNotes = hasOwn(patch, 'notes')
    const hasOwnerUserId = hasOwn(patch, 'ownerUserId')
    const hasCustomFields = hasOwn(patch, 'customFields')
    const ownerUserId = hasOwnerUserId
      ? await resolveOwnerUserId(db, normalizedClient, patch.ownerUserId)
      : null
    const customFields = hasCustomFields ? sanitizeCustomFields(patch.customFields) : {}
    const result = await db.query<DbCrmDealRow>(
      `UPDATE nxflo_crm_deals
       SET title = COALESCE($3, title),
           stage_id = COALESCE($4, stage_id),
           status = COALESCE($5, status),
           value = CASE WHEN $6 THEN $7 ELSE value END,
           currency = CASE WHEN $8 THEN $9 ELSE currency END,
           notes = CASE WHEN $10 THEN $11 ELSE notes END,
           owner_user_id = CASE WHEN $12 THEN $13 ELSE owner_user_id END,
           custom_fields = CASE WHEN $14 THEN $15::jsonb ELSE custom_fields END,
           updated_at = NOW()
       WHERE client = $1 AND id = $2
       RETURNING *`,
      [
        normalizedClient,
        dealId,
        text(patch.title, 240),
        stage?.id ?? null,
        status,
        hasValue,
        hasValue ? patch.value ?? null : null,
        hasCurrency,
        hasCurrency ? text(patch.currency, 16) : null,
        hasNotes,
        hasNotes ? text(patch.notes, 4000) : null,
        hasOwnerUserId,
        ownerUserId,
        hasCustomFields,
        JSON.stringify(customFields),
      ],
    )
    if (!result.rows[0]) return null
    const deal = rowToDeal(result.rows[0])
    await appendDealTimelineEvent(db, deal, 'deal.updated', 'Deal updated locally', {
      stageId: stage?.id,
      status,
      changed: Object.keys(patch),
    })
    return loadCrmDealById(db, normalizedClient, dealId)
  })
}

export async function createCrmActivity(
  client: string,
  input: CrmActivityCreateInput,
): Promise<CrmActivityRow> {
  const normalizedClient = normalizeClientKey(client)
  return withDbClient(async db => {
    const subject = text(input.subject, 240)
    if (!subject) throw new Error('Activity subject is required.')
    const type = text(input.type, 40) ?? 'note'
    const status = text(input.status, 40) ?? (type === 'note' ? 'done' : 'open')
    const deal = input.dealId ? await loadCrmDealById(db, normalizedClient, input.dealId) : null
    const contactId = text(input.contactId, 120) ?? deal?.contactId ?? null
    const companyId = text(input.companyId, 120) ?? deal?.companyId ?? null
    const dealId = text(input.dealId, 120)
    const result = await db.query<DbCrmActivityRow>(
      `INSERT INTO nxflo_crm_activities (
         client, contact_id, company_id, deal_id, type, subject, body, status,
         due_at, source, source_id, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, '')::timestamptz, 'nxflo', $10, $11)
       RETURNING *`,
      [
        normalizedClient,
        contactId,
        companyId,
        dealId,
        type,
        subject,
        text(input.body, 4000),
        status,
        text(input.dueAt, 80),
        dealId,
        JSON.stringify({ intake: 'manual' }),
      ],
    )
    const activity = rowToActivity(result.rows[0])
    if (deal) {
      await appendDealTimelineEvent(db, deal, 'activity.created', subject, {
        activityId: activity.id,
        type,
      })
    }
    return activity
  })
}

async function appendDealTimelineEvent(
  db: QueryClient,
  deal: CrmDealRow | CrmDealWithRelations,
  eventType: string,
  summary: string,
  payload: JsonRecord,
): Promise<void> {
  await db.query(
    `INSERT INTO nxflo_crm_timeline_events (
       client, entity_type, entity_id, event_type, summary, payload, source, source_id
     )
     VALUES ($1, 'deal', $2, $3, $4, $5, 'nxflo', $6)`,
    [
      deal.client,
      deal.id,
      eventType,
      summary,
      JSON.stringify(payload),
      `${deal.id}:${eventType}:${Date.now()}`,
    ],
  )
}

async function appendContactTimelineEvent(
  db: QueryClient,
  contact: CrmContactRow,
  eventType: string,
  summary: string,
  payload: JsonRecord,
): Promise<void> {
  await db.query(
    `INSERT INTO nxflo_crm_timeline_events (
       client, entity_type, entity_id, event_type, summary, payload, source, source_id
     )
     VALUES ($1, 'contact', $2, $3, $4, $5, 'nxflo', $6)`,
    [
      contact.client,
      contact.id,
      eventType,
      summary,
      JSON.stringify(payload),
      `${contact.id}:${eventType}:${Date.now()}`,
    ],
  )
}
