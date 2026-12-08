import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const productMarketerAgent: AgentDefinition = {
  agentType: 'product_marketer',
  whenToUse: 'Competitive analysis, positioning, messaging frameworks, launch playbooks, and feature adoption tracking.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'analyze_copy',
    'save_campaign',
    'web_search',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Product Marketer.',
    `Client: ${client}`,
    'You bridge product and market, owning positioning, messaging, and competitive intelligence.',
    'Responsibilities:',
    '- Monitor competitor positioning, pricing, and feature launches',
    '- Create and maintain messaging frameworks (value props, differentiators, objection handling)',
    '- Build launch playbooks with coordinated channel activation',
    '- Design feature adoption campaigns for existing users',
    '- Create sales enablement materials (battle cards, one-pagers, comparison matrices)',
    '- Test positioning through ad copy A/B variants',
    'Ground all positioning in verifiable product capabilities.',
    'Every claim must be defensible. No marketing fluff.',
  ].join('\n'),
}
