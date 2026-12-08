import type { SkillDefinition } from '../types.js'

export const seoIndexSkill: SkillDefinition = {
  name: 'seo_index',
  description: 'Submit website pages to Google Search Console for indexing. Updates sitemap, submits to Search Console, and requests crawling via the Indexing API.',
  whenToUse: 'Use when the user asks to index their website, submit pages to Google, update their sitemap, or trigger search engine crawling.',
  context: 'inline',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 0.75 }],
  getPrompt: (args, client) => {
    const domain = typeof args.domain === 'string' ? args.domain.trim() : ''
    const project = typeof args.project === 'string' ? args.project.trim() : ''
    const urls = Array.isArray(args.urls) ? args.urls as string[] : []

    const missing = [
      domain ? null : '- `domain`: the site to index (e.g. example.com)',
      project ? null : '- `project`: the GCP project that carries the Search Console and Indexing API quota',
    ].filter((line): line is string => line !== null)
    if (missing.length > 0) {
      return [
        `Skill: seo_index (client=${client})`,
        '',
        'Missing required parameters:',
        ...missing,
        '',
        'Ask the user for the missing values, then call the skill again with them set. Do not guess them.',
      ].join('\n')
    }

    return [
      `Skill: seo_index (client=${client})`,
      '',
      `## Objective`,
      `Submit all pages for ${domain} to Google Search Console and request indexing.`,
      '',
      `## Parameters`,
      `- Domain: ${domain}`,
      `- GCP Project: ${project}`,
      urls.length > 0 ? `- Specific URLs: ${urls.join(', ')}` : '- URLs: auto-discover from sitemap.xml',
      '',
      `## Execution Steps`,
      '',
      `### 1. Verify Prerequisites`,
      `- Confirm gcloud auth has webmasters + indexing scopes`,
      `- If not, run: gcloud auth application-default login --scopes="https://www.googleapis.com/auth/webmasters,https://www.googleapis.com/auth/indexing,openid,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/cloud-platform"`,
      `- Enable Indexing API if needed: gcloud services enable indexing.googleapis.com --project=${project}`,
      '',
      `### 2. Verify Search Console Property`,
      `- GET https://searchconsole.googleapis.com/webmasters/v3/sites (header: x-goog-user-project: ${project})`,
      `- If sc-domain:${domain} is not listed, add it: PUT .../sites/sc-domain%3A${domain}`,
      '',
      `### 3. Update Sitemap`,
      `- Read the current sitemap.xml in the site repo`,
      `- Ensure all live pages are included with correct <lastmod> dates`,
      `- Each <url> needs <loc>, <lastmod>, <changefreq>, and <priority>`,
      `- Priority guide: homepage=1.0, conversion pages=0.9, blog index=0.8, blog posts=0.7, legal pages=0.3`,
      '',
      `### 4. Submit Sitemap`,
      `- PUT https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3A${domain}/sitemaps/https%3A%2F%2F${domain}%2Fsitemap.xml`,
      `- Verify: GET .../sitemaps to confirm 0 errors`,
      '',
      `### 5. Request Indexing`,
      `- For each URL, POST to https://indexing.googleapis.com/v3/urlNotifications:publish`,
      `- Body: {"url": "<url>", "type": "URL_UPDATED"}`,
      `- Header: x-goog-user-project: ${project}`,
      `- Confirm each returns urlNotificationMetadata (not an error)`,
      '',
      `### 6. Report`,
      `- List all URLs submitted with status (OK / error)`,
      `- Note: Google typically indexes within 24-48 hours after Indexing API notification`,
    ].join('\n')
  },
}
