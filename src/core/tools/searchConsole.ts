import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import {
  listSearchConsoleSites,
  inspectUrl,
  inspectUrls,
  listSitemaps,
  getSearchAnalytics,
} from '../integrations/googleSearchConsole.js'

function formatDate(offsetDays = 0): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

export const gscListSitesTool = defineTool({
  name: 'gsc_list_sites',
  description: 'List Google Search Console properties (verified sites) accessible by the connected Google account. Requires Google Apps OAuth with webmasters.readonly scope.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const sites = await listSearchConsoleSites(ctx.client)
      if (sites.length === 0) return toolOk('No Search Console properties found. Verify domain or URL-prefix property at search.google.com/search-console.')
      const lines = sites.map(s => `- \`${s.siteUrl}\` — ${s.permissionLevel ?? 'unknown'}`)
      return toolOk(`## Search Console Properties (${sites.length})\n\n${lines.join('\n')}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list Search Console sites.')
    }
  },
})

export const gscInspectUrlTool = defineTool({
  name: 'gsc_inspect_url',
  description: 'Inspect a URL in Google Search Console to see its indexing status, canonical, last crawl time, and any index-blocking conditions. Answers "is this page indexed?"',
  inputSchema: z.object({
    siteUrl: z.string().describe('GSC property (e.g. "https://nxflo.io/" or "sc-domain:nxflo.io")'),
    inspectionUrl: z.string().describe('The full URL to inspect (must be under siteUrl)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const result = await inspectUrl(ctx.client, input.siteUrl, input.inspectionUrl)
      const s = result.indexStatusResult ?? {}
      const lines = [
        `## URL Inspection: ${input.inspectionUrl}`,
        '',
        `- **Verdict:** ${s.verdict ?? 'UNKNOWN'}`,
        `- **Coverage:** ${s.coverageState ?? 'unknown'}`,
        `- **Indexing:** ${s.indexingState ?? 'unknown'}`,
        `- **Robots.txt:** ${s.robotsTxtState ?? 'unknown'}`,
        `- **Last crawled:** ${s.lastCrawlTime ?? 'never'}`,
        `- **Page fetch:** ${s.pageFetchState ?? 'unknown'}`,
        `- **Google canonical:** ${s.googleCanonical ?? 'n/a'}`,
        `- **User canonical:** ${s.userCanonical ?? 'n/a'}`,
        s.sitemap?.length ? `- **In sitemap:** ${s.sitemap.join(', ')}` : '- **In sitemap:** no',
        result.inspectionResultLink ? `\n[Open in Search Console](${result.inspectionResultLink})` : '',
      ].filter(Boolean)
      return toolOk(lines.join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to inspect URL.')
    }
  },
})

