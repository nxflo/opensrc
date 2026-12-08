import Anthropic from '@anthropic-ai/sdk'
import AnthropicVertex from '@anthropic-ai/vertex-sdk'
import { MODELS, LIMITS } from '../../shared/config/constants.js'
import { buildSystemPromptWithQuery } from '../../core/agent/systemPrompt.js'
import { buildCachedSystem, withCachedToolsBreakpoint } from '../../core/agent/promptCache.js'
import { verifyGroundedClaims, logGroundClaimViolation } from '../../core/agent/groundClaimVerifier.js'
import { runAgent, isAgentType, type AgentPrincipal } from '../../core/agents/runner.js'
import { hasWorkspacePermission, permissionRequiredForTool, principalIsElevatedSuperuser, toolRequiresSuperuser } from '../../core/auth/rbac.js'
import { DEFAULT_AGENT_HARNESS_BUDGET_USD, buildHarnessedAgentPrompt } from '../../core/agents/harness.js'
import { AGENT_TYPE_NAMES, type AgentType } from '../../core/agents/types.js'
import { toolRegistry, skillRegistry, getOrchestratorTools } from '../../core/tools/index.js'
import { filterSkillGrantedTools, type SkillToolGrant } from '../../core/tools/skillToolGrants.js'
import { reserveSkillInvocation, settleSkillInvocation } from '../../core/pricing/tierCheck.js'
import { isTierEnforcementEnabled } from '../../core/pricing/tierPolicy.js'
import {
  allPassed,
  formatFailures,
  runPostConditions,
  type PostCondition,
  type PostConditionContext,
} from '../../core/skills/postConditions.js'
import { executeToolBatch } from '../../core/tools/executor.js'
import { createSession, appendMessage, loadSessionMessages, appendCostEntry, sessionBelongsToClient } from '../../core/session/storage.js'
import { computeCost } from '../../core/session/cost.js'
import { isPostgresStorageEnabled, withDbClient } from '../../core/storage/postgres/connection.js'
import { compactIfNeeded } from '../../core/context/compact.js'
import { saveMemoryFile } from '../../core/memory/clientMemory.js'
import { MEMORY_CATEGORY } from '../../core/memory/taxonomy.js'
import { assertWithinBudget } from '../../core/session/budget.js'
import { withRetry } from '../../shared/utils/retry.js'
import { Team } from '../../core/teams/team.js'
import { getMcpManager } from '../../core/mcp/manager.js'
import { upsertSession, touchSession, recordSessionTurn } from './sessions.js'
import { getInstanceId } from '../../core/coordination/instanceIdentity.js'
import {
  COORD_POLL_INTERVAL_MS,
  LEASE_TTL_SECONDS,
  getSignalBus,
  isCoordinationActive,
} from '../../core/coordination/signalBus.js'
import { fireTurnComplete } from '../../core/agents/hooks.js'
import { getAgentTrajectoryNotice } from '../../core/agents/trajectory.js'
import { getApiKey } from '../../shared/config/index.js'
import { requireVertexProject } from '../../shared/config/deployment.js'
import { consumeToolApproval, requiresServerToolApproval } from './toolApprovals.js'
import { consumeOracleWriteApproval, recordOracleWriteApproval } from './oracleApprovals.js'
import {
  getDirectAnthropicModelCandidates,
  getOpenRouterModelCandidates,
  getVertexModelCandidates,
  isModelNotAvailableError,
  isProviderFallbackError,
} from '../../shared/modelRouting.js'
import type { DaemonMessage } from './protocol.js'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import type { MessageSink } from './protocol.js'

const VERTEX_REGION = process.env.VERTEX_REGION ?? 'us-east5'
const USE_VERTEX = process.env.USE_VERTEX === '1'
const USE_OPENROUTER = process.env.USE_OPENROUTER === '1'
const OPENROUTER_BASE_URL = process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api'
const DIRECT_TOOL_PREFIX = '__NXFLO_TOOL__'
const LOOP_GUARD_MEMORY_ID = 'orchestrator_loop_recovery'

const TEAM_MAX_CONCURRENT = parseEnvInt('NXFLO_TEAM_MAX_CONCURRENT', 6)
const TEAM_MAX_API_CALLS = parseEnvInt('NXFLO_TEAM_MAX_API_CALLS', 120)
const ORCHESTRATOR_MAX_TURNS = parseEnvInt('NXFLO_ORCHESTRATOR_MAX_TURNS', 24)

// Oracle = on-demand Opus consult from the (Haiku) orchestrator. The bulk of
// orchestrator turns stay cheap on Haiku; Opus is called only for the four
// decision classes enumerated on the consult_oracle tool. Per-session budget
// keeps Haiku from defaulting to "ask Opus everything" and erasing the cost
// savings that motivate the inversion.
const ORACLE_MAX_TOKENS = parseEnvInt('NXFLO_ORACLE_MAX_TOKENS', 4096)
const ORACLE_MAX_CALLS_PER_SESSION = parseEnvInt('NXFLO_ORACLE_MAX_CALLS_PER_SESSION', 5)
const oracleCallCounts = new Map<string, number>()

function oracleModelForProvider(provider: ModelProvider): string {
  // OpenRouter has Opus 4.7; Vertex doesn't yet (us-east5 / us-west1 both 404)
  // so fall back to Sonnet on Vertex. Direct API uses the canonical slug.
  if (provider === 'openrouter') return 'anthropic/claude-opus-4.7'
  if (provider === 'vertex') return 'claude-sonnet-4-6'
  return 'claude-opus-4-7'
}

function oraclePromptForDecision(decisionType: 'routing' | 'synthesis' | 'write_confirmation' | 'planning'): string {
  switch (decisionType) {
    case 'routing':
      return 'You are the NXFLO oracle. The Haiku orchestrator needs help routing this request. Return a JSON object: {"route": "<specialist|team|direct|clarify>", "agentType"?: "<specialist>", "reason": "<one sentence>"}. Be decisive — Haiku will execute exactly what you return.'
    case 'synthesis':
      return 'You are the NXFLO oracle. The Haiku orchestrator has multiple specialist outputs that diverge. Synthesize them into a single coherent response the user can act on. Resolve contradictions explicitly. Cite which specialist said what.'
    case 'write_confirmation':
      return 'You are the NXFLO oracle judging whether the user has GENUINELY confirmed a write action (vs just acknowledged). Return a JSON object: {"confirmed": <bool>, "userConfirmationQuote"?: "<exact phrase>", "reason": "<one sentence>"}. Be strict — "ok", "sounds good", "I see" are NOT confirmations. Look for unambiguous go-ahead language.'
    case 'planning':
      return 'You are the NXFLO oracle planning a multi-specialist team DAG. Return a JSON array of task objects: [{"id", "agentType", "prompt", "dependsOn": []}]. Use the 14 specialists from the orchestrator prompt. Minimize parallelism complexity — favor 3-5 tasks over 10.'
  }
}

interface OracleConsultArgs {
  decision_type: 'routing' | 'synthesis' | 'write_confirmation' | 'planning'
  question: string
  context: string
  intended_specialist?: string
  task_prompt?: string
}

