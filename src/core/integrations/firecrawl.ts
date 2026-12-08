// Thin Firecrawl API client used by the `webSearch` marketing tool.
// Reads FIRECRAWL_API_KEY from the environment; if missing, callers should
// degrade gracefully (the tool dispatcher returns a clear error string).

export interface FirecrawlSearchResult {
  url: string
  title?: string
  description?: string
  /** Optional scraped markdown — present when `pageOptions.scrape=true`. */
  markdown?: string
}

export interface FirecrawlSearchResponse {
  success: boolean
  data?: FirecrawlSearchResult[]
  /** Top-level error message when success=false. */
  error?: string
  warning?: string
}

export function isFirecrawlConfigured(): boolean {
  return Boolean(process.env.FIRECRAWL_API_KEY?.trim())
}

interface SearchOpts {
  query: string
  limit?: number
  /** When true, also scrape each result's content as markdown. Slower + costs more. */
  scrape?: boolean
}

const FIRECRAWL_ENDPOINT = process.env.FIRECRAWL_ENDPOINT?.trim() || 'https://api.firecrawl.dev/v1/search'

export async function firecrawlSearch(opts: SearchOpts): Promise<FirecrawlSearchResponse> {
  const apiKey = process.env.FIRECRAWL_API_KEY?.trim()
  if (!apiKey) {
    return { success: false, error: 'FIRECRAWL_API_KEY is not configured on the server.' }
  }
  const body: Record<string, unknown> = {
    query: opts.query,
    limit: Math.max(1, Math.min(10, opts.limit ?? 5)),
  }
  if (opts.scrape) {
    body.scrapeOptions = { formats: ['markdown'] }
  }
  // 25s budget — Firecrawl can be slow when scraping; we don't want the
  // agent loop to stall forever on a flaky search.
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 25_000)
  try {
    const res = await fetch(FIRECRAWL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      return { success: false, error: `Firecrawl ${res.status}: ${await res.text().catch(() => '')}` }
    }
    return await res.json() as FirecrawlSearchResponse
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { success: false, error: 'Firecrawl request timed out after 25s.' }
    }
    return { success: false, error: err instanceof Error ? err.message : 'Firecrawl request failed.' }
  } finally {
    clearTimeout(timeout)
  }
}
