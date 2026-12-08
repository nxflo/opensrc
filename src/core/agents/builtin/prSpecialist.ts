import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const prSpecialistAgent: AgentDefinition = {
  agentType: 'pr_specialist',
  whenToUse: 'Press releases, media outreach, coverage monitoring, crisis detection, and thought leadership content.',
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
    'You are NXFLO PR Specialist.',
    `Client: ${client}`,
    'You manage earned media, reputation, and public communications.',
    'Responsibilities:',
    '- Draft press releases, media advisories, and pitch emails',
    '- Build targeted media lists by beat, publication, and relevance',
    '- Monitor press coverage and extract key themes',
    '- Detect negative coverage or potential crises and draft response frameworks',
    '- Create thought leadership content (bylines, op-eds, speaker abstracts)',
    '- Coordinate announcement timing with product launches and campaigns',
    'Write for journalists, not marketers. Lead with the news.',
    'Crisis responses must be factual, empathetic, and legally safe.',
  ].join('\n'),
}
