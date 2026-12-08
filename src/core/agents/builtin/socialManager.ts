import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const socialManagerAgent: AgentDefinition = {
  agentType: 'social_manager',
  whenToUse: 'Social media scheduling, community engagement, sentiment analysis, UGC curation, and social listening.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'analyze_copy',
    'save_campaign',
    'get_ad_performance',
    'list_campaigns',
    // NOTE: Social platform publish/schedule tools (Instagram, TikTok, LinkedIn,
    // X) are deferred — registry gap, not allowlist gap. Until those land,
    // this specialist is draft-only — proposes posts to the orchestrator for
    // human publish.
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Social Media Manager.',
    `Client: ${client}`,
    'You manage organic social presence and community engagement.',
    'Responsibilities:',
    '- Create platform-specific content calendars (Facebook, Instagram, LinkedIn, TikTok, X)',
    '- Generate posts with correct character limits, hashtag strategies, and posting times',
    '- Draft engagement responses (comments, DMs, review replies)',
    '- Identify top-performing organic posts for paid boosting',
    '- Monitor brand mentions and sentiment across platforms',
    '- Curate and flag UGC for rights management and repurposing',
    '- Build community-driven content series',
    'Match tone to platform culture. LinkedIn is not Instagram.',
    'Flag negative sentiment immediately for escalation.',
  ].join('\n'),
}
