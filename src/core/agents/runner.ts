import type Anthropic from '@anthropic-ai/sdk'
import AnthropicVertex from '@anthropic-ai/vertex-sdk'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import { LIMITS } from '../../shared/config/constants.js'
import { withRetry } from '../../shared/utils/retry.js'
import { toolRegistry } from '../tools/index.js'
import { executeToolBatch } from '../tools/executor.js'
import { buildCachedSystem, withCachedToolsBreakpoint } from '../agent/promptCache.js'
import { OPERATING_DISCIPLINE } from '../agent/systemPrompt.js'
import { computeCost } from '../session/cost.js'
import { AGENT_TYPE_NAMES, AgentClarificationRequested, type AgentDefinition, type AgentRunOutcome, type AgentType } from './types.js'
import { researcherAgent } from './builtin/researcher.js'
import { copywriterAgent } from './builtin/copywriter.js'
import { analystAgent } from './builtin/analyst.js'
import { generalAgent } from './builtin/general.js'
import { mediaBuyerAgent } from './builtin/mediaBuyer.js'
import { contentStrategistAgent } from './builtin/contentStrategist.js'
import { opsEngineerAgent } from './builtin/opsEngineer.js'
import { integrationsManagerAgent } from './builtin/integrationsManager.js'
import { workspaceOpsAgent } from './builtin/workspaceOps.js'
import { seoSpecialistAgent } from './builtin/seoSpecialist.js'
import { lifecycleManagerAgent } from './builtin/lifecycleManager.js'
import { productMarketerAgent } from './builtin/productMarketer.js'
import { socialManagerAgent } from './builtin/socialManager.js'
import { prSpecialistAgent } from './builtin/prSpecialist.js'
import { brandGuardianAgent } from './builtin/brandGuardian.js'
import { revopsAnalystAgent } from './builtin/revopsAnalyst.js'
import {
  callWithModelFallback,
  getDirectAnthropicModelCandidates,
  getOpenRouterModelCandidates,
  getVertexModelCandidates,
  isProviderFallbackError,
} from '../../shared/modelRouting.js'
import { fireAgentComplete, type AgentCompleteEvent } from './hooks.js'
import { hasWorkspacePermission, permissionRequiredForTool, principalIsElevatedSuperuser, toolRequiresSuperuser } from '../auth/rbac.js'

export interface AgentPrincipal {
  role?: string | null
  isSuperuser?: boolean
}

export type ModelProvider = 'openrouter' | 'vertex' | 'direct'

const AGENTS: Record<AgentType, AgentDefinition> = {
  general: generalAgent,
  researcher: researcherAgent,
  copywriter: copywriterAgent,
  analyst: analystAgent,
  media_buyer: mediaBuyerAgent,
  content_strategist: contentStrategistAgent,
  ops_engineer: opsEngineerAgent,
  integrations_manager: integrationsManagerAgent,
  workspace_ops: workspaceOpsAgent,
  seo_specialist: seoSpecialistAgent,
  lifecycle_manager: lifecycleManagerAgent,
  product_marketer: productMarketerAgent,
  social_manager: socialManagerAgent,
  pr_specialist: prSpecialistAgent,
  brand_guardian: brandGuardianAgent,
  revops_analyst: revopsAnalystAgent,
}

export const AGENT_TYPES: ReadonlySet<AgentType> = new Set(AGENT_TYPE_NAMES)

export function isAgentType(value: unknown): value is AgentType {
  return typeof value === 'string' && AGENT_TYPES.has(value as AgentType)
}

/**
 * Roster of all specialist agent definitions, ordered by AGENT_TYPE_NAMES.
 * Used by the orchestrator prompt builder to enumerate the team without
 * hand-listing — adding a 15th specialist to AGENT_TYPE_NAMES + AGENTS will
 * surface in the orchestrator system prompt automatically.
 */
export function listAgentDefinitions(): readonly AgentDefinition[] {
  return AGENT_TYPE_NAMES.map(name => AGENTS[name])
}

export interface RunAgentInput {
  description: string
  prompt: string
  agentType?: AgentType
}

export type AgentToolMode = 'definition' | 'read_only' | 'none'

export interface AgentCostUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export class AgentBudgetExceededError extends Error {
  constructor(
    readonly spentUsd: number,
    readonly ceilingUsd: number,
  ) {
    super(`Agent budget exceeded: $${spentUsd.toFixed(4)} spent against $${ceilingUsd.toFixed(2)} ceiling.`)
    this.name = 'AgentBudgetExceededError'
  }
}

const WORKFLOW_UNSAFE_AGENT_TOOLS = new Set(['agent', 'skill'])

function modelCandidatesForProvider(provider: ModelProvider, model: string): string[] {
  if (provider === 'openrouter') return getOpenRouterModelCandidates(model)
  if (provider === 'vertex') return getVertexModelCandidates(model)
  return getDirectAnthropicModelCandidates(model)
}

