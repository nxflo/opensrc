import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { ToolRegistry } from '../src/core/tools/registry.js'

let storageEnabled = true
const calls: Array<{ name: string; client: string; input?: unknown; limit?: number }> = []

const sampleContact = {
  id: 'contact_1',
  client: 'client-a',
  email: 'ada@example.com',
  phone: '4805550100',
  firstName: 'Ada',
  lastName: 'Lovelace',
  displayName: 'Ada Lovelace',
  companyId: 'company_1',
  title: null,
  address: null,
  city: null,
  state: null,
  zip: null,
  country: null,
  source: 'nxflo',
  raw: {},
  metadata: {},
  createdAt: '2026-05-14T00:00:00.000Z',
  updatedAt: '2026-05-14T00:00:00.000Z',
}

const sampleDeal = {
  id: 'deal_1',
  client: 'client-a',
  title: 'Tile removal',
  contactId: 'contact_1',
  companyId: 'company_1',
  pipelineId: 'pipeline_1',
  stageId: 'stage_new',
  status: 'open',
  value: 1200,
  currency: 'USD',
  source: 'nxflo',
  sourceId: 'deal_1',
  submittedAt: null,
  expectedCloseAt: null,
  notes: null,
  raw: {},
  metadata: {},
  createdAt: '2026-05-14T00:00:00.000Z',
  updatedAt: '2026-05-14T00:00:00.000Z',
  contact: {
    id: 'contact_1',
    displayName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '4805550100',
  },
  company: {
    id: 'company_1',
    name: 'Analytical Engines LLC',
  },
}

const samplePipeline = {
  client: 'client-a',
  pipeline: {
    id: 'pipeline_1',
    client: 'client-a',
    name: 'CRM Pipeline',
    isDefault: true,
    position: 0,
    metadata: {},
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
  },
  stages: [{
    id: 'stage_new',
    client: 'client-a',
    pipelineId: 'pipeline_1',
    key: 'new',
    name: 'New',
    disposition: 'new',
    position: 0,
    probability: 5,
    terminalStatus: null,
    metadata: {},
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
    deals: [sampleDeal],
  }],
}

mock.module('../src/core/storage/postgres/index.js', () => ({
  isPostgresStorageEnabled: () => storageEnabled,
  listCrmPipeline: async (client: string) => {
    calls.push({ name: 'listCrmPipeline', client })
    return samplePipeline
  },
  listCrmDeals: async (client: string, limit: number) => {
    calls.push({ name: 'listCrmDeals', client, limit })
    return [sampleDeal]
  },
  listCrmContacts: async (client: string, limit: number) => {
    calls.push({ name: 'listCrmContacts', client, limit })
    return [sampleContact]
  },
  createCrmContact: async (client: string, input: unknown) => {
    calls.push({ name: 'createCrmContact', client, input })
    return sampleContact
  },
  createCrmDeal: async (client: string, input: unknown) => {
    calls.push({ name: 'createCrmDeal', client, input })
    return sampleDeal
  },
  updateCrmDeal: async (client: string, id: string, input: unknown) => {
    calls.push({ name: 'updateCrmDeal', client, input: { id, input } })
    return sampleDeal
  },
  createCrmActivity: async (client: string, input: unknown) => {
    calls.push({ name: 'createCrmActivity', client, input })
    return {
      id: 1,
      client,
      contactId: 'contact_1',
      companyId: 'company_1',
      dealId: 'deal_1',
      type: 'note',
      subject: 'Follow up',
      body: null,
      status: 'done',
      dueAt: null,
      completedAt: null,
      source: 'nxflo',
      sourceId: 'deal_1',
      metadata: {},
      createdAt: '2026-05-14T00:00:00.000Z',
      updatedAt: '2026-05-14T00:00:00.000Z',
    }
  },
}))

const {
  crmCreateActivityTool,
  crmCreateContactTool,
  crmCreateDealTool,
  crmListContactsTool,
  crmListDealsTool,
  crmPipelineTool,
  crmUpdateDealTool,
} = await import('../src/core/tools/crm.js')

function registry(): ToolRegistry {
  return new ToolRegistry()
    .register(crmPipelineTool)
    .register(crmListDealsTool)
    .register(crmListContactsTool)
    .register(crmCreateContactTool)
    .register(crmCreateDealTool)
    .register(crmUpdateDealTool)
    .register(crmCreateActivityTool)
}

describe('CRM automation tools', () => {
  beforeEach(() => {
    storageEnabled = true
    calls.length = 0
  })

  test('classifies CRM read tools and local write tools for workflow policy', () => {
    const tools = registry()

    expect(tools.isReadOnly('crm_pipeline', {})).toBe(true)
    expect(tools.isReadOnly('crm_list_deals', {})).toBe(true)
    expect(tools.isReadOnly('crm_create_deal', { title: 'Tile removal' })).toBe(false)
    expect(tools.isReadOnly('crm_update_deal', { id: 'deal_1' })).toBe(false)
  })

  test('reads the first-party CRM pipeline as stage columns and deal rows', async () => {
    const result = await registry().dispatch('crm_pipeline', {}, { client: 'Client-A' })

    expect(result.ok).toBe(true)
    expect(result.content).toContain('# CRM Pipeline')
    expect(result.content).toContain('## New (1)')
    expect(result.data).toMatchObject({ pipeline: { id: 'pipeline_1' } })
    expect(calls).toContainEqual({ name: 'listCrmPipeline', client: 'Client-A' })
  })

  test('creates local CRM deals with normalized money and default currency', async () => {
    const result = await registry().dispatch('crm_create_deal', {
      title: 'Tile removal',
      displayName: 'Ada Lovelace',
      email: 'ada@example.com',
      value: '$1,200',
    }, { client: 'Client-A' })
    const createCall = calls.find(call => call.name === 'createCrmDeal')

    expect(result.ok).toBe(true)
    expect(result.content).toContain('CRM deal created')
    expect(createCall?.input).toMatchObject({
      title: 'Tile removal',
      displayName: 'Ada Lovelace',
      email: 'ada@example.com',
      value: 1200,
      currency: 'USD',
    })
  })

  test('updates local CRM deals and preserves explicit nullable fields', async () => {
    const result = await registry().dispatch('crm_update_deal', {
      id: 'deal_1',
      status: 'won',
      notes: null,
    }, { client: 'Client-A' })
    const updateCall = calls.find(call => call.name === 'updateCrmDeal')

    expect(result.ok).toBe(true)
    expect(updateCall?.input).toEqual({
      id: 'deal_1',
      input: {
        title: undefined,
        stageId: undefined,
        status: 'won',
        value: undefined,
        currency: undefined,
        notes: null,
      },
    })
  })

  test('fails closed when first-party CRM storage is unavailable', async () => {
    storageEnabled = false

    const result = await registry().dispatch('crm_create_contact', {
      displayName: 'Ada Lovelace',
    }, { client: 'Client-A' })

    expect(result.ok).toBe(false)
    expect(result.content).toBe('CRM storage is not configured for this environment.')
    expect(calls).toEqual([])
  })
})