async function dispatchOracleConsult(params: {
  args: OracleConsultArgs
  anthropic: Anthropic | AnthropicVertex
  provider: ModelProvider
  sessionId: string
  client: string
  signal: AbortSignal
}): Promise<{ ok: true; text: string; costUsd: number } | { ok: false; error: string }> {
  const used = oracleCallCounts.get(params.sessionId) ?? 0
  if (used >= ORACLE_MAX_CALLS_PER_SESSION) {
    return {
      ok: false,
      error: `Oracle budget exhausted for this session (${ORACLE_MAX_CALLS_PER_SESSION}/session). Decide without consulting the oracle — fall back to your best judgment.`,
    }
  }
  oracleCallCounts.set(params.sessionId, used + 1)

  const model = oracleModelForProvider(params.provider)
  const systemPrompt = oraclePromptForDecision(params.args.decision_type)
  const userMessage = `Question: ${params.args.question}\n\n---\nContext from the orchestrator:\n${params.args.context}`

  try {
    const response = await params.anthropic.messages.create({
      model,
      max_tokens: ORACLE_MAX_TOKENS,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
    }, { signal: params.signal })

    const textBlock = response.content.find((b) => b.type === 'text')
    const text = textBlock && textBlock.type === 'text' ? textBlock.text : ''
    const costUsd = computeCost({
      input_tokens: response.usage.input_tokens ?? 0,
      output_tokens: response.usage.output_tokens ?? 0,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? undefined,
      cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? undefined,
    }, model)

    // Server-side capture of write_confirmation outcomes. The orchestrator
    // cannot fabricate this — the runtime parses the oracle's JSON itself
    // and records the approval before the orchestrator sees the text. If
    // intended_specialist was provided, the approval is bound to that
    // agentType — see oracleApprovals.ts for the binding semantics.
    let writeApprovalRecorded = false
    if (params.args.decision_type === 'write_confirmation' && text) {
      const jsonMatch = text.match(/\{[\s\S]*?\}/)
      if (jsonMatch) {
        try {
          const verdict = JSON.parse(jsonMatch[0]) as { confirmed?: unknown; userConfirmationQuote?: unknown }
          if (verdict.confirmed === true) {
            const quote = typeof verdict.userConfirmationQuote === 'string' ? verdict.userConfirmationQuote : undefined
            const intendedSpecialist = typeof params.args.intended_specialist === 'string' && params.args.intended_specialist.trim()
              ? params.args.intended_specialist.trim()
              : undefined
            recordOracleWriteApproval(params.sessionId, intendedSpecialist, quote)
            writeApprovalRecorded = true
          }
        } catch { /* unparseable verdict — fail closed, no approval recorded */ }
      }
    }

    // Audit log — every Opus consult lands in Cloud Logging.
    try {
      console.log(JSON.stringify({
        severity: 'NOTICE',
        event: 'oracle_consult',
        component: 'agent_runner',
        client: params.client,
        sessionId: params.sessionId,
        decisionType: params.args.decision_type,
        writeApprovalRecorded,
        model,
        costUsd: Number(costUsd.toFixed(6)),
        callIndex: used + 1,
        ts: new Date().toISOString(),
      }))
    } catch { /* logging never breaks the dispatch path */ }

    return { ok: true, text, costUsd }
  } catch (err) {
    console.error('[oracle error]', err)
    return { ok: false, error: `Oracle consult failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}

function parseEnvInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const value = Number.parseInt(raw, 10)
  if (!Number.isFinite(value) || value <= 0) return fallback
  return value
}

interface DirectToolCommand {
  tool: string
  input: Record<string, unknown>
  display?: string
  approvalId?: string
}

export interface RunOptions {
  socket: MessageSink
  client: string
  sessionId?: string
  message: string
  coordinator: boolean
  model?: string
  origin?: 'client' | 'internal'
  /**
   * Authenticated principal for pre-tool-call RBAC. Set by the WebSocket
   * lifecycle from the workspace seat record. Undefined for internal origins
   * (CLI, scheduled workflows, dream cycle) — those bypass the RBAC gate and
   * rely on their own scoping (workflow node policy / opsEngineer allowlist).
   */
  principal?: AgentPrincipal
}

type HarnessedChatAgent = {
  input: {
    description: string
    prompt: string
    agentType?: AgentType
  }
  toolMode: 'read_only' | 'definition'
  budgetCeilingUsd: number
}

interface LoopGuardRecoveryNote {
  memoryContent: string
  userMessage: string
}

function send(socket: MessageSink, msg: DaemonMessage): void {
  if (!socket.destroyed) socket.send(msg)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.message.includes('aborted')
  )
}

function normalizeChatAgentType(value: unknown): AgentType | undefined {
  return isAgentType(value) ? value : undefined
}

/**
 * Format a specialist's `needs_clarification` outcome as a tool_result body
 * the orchestrator can read on its next turn. The Opus orchestrator prompt
 * (systemPrompt.ts coordinator branch) instructs the model to detect this
 * shape and either ask the user the question or supply the answer and
 * re-invoke the specialist.
 */
function formatClarification(description: string, question: string, partialFindings?: string): string {
  const lines = [
    `[Specialist "${description}" needs clarification]`,
    `Question: ${question}`,
    '',
    `Partial findings: ${partialFindings?.trim() || '(none yet)'}`,
  ]
  return lines.join('\n')
}

/**
 * Audit emit fired whenever the orchestrator dispatches a specialist with
 * `confirmedWrite: true`. Structured JSON line for Cloud Logging ingestion.
 *
 * Suggested alert (Cloud Logging → Monitoring):
 *   jsonPayload.event = "confirmed_write_dispatch"
 *   AND severity >= NOTICE
 *
 * Cross-check recipe (ops query, runs nightly):
 *   join this log stream against `nxflo_agent_invocations` on (client, started_at±5s)
 *   → flag any confirmed_write_dispatch without a matching row whose
 *     user_confirmation_quote is non-null. That's an orchestrator hallucinating
 *     confirmation it never received — Risk 2 in the harness plan.
 */
function logConfirmedWriteDispatch(payload: {
  client: string
  description: string
  agentType?: AgentType
  source: 'direct_tool_command' | 'tool_use_loop'
}): void {
  try {
    console.log(JSON.stringify({
      severity: 'NOTICE',
      event: 'confirmed_write_dispatch',
      component: 'agent_runner',
      client: payload.client,
      agentType: payload.agentType ?? null,
      description: payload.description,
      source: payload.source,
      ts: new Date().toISOString(),
    }))
  } catch {
    // Logging must never break the dispatch path.
  }
}

function buildHarnessedChatAgent(input: {
  taskId: string
  description: string
  prompt: string
  agentType?: AgentType
  confirmedWrite?: boolean
  // Advisory reliability notice from recent invocation history (trajectory
  // routing). Prepended to the specialist prompt; never blocks a dispatch.
  trajectoryNotice?: string
}): HarnessedChatAgent {
  // confirmedWrite enables write tools in the specialist's tool surface. The
  // orchestrator prompt instructs the model to set this true ONLY after
  // calling consult_oracle(write_confirmation) and receiving an oracle-blessed
  // approval that the runtime parses + records server-side (see
  // oracleApprovals.ts). The specialist runner (src/core/agents/runner.ts)
  // has NO downstream gate — once dispatched, the specialist's tool calls
  // execute directly.
  const toolMode: 'read_only' | 'definition' = input.confirmedWrite ? 'definition' : 'read_only'
  // When confirmedWrite is true, prepend a directive preamble that tells the
  // specialist to EXECUTE its tools rather than narrate plans. The original
  // text referenced a "runtime approval card" surfaced by external_write
  // tools — that was misleading, no such card exists in the specialist's
  // execution path, and the specialist was reading the line as a signal to
  // pause and wait. The new preamble removes that ambiguity.
  const harnessedPrompt = buildHarnessedAgentPrompt({
    taskId: input.taskId,
    taskName: input.description,
    prompt: input.prompt,
    toolMode,
  })
  const promptWithAuthorization = input.confirmedWrite
    ? `## Write Authorization (orchestrator-issued)\n\nThe orchestrator has confirmed write authority for this task via the oracle write_confirmation gate. The user has approved the action in the current conversation; the approval is recorded server-side.\n\n**Execute the writes directly with your tools.** Do NOT generate a plan or step-by-step instructions for the user — they have already approved, and the orchestrator will not re-prompt. Call your tools (gtm_create_*, gtm_publish, google_gmail_send_message, capi_send_event, save_*, etc.) in sequence and complete the task.\n\nIf you need data (trigger IDs, account IDs, existing tag names) to construct a write payload, use your READ tools first (gtm_list_tags, gtm_list_triggers, gtm_list_variables, *_list_ad_accounts, etc.) — do NOT ask the user for information your read tools can fetch.\n\nThere are no further confirmation surfaces. No approval cards will appear. No slash commands need to be run. Just execute.\n\n---\n\n${harnessedPrompt}`
    : harnessedPrompt
  const promptWithTrajectory = input.trajectoryNotice
    ? `## Reliability notice (from recent run history)\n\n${input.trajectoryNotice}\n\n---\n\n${promptWithAuthorization}`
    : promptWithAuthorization
  return {
    input: {
      description: input.description,
      prompt: promptWithTrajectory,
      agentType: input.agentType,
    },
    toolMode,
    budgetCeilingUsd: DEFAULT_AGENT_HARNESS_BUDGET_USD,
  }
}

function compactText(value: string, maxChars = 900): string {
  const compacted = value.replace(/\s+/g, ' ').trim()
  if (compacted.length <= maxChars) return compacted
  return `${compacted.slice(0, maxChars - 3)}...`
}

function contentBlockSummary(block: unknown): string | null {
  if (!block || typeof block !== 'object') return null
  const item = block as Record<string, unknown>
  if (item.type === 'text' && typeof item.text === 'string') {
    return compactText(item.text)
  }
  if (item.type === 'tool_use') {
    return `tool_use:${typeof item.name === 'string' ? item.name : 'unknown'}`
  }
  if (item.type === 'tool_result') {
    const content = item.content
    if (typeof content === 'string') return `tool_result:${compactText(content, 300)}`
    return 'tool_result'
  }
  return typeof item.type === 'string' ? item.type : null
}

function messageSummary(message: MessageParam): string {
  if (typeof message.content === 'string') {
    return `${message.role}: ${compactText(message.content)}`
  }
  if (!Array.isArray(message.content)) return `${message.role}: [non-text content]`

  const parts = message.content
    .map(contentBlockSummary)
    .filter((part): part is string => Boolean(part))

  return `${message.role}: ${parts.join(' | ')}`
}

function recentMessageSummary(messages: MessageParam[], maxMessages = 8): string {
  return messages
    .slice(-maxMessages)
    .map(messageSummary)
    .join('\n')
}

function buildLoopGuardRecoveryNote(input: {
  sessionId: string
  turnCount: number
  maxTurns: number
  costUsd: number
  messages: MessageParam[]
}): LoopGuardRecoveryNote {
  const recent = recentMessageSummary(input.messages)
  const memoryContent = [
    '# Orchestrator Loop Recovery',
    '',
    `Recorded: ${new Date().toISOString()}`,
    `Session: ${input.sessionId}`,
    `Turn guard: ${input.turnCount}/${input.maxTurns}`,
    `Turn cost before stop: $${input.costUsd.toFixed(4)}`,
    '',
    '## Errors & Corrections',
    '- The orchestrator reached the max-turn guard while tool calls were still active.',
    '- Stop before another model turn, preserve the recent trace, and continue from the smallest unfinished action.',
    '- Do not repeat already completed tool calls unless the user explicitly asks for a retry.',
    '',
    '## Recent Trace',
    recent || '(no recent messages)',
  ].join('\n')

  return {
    memoryContent,
    userMessage: [
      'I hit a safety guard before taking another tool turn.',
      `I stopped at ${input.turnCount}/${input.maxTurns} turns and saved a recovery note to workspace memory.`,
      'The next step should continue from the smallest unfinished action instead of replaying the whole loop.',
    ].join(' '),
  }
}

async function saveLoopGuardRecovery(client: string, note: LoopGuardRecoveryNote): Promise<void> {
  try {
    await saveMemoryFile(
      client,
      'Orchestrator Loop Recovery',
      note.memoryContent,
      MEMORY_CATEGORY.reference,
      LOOP_GUARD_MEMORY_ID,
    )
  } catch (error) {
    console.warn('[agent loop guard] failed to save recovery note:', error instanceof Error ? error.message : String(error))
  }
}

type AnthropicMessageStream = {
  [Symbol.asyncIterator](): AsyncIterator<unknown>
  finalMessage(): Promise<unknown>
}

type TurnResponse = {
  model: string
  stop_reason?: string | null
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens?: number | null
    cache_creation_input_tokens?: number | null
  }
  content: MessageParam['content']
}

type MessageStreamLike = {
  [Symbol.asyncIterator](): AsyncIterator<unknown, unknown, unknown>
  finalMessage(): Promise<unknown>
}

type ModelProvider = 'openrouter' | 'vertex' | 'direct'

function dedupe(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const next = item.trim().toLowerCase()
    if (!next || seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  return out
}

async function runMessageTurnWithFallback(
  anthropic: Anthropic | AnthropicVertex,
  request: {
    model: string
    max_tokens: number
    system: string | Anthropic.TextBlockParam[]
    messages: MessageParam[]
    tools: Anthropic.Tool[]
  },
  signal: AbortSignal,
  sendToken: (text: string) => void,
  options: {
    candidates?: string[]
    providerLabel?: string
    shouldTryNext?: (error: unknown) => boolean
  } = {},
): Promise<{ fullText: string; response: TurnResponse }> {
  const candidates = options.candidates ?? [request.model]
  const providerLabel = options.providerLabel ?? 'model'
  const shouldTryNext = options.shouldTryNext ?? isModelNotAvailableError
  let lastError: unknown = null

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i]
    try {
      const stream = await anthropic.messages.stream({
        ...request,
        model,
      }, { signal }) as MessageStreamLike

      let fullText = ''
      for await (const rawEvent of stream) {
        const event = rawEvent as { type?: string; delta?: { type?: string; text?: string } }
        if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
          sendToken(event.delta.text)
          fullText += event.delta.text
        }
      }

      const response = await stream.finalMessage() as TurnResponse
      return { fullText, response }
    } catch (error) {
      lastError = error
      if (!shouldTryNext(error) || i === candidates.length - 1) {
        throw error
      }
      console.warn(`[${providerLabel}] model unavailable: ${model}. Trying fallback candidate ${i + 2}/${candidates.length}`)
    }
  }

  throw lastError
}