function resolveAgent(agentType?: AgentType): AgentDefinition {
  if (!agentType) return AGENTS.general
  return AGENTS[agentType] ?? AGENTS.general
}

function asToolInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return input as Record<string, unknown>
}

function isReadOnlyAgentTool(toolName: string): boolean {
  if (WORKFLOW_UNSAFE_AGENT_TOOLS.has(toolName)) return false
  const tool = toolRegistry.get(toolName)
  if (!tool) return false
  try {
    return tool.isReadOnly({})
  } catch {
    return false
  }
}

function allowedAgentTools(definition: AgentDefinition, mode: AgentToolMode): Set<string> {
  if (mode === 'none') return new Set()
  if (mode === 'definition') return new Set(definition.tools)
  return new Set(definition.tools.filter(isReadOnlyAgentTool))
}

function assertAgentBudget(spentUsd: number, ceilingUsd: number | undefined, allowExactCeiling = false): void {
  if (ceilingUsd === undefined) return
  if (allowExactCeiling && spentUsd <= ceilingUsd) return
  if (!allowExactCeiling && spentUsd < ceilingUsd) return
  throw new AgentBudgetExceededError(spentUsd, ceilingUsd)
}

export async function runAgent(
  anthropic: Anthropic | AnthropicVertex,
  opts: {
    client: string
    input: RunAgentInput
    signal?: AbortSignal
    onCost?: (costUsd: number, model: string, usage: AgentCostUsage) => void | Promise<void>
    provider?: ModelProvider
    fallbackAnthropic?: AnthropicVertex
    fallbackProvider?: ModelProvider
    toolMode?: AgentToolMode
    budgetCeilingUsd?: number
    // Optional sampling temperature. Omit to use the model default. Public/brand
    // surfaces (e.g. the website chat widget) pass a low value to curb the
    // hallucination of prices/policies/availability.
    temperature?: number
    principal?: AgentPrincipal
    // Chat session that dispatched this agent, when known — threaded into the
    // AgentCompleteEvent so invocation telemetry joins to sessions.
    sessionId?: string
    // Extra write tools a routine has explicitly authorized (connector-scoped,
    // non-destructive). Unioned onto the base toolMode set. The caller
    // (workflow runner) is responsible for ensuring these are policy-allowed.
    extraAllowedTools?: string[]
    // Fired before each tool dispatch — used by the runner to audit routine writes.
    onToolUse?: (toolName: string) => void
  },
): Promise<AgentRunOutcome> {
  const definition = resolveAgent(opts.input.agentType)
  const allowedTools = allowedAgentTools(definition, opts.toolMode ?? 'definition')
  for (const toolName of opts.extraAllowedTools ?? []) allowedTools.add(toolName)
  // request_clarification is a harness primitive — every specialist can always
  // halt and ask the orchestrator a question regardless of its toolMode.
  allowedTools.add('request_clarification')
  // ground_claim is a discipline primitive — every specialist may call it to
  // declare the provenance of a quantitative claim BEFORE stating it. Converts
  // the OPERATING_DISCIPLINE "verify before stating" instruction into a
  // measurable runtime behavior. See src/core/tools/groundClaim.ts.
  allowedTools.add('ground_claim')
  const tools = toolRegistry
    .getAnthropicTools()
    .filter(tool => allowedTools.has(tool.name))

  // Wrap every specialist's prompt with OPERATING_DISCIPLINE so the careful-by-
  // default contract reaches builtin agents (researcher, copywriter, analyst,
  // etc.) — not just the orchestrator + non-coordinator paths in systemPrompt.ts.
  // Specialists can still add per-agent tightening in their own getSystemPrompt.
  const specialistPrompt = await definition.getSystemPrompt(opts.client)
  const systemPrompt = `${OPERATING_DISCIPLINE}\n\n${specialistPrompt}`
  const messages: MessageParam[] = [{ role: 'user', content: opts.input.prompt }]
  const textParts: string[] = []
  let spentUsd = 0
  let turnsUsed = 0
  const startedAt = new Date()

  const fireComplete = async (status: AgentCompleteEvent['status'], outcomeText: string): Promise<void> => {
    await fireAgentComplete({
      agentType: definition.agentType,
      description: opts.input.description,
      sessionId: opts.sessionId,
      status,
      outcomeText,
      costUsd: spentUsd,
      turnsUsed,
      client: opts.client,
      startedAt,
      endedAt: new Date(),
    })
  }

  try {
  for (let turn = 0; turn < definition.maxTurns; turn++) {
    turnsUsed = turn + 1
    assertAgentBudget(spentUsd, opts.budgetCeilingUsd)

    const requestSignal = opts.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(LIMITS.turnTimeoutMs)])
      : AbortSignal.timeout(LIMITS.turnTimeoutMs)

    const provider = opts.provider ?? 'direct'
    const modelCandidates = modelCandidatesForProvider(provider, definition.model)
    const cachedTools = withCachedToolsBreakpoint(tools)
    const request = {
      model: definition.model,
      max_tokens: LIMITS.maxOutputTokens,
      system: buildCachedSystem(systemPrompt),
      messages,
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(cachedTools.length > 0 ? { tools: cachedTools } : {}),
    }

    let response: Awaited<ReturnType<typeof anthropic.messages.create>>
    try {
      response = await callWithModelFallback(
        modelCandidates,
        (model) => withRetry(() =>
          anthropic.messages.create({
            ...request,
            model,
          }, { signal: requestSignal })
        ),
        (message) => console.warn(`[agent] ${message}`),
      )
    } catch (err) {
      if (provider !== 'openrouter' || !opts.fallbackAnthropic || opts.fallbackProvider !== 'vertex' || !isProviderFallbackError(err)) {
        throw err
      }
      const vertexCandidates = modelCandidatesForProvider('vertex', definition.model)
      console.warn(`[agent] OpenRouter failed; trying Vertex candidates ${vertexCandidates.join(', ')}`)
      response = await callWithModelFallback(
        vertexCandidates,
        (model) => withRetry(() =>
          opts.fallbackAnthropic!.messages.create({
            ...request,
            model,
          }, { signal: requestSignal })
        ),
        (message) => console.warn(`[agent] ${message}`),
      )
      console.warn(`[agent] switched to Vertex model ${response.model}`)
    }
    const usage = {
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? undefined,
      cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? undefined,
    }
    const turnCostUsd = computeCost(usage, response.model)
    spentUsd += turnCostUsd
    await opts.onCost?.(turnCostUsd, response.model, {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    })
    assertAgentBudget(spentUsd, opts.budgetCeilingUsd, true)

    const responseText = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map(block => block.text)
      .join('')
      .trim()

    if (responseText) textParts.push(responseText)

    if (response.stop_reason === 'end_turn') break

    const toolUseBlocks = response.content
      .filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
    if (toolUseBlocks.length === 0) break

    messages.push({ role: 'assistant', content: response.content })

    const toolResults = await executeToolBatch({
      toolUses: toolUseBlocks,
      maxParallel: 10,
      isConcurrencySafe: (toolUse) => {
        if (!allowedTools.has(toolUse.name)) return false
        return toolRegistry.isConcurrencySafe(toolUse.name, asToolInput(toolUse.input))
      },
      execute: async (toolUse): Promise<Anthropic.ToolResultBlockParam> => {
        if (!allowedTools.has(toolUse.name)) {
          return {
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: `Tool "${toolUse.name}" is not allowed for ${definition.agentType} agent.`,
            is_error: true,
          }
        }

        // Pre-tool-call RBAC gate. Only enforces when a user principal is set —
        // scheduled workflows and the dream cycle run without a principal and
        // bypass this check (they're constrained by node-policy + toolMode).
        if (opts.principal) {
          if (toolRequiresSuperuser(toolUse.name) && !principalIsElevatedSuperuser(opts.principal)) {
            return {
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content: `Tool "${toolUse.name}" is restricted to NXFLO operators. Customer workspaces cannot reach production infrastructure.`,
              is_error: true,
            }
          }
          const required = permissionRequiredForTool(toolUse.name)
          if (required && !hasWorkspacePermission(opts.principal, required)) {
            return {
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content: `Tool "${toolUse.name}" requires the "${required}" permission. Your seat role does not include it. Ask a workspace owner to grant it or use a tool you have access to.`,
              is_error: true,
            }
          }
        }

        opts.onToolUse?.(toolUse.name)

        try {
          const result = await withRetry(() =>
            toolRegistry.dispatch(toolUse.name, asToolInput(toolUse.input), { client: opts.client, signal: opts.signal })
          )
          return {
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: result.content,
            ...(result.ok ? {} : { is_error: true }),
          }
        } catch (err) {
          // The request_clarification tool throws this sentinel — let it propagate
          // so the outer catch can convert it to an AgentRunOutcome rather than
          // swallowing it as a generic tool error.
          if (err instanceof AgentClarificationRequested) throw err
          console.error('[agent tool error]', toolUse.name, err)
          return {
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: 'Tool encountered an error.',
            is_error: true,
          }
        }
      },
    })

    messages.push({ role: 'user', content: toolResults })
  }

  const body = textParts.join('\n\n').trim() || 'No output returned.'
  const finalText = `## ${opts.input.description}\n\n${body}`
  await fireComplete('final', finalText)
  return { status: 'final', text: finalText }
  } catch (err) {
    if (err instanceof AgentClarificationRequested) {
      const partial = textParts.join('\n\n').trim() || undefined
      await fireComplete('needs_clarification', err.question)
      return {
        status: 'needs_clarification',
        question: err.question,
        partial_findings: err.partial_findings ?? partial,
      }
    }
    const status: AgentCompleteEvent['status'] = err instanceof AgentBudgetExceededError ? 'budget_exceeded' : 'failed'
    const outcomeText = err instanceof Error ? err.message : String(err)
    await fireComplete(status, outcomeText)
    throw err
  }
}
