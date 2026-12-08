/**
 * hooks.ts — agent lifecycle hook registry.
 *
 * Three fire points carried in the harness:
 *   - onAgentComplete: a sub-agent (specialist) finished a runAgent invocation
 *   - onTurnComplete:  the main chat loop finished one model turn (runAgentTurn)
 *   - onSessionEnd:    a chat session is being closed (disconnect / idle / explicit)
 *
 * Hooks are best-effort: any hook that throws or rejects is logged and swallowed,
 * never interrupts the harness path. Hooks run sequentially per event in
 * registration order, so a hook that needs to read the result of an earlier
 * hook can rely on the prior hook having executed.
 *
 * Consumers:
 *   - PR 1d will register default self-review hooks that append to client memory.
 *   - PR 4 will register a persistence hook that writes to nxflo_agent_invocations.
 *   - PR 5 will register an audit hook for confirmedWrite tracking.
 *
 * Test code calls clearAgentHooks() between runs.
 */
import type { AgentType } from './types.js'

export interface AgentCompleteEvent {
  /** Specialist agentType the sub-agent ran as. */
  agentType: AgentType
  /** Human-readable description that came in with the agent-tool call. */
  description: string
  /** Chat session that dispatched this sub-agent, when known. Threads through
   *  to nxflo_agent_invocations.session_id so invocations join to sessions
   *  (and to nxflo_agent_feedback). Absent for non-session callers. */
  sessionId?: string
  /** Terminal status. */
  status: 'final' | 'needs_clarification' | 'failed' | 'budget_exceeded'
  /** Final assistant text or clarification question. */
  outcomeText: string
  /** Cost in USD across the sub-agent's turns. */
  costUsd: number
  /** Number of model turns consumed. */
  turnsUsed: number
  /** Workspace identifier. */
  client: string
  /** When the agent started. */
  startedAt: Date
  /** When the agent terminated. */
  endedAt: Date
}

export interface TurnCompleteEvent {
  /** Session that owns this turn. */
  sessionId: string
  /** Workspace identifier. */
  client: string
  /** Model slug that handled the turn. */
  model: string
  /** Cost for this turn alone. */
  costUsd: number
  /** Number of tool calls executed during the turn. */
  toolCallsCount: number
  /** Whether `coordinator: true` (orchestrator turn) or false (legacy/internal). */
  coordinator: boolean
  /** When the turn ended. */
  endedAt: Date
}

export interface SessionEndEvent {
  /** Session that just closed. */
  sessionId: string
  /** Workspace identifier. */
  client: string
  /** Cumulative session cost across all turns. */
  totalCostUsd: number
  /** Session lifetime in milliseconds. */
  durationMs: number
  /** Number of model turns in the session. */
  turnCount: number
  /** Why the session ended. */
  reason: 'disconnect' | 'idle' | 'explicit_close' | 'interrupted'
  /** When the session ended. */
  endedAt: Date
}

export interface AgentHook {
  /** Identifier used for logging hook errors. */
  name: string
  onAgentComplete?: (event: AgentCompleteEvent) => void | Promise<void>
  onTurnComplete?: (event: TurnCompleteEvent) => void | Promise<void>
  onSessionEnd?: (event: SessionEndEvent) => void | Promise<void>
}

const hooks: AgentHook[] = []

/**
 * Register a hook. Returns a deregistration function.
 * Idempotent if the same hook reference is passed twice.
 */
export function registerAgentHook(hook: AgentHook): () => void {
  if (!hooks.includes(hook)) hooks.push(hook)
  return () => {
    const index = hooks.indexOf(hook)
    if (index >= 0) hooks.splice(index, 1)
  }
}

/** Test-only — clear all registered hooks. */
export function clearAgentHooks(): void {
  hooks.length = 0
}

/** Test-only — list registered hooks. */
export function listAgentHooks(): readonly AgentHook[] {
  return hooks.slice()
}

async function runHook<E>(
  hook: AgentHook,
  handler: ((event: E) => void | Promise<void>) | undefined,
  event: E,
  eventName: string,
): Promise<void> {
  if (!handler) return
  try {
    await handler(event)
  } catch (err) {
    console.warn(`[agent-hook:${hook.name}] ${eventName} handler error:`, err instanceof Error ? err.message : String(err))
  }
}

export async function fireAgentComplete(event: AgentCompleteEvent): Promise<void> {
  for (const hook of hooks) {
    await runHook(hook, hook.onAgentComplete, event, 'onAgentComplete')
  }
}

export async function fireTurnComplete(event: TurnCompleteEvent): Promise<void> {
  for (const hook of hooks) {
    await runHook(hook, hook.onTurnComplete, event, 'onTurnComplete')
  }
}

export async function fireSessionEnd(event: SessionEndEvent): Promise<void> {
  for (const hook of hooks) {
    await runHook(hook, hook.onSessionEnd, event, 'onSessionEnd')
  }
}