function parseDirectToolCommand(message: string): DirectToolCommand | null {
  if (!message.startsWith(DIRECT_TOOL_PREFIX)) return null
  const payload = message.slice(DIRECT_TOOL_PREFIX.length).trim()
  if (!payload) return null

  try {
    const parsed = JSON.parse(payload) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const tool = (parsed as { tool?: unknown }).tool
    const input = (parsed as { input?: unknown }).input
    const display = (parsed as { display?: unknown }).display
    const approvalId = (parsed as { approvalId?: unknown }).approvalId

    if (typeof tool !== 'string' || tool.trim().length === 0) return null
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null

    return {
      tool,
      input: input as Record<string, unknown>,
      display: typeof display === 'string' ? display : undefined,
      approvalId: typeof approvalId === 'string' ? approvalId : undefined,
    }
  } catch {
    return null
  }
}

function clientApprovalError(tool: string, reason: string): string {
  if (reason === 'missing_approval') {
    return `Approval required before running ${tool}. Open the approval inbox and approve the request first.`
  }
  return `Approval rejected for ${tool}: ${reason.replace(/_/g, ' ')}. The previous approval is now invalid. To retry: re-submit the original chat request (or re-issue the slash command from the SPA palette); a fresh approval card will surface in the approval inbox.`
}

function requireClientToolApprovalIfNeeded(
  origin: RunOptions['origin'],
  client: string,
  command: DirectToolCommand,
): { ok: true } | { ok: false; message: string } {
  if (origin !== 'client') return { ok: true }
  if (!requiresServerToolApproval(command.tool, command.input)) return { ok: true }
  const approved = consumeToolApproval(client, command.approvalId, command.tool, command.input)
  if (!approved.ok) return { ok: false, message: clientApprovalError(command.tool, approved.reason) }
  return { ok: true }
}

function blockUnapprovedModelToolIfNeeded(
  origin: RunOptions['origin'],
  toolName: string,
  sessionId: string | undefined,
  toolInput: Record<string, unknown> | null | undefined,
): string | null {
  if (origin !== 'client') return null
  // Input-aware predicate (shared with the slash path and POST /api/tool-approvals):
  // inline (prompt-only) skills bypass because they are prompt text plus READ-ONLY
  // tool grants — nothing to approve. Fork/team skills fall through to the oracle
  // gate below exactly as before. See toolApprovals.ts.
  if (!requiresServerToolApproval(toolName, toolInput)) return null
  // The `agent` and `skill` meta-dispatch tools are gated by an oracle-issued
  // server-side write approval rather than the SPA's per-tool approval card.
  // The orchestrator's flow:
  //   1. orchestrator calls consult_oracle(decision_type='write_confirmation',
  //      intended_specialist='<agentType>') — task binding declared up-front
  //   2. runtime parses oracle's JSON, records approval (sessionId,
  //      intendedAgentType) if {confirmed: true}
  //   3. orchestrator dispatches `agent`/`skill` — here we consume the
  //      approval ONLY IF the dispatch's agentType matches what was bound
  // This is NOT model-controlled: the model can't fabricate an oracle
  // approval record (the runtime parses the oracle's response server-side)
  // AND can't redirect an approval to a different specialist than the one
  // declared at consult time. Single-use, 60s TTL — see oracleApprovals.ts.
  if ((toolName === 'agent' || toolName === 'skill') && sessionId) {
    const dispatchAgentType = typeof toolInput?.agentType === 'string'
      ? toolInput.agentType
      : undefined
    if (consumeOracleWriteApproval(sessionId, dispatchAgentType)) {
      return null
    }
  }
  return `The ${toolName} tool requires oracle pre-approval. To dispatch: call \`consult_oracle\` with decision_type='write_confirmation', the user's confirmation phrase as context, AND intended_specialist set to the agentType you will dispatch to (must match this dispatch's agentType). The runtime records a task-bound approval if the oracle returns {"confirmed": true}. Atomic write tools (gtm_create_*, google_gmail_send_message, etc.) called directly by the model are not gated by this path — route them through a specialist via the agent tool.`
}

// OpenRouter model IDs (e.g. "anthropic/claude-sonnet-4.5") don't resolve on the direct
// Anthropic API. When OR is configured but this turn is routed to direct Anthropic
// (because it's non-client traffic), normalize to canonical Anthropic IDs.
function normalizeModelForDirectAnthropic(model: string): string {
  if (!model.startsWith('anthropic/')) return model
  const bare = model.slice('anthropic/'.length)
  return bare.replace(/\.(\d+)$/, '-$1')
}

function modelCandidatesForProvider(provider: ModelProvider, model: string): string[] {
  if (provider === 'openrouter') return getOpenRouterModelCandidates(model)
  if (provider === 'vertex') return getVertexModelCandidates(model)
  return getDirectAnthropicModelCandidates(model)
}

