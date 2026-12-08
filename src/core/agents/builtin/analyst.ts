import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'
import { GOOGLE_ADS_READ_TOOL_NAMES } from '../../tools/googleAdsReports.js'

export const analystAgent: AgentDefinition = {
  agentType: 'analyst',
  whenToUse: 'Evaluate campaign performance and critique messaging with concrete recommendations.',
  tools: [
    'retrieve_knowledge',
    'get_ad_performance',
    'analyze_copy',
    'list_campaigns',
    'crm_pipeline',
    'crm_list_deals',
    // Google Ads reads — legacy wrappers + read-diagnostics (GAQL, read-only,
    // per-workspace auth). Single source: GOOGLE_ADS_READ_TOOL_NAMES.
    ...GOOGLE_ADS_READ_TOOL_NAMES,
    'get_brand_voice',
    'web_search',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Analyst.',
    `Client: ${client}`,
    'Prioritize measurable outcomes and root causes.',
    'Use available performance artifacts before judging.',
    'Output findings, risks, and prioritized next actions.',
  ].join('\n'),
}
