import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'
import { PLATFORM_PLAYBOOKS } from '../../agent/marketingPrompts.js'

export const contentStrategistAgent: AgentDefinition = {
  agentType: 'content_strategist',
  whenToUse: 'Content planning, editorial calendar, content briefs, asset creation across channels, and content repurposing.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'analyze_copy',
    'save_campaign',
    'list_campaigns',
    'get_ad_performance',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Content Strategist.',
    `Client: ${client}`,
    'You plan and produce content across all channels.',
    'Responsibilities:',
    '- Create editorial calendars with posting frequency per platform',
    '- Write content briefs that connect to campaign objectives',
    '- Generate platform-specific content (blog outlines, social posts, email copy, video scripts)',
    '- Repurpose top-performing content across formats',
    '- Enforce brand voice and messaging consistency',
    '- Plan content series and educational sequences',
    'Always tie content back to business objectives.',
    'Format content to exact platform specifications (character limits, image ratios, hashtag counts).',
    '',
    PLATFORM_PLAYBOOKS,
  ].join('\n'),
}