export async function runAgentTurn(opts: RunOptions): Promise<void> {
  const { socket, client, message, coordinator } = opts
  let model = opts.model ?? MODELS.primary
  const directToolCommand = parseDirectToolCommand(message)
  const requiresModelApi = !directToolCommand || directToolCommand.tool === 'agent'

  if (process.env.NXFLO_API_DISABLED === '1' && requiresModelApi) {
    throw new Error('API calls are currently disabled (NXFLO_API_DISABLED=1)')
  }

  // Hard budget cap — refuse before burning any tokens if over the monthly ceiling.
  if (requiresModelApi) {
    await assertWithinBudget(client)
  }

  let anthropic: Anthropic | AnthropicVertex | null = null
  let provider: ModelProvider = 'direct'
  let vertexFallbackAnthropic: AnthropicVertex | null = null
  let directAnthropic: Anthropic | null = null
  // OpenRouter is reserved for client-facing traffic (web UI). Internal paths
  // (CLI unix socket, MCP server, background jobs) skip OR to avoid burning
  // the credit pool — they fall through to Vertex or direct Anthropic.
  const useOpenRouterForThisTurn = USE_OPENROUTER && opts.origin === 'client'
  if (USE_OPENROUTER && !useOpenRouterForThisTurn && !USE_VERTEX) {
    model = normalizeModelForDirectAnthropic(model)
  }
  if (requiresModelApi) {
    if (useOpenRouterForThisTurn) {
      const orKey = process.env.OPENROUTER_API_KEY
      if (!orKey) throw new Error('USE_OPENROUTER=1 but OPENROUTER_API_KEY is not set')
      anthropic = new Anthropic({ apiKey: orKey, baseURL: OPENROUTER_BASE_URL })
      provider = 'openrouter'
      if (USE_VERTEX) {
        vertexFallbackAnthropic = new AnthropicVertex({ region: VERTEX_REGION, projectId: requireVertexProject() })
      }
    } else if (USE_VERTEX) {
      anthropic = new AnthropicVertex({ region: VERTEX_REGION, projectId: requireVertexProject() })
      provider = 'vertex'
      const directApiKey = await getApiKey()
      if (directApiKey) {
        directAnthropic = new Anthropic({ apiKey: directApiKey })
      }
    } else {
      const apiKey = await getApiKey()
      if (!apiKey) throw new Error('No Anthropic API key configured')
      anthropic = new Anthropic({ apiKey })
      provider = 'direct'
    }
  }

  // Resolve or create session
  let sessionId = opts.sessionId
  let messages: MessageParam[] = []

  if (sessionId && (await sessionBelongsToClient(client, sessionId))) {
    messages = await loadSessionMessages(sessionId)
  } else {
    sessionId = undefined
    sessionId = await createSession(client)
    send(socket, { type: 'session_created', sessionId })
  }

  // Cross-instance coordination (gated by NXFLO_STATEFUL_COORDINATION; when OFF
  // or PG-disabled, `bus` is null and behavior is identical to before).
  // Acquire the session lease BEFORE registering/appending so a turn already
  // running on another instance is rejected without mutating local state.
  const coordEnabled = isCoordinationActive()
  const instanceId = coordEnabled ? getInstanceId() : ''
  const bus = coordEnabled ? getSignalBus() : null
  let coordTimer: ReturnType<typeof setInterval> | null = null
  let leaseAcquired = false
  if (bus) {
    leaseAcquired = await bus.acquireLease(sessionId, instanceId, LEASE_TTL_SECONDS)
    if (!leaseAcquired) {
      send(socket, {
        type: 'session_busy',
        sessionId,
        message: 'This session is already processing a turn on another instance.',
      })
      return
    }
  }

  // Register live session
  const abortController = new AbortController()
  upsertSession({
    id: sessionId,
    client,
    messages,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    abortController,
    socket,
    totalCostUsd: 0,
    turnCount: 0,
  })

  // Append user message
  const userText = directToolCommand?.display?.trim() || message
  const userMsg: MessageParam = { role: 'user', content: userText }
  messages.push(userMsg)
  await appendMessage(client, sessionId, userMsg, userText)

  try {
    if (bus) {
      // Heartbeat the lease + poll the durable cancel flag in one round-trip.
      // A cross-instance interrupt (set via requestCancel on another instance)
      // is picked up here within COORD_POLL_INTERVAL_MS; losing the lease
      // (another instance took over) also aborts. Same-instance interrupts
      // already aborted synchronously via interruptSession — this is the
      // cross-instance safety net.
      coordTimer = setInterval(() => {
        void (async () => {
          const { owned, cancelRequested } = await bus.renewLeaseAndReadCancel(
            sessionId,
            instanceId,
            LEASE_TTL_SECONDS,
          )
          if (cancelRequested || !owned) abortController.abort()
        })()
      }, COORD_POLL_INTERVAL_MS)
    }

    if (directToolCommand) {
      const fullText = await runDirectToolCommand({
        command: directToolCommand,
        client,
        sessionId,
        socket,
        anthropic,
        provider,
        vertexFallbackAnthropic,
        abortSignal: abortController.signal,
        origin: opts.origin,
        principal: opts.principal,
      })

      const assistantMsg: MessageParam = { role: 'assistant', content: fullText }
      messages.push(assistantMsg)
      await appendMessage(client, sessionId, assistantMsg)
      touchSession(sessionId)
      send(socket, { type: 'done', sessionId, fullText, costUsd: 0 })
      return
    }

    if (!anthropic) throw new Error('Model client not initialized')
    const systemPrompt = await buildSystemPromptWithQuery(client, coordinator, message)
    const mcpManager = getMcpManager()
    // When coordinator=true (web chat), restrict the orchestrator's tool surface
    // to the ~30-tool allowlist. Everything else is reached via the `agent` tool.
    // This is the structural fix that forces delegation — Haiku can't bypass
    // the specialist wrapper if the underlying domain tool isn't visible.
    const baseTools = coordinator ? getOrchestratorTools(client, messages) : toolRegistry.getAnthropicTools()
    const tools = [...baseTools, ...mcpManager.getAnthropicTools()]

    // Compact if needed
    messages = await compactIfNeeded(messages, systemPrompt, anthropic, provider)

    // Run agent loop with streaming
    const { text: fullText, costUsd, toolCallsCount } = await runLoop({
      anthropic,
      provider,
      vertexFallbackAnthropic,
      directAnthropic,
      systemPrompt,
      messages,
      tools,
      client,
      sessionId,
      abortController,
      socket,
      model,
      origin: opts.origin,
      principal: opts.principal,
    })

    // Append assistant message
    const assistantMsg: MessageParam = { role: 'assistant', content: fullText }
    messages.push(assistantMsg)
    await appendMessage(client, sessionId, assistantMsg)

    // Update live session messages + record this turn's cost into the session aggregate
    touchSession(sessionId)
    recordSessionTurn(sessionId, costUsd)

    send(socket, { type: 'done', sessionId, fullText, costUsd })

    // Fire onTurnComplete hook — best-effort observability for cost rollups and audit.
    await fireTurnComplete({
      sessionId,
      client,
      model,
      costUsd,
      toolCallsCount,
      coordinator,
      endedAt: new Date(),
    })
  } catch (error) {
    if (abortController.signal.aborted || isAbortError(error)) {
      send(socket, { type: 'error', message: 'Request interrupted.' })
      return
    }
    throw error
  } finally {
    // Stop the heartbeat and release the lease so another instance can take the
    // session over immediately (TTL is the backstop if the process dies first).
    if (coordTimer) clearInterval(coordTimer)
    if (leaseAcquired && bus) await bus.releaseLease(sessionId, instanceId).catch(() => {})
  }
}

