import { z } from 'zod'
import {
  getAdcpConnectionStatus,
  listAdcpSellers,
  searchAdcpProducts,
  type AdcpProduct,
  type AdcpSeller,
} from '../integrations/adcp.js'
import { defineTool, toolError, toolOk } from './types.js'

const ProductSearchSchema = z.object({
  brief: z.string().trim().min(3).describe('Natural-language advertiser brief or media buying goal.'),
  brandName: z.string().trim().min(1).optional().describe('Advertiser brand name the brief is for. Required by the ADCP buyer.'),
  brandUrl: z.string().trim().url().optional().describe('Advertiser website URL. Required by the ADCP buyer.'),
  limit: z.number().int().min(1).max(50).optional(),
})

function sellerLine(seller: AdcpSeller): string {
  const name = seller.name ?? seller.url ?? 'Unknown seller'
  const status = seller.status ?? 'unknown'
  const tools = seller.tools?.length ? seller.tools.join(', ') : 'no tools reported'
  const canSell = seller.can_sell === false ? 'cannot sell' : 'can sell'
  return `- **${name}** -- ${status}, ${canSell}; ${tools}`
}

function productLine(product: AdcpProduct): string {
  const name = product.name ?? product.product_id ?? 'Unknown product'
  const seller = product.seller ?? 'unknown seller'
  const cpm = typeof product.price_cpm === 'number' ? `$${product.price_cpm.toFixed(2)} CPM` : 'CPM not listed'
  const channels = product.channels?.length ? product.channels.join(', ') : 'channels not listed'
  return `- **${name}** from ${seller} -- ${cpm}; ${channels}`
}

function planSummary(products: AdcpProduct[]): string {
  if (products.length === 0) return 'No ADCP products matched the brief.'
  const top = products[0]
  const topName = top.name ?? top.product_id ?? 'top product'
  return [
    `Recommended starting point: **${topName}** from ${top.seller ?? 'the top-ranked seller'}.`,
    '',
    'Ranked options:',
    ...products.map(productLine),
    '',
    'This is a planning draft only. It does not create or activate a media buy.',
  ].join('\n')
}

export const adcpStatusTool = defineTool({
  name: 'adcp_status',
  description: 'Check whether this workspace has an ADCP buyer connection configured.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getAdcpConnectionStatus(ctx.client)
    if (!status.connected) return toolOk(status.setupMessage ?? 'ADCP buyer is not connected.', status)
    const label = status.label ? `${status.label} at ` : ''
    return toolOk(`ADCP buyer connected: ${label}${status.buyerUrl}.`, status)
  },
})

export const adcpListSellersTool = defineTool({
  name: 'adcp_list_sellers',
  description: 'List available ADCP seller agents from the connected NXFLO buyer service. Read-only.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const result = await listAdcpSellers(ctx.client)
      if (result.sellers.length === 0) return toolOk('No ADCP sellers were discovered.', result)
      return toolOk(result.sellers.map(sellerLine).join('\n'), result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list ADCP sellers.')
    }
  },
})

export const adcpGetProductsTool = defineTool({
  name: 'adcp_get_products',
  description: 'Search ADCP seller products for a media-buying brief. Read-only; does not create a media buy.',
  inputSchema: ProductSearchSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const result = await searchAdcpProducts(ctx.client, input)
      if (result.products.length === 0) return toolOk('No ADCP products matched the brief.', result)
      return toolOk(result.products.map(productLine).join('\n'), result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to search ADCP products.')
    }
  },
})

export const adcpBuildMediaPlanTool = defineTool({
  name: 'adcp_build_media_plan',
  description: 'Build a draft ADCP media plan from discovered seller products. Read-only; does not create or activate a media buy.',
  inputSchema: ProductSearchSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const result = await searchAdcpProducts(ctx.client, input)
      return toolOk(planSummary(result.products), result)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to build ADCP media plan.')
    }
  },
})
