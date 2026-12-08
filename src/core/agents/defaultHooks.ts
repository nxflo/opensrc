/**
 * defaultHooks.ts — built-in lifecycle hooks that persist agent activity and
 * write session reviews + memory summaries to the per-client filesystem.
 *
 * Wiring:
 *   import { registerDefaultAgentHooks } from './defaultHooks.js'
 *   registerDefaultAgentHooks()  // called once at daemon boot
 *
 * Storage layout (per client):
 *   ~/.nxflo/clients/<client>/_activity/agents.jsonl     ← one line per specialist invocation
 *   ~/.nxflo/clients/<client>/_activity/turns.jsonl      ← one line per main chat turn
 *   ~/.nxflo/clients/<client>/session-reviews/<id>.md    ← per-session markdown review
 *   ~/.nxflo/clients/<client>/memory/sessions.md         ← append-only session ledger
 *
 * All file ops are fire-and-forget. Errors are swallowed by the hook registry
 * (see hooks.ts runHook wrapper) so a busted filesystem never breaks chat.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import {
  registerAgentHook,
  type AgentCompleteEvent,
  type SessionEndEvent,
  type TurnCompleteEvent,
} from './hooks.js'
import {
  completeAgentInvocation,
  hashPrompt,
  startAgentInvocation,
  type AgentInvocationStatus,
} from '../storage/postgres/agentInvocations.js'

function clientDir(client: string): string {
  return join(getNxfloHomeDir(), 'clients', client)
}

async function appendLine(filePath: string, line: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  await appendFile(filePath, line.endsWith('\n') ? line : `${line}\n`, 'utf-8')
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

// ── Hook 1: agent activity log (per-client JSONL) ────────────────────────────

async function appendAgentActivity(event: AgentCompleteEvent): Promise<void> {
  const filePath = join(clientDir(event.client), '_activity', 'agents.jsonl')
  const record = {
    ts: event.endedAt.toISOString(),
    started_at: event.startedAt.toISOString(),
    agent_type: event.agentType,
    description: event.description,
    status: event.status,
    cost_usd: Number(event.costUsd.toFixed(6)),
    turns_used: event.turnsUsed,
    duration_ms: event.endedAt.getTime() - event.startedAt.getTime(),
  }
  await appendLine(filePath, JSON.stringify(record))
}

// ── Hook 2: turn cost log (per-client JSONL) ─────────────────────────────────

async function appendTurnActivity(event: TurnCompleteEvent): Promise<void> {
  const filePath = join(clientDir(event.client), '_activity', 'turns.jsonl')
  const record = {
    ts: event.endedAt.toISOString(),
    session_id: event.sessionId,
    model: event.model,
    cost_usd: Number(event.costUsd.toFixed(6)),
    tool_calls: event.toolCallsCount,
    coordinator: event.coordinator,
  }
  await appendLine(filePath, JSON.stringify(record))
}

// ── Hook 3 (was 4): persist invocation to nxflo_agent_invocations ────────────

/**
 * Mirrors every onAgentComplete event into the durable
 * nxflo_agent_invocations table so the orchestrator gains cross-session
 * memory of past specialist findings and operators can audit
 * confirmedWrite usage + roll up cost by agent_type. See
 * src/core/storage/postgres/agentInvocations.ts for query helpers.
 *
 * session_id is threaded from runAgent's opts (chat dispatch paths pass it)
 * so invocation rows join to sessions — and through them to
 * nxflo_agent_feedback. workflow_run_id / parent_id remain unthreaded
 * (runAgent doesn't know those callers yet).
 */
async function persistAgentInvocation(event: AgentCompleteEvent): Promise<void> {
  const status: AgentInvocationStatus = event.status
  // Prompt hash is for cross-session recall — we don't have the actual prompt
  // here (privacy + size), but we have the description which is the next-best
  // dedupe key. Future PR: thread the prompt through the event so
  // findRecentFinding works on actual prompt similarity.
  const promptDigest = hashPrompt(event.description)
  const id = await startAgentInvocation({
    workspaceId: event.client,
    sessionId: event.sessionId,
    kind: 'agent',
    agentType: event.agentType,
    description: event.description,
    prompt: event.description,
    startedAt: event.startedAt,
  })
  await completeAgentInvocation({
    id,
    status,
    turnsUsed: event.turnsUsed,
    costUsd: event.costUsd,
    outcomeText: event.outcomeText,
    outcomeData: { promptHash: promptDigest },
    endedAt: event.endedAt,
  })
}

// ── Hook 4: session review writer + memory ledger append ─────────────────────

async function writeSessionReview(event: SessionEndEvent): Promise<void> {
  const reviewPath = join(clientDir(event.client), 'session-reviews', `${event.sessionId}.md`)
  const ledgerPath = join(clientDir(event.client), 'memory', 'sessions.md')

  const started = new Date(event.endedAt.getTime() - event.durationMs)
  const review = [
    `# Session ${event.sessionId}`,
    '',
    `- Client: ${event.client}`,
    `- Started: ${started.toISOString()}`,
    `- Ended:   ${event.endedAt.toISOString()} (${event.reason}, ${formatDuration(event.durationMs)})`,
    `- Turns:   ${event.turnCount}`,
    `- Total cost: $${event.totalCostUsd.toFixed(4)}`,
    '',
    `_Generated by default session-review hook. See ~/.nxflo/clients/${event.client}/_activity/ for per-turn + per-agent JSONL._`,
    '',
  ].join('\n')

  await mkdir(dirname(reviewPath), { recursive: true })
  await appendFile(reviewPath, review, 'utf-8')

  // Append a single-line ledger entry to client memory so the orchestrator can
  // recall past sessions in future turns via the existing memory load path.
  const dateOnly = event.endedAt.toISOString().slice(0, 10)
  const ledgerLine = `- ${dateOnly} \`${event.sessionId}\`: ${event.turnCount} turns · $${event.totalCostUsd.toFixed(4)} · ${formatDuration(event.durationMs)} · ${event.reason}`
  await appendLine(ledgerPath, ledgerLine)
}

// ── Registration ─────────────────────────────────────────────────────────────

let registered = false

/**
 * Register the three default agent lifecycle hooks. Idempotent — calling
 * twice is a no-op so daemon hot-reload doesn't double-register.
 */
export function registerDefaultAgentHooks(): void {
  if (registered) return
  registered = true

  registerAgentHook({
    name: 'agent-activity-log',
    onAgentComplete: appendAgentActivity,
  })

  registerAgentHook({
    name: 'agent-invocations-persist',
    onAgentComplete: persistAgentInvocation,
  })

  registerAgentHook({
    name: 'turn-cost-log',
    onTurnComplete: appendTurnActivity,
  })

  registerAgentHook({
    name: 'session-review-writer',
    onSessionEnd: writeSessionReview,
  })
}

/** Test-only. */
export function resetDefaultAgentHooksRegistered(): void {
  registered = false
}