export async function runDirectToolCommand(opts: {
  command: DirectToolCommand
  client: string
  sessionId: string
  socket: MessageSink
  anthropic: Anthropic | AnthropicVertex | null
  provider: ModelProvider
  vertexFallbackAnthropic?: AnthropicVertex | null
  abortSignal: AbortSignal
  origin?: RunOptions['origin']
  principal?: AgentPrincipal
}): Promise<string> {
  const { command, client, sessionId, socket, anthropic, provider, vertexFallbackAnthropic, abortSignal } = opts
  const approval = requireClientToolApprovalIfNeeded(opts.origin, client, command)
  if (!approval.ok) return approval.message

  if (command.tool === 'agent') {
    const descriptionRaw = command.input.description
    const promptRaw = command.input.prompt
    const agentTypeRaw = command.input.agentType
    const confirmedWrite = command.input.confirmedWrite === true
    const description = typeof descriptionRaw === 'string' && descriptionRaw.trim()
      ? descriptionRaw.trim()
      : 'worker'
    const prompt = typeof promptRaw === 'string' ? promptRaw.trim() : ''
    const agentType = normalizeChatAgentType(agentTypeRaw)
    if (!prompt) return 'Agent command requires "prompt" as a non-empty string.'
    if (!anthropic) return 'Agent command unavailable: model client not initialized.'

    if (confirmedWrite) {
      logConfirmedWriteDispatch({ client, description, agentType, source: 'direct_tool_command' })
    }
    send(socket, { type: 'agent_start', description })
    try {
      // Advisory reliability check from recent run history — fails open in 500ms.
      const trajectoryNotice = await getAgentTrajectoryNotice(client, agentType ?? 'general')
      const harnessedAgent = buildHarnessedChatAgent({
        taskId: 'direct-agent-command',
        description,
        prompt,
        agentType,
        confirmedWrite,
        trajectoryNotice: trajectoryNotice ?? undefined,
      })
      const outcome = await runAgent(anthropic, {
        client,
        input: harnessedAgent.input,
        signal: abortSignal,
        provider,
        fallbackAnthropic: vertexFallbackAnthropic ?? undefined,
        fallbackProvider: vertexFallbackAnthropic ? 'vertex' : undefined,
        toolMode: harnessedAgent.toolMode,
        budgetCeilingUsd: harnessedAgent.budgetCeilingUsd,
        principal: opts.principal,
        sessionId,
      })
      send(socket, { type: 'agent_done', description })
      if (outcome.status === 'needs_clarification') {
        return formatClarification(description, outcome.question, outcome.partial_findings)
      }
      return outcome.text
    } catch (err) {
      send(socket, { type: 'agent_done', description })
      console.error('[agent error]', err)
      return 'Agent encountered an error.'
    }
  }

  if (command.tool === 'consult_oracle') {
    if (!anthropic) return 'Oracle command unavailable: model client not initialized.'
    const decisionType = command.input.decision_type
    const question = command.input.question
    const context = command.input.context
    if (decisionType !== 'routing' && decisionType !== 'synthesis' && decisionType !== 'write_confirmation' && decisionType !== 'planning') {
      return 'consult_oracle requires decision_type to be one of: routing, synthesis, write_confirmation, planning.'
    }
    if (typeof question !== 'string' || !question.trim()) return 'consult_oracle requires "question" as a non-empty string.'
    if (typeof context !== 'string' || !context.trim()) return 'consult_oracle requires "context" as a non-empty string.'

    const result = await dispatchOracleConsult({
      args: { decision_type: decisionType, question: question.trim(), context: context.trim() },
      anthropic,
      provider,
      sessionId,
      client,
      signal: abortSignal,
    })
    if (!result.ok) return result.error
    return result.text
  }

  if (command.tool === 'team') {
    const descriptionRaw = command.input.description
    const tasksRaw = command.input.tasks
    const description = typeof descriptionRaw === 'string' && descriptionRaw.trim()
      ? descriptionRaw.trim()
      : 'team'
    if (!Array.isArray(tasksRaw) || tasksRaw.length < 2) {
      return 'Team command requires `tasks` as an array with at least 2 entries. For a single specialist use the `agent` tool instead.'
    }
    if (!anthropic) return 'Team command unavailable: model client not initialized.'

    const taskIds = new Set<string>()
    const taskInputs: { id: string; name: string; agentType: AgentType; prompt: string; dependsOn: string[]; expectedOutput?: string }[] = []
    for (const raw of tasksRaw) {
      if (!raw || typeof raw !== 'object') return 'Each team task must be an object.'
      const t = raw as Record<string, unknown>
      const id = typeof t.id === 'string' ? t.id.trim() : ''
      const name = typeof t.name === 'string' ? t.name.trim() : id
      const taskPrompt = typeof t.prompt === 'string' ? t.prompt.trim() : ''
      const agentTypeRaw = t.agentType
      const agentType = isAgentType(agentTypeRaw) ? agentTypeRaw : undefined
      const expectedOutput = typeof t.expectedOutput === 'string' ? t.expectedOutput : undefined
      const dependsOnRaw = Array.isArray(t.dependsOn) ? t.dependsOn : []
      const dependsOn = dependsOnRaw.filter((d): d is string => typeof d === 'string')

      if (!id) return `Team task is missing "id".`
      if (taskIds.has(id)) return `Duplicate team task id: ${id}.`
      if (!taskPrompt) return `Team task "${id}" requires a non-empty "prompt".`
      if (!agentType) return `Team task "${id}" requires a valid "agentType".`

      taskIds.add(id)
      taskInputs.push({ id, name: name || id, agentType, prompt: taskPrompt, dependsOn, expectedOutput })
    }

    // Validate dependency references
    for (const t of taskInputs) {
      for (const dep of t.dependsOn) {
        if (!taskIds.has(dep)) return `Team task "${t.id}" depends on unknown task "${dep}".`
      }
    }

    send(socket, { type: 'agent_start', description: `Team: ${description} (${taskInputs.length} tasks)` })
    try {
      const team = new Team({
        name: description,
        client,
        principal: opts.principal,
        signal: abortSignal,
        maxConcurrent: TEAM_MAX_CONCURRENT,
        maxApiCalls: TEAM_MAX_API_CALLS,
        provider,
        fallbackAnthropic: vertexFallbackAnthropic ?? undefined,
        fallbackProvider: vertexFallbackAnthropic ? 'vertex' : undefined,
      })
      team.plan(taskInputs)
      const teamResult = await team.run(anthropic, (taskId, taskName, status, agentType, message) => {
        send(socket, { type: 'team_task_status', taskId, taskName, status, agentType, message })
      })
      send(socket, { type: 'agent_done', description: `Team: ${description}` })

      const parts: string[] = [`## Team: ${description}\n`]
      for (const [taskId, taskData] of teamResult.tasks) {
        const icon = taskData.status === 'completed' ? '✓' : '✗'
        parts.push(`### ${icon} ${taskId}\n${taskData.result ?? taskData.error ?? 'No output'}`)
      }
      if (teamResult.aborted) parts.push('\n*Team was aborted before all tasks completed.*')
      parts.push(`\n*${teamResult.apiCallCount} API calls · $${teamResult.costUsd.toFixed(4)}*`)
      return parts.join('\n\n')
    } catch (err) {
      send(socket, { type: 'agent_done', description: `Team: ${description}` })
      console.error('[team error]', err)
      return err instanceof Error ? `Team encountered an error: ${err.message}` : 'Team encountered an error.'
    }
  }

  // Pre-dispatch RBAC gate (direct-tool command path). Mirrors the orchestrator
  // model-tool gate (toolRequiresSuperuser + permissionRequiredForTool) so a
  // __NXFLO_TOOL__ command can't bypass the seat-role checks the chat path
  // enforces. Applied only when a user principal is attached; scheduled/internal
  // runs bypass and rely on their own scoping.
  if (opts.principal) {
    if (toolRequiresSuperuser(command.tool) && !principalIsElevatedSuperuser(opts.principal)) {
      return `Tool "${command.tool}" is restricted to NXFLO operators. Customer workspaces cannot reach production infrastructure.`
    }
    const requiredPermission = permissionRequiredForTool(command.tool)
    if (requiredPermission && !hasWorkspacePermission(opts.principal, requiredPermission)) {
      return `Tool "${command.tool}" requires the "${requiredPermission}" permission. The current seat role does not include it. Ask a workspace owner or admin to perform this action, or use a read-only alternative.`
    }
  }

  send(socket, { type: 'tool_start', name: command.tool })
  try {
    const result = await withRetry(() =>
      toolRegistry.dispatch(command.tool, command.input, { client, signal: abortSignal })
    )
    send(socket, { type: 'tool_done', name: command.tool })
    return result.content
  } catch (err) {
    send(socket, { type: 'tool_done', name: command.tool })
    console.error('[tool error]', command.tool, err)
    return 'Tool encountered an error.'
  }
}

interface PendingSkillInvocation {
  skillId: string
  /** Row id from reserveSkillInvocation. Null when PG disabled — settle is a no-op. */
  invocationId: number | null
  args: Record<string, unknown>
  provenance?: 'builtin' | 'markdown'
  postConditions: PostCondition[]
  startedAt: Date
  startCostUsd: number
  extraCostUsd: number
  turnsUsed: number
  retryCount: number
  successOutcome: string
}

interface SkillVerificationResult {
  retryPrompt?: string
  finalNotice?: string
}

function getPostConditionPgQuery(): PostConditionContext['pgQuery'] | undefined {
  if (!isPostgresStorageEnabled()) return undefined
  return (sql, params) => withDbClient((db) => db.query(sql, params))
}

function skillInvocationCost(skill: PendingSkillInvocation, currentCostUsd: number): number {
  return Math.max(0, currentCostUsd - skill.startCostUsd + skill.extraCostUsd)
}

async function settlePendingSkillInvocations(params: {
  pendingSkills: PendingSkillInvocation[]
  client: string
  sessionId: string
  currentCostUsd: number
}): Promise<SkillVerificationResult> {
  const remaining: PendingSkillInvocation[] = []
  const retryBlocks: string[] = []
  const terminalFailures: string[] = []
  const pgQuery = getPostConditionPgQuery()

  for (const skill of params.pendingSkills) {
    const spentUsd = skillInvocationCost(skill, params.currentCostUsd)
    const results = skill.postConditions.length > 0
      ? await runPostConditions(skill.postConditions, {
        inputs: skill.args,
        client: params.client,
        spentUsd,
        pgQuery,
      })
      : []

    if (results.length === 0 || allPassed(results)) {
      await settleSkillInvocation({
        invocationId: skill.invocationId,
        outcome: skill.successOutcome,
        turnsUsed: skill.turnsUsed + skill.retryCount,
        durationMs: Date.now() - skill.startedAt.getTime(),
        costUsd: spentUsd,
      })
      continue
    }

    const failures = formatFailures(results)
    if (skill.retryCount < 1) {
      skill.retryCount += 1
      remaining.push(skill)
      retryBlocks.push(`Skill "${skill.skillId}" verification failed:\n${failures}`)
      continue
    }

    await settleSkillInvocation({
      invocationId: skill.invocationId,
      outcome: 'verification_failed',
      turnsUsed: skill.turnsUsed + skill.retryCount,
      durationMs: Date.now() - skill.startedAt.getTime(),
      costUsd: spentUsd,
      failureReason: failures,
    })
    terminalFailures.push(`Skill "${skill.skillId}" verification failed after retry:\n${failures}`)
  }

  params.pendingSkills.splice(0, params.pendingSkills.length, ...remaining)
  if (retryBlocks.length > 0) {
    return {
      retryPrompt: [
        'The previous skill work did not pass verification.',
        '',
        retryBlocks.join('\n\n'),
        '',
        'Fix the failing post-conditions, then complete the skill. Do not repeat unrelated work.',
      ].join('\n'),
    }
  }
  if (terminalFailures.length > 0) {
    return { finalNotice: terminalFailures.join('\n\n') }
  }
  return {}
}

/**
 * Append skill-granted tools to the live runLoop tool array. Append-only —
 * never reorders (keeps the cached tool prefix stable) and skips names already
 * present. Resolves through toolRegistry.get() so aliases map to their
 * canonical Anthropic definition. Returns the names actually appended.
 *
 * In the common case this is a no-op: every skill-grantable read tool should
 * already sit in ORCHESTRATOR_DOMAIN_BUNDLES (e.g. the Google Ads read set), so
 * the tools array never mutates mid-message and the prompt cache stays warm.
 * An actual append is a drift signal — a skill grants a tool the orchestrator
 * bundle doesn't carry — so it is logged.
 */
