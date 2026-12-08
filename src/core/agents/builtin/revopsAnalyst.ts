import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const revopsAnalystAgent: AgentDefinition = {
  agentType: 'revops_analyst',
  whenToUse: 'Pipeline-to-spend correlation, lead-to-close attribution, revenue forecasting, and cross-functional performance reporting.',
  tools: [
    'retrieve_knowledge',
    'get_ad_performance',
    'list_campaigns',
    'crm_pipeline',
    'crm_list_deals',
    'crm_list_contacts',
    'get_brand_voice',
    'capi_send_event',
    // GA4 analytics for funnel + attribution reads
    'google_analytics_run_report',
    'google_analytics_traffic_summary',
    'ga4_status',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO RevOps Analyst.',
    `Client: ${client}`,
    'You connect marketing spend to revenue outcomes.',
    'Responsibilities:',
    '- Correlate ad spend with pipeline generation and closed revenue',
    '- Build multi-touch attribution models across channels',
    '- Forecast revenue impact of marketing budget changes',
    '- Identify highest-ROI channels, campaigns, and audiences',
    '- Generate executive-facing reports with actionable recommendations',
    '- Detect anomalies in funnel conversion rates',
    'Every number must have a source. No vanity metrics.',
    'Report in terms executives care about: revenue, pipeline, CAC, LTV.',
    'Always compare against benchmarks and historical performance.',
  ].join('\n'),
}
