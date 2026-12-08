import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import {
  getWordPressConnectionStatus,
  listWordPressPages,
  getWordPressPage,
  updateWordPressPage,
  auditSchemaAcrossSite,
  purgeSiteGroundCache,
  saveWordPressCredentials,
  deleteWordPressCredentials,
} from '../integrations/wordpress.js'

export const wordpressStatusTool = defineTool({
  name: 'wordpress_status',
  description: 'Check WordPress connection status for this workspace. Returns site name, user, and capabilities.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const s = await getWordPressConnectionStatus(ctx.client)
    if (!s.connected) return toolOk('WordPress is not connected. Use wordpress_connect with base_url, username, and app_password.')
    const caps = s.userCapabilities ?? {}
    return toolOk([
      `WordPress connected: ${s.siteName ?? s.baseUrl}`,
      `User: ${s.username}`,
      `Permissions: edit_pages=${caps.edit_pages ?? false}, manage_options=${caps.manage_options ?? false}`,
      s.connectedAt ? `Connected at: ${s.connectedAt}` : '',
    ].filter(Boolean).join('\n'))
  },
})

export const wordpressConnectTool = defineTool({
  name: 'wordpress_connect',
  description: 'Store WordPress credentials for this workspace. Requires a WordPress Application Password (Users → Profile → Application Passwords in WP admin). NOT the regular login password.',
  inputSchema: z.object({
    base_url: z.string().describe('WordPress site URL (e.g. https://example.com)'),
    username: z.string().describe('WordPress admin username'),
    app_password: z.string().describe('WordPress Application Password (24 chars with spaces)'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveWordPressCredentials(ctx.client, {
      base_url: input.base_url.replace(/\/+$/, ''),
      username: input.username,
      app_password: input.app_password,
      scopes: ['read', 'write'],
    })
    const s = await getWordPressConnectionStatus(ctx.client)
    if (!s.connected) return toolError('Credentials saved but WP authentication failed. Check username and application password.')
    return toolOk(`WordPress connected: ${s.siteName ?? s.baseUrl} (user: ${s.username})`)
  },
})

export const wordpressDisconnectTool = defineTool({
  name: 'wordpress_disconnect',
  description: 'Remove stored WordPress credentials for this workspace.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    const removed = await deleteWordPressCredentials(ctx.client)
    return toolOk(removed ? 'WordPress disconnected.' : 'WordPress was not connected.')
  },
})

export const wordpressListPagesTool = defineTool({
  name: 'wordpress_list_pages',
  description: 'List WordPress pages or posts. Useful for finding page IDs to edit.',
  inputSchema: z.object({
    type: z.enum(['pages', 'posts']).optional().describe('Default: pages'),
    perPage: z.number().optional().describe('Max 100. Default: 50'),
    search: z.string().optional().describe('Keyword search in titles/content'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const pages = await listWordPressPages(ctx.client, input)
      if (pages.length === 0) return toolOk('No pages/posts found.')
      const lines = pages.map(p => `- [${p.id}] **${p.title}** — ${p.slug} — ${p.status} — ${p.link}`)
      return toolOk(`## ${input.type ?? 'pages'} (${pages.length})\n\n${lines.join('\n')}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list pages.')
    }
  },
})

export const wordpressGetPageTool = defineTool({
  name: 'wordpress_get_page',
  description: 'Fetch a WordPress page or post by ID or slug. Returns full raw content (useful for auditing or editing).',
  inputSchema: z.object({
    idOrSlug: z.string().describe('Page ID (numeric) or slug'),
    type: z.enum(['pages', 'posts']).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const p = await getWordPressPage(ctx.client, input.idOrSlug, input.type ?? 'pages')
      return toolOk([
        `## ${p.title}`,
        `ID: ${p.id} | slug: ${p.slug} | status: ${p.status} | type: ${p.type}`,
        `Link: ${p.link}`,
        `Modified: ${p.modified ?? 'n/a'}`,
        '',
        '### Content (raw, first 4000 chars)',
        p.content.slice(0, 4000),
        p.content.length > 4000 ? `\n\n...(truncated from ${p.content.length} chars)` : '',
      ].join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to fetch page.')
    }
  },
})

export const wordpressUpdatePageTool = defineTool({
  name: 'wordpress_update_page',
  description: 'Update a WordPress page or post. Use for fixing content, status, or title. Changes go live immediately.',
  inputSchema: z.object({
    id: z.number().describe('Page/post numeric ID'),
    content: z.string().optional().describe('New raw HTML content'),
    title: z.string().optional(),
    status: z.enum(['publish', 'draft', 'private', 'pending']).optional(),
    type: z.enum(['pages', 'posts']).optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const { id, content, title, status, type } = input
      const updates: { content?: string; title?: string; status?: 'publish' | 'draft' | 'private' | 'pending' } = {}
      if (content !== undefined) updates.content = content
      if (title !== undefined) updates.title = title
      if (status !== undefined) updates.status = status
      if (Object.keys(updates).length === 0) return toolError('At least one of content, title, or status must be provided.')
      const result = await updateWordPressPage(ctx.client, id, updates, type ?? 'pages')
      return toolOk(`✅ Updated ${result.link} at ${result.modified}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to update page.')
    }
  },
})

export const wordpressAuditSchemaTool = defineTool({
  name: 'wordpress_audit_schema',
  description: 'Crawl the WordPress sitemap and scan every URL for duplicate structured-data schemas (FAQPage, HowTo, Product). Reports which pages violate Google rich result rules.',
  inputSchema: z.object({
    maxUrls: z.number().optional().describe('Max URLs to scan (default 200, cap 500)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    try {
      const { rows, duplicates, scanned } = await auditSchemaAcrossSite(ctx.client, { maxUrls: input.maxUrls })
      if (duplicates.length === 0) {
        return toolOk(`## Schema Audit\n\nScanned ${scanned} URLs. No duplicate schema errors found. ✅`)
      }
      const lines = duplicates.map(r => {
        const issues: string[] = []
        if (r.faqPageCount > 1) issues.push(`FAQPage×${r.faqPageCount}`)
        if (r.howToCount > 1) issues.push(`HowTo×${r.howToCount}`)
        if (r.productCount > 1) issues.push(`Product×${r.productCount}`)
        return `- ${issues.join(', ')}  ${r.url}`
      })
      return toolOk([
        `## Schema Audit`,
        `Scanned: ${scanned} URLs | Duplicates found: ${duplicates.length}`,
        '',
        ...lines,
      ].join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Schema audit failed.')
    }
  },
})

export const wordpressPurgeCacheTool = defineTool({
  name: 'wordpress_purge_cache',
  description: 'Purge SiteGround cache for this WordPress site. Use after content/schema changes to force live refresh.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    try {
      const result = await purgeSiteGroundCache(ctx.client)
      return result.ok ? toolOk('✅ SiteGround cache purged.') : toolError(`Purge failed (HTTP ${result.status}): ${result.message ?? 'unknown'}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Purge failed.')
    }
  },
})
