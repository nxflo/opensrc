import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { ToolRegistry } from '../src/core/tools/registry.js'

const calls: Array<{ name: string; client: string; input?: unknown }> = []
let connected = true

mock.module('../src/core/integrations/adcp.js', () => ({
  getAdcpConnectionStatus: async (client: string) => {
    calls.push({ name: 'getAdcpConnectionStatus', client })
    return connected
      ? {
          connected: true,
          configured: true,
          setupState: 'ready_to_connect',
          buyerUrl: 'https://buyer.example.test',
          label: 'Test buyer',
        }
      : {
          connected: false,
          configured: false,
          setupState: 'credentials_missing',
          setupMessage: 'ADCP buyer is not configured.',
        }
  },
  listAdcpSellers: async (client: string) => {
    calls.push({ name: 'listAdcpSellers', client })
    return {
      count: 1,
      sellers: [{
        name: 'Premium Seller',
        url: 'https://seller.example.test',
        status: 'ready',
        tools: ['get_products'],
        can_sell: true,
      }],
    }
  },
  searchAdcpProducts: async (client: string, input: unknown) => {
    calls.push({ name: 'searchAdcpProducts', client, input })
    return {
      count: 1,
      sellersQueried: 1,
      products: [{
        rank: 0,
        seller: 'Premium Seller',
        product_id: 'prod_1',
        name: 'Local Intent Display',
        price_cpm: 12,
        channels: ['display'],
      }],
    }
  },
}))

const {
  adcpBuildMediaPlanTool,
  adcpGetProductsTool,
  adcpListSellersTool,
  adcpStatusTool,
} = await import('../src/core/tools/adcp.js')

function registry(): ToolRegistry {
  return new ToolRegistry()
    .register(adcpStatusTool)
    .register(adcpListSellersTool)
    .register(adcpGetProductsTool)
    .register(adcpBuildMediaPlanTool)
}

describe('ADCP tools', () => {
  beforeEach(() => {
    calls.length = 0
    connected = true
  })

  test('classifies ADCP tools as read-only', () => {
    const tools = registry()

    expect(tools.isReadOnly('adcp_status', {})).toBe(true)
    expect(tools.isReadOnly('adcp_list_sellers', {})).toBe(true)
    expect(tools.isReadOnly('adcp_get_products', { brief: 'reach homeowners' })).toBe(true)
    expect(tools.isReadOnly('adcp_build_media_plan', { brief: 'reach homeowners' })).toBe(true)
  })

  test('lists sellers from the connected buyer service', async () => {
    const result = await registry().dispatch('adcp_list_sellers', {}, { client: 'Client-A' })

    expect(result.ok).toBe(true)
    expect(result.content).toContain('Premium Seller')
    expect(calls).toContainEqual({ name: 'listAdcpSellers', client: 'Client-A' })
  })

  test('searches products without creating a media buy', async () => {
    const result = await registry().dispatch('adcp_get_products', {
      brief: 'reach homeowners researching flooring removal',
      limit: 5,
    }, { client: 'Client-A' })

    expect(result.ok).toBe(true)
    expect(result.content).toContain('Local Intent Display')
    expect(calls.find(call => call.name === 'searchAdcpProducts')?.input).toMatchObject({
      brief: 'reach homeowners researching flooring removal',
      limit: 5,
    })
  })

  test('returns a planning draft without activating spend', async () => {
    const result = await registry().dispatch('adcp_build_media_plan', {
      brief: 'test campaign',
    }, { client: 'Client-A' })

    expect(result.ok).toBe(true)
    expect(result.content).toContain('planning draft only')
    expect(result.content).toContain('does not create or activate')
  })

  test('status fails softly when ADCP is not configured', async () => {
    connected = false

    const result = await registry().dispatch('adcp_status', {}, { client: 'Client-A' })

    expect(result.ok).toBe(true)
    expect(result.content).toBe('ADCP buyer is not configured.')
  })
})