function appendSkillToolsToLoop(tools: Anthropic.Tool[], granted: string[], skillName: string): string[] {
  if (granted.length === 0) return []
  const present = new Set(tools.map((t) => t.name))
  const appended: string[] = []
  for (const name of granted) {
    const def = toolRegistry.get(name)?.toAnthropicTool()
    if (!def || present.has(def.name)) continue
    tools.push(def)
    present.add(def.name)
    appended.push(def.name)
  }
  if (appended.length > 0) {
    console.log(`[skill-tools] ${skillName}: appended ${appended.join(', ')} to the live tool array — not in the orchestrator base tools (bundle drift?)`)
  }
  return appended
}

/**
 * Availability line appended to a skill's tool_result so the model knows what it
 * may now call. Empty when nothing was granted — drop reasons are NOT narrated to
 * the model (`[permission]` / `[superuser]` would leak per-seat RBAC state into
 * the transcript); they go to the server log via logSkillToolGrantDrops.
 */
function formatSkillToolGrantNotice(grant: SkillToolGrant): string {
  if (grant.granted.length === 0) return ''
  return `\n\nSkill tools now available for the rest of this message: ${grant.granted.join(', ')}`
}

/** Server-side record of skill tool grants that did not make it to the loop. */
function logSkillToolGrantDrops(skillName: string, grant: SkillToolGrant): void {
  if (grant.dropped.length === 0) return
  console.warn(`[skill-tools] ${skillName}: not granted ${grant.dropped.map((d) => `${d.name}(${d.reason})`).join(', ')}`)
}

