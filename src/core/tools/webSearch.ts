import { z } from 'zod'
import { defineTool, toolError, toolOk } from './types.js'
import { firecrawlSearch, isFirecrawlConfigured } from '../integrations/firecrawl.js'

// Web search tool — wraps Firecrawl `/search`. Used by the analyst agent
// when answering Intel questions to pull external context (competitor
// activity, local press, market reports, etc.).

export const webSearchTool = defineTool({
  name: 'web_search',
  description: [
    'Search the public web for recent information. Returns 3-10 top results with titles,',
    'URLs, and snippets. Optionally fetch full page markdown when the snippet alone is insufficient.',
    'Use this for: local market context, competitor activity, recent news, public records,',
    'pricing comparisons, or anything that isn\'t in the workspace\'s own data.',
  ].join(' '),
  inputSchema: z.object({
    query: z.string().min(2).max(400).describe('Search query — natural language, e.g. "auto dealerships in Sioux Falls 2026"'),
    limit: z.number().int().min(1).max(10).optional().describe('Number of results to return. Default 5.'),
    scrape: z.boolean().optional().describe('Also fetch full-page markdown for each result. Slower but richer. Default false.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input) => {
    if (!isFirecrawlConfigured()) {
      return toolError('Web search is unavailable: FIRECRAWL_API_KEY is not configured on the server.')
    }
    const result = await firecrawlSearch({
      query: input.query,
      limit: input.limit,
      scrape: input.scrape,
    })
    if (!result.success) {
      return toolError(`Web search failed: ${result.error ?? 'unknown error'}`)
    }
    const items = result.data ?? []
    if (items.length === 0) {
      return toolOk(`No results for "${input.query}".`)
    }
    const lines: string[] = [`Found ${items.length} result(s) for "${input.query}":`]
    for (let i = 0; i < items.length; i++) {
      const r = items[i]
      lines.push('')
      lines.push(`${i + 1}. ${r.title ?? r.url}`)
      lines.push(`   ${r.url}`)
      if (r.description) lines.push(`   ${r.description}`)
      if (r.markdown) {
        // Cap each scrape to 4000 chars so the model context doesn't blow
        // up on a single big page. Agent can re-search if it needs deeper.
        const snippet = r.markdown.slice(0, 4000)
        lines.push('')
        lines.push(snippet)
        if (r.markdown.length > 4000) lines.push('   …(truncated)')
      }
    }
    return toolOk(lines.join('\n'), { results: items })
  },
})
