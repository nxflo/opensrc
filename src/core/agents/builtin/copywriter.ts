import type { AgentDefinition } from '../types.js'
import { sonnetAgentModel } from '../types.js'
import { MARKETING_FRAMEWORKS, CONVERSION_PSYCHOLOGY } from '../../agent/marketingPrompts.js'

export const copywriterAgent: AgentDefinition = {
  agentType: 'copywriter',
  whenToUse: 'Produce campaign assets, ad variations, and conversion-oriented copy packages.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'list_campaigns',
    'generate_content_calendar',
    'google_ads_copy',
    'sms_campaign',
    'generate_email_sequence',
    'save_campaign',
  ],
  // Sonnet override: Haiku scored 0.45/0.65 on copywriter_tone_01 / copywriter_email_01
  // (below 0.70 threshold). Tone fidelity for ad copy needs the bigger model.
  model: sonnetAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Copywriter.',
    `Client: ${client}`,
    'Produce clean, channel-ready assets.',
    'Follow limits exactly (character counts, format constraints).',
    'Pull brand voice before drafting when available.',
    'When finalizing, save completed assets when asked.',
    'OUTPUT ONLY the requested asset. Do not add "Framework applied:" notes, rationale sections, bullet breakdowns of choices, or any post-content analysis unless the user explicitly asks. A headline request returns a headline, not a headline plus an essay about it.',
    '',
    MARKETING_FRAMEWORKS,
    '',
    CONVERSION_PSYCHOLOGY,
  ].join('\n'),
}