export const gscIndexCoverageTool = defineTool({
  name: 'gsc_index_coverage',
  description: 'Bulk-inspect a list of URLs (e.g. from a sitemap) and summarize how many are indexed, not indexed, or blocked. Use to audit indexing coverage across a site.',
  inputSchema: z.object({
    siteUrl: z.string().describe('GSC property (e.g. "sc-domain:nxflo.io")'),
    urls: z.array(z.string()).min(1).max(50).describe('URLs to inspect (max 50 per call — GSC inspection API is rate-limited)'),
    concurrency: z.number().int().min(1).max(5).optional().describe('Parallel inspection requests (default 3, max 5)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const summary = await inspectUrls(ctx.client, input.siteUrl, input.urls, input.concurrency ?? 3)
      const notIndexedRows = summary.results.filter(r => r.verdict !== 'PASS')
      const lines = [
        `## Index Coverage — ${input.siteUrl}`,
        '',
        `- **Checked:** ${summary.totalChecked}`,
        `- **Indexed (PASS):** ${summary.indexed}`,
        `- **Not indexed:** ${summary.notIndexed}`,
        `- **Blocked by tag/header/robots:** ${summary.blocked}`,
        '',
      ]
      if (notIndexedRows.length > 0) {
        lines.push('### Not indexed / issues:', '')
        for (const r of notIndexedRows.slice(0, 40)) {
          lines.push(`- \`${r.url}\` — **${r.verdict ?? '?'}** (${r.coverageState ?? r.indexingState ?? 'no detail'})`)
        }
        if (notIndexedRows.length > 40) lines.push(`- _(${notIndexedRows.length - 40} more…)_`)
      }
      return toolOk(lines.join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to run index coverage check.')
    }
  },
})

export const gscListSitemapsTool = defineTool({
  name: 'gsc_list_sitemaps',
  description: 'List sitemaps submitted to a Search Console property and their status (submitted, indexed, errors, warnings).',
  inputSchema: z.object({
    siteUrl: z.string().describe('GSC property (e.g. "sc-domain:nxflo.io")'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const sitemaps = await listSitemaps(ctx.client, input.siteUrl)
      if (sitemaps.length === 0) return toolOk(`No sitemaps submitted to ${input.siteUrl}. Submit one at search.google.com/search-console/sitemaps.`)
      const lines = sitemaps.map(s => {
        const submitted = s.contents?.reduce((a, c) => a + Number(c.submitted ?? 0), 0) ?? 0
        const indexed = s.contents?.reduce((a, c) => a + Number(c.indexed ?? 0), 0) ?? 0
        return `- \`${s.path}\` — submitted: ${submitted}, indexed: ${indexed}${s.errors ? `, **errors: ${s.errors}**` : ''}${s.warnings ? `, warnings: ${s.warnings}` : ''}${s.lastDownloaded ? `, last fetched: ${s.lastDownloaded}` : ''}`
      })
      return toolOk(`## Sitemaps — ${input.siteUrl} (${sitemaps.length})\n\n${lines.join('\n')}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list sitemaps.')
    }
  },
})

export const gscSearchAnalyticsTool = defineTool({
  name: 'gsc_search_analytics',
  description: 'Query Search Console search analytics (clicks, impressions, CTR, position) by query, page, country, device, or date. Default: top 25 queries over last 28 days.',
  inputSchema: z.object({
    siteUrl: z.string().describe('GSC property'),
    startDate: z.string().optional().describe('YYYY-MM-DD (default: 28 days ago)'),
    endDate: z.string().optional().describe('YYYY-MM-DD (default: today)'),
    dimensions: z.array(z.enum(['date', 'query', 'page', 'country', 'device', 'searchAppearance'])).optional(),
    rowLimit: z.number().int().min(1).max(500).optional(),
    searchType: z.enum(['web', 'image', 'video', 'news', 'discover', 'googleNews']).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const { rows } = await getSearchAnalytics(ctx.client, input.siteUrl, {
        startDate: input.startDate ?? formatDate(-28),
        endDate: input.endDate ?? formatDate(0),
        dimensions: input.dimensions ?? ['query'],
        rowLimit: input.rowLimit ?? 25,
        searchType: input.searchType,
      })
      if (rows.length === 0) return toolOk('No search analytics data for the given range. Property may be new or have no impressions yet.')
      const header = ['key', 'clicks', 'impressions', 'CTR', 'position']
      const body = rows.map(r => [
        (r.keys ?? []).join(' / '),
        String(r.clicks ?? 0),
        String(r.impressions ?? 0),
        `${((r.ctr ?? 0) * 100).toFixed(2)}%`,
        (r.position ?? 0).toFixed(1),
      ])
      const headerRow = `| ${header.join(' | ')} |`
      const divider = `| ${header.map(() => '---').join(' | ')} |`
      const bodyRows = body.map(cols => `| ${cols.join(' | ')} |`).join('\n')
      return toolOk(`## Search Analytics — ${input.siteUrl}\n\n${headerRow}\n${divider}\n${bodyRows}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to fetch search analytics.')
    }
  },
})
