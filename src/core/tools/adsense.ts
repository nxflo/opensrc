import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import { listAdSenseAccounts, getAdSenseReport, getAdSenseEarningsSummary } from '../integrations/googleAdSense.js'

const DATE_RANGES = ['TODAY', 'YESTERDAY', 'MONTH_TO_DATE', 'YEAR_TO_DATE', 'LAST_7_DAYS', 'LAST_30_DAYS'] as const

export const adsenseListAccountsTool = defineTool({
  name: 'adsense_list_accounts',
  description: 'List Google AdSense publisher accounts accessible by this workspace. Requires Google Apps OAuth with AdSense scope.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const accounts = await listAdSenseAccounts(ctx.client)
      if (accounts.length === 0) return toolOk('No AdSense accounts found. Confirm the connected Google account has an active AdSense publisher account.')
      const lines = accounts.map(a => `- **${a.displayName}** (${a.name}) ${a.state ? `— ${a.state}` : ''}${a.timeZone?.id ? ` — ${a.timeZone.id}` : ''}`)
      return toolOk(`## AdSense Accounts (${accounts.length})\n\n${lines.join('\n')}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list AdSense accounts.')
    }
  },
})

export const adsenseEarningsTool = defineTool({
  name: 'adsense_earnings_summary',
  description: 'Get AdSense earnings summary (estimated earnings, clicks, impressions) for the given date range. Default: last 30 days.',
  inputSchema: z.object({
    accountId: z.string().describe('AdSense account ID (e.g. "pub-1234567890" or "accounts/pub-1234567890")'),
    dateRange: z.enum(DATE_RANGES).optional().describe('Predefined date range. Default: LAST_30_DAYS.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const summary = await getAdSenseEarningsSummary(ctx.client, input.accountId, input.dateRange ?? 'LAST_30_DAYS')
      const currency = summary.currency ?? 'USD'
      const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 })
      return toolOk([
        `## AdSense Earnings — ${input.dateRange ?? 'LAST_30_DAYS'}`,
        '',
        `- **Earnings:** ${fmt.format(summary.earnings)}`,
        `- **Clicks:** ${summary.clicks.toLocaleString()}`,
        `- **Impressions:** ${summary.impressions.toLocaleString()}`,
        `- **Days reported:** ${summary.rows.length}`,
      ].join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to fetch AdSense earnings.')
    }
  },
})

export const adsenseReportTool = defineTool({
  name: 'adsense_report',
  description: 'Generate a custom AdSense report with chosen metrics and dimensions. Defaults to daily earnings for the last 7 days.',
  inputSchema: z.object({
    accountId: z.string(),
    dateRange: z.enum(DATE_RANGES).optional(),
    metrics: z.array(z.string()).optional().describe('AdSense metrics (e.g. ESTIMATED_EARNINGS, CLICKS, IMPRESSIONS, PAGE_VIEWS, AD_REQUESTS, IMPRESSIONS_CTR, COST_PER_CLICK).'),
    dimensions: z.array(z.string()).optional().describe('AdSense dimensions (e.g. DATE, AD_UNIT_NAME, COUNTRY_NAME, PLATFORM_TYPE_NAME).'),
    limit: z.number().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const report = await getAdSenseReport(ctx.client, input.accountId, {
        dateRange: input.dateRange ?? 'LAST_7_DAYS',
        metrics: input.metrics,
        dimensions: input.dimensions,
        limit: input.limit,
      })
      return toolOk(`## AdSense Report\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to generate AdSense report.')
    }
  },
})
