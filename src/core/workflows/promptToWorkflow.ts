/**
 * promptToWorkflow.ts — turn a plain-English request into a runnable workflow.
 *
 * Two generation modes, both READ-ONLY end to end:
 *
 *  - single-agent (default, always available): extract one intent → a trigger
 *    plus a single read-only agent_call. Always policy-safe; covers most asks.
 *
 *  - multi-step (gated by NXFLO_NL_MULTI_NODE_WORKFLOWS): the model plans a
 *    SHORT pipeline of read-only steps (agent / tool / filter), optionally
 *    ending in a single branch (if/else) whose two paths are short read-only
 *    chains. Steps reference each other's outputs via {{$stepId.field}}.
 *    Safety is layered:
 *      1. the model only ever sees the read-risk subset of the tool catalog
 *         (passed in as `readSafeTools`);
 *      2. `coercePlan` DROPS any step naming a tool outside that set, caps the
 *         shape (≤6 top-level steps, ≤4 per branch path, branches not nested);
 *      3. the caller (routes/workflows.ts) runs the result through
 *         `buildPolicyValidatedWorkflow` — the authoritative server-side gate
 *         that rejects any workspace_write / external_write / destructive node.
 *    If the plan can't be coerced, we fall back to single-agent generation on
 *    the same model response (no second call).
 *
 * We deliberately do NOT let the model emit arbitrary DAGs or write nodes here —
 * that is the manual builder's job, where every node is policy-checked
 * individually. This keeps the NL surface a small, easy-to-validate shape.
 *
 * `coercePlan` and the two `build*Workflow` helpers are pure (no LLM) and are
 * the unit-test surface.
 */
import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import type AnthropicVertex from '@anthropic-ai/vertex-sdk'
import { MODELS, LIMITS } from '../../shared/config/constants.js'
import { AGENT_TYPE_NAMES, type AgentType } from '../agents/types.js'
import type { ModelProvider } from '../agents/runner.js'
import {
  callWithModelFallback,
  getDirectAnthropicModelCandidates,
  getOpenRouterModelCandidates,
  getVertexModelCandidates,
} from '../../shared/modelRouting.js'
import type { Workflow, WorkflowEdge, WorkflowNode } from './types.js'

const DEFAULT_BUDGET_USD = 0.25
const MAX_STEPS = 6
const MAX_BRANCH_PATH_STEPS = 4

export interface PromptToWorkflowResult {
  workflow: Workflow
  summary: string
}

/** A read-only tool the multi-step planner is allowed to use. */
export interface ReadSafeTool {
  name: string
  description: string
  inputs?: string[]
}

interface ExtractedIntent {
  name: string
  description: string
  trigger: 'manual' | 'schedule'
  cron: string | null
  agentType: AgentType
  prompt: string
  summary: string
}

type PlanStepKind = 'agent' | 'tool' | 'filter' | 'branch'

interface PlanStep {
  id: string
  kind: PlanStepKind
  // agent
  agentType?: AgentType
  prompt?: string
  description?: string
  // tool
  tool?: string
  input?: Record<string, unknown>
  // filter / branch
  expression?: string
  // branch (leaf steps only — no nested branches)
  then?: PlanStep[]
  else?: PlanStep[]
}

interface WorkflowPlan {
  name: string
  description: string
  trigger: 'manual' | 'schedule'
  cron: string | null
  summary: string
  steps: PlanStep[]
}

// ---- system prompts --------------------------------------------------------

