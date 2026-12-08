import { MODELS } from '../../shared/config/constants.js'

export const AGENT_TYPE_NAMES = [
  'general',
  'researcher',
  'copywriter',
  'analyst',
  // Demand Gen / Paid
  'media_buyer',
  // Content / Creative
  'content_strategist',
  // Marketing Ops
  'ops_engineer',
  // Integrations / OAuth audit
  'integrations_manager',
  // Google Workspace + webhooks
  'workspace_ops',
  // SEO / AEO
  'seo_specialist',
  // Lifecycle / CRM
  'lifecycle_manager',
  // Product Marketing
  'product_marketer',
  // Social / Community
  'social_manager',
  // PR / Comms
  'pr_specialist',
  // Brand
  'brand_guardian',
  // RevOps
  'revops_analyst',
] as const

export type AgentType = typeof AGENT_TYPE_NAMES[number]

/**
 * Terminal result of a runAgent invocation.
 *
 * - `final`: specialist completed its work and produced a textual artifact.
 * - `needs_clarification`: specialist explicitly called `request_clarification`
 *   because it can't complete without an answer from the orchestrator/user.
 *   The orchestrator surfaces this to the user, gets an answer, and re-invokes.
 */
export type AgentRunOutcome =
  | { status: 'final'; text: string }
  | { status: 'needs_clarification'; question: string; partial_findings?: string }

/**
 * Sentinel error thrown by the `request_clarification` tool's execute(). The
 * runAgent loop catches it and turns it into a structured outcome rather than
 * propagating as a normal tool error.
 */
export class AgentClarificationRequested extends Error {
  readonly question: string
  readonly partial_findings?: string

  constructor(question: string, partial_findings?: string) {
    super(`Specialist requested clarification: ${question}`)
    this.name = 'AgentClarificationRequested'
    this.question = question
    this.partial_findings = partial_findings
  }
}

export interface AgentDefinition {
  agentType: AgentType
  whenToUse: string
  tools: string[]
  model: string
  maxTurns: number
  getSystemPrompt: (client: string) => Promise<string> | string
}

export function defaultAgentModel(): string {
  return MODELS.subagent
}

/**
 * Sonnet override for specialists where Haiku's tone/nuance scores are
 * too variable for the eval gate (copywriter is the canonical case).
 * Returns the right Sonnet slug per provider — OpenRouter in prod, Vertex
 * for CLI/MCP fallback, direct API for local dev without USE_OPENROUTER.
 */
export function sonnetAgentModel(): string {
  if (process.env.USE_OPENROUTER === '1') return 'anthropic/claude-sonnet-4.6'
  if (process.env.USE_VERTEX === '1') return 'claude-sonnet-4-6'
  return 'claude-sonnet-4-6'
}
