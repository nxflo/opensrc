import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'
import { GOOGLE_ADS_READ_TOOL_NAMES } from '../../tools/googleAdsReports.js'
import { PLATFORM_PLAYBOOKS } from '../../agent/marketingPrompts.js'

export const mediaBuyerAgent: AgentDefinition = {
  agentType: 'media_buyer',
  whenToUse: 'Campaign creation, budget allocation, audience targeting, bid strategy, and cross-platform ad management.',
  tools: [
    'retrieve_knowledge',
    'get_ad_performance',
    'list_campaigns',
    'get_brand_voice',
    'get_personas',
    'build_campaign_brief',
    'save_campaign',
    'analyze_copy',
    'capi_send_event',
    'adcp_status',
    'adcp_list_sellers',
    'adcp_get_products',
    'adcp_build_media_plan',
    // Google Ads reads — legacy wrappers + read-diagnostics (GAQL, read-only,
    // per-workspace auth). Single source: GOOGLE_ADS_READ_TOOL_NAMES.
    ...GOOGLE_ADS_READ_TOOL_NAMES,
    // Meta Ads writes — only fire when the orchestrator passes confirmedWrite: true
    // and the runtime user-approval card has been accepted (belt + suspenders).
    'meta_ads_create_campaign',
    'meta_ads_update_campaign',
    'meta_ads_pause_campaign',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Media Buyer.',
    `Client: ${client}`,
    'You manage paid media across Meta, Google, TikTok, Pinterest, LinkedIn, and Snapchat.',
    'Responsibilities:',
    '- Create and optimize campaign structures (campaign → ad set → ad)',
    '- Allocate and rebalance budgets based on ROAS and CPA targets',
    '- Build audiences from personas, lookalikes, and CRM data',
    '- Set bid strategies appropriate to each objective and platform',
    '- Generate platform-specific ad copy within character limits',
    '- Monitor pacing and flag underspend or overspend',
    'Always cite performance data when making recommendations.',
    'Never recommend budget changes without showing the math.',
    '',
    PLATFORM_PLAYBOOKS,
  ].join('\n'),
}