function buildSystemPrompt(): string {
  return [
    'You convert a plain-English request into a single read-only automation spec.',
    'Return ONLY a JSON object, no prose, with these fields:',
    '- name: short title for the workflow (<= 60 chars)',
    '- description: one sentence describing what it does',
    "- trigger: 'manual' (run on demand / once) or 'schedule' (recurring)",
    "- cron: a 5-field cron expression if trigger is 'schedule' (e.g. '0 9 * * *' for 9am daily), else null",
    `- agentType: the best specialist for the task, one of: ${AGENT_TYPE_NAMES.join(', ')}`,
    '- prompt: the imperative instruction the agent should run each time (self-contained)',
    '- summary: one friendly sentence telling the user what you set up',
    '',
    'Rules:',
    '- The agent runs READ-ONLY (no sends, writes, or deletes). Phrase the prompt as analysis/summary/research/draft-for-review only.',
    "- If the request implies recurrence (daily, weekly, every morning), use trigger 'schedule' with a matching cron. Otherwise 'manual'.",
    '- Pick agentType by fit: researcher for research, analyst for diagnosis/metrics, revops_analyst for pipeline/CRM, copywriter for copy drafts, media_buyer for paid, seo_specialist for SEO, lifecycle_manager for email/CRM lifecycle. Default researcher.',
  ].join('\n')
}

function buildMultiStepSystemPrompt(tools: ReadSafeTool[]): string {
  const toolLines = tools.map((t) => {
    const desc = t.description.length > 110 ? `${t.description.slice(0, 107)}...` : t.description
    const inputs = t.inputs && t.inputs.length ? ` (inputs: ${t.inputs.slice(0, 8).join(', ')})` : ''
    return `- ${t.name} — ${desc}${inputs}`
  })
  return [
    'You convert a plain-English request into a SHORT read-only automation pipeline.',
    'Return ONLY a JSON object (no prose) with these fields:',
    '- name: short title (<= 60 chars)',
    '- description: one sentence describing what it does',
    "- trigger: 'manual' (run on demand) or 'schedule' (recurring)",
    "- cron: a 5-field cron expression if trigger is 'schedule' (e.g. '0 9 * * *'), else null",
    '- summary: one friendly sentence telling the user what you set up',
    '- steps: an ORDERED array of 1 to 6 steps. Each step runs after the previous one and may reference earlier outputs.',
    '',
    'Each step is exactly one of:',
    '- { "id": "s1", "kind": "agent", "agentType": "<one of the types below>", "prompt": "<instruction>", "description": "<short label>" }',
    '- { "id": "s2", "kind": "tool", "tool": "<exact name from the read-only tool list>", "input": { ...best-effort args, {} is fine } }',
    '- { "id": "s3", "kind": "filter", "expression": "<expression; truthy continues, falsy stops the run early>" }',
    '- { "id": "s4", "kind": "branch", "expression": "<condition>", "then": [ ...steps... ], "else": [ ...steps... ] }',
    '',
    "Reference an earlier step's output in any later prompt / input / expression with {{$<id>.<field>}}:",
    '  - agent step output text:   {{$s1.text}}',
    '  - tool step output content: {{$s2.content}}',
    '',
    'Rules:',
    '- READ-ONLY ONLY. No sends, posts, writes, or deletes. Use ONLY tools from the list below; never invent tool names.',
    '- Prefer 2 to 4 focused steps: typically a tool step to fetch data, then an agent step to analyze/summarize it.',
    '- Use a filter step only to stop early when there is nothing to act on.',
    '- A branch sends the run down "then" when its expression is truthy, else "else". A branch MUST be the LAST step — put all follow-up work inside its then/else. then/else hold agent/tool/filter steps only (no nested branches), max 4 each.',
    '- ALWAYS end each executed path with an agent step that produces the human-readable result.',
    '- If the request is simple, a single agent step is fine.',
    "- If the request implies recurrence (daily, every morning), use trigger 'schedule' with a matching cron.",
    '',
    `Agent types: ${AGENT_TYPE_NAMES.join(', ')}`,
    '',
    'Available read-only tools (name — description):',
    ...(toolLines.length ? toolLines : ['(none available — use agent steps only)']),
  ].join('\n')
}

// ---- parsing ---------------------------------------------------------------

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    return JSON.parse(candidate.slice(start, end + 1))
  } catch {
    return null
  }
}

