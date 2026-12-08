import { z } from 'zod'
import { defineTool, toolOk } from './types.js'
import {
  getGoogleAnalyticsConnectionStatus,
  getGoogleAnalyticsTrafficSummary,
  listGoogleAnalyticsProperties,
  runGoogleAnalyticsReport,
  type GoogleAnalyticsReport,
} from '../integrations/googleAnalytics.js'

const DateInput = z.string().describe('YYYY-MM-DD, today, yesterday, or NdaysAgo')

function reportToJson(report: GoogleAnalyticsReport): string {
  return `\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``
}

function trafficSummaryToMarkdown(report: GoogleAnalyticsReport): string {
  const totals = report.totals
  const lines = [
    `Google Analytics traffic summary for property ${report.propertyId}`,
    '',
    `- Sessions: ${totals.sessions || '0'}`,
    `- Active users: ${totals.activeUsers || '0'}`,
    `- Page views: ${totals.screenPageViews || '0'}`,
    `- Conversions: ${totals.conversions || '0'}`,
    `- Revenue: ${totals.totalRevenue || '0'}`,
  ]
  if (report.rows.length > 0) {
    lines.push('', '| Channel | Sessions | Active Users | Page Views | Conversions | Revenue |')
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |')
    for (const row of report.rows.slice(0, 25)) {
      lines.push(`| ${row.dimensions.sessionDefaultChannelGroup || '(not set)'} | ${row.metrics.sessions || '0'} | ${row.metrics.activeUsers || '0'} | ${row.metrics.screenPageViews || '0'} | ${row.metrics.conversions || '0'} | ${row.metrics.totalRevenue || '0'} |`)
    }
  }
  return lines.join('\n')
}

export const googleAnalyticsStatusTool = defineTool({
  name: 'google_analytics_status',
  description: 'Check Google Analytics reporting access through the connected Google Apps OAuth account.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getGoogleAnalyticsConnectionStatus(ctx.client)
    if (!status.connected) {
      return toolOk(status.hasAnalyticsScope
        ? 'Google Analytics is not connected.'
        : 'Google Analytics scope is missing. Connect Google Apps with Analytics access from Integrations.')
    }
    return toolOk(`Google Analytics connected${status.email ? ` as ${status.email}` : ''}.`)
  },
})

export const googleAnalyticsListPropertiesTool = defineTool({
  name: 'google_analytics_list_properties',
  description: 'List GA4 properties available to the connected Google Analytics account.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const properties = await listGoogleAnalyticsProperties(ctx.client)
    if (properties.length === 0) return toolOk('No Google Analytics properties found for this account.')
    return toolOk(properties.map(property =>
      `- **${property.propertyDisplayName}** (${property.propertyId}) — ${property.accountDisplayName}`,
    ).join('\n'))
  },
})

export const googleAnalyticsRunReportTool = defineTool({
  name: 'google_analytics_run_report',
  description: 'Run a GA4 Data API report for a property. Use for traffic, conversion, channel, page, campaign, and source/medium reporting.',
  inputSchema: z.object({
    propertyId: z.string().describe('Numeric GA4 property id, with or without properties/ prefix'),
    startDate: DateInput,
    endDate: DateInput,
    metrics: z.array(z.string()).min(1).max(10).describe('GA4 metric names, e.g. sessions, activeUsers, conversions'),
    dimensions: z.array(z.string()).max(9).optional().describe('GA4 dimension names, e.g. sessionDefaultChannelGroup, pageTitle'),
    limit: z.number().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const report = await runGoogleAnalyticsReport(ctx.client, input)
    return toolOk(reportToJson(report), report)
  },
})

export const googleAnalyticsTrafficSummaryTool = defineTool({
  name: 'google_analytics_traffic_summary',
  description: 'Get a concise GA4 traffic summary by default channel group with sessions, users, views, conversions, and revenue.',
  inputSchema: z.object({
    propertyId: z.string().describe('Numeric GA4 property id, with or without properties/ prefix'),
    startDate: DateInput,
    endDate: DateInput,
    limit: z.number().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const report = await getGoogleAnalyticsTrafficSummary(ctx.client, input)
    return toolOk(trafficSummaryToMarkdown(report), report)
  },
})
