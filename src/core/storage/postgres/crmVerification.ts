import { normalizeClientKey, withDbSession } from './connection.js'

export interface LeadCrmVerificationInput {
  client: string
  sourceId?: string | null
  submissionId?: string | null
  sourceIdPrefix?: string | null
}

export interface LeadCrmVerificationLead {
  id: string
  client: string
  source: string
  sourceId: string
  contactName: string | null
  email: string | null
  phone: string | null
  company: string | null
  disposition: string
  createdAt: string
  updatedAt: string
}

export interface LeadCrmVerificationDeal {
  id: string
  client: string
  source: string | null
  sourceId: string | null
  title: string
  status: string
  contactId: string | null
  contactName: string | null
  email: string | null
  phone: string | null
  companyName: string | null
  createdAt: string
  updatedAt: string
}

export interface LeadCrmVerificationExternalLink {
  entityType: string
  entityId: string
  provider: string
  externalId: string
  createdAt: string
  updatedAt: string
}

export interface LeadCrmVerificationResult {
  client: string
  sourceId: string
  ok: boolean
  found: {
    lead: boolean
    deal: boolean
    externalLink: boolean
  }
  lead: LeadCrmVerificationLead | null
  deal: LeadCrmVerificationDeal | null
  externalLinks: LeadCrmVerificationExternalLink[]
}

interface DbLeadVerificationRow {
  id: string | number
  client: string
  source: string
  source_id: string
  contact_name: string | null
  email: string | null
  phone: string | null
  company: string | null
  disposition: string
  created_at: string
  updated_at: string
}

interface DbDealVerificationRow {
  deal_id: string
  client: string
  source: string | null
  source_id: string | null
  title: string
  status: string
  contact_id: string | null
  display_name: string | null
  email: string | null
  phone: string | null
  company_name: string | null
  created_at: string
  updated_at: string
}

interface DbExternalLinkVerificationRow {
  entity_type: string
  entity_id: string
  provider: string
  external_id: string
  created_at: string
  updated_at: string
}

function clean(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? text : null
}

export function resolveLeadCrmSourceId(input: Pick<LeadCrmVerificationInput, 'sourceId' | 'submissionId' | 'sourceIdPrefix'>): string {
  const sourceId = clean(input.sourceId)
  if (sourceId) return sourceId

  const submissionId = clean(input.submissionId)
  if (!submissionId) {
    throw new Error('Lead CRM verification requires either sourceId or submissionId.')
  }

  const prefix = clean(input.sourceIdPrefix) ?? 'website_form'
  return `${prefix}:${submissionId}`
}

export async function verifyLeadCrmMirror(input: LeadCrmVerificationInput): Promise<LeadCrmVerificationResult> {
  const client = normalizeClientKey(clean(input.client) ?? '')
  if (!client) throw new Error('Lead CRM verification requires a workspace client.')

  const sourceId = resolveLeadCrmSourceId(input)
  return withDbSession(async db => {
    const leadResult = await db.query<DbLeadVerificationRow>(
      `SELECT id, client, source, source_id, contact_name, email, phone, company, disposition, created_at, updated_at
       FROM nxflo_lead_dispositions
       WHERE client = $1 AND source_id = $2
       ORDER BY id DESC
       LIMIT 1`,
      [client, sourceId],
    )

    const dealResult = await db.query<DbDealVerificationRow>(
      `SELECT
         d.id AS deal_id,
         d.client,
         d.source,
         d.source_id,
         d.title,
         d.status,
         d.contact_id,
         c.display_name,
         c.email,
         c.phone,
         co.name AS company_name,
         d.created_at,
         d.updated_at
       FROM nxflo_crm_deals d
       LEFT JOIN nxflo_crm_contacts c ON c.id = d.contact_id AND c.client = d.client
       LEFT JOIN nxflo_crm_companies co ON co.id = d.company_id AND co.client = d.client
       WHERE d.client = $1 AND d.source_id = $2
       ORDER BY d.updated_at DESC
       LIMIT 1`,
      [client, sourceId],
    )

    const externalLinkResult = await db.query<DbExternalLinkVerificationRow>(
      `SELECT entity_type, entity_id, provider, external_id, created_at, updated_at
       FROM nxflo_crm_external_links
       WHERE client = $1 AND external_id = $2
       ORDER BY updated_at DESC
       LIMIT 20`,
      [client, sourceId],
    )

    const lead = leadResult.rows[0] ? leadFromDb(leadResult.rows[0]) : null
    const deal = dealResult.rows[0] ? dealFromDb(dealResult.rows[0]) : null
    const externalLinks = externalLinkResult.rows.map(externalLinkFromDb)
    const found = {
      lead: Boolean(lead),
      deal: Boolean(deal),
      externalLink: externalLinks.length > 0,
    }

    return {
      client,
      sourceId,
      ok: found.lead && found.deal && found.externalLink,
      found,
      lead,
      deal,
      externalLinks,
    }
  }, { skipSchema: true })
}

function leadFromDb(row: DbLeadVerificationRow): LeadCrmVerificationLead {
  return {
    id: String(row.id),
    client: row.client,
    source: row.source,
    sourceId: row.source_id,
    contactName: row.contact_name,
    email: row.email,
    phone: row.phone,
    company: row.company,
    disposition: row.disposition,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function dealFromDb(row: DbDealVerificationRow): LeadCrmVerificationDeal {
  return {
    id: row.deal_id,
    client: row.client,
    source: row.source,
    sourceId: row.source_id,
    title: row.title,
    status: row.status,
    contactId: row.contact_id,
    contactName: row.display_name,
    email: row.email,
    phone: row.phone,
    companyName: row.company_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function externalLinkFromDb(row: DbExternalLinkVerificationRow): LeadCrmVerificationExternalLink {
  return {
    entityType: row.entity_type,
    entityId: row.entity_id,
    provider: row.provider,
    externalId: row.external_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