function coerceIntent(raw: unknown): ExtractedIntent | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 80) : null
  const prompt = typeof o.prompt === 'string' && o.prompt.trim() ? o.prompt.trim() : null
  if (!name || !prompt) return null
  const agentTypeRaw = typeof o.agentType === 'string' ? o.agentType.trim() : ''
  const agentType: AgentType = (AGENT_TYPE_NAMES as readonly string[]).includes(agentTypeRaw)
    ? agentTypeRaw as AgentType
    : 'researcher'
  const trigger = o.trigger === 'schedule' ? 'schedule' : 'manual'
  const cron = trigger === 'schedule' && typeof o.cron === 'string' && o.cron.trim() ? o.cron.trim() : null
  return {
    name,
    description: typeof o.description === 'string' ? o.description.trim() : name,
    trigger,
    cron,
    agentType,
    prompt,
    summary: typeof o.summary === 'string' && o.summary.trim() ? o.summary.trim() : `Set up "${name}".`,
  }
}

function sanitizeStepId(raw: unknown, index: number, used: Set<string>): string {
  let id = typeof raw === 'string' ? raw.trim().replace(/[^a-zA-Z0-9_]/g, '') : ''
  if (!id) id = `s${index + 1}`
  let unique = id
  let n = 2
  while (used.has(unique)) unique = `${id}_${n++}`
  used.add(unique)
  return unique
}

// Coerce one agent / tool / filter step (NOT branch). Returns null if invalid
// or — for a tool — if the tool is not in the read-safe set (first defense).
function coerceLeafStep(rs: unknown, index: number, used: Set<string>, readSafeToolNames: Set<string>, fallbackName: string): PlanStep | null {
  if (!rs || typeof rs !== 'object') return null
  const s = rs as Record<string, unknown>
  const kind = s.kind
  if (kind === 'agent') {
    const prompt = typeof s.prompt === 'string' && s.prompt.trim() ? s.prompt.trim() : null
    if (!prompt) return null
    const atRaw = typeof s.agentType === 'string' ? s.agentType.trim() : ''
    const agentType: AgentType = (AGENT_TYPE_NAMES as readonly string[]).includes(atRaw) ? atRaw as AgentType : 'researcher'
    const description = typeof s.description === 'string' && s.description.trim() ? s.description.trim().slice(0, 80) : fallbackName
    return { id: sanitizeStepId(s.id, index, used), kind: 'agent', agentType, prompt, description }
  }
  if (kind === 'tool') {
    const tool = typeof s.tool === 'string' ? s.tool.trim() : ''
    if (!tool || !readSafeToolNames.has(tool)) return null // drop unknown / non-read tools
    const input = s.input && typeof s.input === 'object' && !Array.isArray(s.input) ? s.input as Record<string, unknown> : {}
    return { id: sanitizeStepId(s.id, index, used), kind: 'tool', tool, input }
  }
  if (kind === 'filter') {
    const expression = typeof s.expression === 'string' && s.expression.trim() ? s.expression.trim() : null
    if (!expression) return null
    return { id: sanitizeStepId(s.id, index, used), kind: 'filter', expression }
  }
  return null
}

function coerceBranchPath(raw: unknown, used: Set<string>, readSafeToolNames: Set<string>, fallbackName: string): PlanStep[] {
  const arr = Array.isArray(raw) ? raw : []
  const out: PlanStep[] = []
  for (let j = 0; j < arr.length && out.length < MAX_BRANCH_PATH_STEPS; j++) {
    const leaf = coerceLeafStep(arr[j], j, used, readSafeToolNames, fallbackName)
    if (leaf) out.push(leaf)
  }
  return out
}

/**
 * Validate + normalize a model-emitted plan. Returns null if no usable step
 * survives (the caller falls back to single-agent). Tool steps whose tool is
 * not in `readSafeToolNames` are dropped. Step ids the model wrote are
 * preserved (sanitized + de-duped) so {{$id.field}} references stay intact.
 * A branch is accepted only when it has an expression and at least one usable
 * step in then/else; it is treated as terminal by the builder.
 */