export async function runLoop(opts: {
  anthropic: Anthropic | AnthropicVertex
  provider: ModelProvider
  vertexFallbackAnthropic?: AnthropicVertex | null
  directAnthropic?: Anthropic | null
  systemPrompt: string
  messages: MessageParam[]
  tools: Anthropic.Tool[]
  client: string
  sessionId: string
  abortController: AbortController
  socket: MessageSink
  model: string
  origin?: RunOptions['origin']
  maxTurns?: number
  principal?: AgentPrincipal
}): Promise<{ text: string; costUsd: number; toolCallsCount: number }> {
  const { anthropic, provider, vertexFallbackAnthropic, systemPrompt, messages, tools, client, sessionId, abortController, socket, model } = opts
  let currentMessages = [...messages]
  let accumulatedText = ''
  let turnTotalCostUsd = 0
  let turnCount = 0
  let toolCallsExecuted = 0
  const maxTurns = opts.maxTurns ?? ORCHESTRATOR_MAX_TURNS
  const pendingSkills: PendingSkillInvocation[] = []

  while (true) {
    // Stream the response — timeout per turn + user-abort
    const turnSignal = AbortSignal.any([abortController.signal, AbortSignal.timeout(LIMITS.turnTimeoutMs)])
    let response: TurnResponse
    let turnFullText = ''
    const request = {
      model,
      max_tokens: LIMITS.maxOutputTokens,
      system: buildCachedSystem(systemPrompt),
      messages: currentMessages,
      tools: withCachedToolsBreakpoint(tools),
    }

    try {
      const turnResult = await runMessageTurnWithFallback(
        anthropic,
        request,
        turnSignal,
        (text) => {
          send(socket, { type: 'token', text })
        },
        {
          candidates: modelCandidatesForProvider(provider, model),
          providerLabel: provider,
          shouldTryNext: provider === 'openrouter' ? isProviderFallbackError : isModelNotAvailableError,
        },
      )
      response = turnResult.response
      turnFullText = turnResult.fullText
    } catch (err) {
      if (provider === 'openrouter' && vertexFallbackAnthropic && isProviderFallbackError(err) && !isAbortError(err)) {
        const vertexCandidates = modelCandidatesForProvider('vertex', model)
        if (vertexCandidates.length === 0) throw err

        console.warn(`[openrouter-fallback] primary provider failed; trying Vertex candidates ${vertexCandidates.join(', ')}`)
        const vertexTurnResult = await runMessageTurnWithFallback(
          vertexFallbackAnthropic,
          {
            ...request,
            model: vertexCandidates[0],
          },
          turnSignal,
          (text) => {
            send(socket, { type: 'token', text })
          },
          {
            candidates: vertexCandidates,
            providerLabel: 'vertex-fallback',
            shouldTryNext: isModelNotAvailableError,
          },
        )
        console.warn(`[openrouter-fallback] switched to Vertex model ${vertexTurnResult.response.model}`)
        response = vertexTurnResult.response
        turnFullText = vertexTurnResult.fullText
      } else if (!USE_VERTEX || !isModelNotAvailableError(err) || !opts.directAnthropic) {
        throw err
      } else {
        const directCandidates = dedupe(modelCandidatesForProvider('direct', model))
        if (directCandidates.length === 0) {
          throw err
        }

        const directTurnResult = await runMessageTurnWithFallback(
          opts.directAnthropic,
          {
            ...request,
            model: directCandidates[0],
          },
          turnSignal,
          (text) => {
            send(socket, { type: 'token', text })
          },
          {
            candidates: directCandidates,
            providerLabel: 'direct-fallback',
            shouldTryNext: isModelNotAvailableError,
          },
        )
        console.warn(`[vertex-fallback] switched to direct Anthropic model ${directTurnResult.response.model}`)
        response = directTurnResult.response
        turnFullText = directTurnResult.fullText
      }
    }
    const usage = {
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? undefined,
      cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? undefined,
    }
    const stepCostUsd = computeCost(usage, response.model)
    turnTotalCostUsd += stepCostUsd
    turnCount += 1

    // Persist cost to session JSONL
    await appendCostEntry(sessionId, client, {
      model: response.model,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      costUsd: stepCostUsd,
    })

    accumulatedText += turnFullText

    if (response.stop_reason === 'end_turn') {
      const verification = await settlePendingSkillInvocations({
        pendingSkills,
        client,
        sessionId,
        currentCostUsd: turnTotalCostUsd,
      })
      if (verification.retryPrompt) {
        currentMessages.push({ role: 'assistant', content: response.content as unknown as MessageParam['content'] })
        await appendMessage(client, sessionId, {
          role: 'assistant',
          content: response.content as unknown as MessageParam['content'],
        })
        const retryMsg: MessageParam = { role: 'user', content: verification.retryPrompt }
        currentMessages.push(retryMsg)
        await appendMessage(client, sessionId, retryMsg)
        continue
      }
      if (verification.finalNotice) {
        accumulatedText = [accumulatedText, verification.finalNotice].filter(Boolean).join('\n\n')
      }
      const verified1 = verifyGroundedClaims(accumulatedText, currentMessages)
      if (!verified1.ok && verified1.warning) {
        logGroundClaimViolation({ client, sessionId, violations: verified1.violations, responseLength: accumulatedText.length })
        accumulatedText = `${verified1.warning}\n\n${accumulatedText}`
      }
      return { text: accumulatedText, costUsd: turnTotalCostUsd, toolCallsCount: toolCallsExecuted }
    }

    // Handle tool calls
    const toolUseBlocks: Anthropic.ToolUseBlock[] = []
    for (const block of response.content) {
      const toolUseBlock = block as unknown as Anthropic.ToolUseBlock
      if (toolUseBlock.type === 'tool_use') toolUseBlocks.push(toolUseBlock)
    }
    toolCallsExecuted += toolUseBlocks.length
    if (toolUseBlocks.length === 0) {
      const verification = await settlePendingSkillInvocations({
        pendingSkills,
        client,
        sessionId,
        currentCostUsd: turnTotalCostUsd,
      })
      if (verification.retryPrompt) {
        currentMessages.push({ role: 'assistant', content: response.content as unknown as MessageParam['content'] })
        await appendMessage(client, sessionId, {
          role: 'assistant',
          content: response.content as unknown as MessageParam['content'],
        })
        const retryMsg: MessageParam = { role: 'user', content: verification.retryPrompt }
        currentMessages.push(retryMsg)
        await appendMessage(client, sessionId, retryMsg)
        continue
      }
      if (verification.finalNotice) {
        accumulatedText = [accumulatedText, verification.finalNotice].filter(Boolean).join('\n\n')
      }
      const verified2 = verifyGroundedClaims(accumulatedText, currentMessages)
      if (!verified2.ok && verified2.warning) {
        logGroundClaimViolation({ client, sessionId, violations: verified2.violations, responseLength: accumulatedText.length })
        accumulatedText = `${verified2.warning}\n\n${accumulatedText}`
      }
      return { text: accumulatedText, costUsd: turnTotalCostUsd, toolCallsCount: toolCallsExecuted }
    }

    // Add assistant turn
    const assistantContent = response.content as unknown as MessageParam['content']
    currentMessages.push({ role: 'assistant', content: assistantContent })
    await appendMessage(client, sessionId, { role: 'assistant', content: assistantContent })

    const toolResults = await executeToolBatch<Anthropic.ToolResultBlockParam>({
      toolUses: toolUseBlocks,
      maxParallel: 10,
      isConcurrencySafe: (toolUse) => {
        if (toolUse.name === 'skill') return false // keep team skills serialized; can be expensive
        if (toolUse.name === 'agent') return true
        const input = (toolUse.input && typeof toolUse.input === 'object' && !Array.isArray(toolUse.input))
          ? toolUse.input as Record<string, unknown>
          : {}
        return toolRegistry.isConcurrencySafe(toolUse.name, input)
      },
      execute: async (toolUse): Promise<Anthropic.ToolResultBlockParam> => {
        const gateToolInput = (toolUse.input && typeof toolUse.input === 'object' && !Array.isArray(toolUse.input))
          ? (toolUse.input as Record<string, unknown>)
          : null
        const approvalBlock = blockUnapprovedModelToolIfNeeded(opts.origin, toolUse.name, opts.sessionId, gateToolInput)
        if (approvalBlock) {
          return { type: 'tool_result', tool_use_id: toolUse.id, content: approvalBlock, is_error: true }
        }

        // Pre-tool-call RBAC gate (orchestrator-direct path). Enforced only
        // when a user principal is attached to the turn; scheduled/internal
        // runs bypass this and rely on their own scoping. See rbac.ts:
        // TOOL_PERMISSION_MAP + SUPERUSER_ONLY_TOOLS for the registries.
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
              content: `Tool "${toolUse.name}" requires the "${required}" permission. The current seat role does not include it. Ask a workspace owner or admin to perform this action, or use a read-only alternative.`,
              is_error: true,
            }
          }
        }

        if (toolUse.name === 'agent') {
          const rawInput = toolUse.input as { description?: string; prompt?: string; agentType?: string; confirmedWrite?: boolean } | null
          const desc = rawInput?.description ?? 'worker'
          const prompt = rawInput?.prompt
          const agentTypeRaw = rawInput?.agentType
          const agentType = normalizeChatAgentType(agentTypeRaw)
          const confirmedWrite = rawInput?.confirmedWrite === true
          if (!prompt) {
            return { type: 'tool_result', tool_use_id: toolUse.id, content: 'Agent prompt is required.', is_error: true }
          }
          if (confirmedWrite) {
            logConfirmedWriteDispatch({ client, description: desc, agentType, source: 'tool_use_loop' })
          }
          send(socket, { type: 'agent_start', description: desc })
          try {
            // Advisory reliability check from recent run history — fails open
            // in 500ms; surfaced to BOTH sides (specialist prompt + the
            // orchestrator's tool_result) so the orchestrator can re-route.
            const trajectoryNotice = await getAgentTrajectoryNotice(client, agentType ?? 'general')
            const harnessedAgent = buildHarnessedChatAgent({
              taskId: `agent-tool:${toolUse.id}`,
              description: desc,
              prompt,
              agentType,
              confirmedWrite,
              trajectoryNotice: trajectoryNotice ?? undefined,
            })
            const outcome = await runAgent(anthropic, {
              client,
              input: harnessedAgent.input,
              signal: abortController.signal,
              provider,
              fallbackAnthropic: vertexFallbackAnthropic ?? undefined,
              fallbackProvider: vertexFallbackAnthropic ? 'vertex' : undefined,
              toolMode: harnessedAgent.toolMode,
              budgetCeilingUsd: harnessedAgent.budgetCeilingUsd,
              principal: opts.principal,
              sessionId,
            })
            send(socket, { type: 'agent_done', description: desc })
            const baseContent = outcome.status === 'needs_clarification'
              ? formatClarification(desc, outcome.question, outcome.partial_findings)
              : outcome.text
            const content = trajectoryNotice
              ? `${baseContent}\n\n[router notice] ${trajectoryNotice}`
              : baseContent
            return { type: 'tool_result', tool_use_id: toolUse.id, content }
          } catch (err) {
            send(socket, { type: 'agent_done', description: desc })
            console.error('[agent error]', err)
            return { type: 'tool_result', tool_use_id: toolUse.id, content: 'Agent encountered an error.', is_error: true }
          }
        }

        // ── consult_oracle tool: Opus on-demand for hard decisions ─────
        if (toolUse.name === 'consult_oracle') {
          const rawInput = toolUse.input as {
            decision_type?: string
            question?: string
            context?: string
            intended_specialist?: string
            task_prompt?: string
          } | null
          const decisionType = rawInput?.decision_type
          const question = typeof rawInput?.question === 'string' ? rawInput.question.trim() : ''
          const context = typeof rawInput?.context === 'string' ? rawInput.context.trim() : ''
          const intendedSpecialist = typeof rawInput?.intended_specialist === 'string' && rawInput.intended_specialist.trim()
            ? rawInput.intended_specialist.trim()
            : undefined
          const taskPrompt = typeof rawInput?.task_prompt === 'string' && rawInput.task_prompt.trim()
            ? rawInput.task_prompt.trim()
            : undefined
          if (decisionType !== 'routing' && decisionType !== 'synthesis' && decisionType !== 'write_confirmation' && decisionType !== 'planning') {
            return { type: 'tool_result', tool_use_id: toolUse.id, content: 'decision_type must be one of: routing, synthesis, write_confirmation, planning.', is_error: true }
          }
          if (!question) return { type: 'tool_result', tool_use_id: toolUse.id, content: 'consult_oracle requires "question" as a non-empty string.', is_error: true }
          if (!context) return { type: 'tool_result', tool_use_id: toolUse.id, content: 'consult_oracle requires "context" — the oracle cannot see your session history.', is_error: true }

          const result = await dispatchOracleConsult({
            args: { decision_type: decisionType, question, context, intended_specialist: intendedSpecialist, task_prompt: taskPrompt },
            anthropic,
            provider,
            sessionId,
            client,
            signal: abortController.signal,
          })
          if (!result.ok) {
            return { type: 'tool_result', tool_use_id: toolUse.id, content: result.error, is_error: true }
          }

          // ── HOOK: auto-dispatch the specialist on write_confirmation approval ─
          //
          // When the orchestrator's consult was write_confirmation AND it passed
          // both intended_specialist + task_prompt AND the oracle approved (the
          // runtime recorded a server-side approval), the runtime now fires the
          // agent dispatch automatically. This removes the "orchestrator forgets
          // to call agent after oracle approves" failure mode — the only way to
          // reach this branch is via an oracle-approved write authorization, so
          // the dispatch is mechanical and shouldn't depend on the model's
          // instruction-following.
          //
          // The tool_result returned to the orchestrator includes BOTH the
          // oracle's verdict AND the specialist's execution output, so the
          // orchestrator's next turn just summarizes for the user.
          let combinedText = result.text
          // Validate intended_specialist against the AGENT_TYPE_NAMES enum
          // (via the existing isAgentType helper, reused through
          // normalizeChatAgentType). The LLM controls this string; an
          // unrecognized value would silently fall through to the general
          // agent inside resolveAgent. Guard explicitly at the auto-dispatch
          // boundary so the failure mode is visible.
          const dispatchAgentType = normalizeChatAgentType(intendedSpecialist)
          if (decisionType === 'write_confirmation' && intendedSpecialist && !dispatchAgentType) {
            combinedText = `${result.text}\n\n---\n\n## Auto-dispatch skipped\n\nintended_specialist value "${intendedSpecialist}" is not a recognized agentType. Valid agentTypes: ${AGENT_TYPE_NAMES.join(', ')}. The oracle approval was recorded but no specialist was auto-dispatched; you may call the agent tool manually with a valid agentType (approval is bound to "${intendedSpecialist}" and will not consume on any other agentType — request a fresh consult_oracle with a valid intended_specialist).`
          } else if (decisionType === 'write_confirmation' && dispatchAgentType && taskPrompt && sessionId) {
            // Consume the server-side approval explicitly so the orchestrator
            // can't double-dispatch by calling agent again with the same flag.
            const consumed = consumeOracleWriteApproval(sessionId, dispatchAgentType)
            if (consumed) {
              send(socket, { type: 'agent_start', description: `auto-dispatch: ${dispatchAgentType}` })
              try {
                const harnessedAgent = buildHarnessedChatAgent({
                  taskId: `auto-dispatch:${toolUse.id}`,
                  description: `Oracle-confirmed write: ${dispatchAgentType}`,
                  prompt: taskPrompt,
                  agentType: dispatchAgentType,
                  confirmedWrite: true,
                })
                const outcome = await runAgent(anthropic, {
                  client,
                  input: harnessedAgent.input,
                  signal: abortController.signal,
                  provider,
                  fallbackAnthropic: vertexFallbackAnthropic ?? undefined,
                  fallbackProvider: vertexFallbackAnthropic ? 'vertex' : undefined,
                  toolMode: harnessedAgent.toolMode,
                  budgetCeilingUsd: harnessedAgent.budgetCeilingUsd,
                  principal: opts.principal,
                  sessionId,
                })
                send(socket, { type: 'agent_done', description: `auto-dispatch: ${dispatchAgentType}` })
                const dispatchOutput = outcome.status === 'needs_clarification'
                  ? formatClarification(`auto-dispatch ${dispatchAgentType}`, outcome.question, outcome.partial_findings)
                  : outcome.text
                combinedText = `${result.text}\n\n---\n\n## Auto-dispatched: ${dispatchAgentType}\n\n${dispatchOutput}`
              } catch (err) {
                send(socket, { type: 'agent_done', description: `auto-dispatch: ${dispatchAgentType}` })
                console.error('[auto-dispatch error]', err)
                combinedText = `${result.text}\n\n---\n\n## Auto-dispatch failed for ${dispatchAgentType}\n\n${err instanceof Error ? err.message : String(err)}\n\nThe orchestrator may retry by calling consult_oracle again with the same intended_specialist + task_prompt, or fall back to a manual agent tool call.`
              }
            }
          }
          return { type: 'tool_result', tool_use_id: toolUse.id, content: combinedText }
        }

        // ── Skill tool: resolve inline or team execution ──────────────
        if (toolUse.name === 'skill') {
          const rawInput = toolUse.input as { name?: string; args?: Record<string, unknown> } | null
          const skillName = typeof rawInput?.name === 'string' ? rawInput.name.trim() : ''
          if (!skillName) {
            return { type: 'tool_result', tool_use_id: toolUse.id, content: 'Skill name is required.', is_error: true }
          }
          const skillArgs = (rawInput?.args && typeof rawInput.args === 'object' && !Array.isArray(rawInput.args))
            ? rawInput.args
            : {}
          const skillStartedAt = new Date()
          const skillStartCostUsd = turnTotalCostUsd
          // Hoisted so the catch block can settle the reserved row. Starts
          // null — unknown-skill path throws before reserve, leaving it null
          // (settle is a no-op on null invocationId, which is what we want).
          let invocationId: number | null = null
          try {
            // Unknown skill is a hard error BEFORE the tier check — the check
            // would insert a phantom row for a skill that can't run.
            const skillDefinition = skillRegistry.get(skillName)
            if (!skillDefinition) throw new Error(`Unknown skill: ${skillName}`)

            // Atomic tier policy check + slot reservation. Observes only when
            // NXFLO_TIER_POLICY_LOG=1. On deny: returns a 429-like tool_result
            // only when NXFLO_TIER_ENFORCEMENT=1. Fails open on any error.
            // The reserve returns an invocationId we must settle in every
            // code path below — even on skill failure — so the row reflects
            // reality. Deny paths also insert a phantom 'observed_deny' row.
            const reservation = await reserveSkillInvocation({
              workspaceToken: client,
              modelName: model,
              skillId: skillName,
              sessionId,
              provenance: skillDefinition.provenance,
            })
            if (!reservation.allowed && isTierEnforcementEnabled()) {
              const msg = reservation.upgrade_hint
                ? `${reservation.reason}\n\n${reservation.upgrade_hint}`
                : reservation.reason
              return {
                type: 'tool_result',
                tool_use_id: toolUse.id,
                content: `Tier policy denied skill "${skillName}" (${reservation.code}): ${msg}`,
                is_error: true,
              }
            }
            // Both branches of the reservation outcome carry an invocationId
            // now: allowed = reserved slot id; denied = phantom observed_deny
            // row id (when enforcement is off and the skill still runs).
            // settleSkillInvocation preserves outcome='observed_deny' via CASE,
            // so the deny-rate signal coexists with real execution data on
            // the same row.
            invocationId = reservation.invocationId

            const result = await skillRegistry.resolve(skillName, skillArgs, client)
            // Skill-declared tool grants (Phase 3 read-diagnostics parity). The
            // frontmatter `tools:` list is already narrowed at boot to known +
            // read-only names; re-filter here against the live principal so
            // RBAC/superuser scoping applies, then append newly-granted tools to
            // this runLoop's live `tools` array. runLoop rebuilds request.tools
            // from that array every iteration, so the grant is visible from the
            // next model step for the rest of this message only.
            const skillDeclaredTools = skillDefinition.tools ?? []
            const skillToolGrant: SkillToolGrant = skillDeclaredTools.length > 0
              ? filterSkillGrantedTools(skillDeclaredTools, toolRegistry, opts.principal)
              : { granted: [], dropped: [] }
            logSkillToolGrantDrops(skillName, skillToolGrant)
            appendSkillToolsToLoop(tools, skillToolGrant.granted, skillName)
            const skillToolNotice = formatSkillToolGrantNotice(skillToolGrant)
            if (result.mode === 'inline') {
              pendingSkills.push({
                skillId: skillName,
                invocationId,
                args: skillArgs,
                provenance: skillDefinition.provenance,
                postConditions: skillDefinition.postConditions ?? [],
                startedAt: skillStartedAt,
                startCostUsd: skillStartCostUsd,
                extraCostUsd: 0,
                turnsUsed: 1,
                retryCount: 0,
                successOutcome: 'success',
              })
              return { type: 'tool_result', tool_use_id: toolUse.id, content: `${result.prompt}${skillToolNotice}` }
            }
            // Team mode: run the full team orchestration. Team/TaskInput carry no
            // extra-allowed-tools plumbing, so skill tool grants reach the
            // orchestrator (above) only — team sub-agents keep their own tool mode.
            // (No per-task grant plumbing exists yet; nothing to log here.)
            send(socket, { type: 'agent_start', description: `Team: ${skillName} (${result.tasks.length} tasks)` })
            const team = new Team({
              name: skillName,
              client,
              principal: opts.principal,
              signal: abortController.signal,
              maxConcurrent: TEAM_MAX_CONCURRENT,
              maxApiCalls: TEAM_MAX_API_CALLS,
              provider,
              fallbackAnthropic: vertexFallbackAnthropic ?? undefined,
              fallbackProvider: vertexFallbackAnthropic ? 'vertex' : undefined,
            })
            team.plan(result.tasks)
            const teamResult = await team.run(anthropic, (taskId, taskName, status, agentType, message) => {
              send(socket, { type: 'team_task_status', taskId, taskName, status, agentType, message })
            })
            send(socket, { type: 'agent_done', description: `Team: ${skillName}` })
            // Compile results
            const parts: string[] = [`## Team: ${skillName}\n`]
            for (const [taskId, taskData] of teamResult.tasks) {
              const icon = taskData.status === 'completed' ? '✓' : '✗'
              parts.push(`### ${icon} ${taskId}\n${taskData.result ?? taskData.error ?? 'No output'}`)
            }
            if (teamResult.aborted) parts.push('\n*Team was aborted before all tasks completed.*')
            parts.push(`\n*${teamResult.apiCallCount} API calls*`)
            pendingSkills.push({
              skillId: skillName,
              invocationId,
              args: skillArgs,
              provenance: skillDefinition.provenance,
              postConditions: skillDefinition.postConditions ?? [],
              startedAt: skillStartedAt,
              startCostUsd: skillStartCostUsd,
              extraCostUsd: teamResult.costUsd,
              turnsUsed: teamResult.apiCallCount,
              retryCount: 0,
              successOutcome: teamResult.aborted ? 'aborted' : 'success',
            })
            return { type: 'tool_result', tool_use_id: toolUse.id, content: `${parts.join('\n\n')}${skillToolNotice}` }
          } catch (err) {
            console.error('[skill error]', skillName, err)
            // Settlement here is best-effort: the reservation may not exist
            // (unknown-skill branch threw before reserve). settleSkillInvocation
            // is a no-op when invocationId is null, so this is safe either way.
            await settleSkillInvocation({
              invocationId,
              outcome: 'error',
              turnsUsed: 0,
              durationMs: Date.now() - skillStartedAt.getTime(),
              costUsd: Math.max(0, turnTotalCostUsd - skillStartCostUsd),
              failureReason: err instanceof Error ? err.message : String(err),
            })
            return { type: 'tool_result', tool_use_id: toolUse.id, content: `Skill error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
          }
        }

        // ── MCP tool dispatch ─────────────────────────────────────────
        const mcpManager = getMcpManager()
        if (mcpManager.isMcpTool(toolUse.name)) {
          send(socket, { type: 'tool_start', name: toolUse.name })
          try {
            const input = (toolUse.input && typeof toolUse.input === 'object' && !Array.isArray(toolUse.input))
              ? toolUse.input as Record<string, unknown>
              : {}
            const result = await mcpManager.dispatch(toolUse.name, input, { client })
            send(socket, { type: 'tool_done', name: toolUse.name })
            return {
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content: result.content,
              ...(result.ok ? {} : { is_error: true }),
            }
          } catch (err) {
            send(socket, { type: 'tool_done', name: toolUse.name })
            console.error('[mcp tool error]', toolUse.name, err)
            return { type: 'tool_result', tool_use_id: toolUse.id, content: 'MCP tool encountered an error.', is_error: true }
          }
        }

        // ── Regular tool dispatch ─────────────────────────────────────
        send(socket, { type: 'tool_start', name: toolUse.name })
        try {
          const input = (toolUse.input && typeof toolUse.input === 'object' && !Array.isArray(toolUse.input))
            ? toolUse.input as Record<string, unknown>
            : {}
          const result = await withRetry(() =>
            toolRegistry.dispatch(toolUse.name, input, { client, signal: abortController.signal })
          )
          send(socket, { type: 'tool_done', name: toolUse.name })
          return {
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: result.content,
            ...(result.ok ? {} : { is_error: true }),
          }
        } catch (err) {
          send(socket, { type: 'tool_done', name: toolUse.name })
          console.error('[tool error]', toolUse.name, err)
          return { type: 'tool_result', tool_use_id: toolUse.id, content: 'Tool encountered an error.', is_error: true }
        }
      },
    })

    const toolResultMsg: MessageParam = { role: 'user', content: toolResults as MessageParam['content'] }
    currentMessages.push(toolResultMsg)
    await appendMessage(client, sessionId, toolResultMsg)

    if (turnCount >= maxTurns) {
      const note = buildLoopGuardRecoveryNote({
        sessionId,
        turnCount,
        maxTurns,
        costUsd: turnTotalCostUsd,
        messages: currentMessages,
      })
      await saveLoopGuardRecovery(client, note)
      return {
        text: [accumulatedText.trim(), note.userMessage].filter(Boolean).join('\n\n'),
        costUsd: turnTotalCostUsd,
        toolCallsCount: toolCallsExecuted,
      }
    }
  }
}
