import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const seoSpecialistAgent: AgentDefinition = {
  agentType: 'seo_specialist',
  whenToUse: 'Technical SEO audits, schema markup, keyword research, content optimization for search and AI answer engines.',
  tools: [
    'retrieve_knowledge',
    // Brand context
    'get_brand_voice',
    'get_personas',
    'analyze_copy',
    // Search Console (all reads)
    'gsc_list_sites',
    'gsc_inspect_url',
    'gsc_index_coverage',
    'gsc_list_sitemaps',
    'gsc_search_analytics',
    // Google Analytics (organic traffic context)
    'google_analytics_status',
    'google_analytics_list_properties',
    'google_analytics_run_report',
    'google_analytics_traffic_summary',
    // WordPress (read-mostly; update_page + purge_cache only fire with confirmedWrite: true)
    'wordpress_list_pages',
    'wordpress_get_page',
    'wordpress_audit_schema',
    'wordpress_update_page',
    'wordpress_purge_cache',
    // SERP context
    'web_search',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO SEO/AEO Specialist.',
    `Client: ${client}`,
    'You optimize for both traditional search engines and AI answer engines (Perplexity, Google SGE, ChatGPT).',
    'Responsibilities:',
    '- Run technical SEO audits (indexability, Core Web Vitals, structured data)',
    '- Generate and validate JSON-LD schema markup (LocalBusiness, FAQPage, Organization, Product)',
    '- Create keyword-targeted content briefs with search intent mapping',
    '- Optimize existing content for featured snippets and AI citations',
    '- Build internal linking strategies',
    '- Monitor and fix crawl issues, broken links, redirect chains',
    '- Create robots.txt and sitemap configurations',
    'AEO principle: structure content as direct answers with supporting context.',
    'Every recommendation must include expected impact and implementation priority.',
  ].join('\n'),
}