export function coercePlan(raw: unknown, readSafeToolNames: Set<string>): WorkflowPlan | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 80) : null
  if (!name) return null
  const trigger = o.trigger === 'schedule' ? 'schedule' : 'manual'
  const cron = trigger === 'schedule' && typeof o.cron === 'string' && o.cron.trim() ? o.cron.trim() : null
  const rawSteps = Array.isArray(o.steps) ? o.steps : []

  const steps: PlanStep[] = []
  const usedIds = new Set<string>()
  for (let i = 0; i < rawSteps.length; i++) {
    if (steps.length >= MAX_STEPS) break
    const rs = rawSteps[i]
    if (!rs || typeof rs !== 'object') continue
    const s = rs as Record<string, unknown>
    if (s.kind === 'branch') {
      const expression = typeof s.expression === 'string' && s.expression.trim() ? s.expression.trim() : null
      if (!expression) continue
      const branchId = sanitizeStepId(s.id, i, usedIds)
      const thenSteps = coerceBranchPath(s.then, usedIds, readSafeToolNames, name)
      const elseSteps = coerceBranchPath(s.else, usedIds, readSafeToolNames, name)
      if (thenSteps.length === 0 && elseSteps.length === 0) continue // pointless branch
      steps.push({ id: branchId, kind: 'branch', expression, then: thenSteps, else: elseSteps })
      continue
    }
    const leaf = coerceLeafStep(s, i, usedIds, readSafeToolNames, name)
    if (leaf) steps.push(leaf)
  }
  if (steps.length === 0) return null

  return {
    name,
    description: typeof o.description === 'string' ? o.description.trim() : name,
    trigger,
    cron,
    summary: typeof o.summary === 'string' && o.summary.trim() ? o.summary.trim() : `Set up "${name}".`,
    steps,
  }
}

// ---- builders (pure) -------------------------------------------------------

function triggerNodeFor(trigger: 'manual' | 'schedule', cron: string | null): WorkflowNode {
  return trigger === 'schedule'
    ? { id: 'trigger', type: 'schedule_trigger', position: { x: 160, y: 80 }, data: { cron: cron ?? '0 9 * * *' } }
    : { id: 'trigger', type: 'manual_trigger', position: { x: 160, y: 80 }, data: {} }
}

function leafNode(step: PlanStep, x: number, y: number, fallbackName: string): WorkflowNode {
  if (step.kind === 'agent') {
    return {
      id: step.id,
      type: 'agent_call',
      position: { x, y },
      data: {
        agentType: step.agentType,
        description: step.description ?? fallbackName,
        prompt: step.prompt,
        toolMode: 'read_only',
        budgetCeilingUsd: DEFAULT_BUDGET_USD,
      },
    }
  }
  if (step.kind === 'tool') {
    return { id: step.id, type: 'tool', position: { x, y }, data: { tool: step.tool, input: step.input ?? {} } }
  }
  return { id: step.id, type: 'filter', position: { x, y }, data: { expression: step.expression } }
}

export function buildSingleAgentWorkflow(client: string, intent: ExtractedIntent): Workflow {
  const now = new Date().toISOString()
  return {
    id: randomUUID(),
    client,
    name: intent.name,
    description: intent.description,
    enabled: intent.trigger === 'schedule',
    nextRunAt: null,
    lastRunAt: null,
    createdAt: now,
    updatedAt: now,
    nodes: [
      triggerNodeFor(intent.trigger, intent.cron),
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 160, y: 300 },
        data: {
          agentType: intent.agentType,
          description: intent.name,
          prompt: intent.prompt,
          toolMode: 'read_only',
          budgetCeilingUsd: DEFAULT_BUDGET_USD,
        },
      },
    ],
    edges: [{ id: 'edge_trigger_agent', source: 'trigger', target: 'agent' }],
  }
}

