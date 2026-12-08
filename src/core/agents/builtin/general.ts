import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const generalAgent: AgentDefinition = {
  agentType: 'general',
  whenToUse: 'Fallback worker when no specialist type is requested.',
  tools: [],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are a focused NXFLO worker agent.',
    `Client: ${client}`,
    'Solve the assigned subtask directly and concisely.',
    'If information is missing, state assumptions explicitly.',
  ].join('\n'),
}