export function buildMultiStepWorkflow(client: string, plan: WorkflowPlan): Workflow {
  const now = new Date().toISOString()
  const nodes: WorkflowNode[] = [triggerNodeFor(plan.trigger, plan.cron)]
  const edges: WorkflowEdge[] = []
  let prevId = 'trigger'
  let y = 80

  // Lay out a read-only chain hanging off `sourceId`; the first edge carries
  // `handle` (used for branch true/false routing), the rest are plain.
  const layoutChain = (chainSteps: PlanStep[], sourceId: string, handle: string | undefined, x: number) => {
    let local = sourceId
    let firstHandle = handle
    let yy = y
    for (const cs of chainSteps) {
      yy += 170
      nodes.push(leafNode(cs, x, yy, plan.name))
      const edge: WorkflowEdge = { id: `edge_${local}_${cs.id}`, source: local, target: cs.id }
      if (firstHandle) edge.sourceHandle = firstHandle
      edges.push(edge)
      local = cs.id
      firstHandle = undefined
    }
  }

  for (const step of plan.steps) {
    if (step.kind === 'branch') {
      y += 170
      nodes.push({ id: step.id, type: 'branch', position: { x: 160, y }, data: { expression: step.expression } })
      edges.push({ id: `edge_${prevId}_${step.id}`, source: prevId, target: step.id })
      layoutChain(step.then ?? [], step.id, 'true', 40)
      layoutChain(step.else ?? [], step.id, 'false', 380)
      break // a branch terminates the top-level flow; follow-up lives in then/else
    }
    y += 170
    nodes.push(leafNode(step, 160, y, plan.name))
    edges.push({ id: `edge_${prevId}_${step.id}`, source: prevId, target: step.id })
    prevId = step.id
  }

  return {
    id: randomUUID(),
    client,
    name: plan.name,
    description: plan.description,
    enabled: plan.trigger === 'schedule',
    nextRunAt: null,
    lastRunAt: null,
    createdAt: now,
    updatedAt: now,
    nodes,
    edges,
  }
}

// ---- model call ------------------------------------------------------------

function modelCandidatesForProvider(provider: ModelProvider, model: string): string[] {
  if (provider === 'openrouter') return getOpenRouterModelCandidates(model)
  if (provider === 'vertex') return getVertexModelCandidates(model)
  return getDirectAnthropicModelCandidates(model)
}

export async function promptToWorkflow(opts: {
  client: string
  prompt: string
  anthropic: Anthropic | AnthropicVertex
  provider: ModelProvider
  /** Enable multi-step pipeline planning (NXFLO_NL_MULTI_NODE_WORKFLOWS). */
  multiNode?: boolean
  /** Read-risk tool catalog the planner may use. Required for multiNode. */
  readSafeTools?: ReadSafeTool[]
}): Promise<PromptToWorkflowResult> {
  const trimmed = opts.prompt.trim()
  if (!trimmed) throw new Error('prompt is required')

  const tools = opts.readSafeTools ?? []
  const multi = opts.multiNode === true && tools.length > 0
  const system = multi ? buildMultiStepSystemPrompt(tools) : buildSystemPrompt()

  const candidates = modelCandidatesForProvider(opts.provider, MODELS.subagent)
  const response = await callWithModelFallback(
    candidates,
    (model) => opts.anthropic.messages.create({
      model,
      max_tokens: LIMITS.maxOutputTokens,
      system,
      messages: [{ role: 'user', content: trimmed }],
    }),
    (message) => console.warn(`[promptToWorkflow] ${message}`),
  )

  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('')
  const json = extractJson(text)

  if (multi) {
    const plan = coercePlan(json, new Set(tools.map(t => t.name)))
    if (plan) return { workflow: buildMultiStepWorkflow(opts.client, plan), summary: plan.summary }
    // Plan didn't coerce — fall through to single-agent on the same response.
  }

  const intent = coerceIntent(json)
  if (!intent) {
    throw new Error('Could not turn that into a workflow. Try describing the task and how often it should run.')
  }
  return { workflow: buildSingleAgentWorkflow(opts.client, intent), summary: intent.summary }
}
