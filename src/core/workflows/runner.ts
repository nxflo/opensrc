import { randomUUID } from 'crypto'
import { toolRegistry } from '../tools/index.js'
import { runAgent } from '../agents/runner.js'
import type { AgentType } from '../agents/types.js'
import type { Workflow, WorkflowNode, WorkflowEdge, RunStatus, RunTrigger, WorkflowRun, WorkflowRunTraceStep, WorkflowNodeRisk } from './types.js'
import { createRun, recordWorkflowPolicyValidation, updateRun } from '../storage/postgres/workflows.js'
import { claimWorkflowNodeAttempt, completeWorkflowNodeAttempt } from '../storage/postgres/workflowNodeAttempts.js'
import { recordWorkflowCostEntry } from '../storage/postgres/workflowCosts.js'
import { logAuditEventAsync } from '../storage/postgres/auditLog.js'
import { assertWithinBudget } from '../session/budget.js'
import { getAnthropicForWorkflow } from './anthropicProvider.js'
import { agentNodeConnectors, CURRENT_WORKFLOW_POLICY_VERSION, DEFAULT_WORKFLOW_AGENT_BUDGET_USD, evaluateWorkflowNodePolicy, getWorkflowNodeRisk, validateWorkflowRunPolicy, workflowAgentBudgetCeilingUsd } from './policy.js'
import { writeToolsForConnectors } from '../integrations/manifest.js'
import { isRoutineExternalWritesEnabled } from '../../shared/config/featureFlags.js'
import {
  createWorkflowNodeIdempotencyKey,
  createWorkflowRunIdempotencyKey,
  hashWorkflowNodeInput,
  WORKFLOW_IDEMPOTENCY_VERSION,
} from './idempotency.js'
import {
  cancelActiveWorkflowRun,
  clampWorkflowTimeout,
  DEFAULT_WORKFLOW_NODE_TIMEOUT_MS,
  DEFAULT_WORKFLOW_RUN_TIMEOUT_MS,
  isRetryableWorkflowError,
  isWorkflowCancellation,
  MAX_WORKFLOW_NODE_TIMEOUT_MS,
  MAX_WORKFLOW_RUN_TIMEOUT_MS,
  readNodeRetryAttempts,
  registerActiveWorkflowRun,
  retryDelayMs,
  sleep,
  throwIfWorkflowAborted,
  withWorkflowTimeout,
  WorkflowNodeTimeoutError,
  WorkflowRunTimeoutError,
} from './durability.js'
import {
  recordWorkflowRunBlocked,
  recordWorkflowRunFinished,
  recordWorkflowRunStarted,
  recordWorkflowWorkspaceWriteConfirmed,
} from '../observability/safetyMetrics.js'

const MAX_NODES_PER_RUN = 200 // hard ceiling so a buggy graph can't hang
const DEFAULT_LOOP_CAP = 100

export interface ExecuteOptions {
  workflow: Workflow
  trigger: RunTrigger
  triggerData: Record<string, unknown>
  allowWorkspaceWrites?: boolean
  idempotencyKey?: string | null
  runTimeoutMs?: number
  nodeTimeoutMs?: number
  signal?: AbortSignal
}

export { cancelActiveWorkflowRun as cancelWorkflowRun }

// ---- Reference resolution --------------------------------------------------
// Supports {{$nodeId.path.to.field}} and {{$trigger.field}} and {{$item.x}}.
// Whole-string refs return the resolved value (preserving type); embedded refs
// stringify. Anything unresolved becomes empty string and a warning is logged.

const REF_ROOT = '[a-zA-Z0-9_-]+'
const REF_PATH = '(?:\\.[a-zA-Z0-9_]+)*'
const REF_RE = new RegExp(`\\{\\{\\s*\\$(${REF_ROOT})(${REF_PATH})\\s*\\}\\}`, 'g')

function getDeep(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj
  for (const key of path) {
    if (cur === null || cur === undefined) return undefined
    if (typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

function resolveRefs(input: unknown, scope: Record<string, unknown>): unknown {
  if (typeof input === 'string') {
    // Whole-string single-ref → return raw value to preserve types
    const single = input.match(new RegExp(`^\\{\\{\\s*\\$(${REF_ROOT})(${REF_PATH})\\s*\\}\\}$`))
    if (single) {
      const root = single[1]
      const path = single[2] ? single[2].slice(1).split('.') : []
      const value = getDeep(scope[root], path)
      return value
    }
    return input.replace(REF_RE, (_, root: string, dotted: string) => {
      const path = dotted ? dotted.slice(1).split('.') : []
      const value = getDeep(scope[root], path)
      if (value === undefined || value === null) return ''
      if (typeof value === 'object') return JSON.stringify(value)
      return String(value)
    })
  }
  if (Array.isArray(input)) return input.map(v => resolveRefs(v, scope))
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(input)) out[k] = resolveRefs(v, scope)
    return out
  }
  return input
}

// ---- Expression evaluation (filter/branch) ---------------------------------
// Intentionally tiny interpreter. Workflow expressions are user-authored data,
// so they must not execute JavaScript or touch globals/process/Bun.

const MAX_EXPRESSION_LENGTH = 2_000
const MAX_EXPRESSION_TOKENS = 300

type ExpressionToken =
  | { type: 'identifier'; value: string }
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'literal'; value: boolean | null | undefined }
  | { type: 'operator'; value: string }
  | { type: 'punct'; value: '(' | ')' | '.' | ',' }
  | { type: 'eof' }

function tokenizeExpression(expr: string): ExpressionToken[] {
  const tokens: ExpressionToken[] = []
  let i = 0

  function push(token: ExpressionToken): void {
    if (tokens.length >= MAX_EXPRESSION_TOKENS) {
      throw new Error(`Expressions are limited to ${MAX_EXPRESSION_TOKENS} tokens.`)
    }
    tokens.push(token)
  }

  while (i < expr.length) {
    const ch = expr[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }

    const two = expr.slice(i, i + 2)
    const three = expr.slice(i, i + 3)
    if (three === '===' || three === '!==') {
      push({ type: 'operator', value: three })
      i += 3
      continue
    }
    if (['&&', '||', '==', '!=', '>=', '<='].includes(two)) {
      push({ type: 'operator', value: two })
      i += 2
      continue
    }
    if (['!', '>', '<'].includes(ch)) {
      push({ type: 'operator', value: ch })
      i++
      continue
    }
    if (ch === '(' || ch === ')' || ch === '.' || ch === ',') {
      push({ type: 'punct', value: ch })
      i++
      continue
    }

    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let value = ''
      while (i < expr.length) {
        const cur = expr[i]!
        if (cur === quote) {
          i++
          break
        }
        if (cur === '\\') {
          const next = expr[i + 1]
          if (next === undefined) throw new Error('Unterminated string escape.')
          const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
          value += escapes[next] ?? next
          i += 2
          continue
        }
        value += cur
        i++
      }
      if (expr[i - 1] !== quote) throw new Error('Unterminated string literal.')
      push({ type: 'string', value })
      continue
    }

    if (/\d/.test(ch)) {
      let raw = ch
      i++
      while (i < expr.length && /[\d.]/.test(expr[i]!)) {
        raw += expr[i]!
        i++
      }
      if (!/^\d+(?:\.\d+)?$/.test(raw)) throw new Error(`Invalid number literal "${raw}".`)
      push({ type: 'number', value: Number(raw) })
      continue
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let ident = ch
      i++
      while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i]!)) {
        ident += expr[i]!
        i++
      }
      if (ident === 'true') push({ type: 'literal', value: true })
      else if (ident === 'false') push({ type: 'literal', value: false })
      else if (ident === 'null') push({ type: 'literal', value: null })
      else if (ident === 'undefined') push({ type: 'literal', value: undefined })
      else push({ type: 'identifier', value: ident })
      continue
    }

    throw new Error(`Unexpected token "${ch}".`)
  }

  push({ type: 'eof' })
  return tokens
}

type SafeExpressionFunction = (...args: unknown[]) => unknown

const SAFE_EXPRESSION_FUNCTIONS: Record<string, SafeExpressionFunction> = {
  Boolean: value => Boolean(value),
  Number: value => Number(value),
  String: value => value === null || value === undefined ? '' : String(value),
  exists: value => value !== undefined && value !== null && (typeof value !== 'string' || value.trim().length > 0),
  contains: (value, needle) => {
    if (Array.isArray(value)) return value.includes(needle)
    return String(value ?? '').includes(String(needle ?? ''))
  },
  includes: (value, needle) => {
    if (Array.isArray(value)) return value.includes(needle)
    return String(value ?? '').includes(String(needle ?? ''))
  },
  startsWith: (value, prefix) => String(value ?? '').startsWith(String(prefix ?? '')),
  endsWith: (value, suffix) => String(value ?? '').endsWith(String(suffix ?? '')),
}

class SafeExpressionParser {
  private pos = 0

  constructor(
    private readonly tokens: ExpressionToken[],
    private readonly scope: Record<string, unknown>,
  ) {}

  parse(): unknown {
    const value = this.parseOr()
    if (this.peek().type !== 'eof') {
      throw new Error('Unexpected trailing expression content.')
    }
    return value
  }

  private peek(): ExpressionToken {
    return this.tokens[this.pos] ?? { type: 'eof' }
  }

  private take(): ExpressionToken {
    const token = this.peek()
    this.pos += 1
    return token
  }

  private matchOperator(value: string): boolean {
    const token = this.peek()
    if (token.type !== 'operator' || token.value !== value) return false
    this.pos += 1
    return true
  }

  private matchPunct(value: '(' | ')' | '.' | ','): boolean {
    const token = this.peek()
    if (token.type !== 'punct' || token.value !== value) return false
    this.pos += 1
    return true
  }

  private expectPunct(value: '(' | ')' | '.' | ','): void {
    if (!this.matchPunct(value)) throw new Error(`Expected "${value}".`)
  }

  private parseOr(): unknown {
    let left = this.parseAnd()
    while (this.matchOperator('||')) {
      const right = this.parseAnd()
      left = left || right
    }
    return left
  }

  private parseAnd(): unknown {
    let left = this.parseEquality()
    while (this.matchOperator('&&')) {
      const right = this.parseEquality()
      left = left && right
    }
    return left
  }

  private parseEquality(): unknown {
    let left = this.parseRelational()
    for (;;) {
      if (this.matchOperator('===')) {
        left = Object.is(left, this.parseRelational())
      } else if (this.matchOperator('!==')) {
        left = !Object.is(left, this.parseRelational())
      } else if (this.matchOperator('==')) {
        const right = this.parseRelational()
        left = this.looseEqual(left, right)
      } else if (this.matchOperator('!=')) {
        const right = this.parseRelational()
        left = !this.looseEqual(left, right)
      } else {
        return left
      }
    }
  }

  private parseRelational(): unknown {
    let left = this.parseUnary()
    for (;;) {
      if (this.matchOperator('>')) {
        left = this.compare(left, this.parseUnary()) > 0
      } else if (this.matchOperator('>=')) {
        left = this.compare(left, this.parseUnary()) >= 0
      } else if (this.matchOperator('<')) {
        left = this.compare(left, this.parseUnary()) < 0
      } else if (this.matchOperator('<=')) {
        left = this.compare(left, this.parseUnary()) <= 0
      } else {
        return left
      }
    }
  }

  private parseUnary(): unknown {
    if (this.matchOperator('!')) return !this.parseUnary()
    return this.parsePrimary()
  }

  private parsePrimary(): unknown {
    const token = this.take()
    if (token.type === 'literal' || token.type === 'number' || token.type === 'string') return token.value
    if (token.type === 'punct' && token.value === '(') {
      const value = this.parseOr()
      this.expectPunct(')')
      return value
    }
    if (token.type === 'identifier') {
      if (this.matchPunct('(')) return this.callFunction(token.value)
      const path: string[] = []
      while (this.matchPunct('.')) {
        const next = this.take()
        if (next.type === 'identifier') {
          path.push(next.value)
          continue
        }
        if (next.type === 'number' && Number.isInteger(next.value)) {
          path.push(String(next.value))
          continue
        }
        throw new Error('Expected property name after ".".')
      }
      if (!Object.prototype.hasOwnProperty.call(this.scope, token.value)) {
        throw new Error(`Unknown expression variable "${token.value}".`)
      }
      return getDeep(this.scope[token.value], path)
    }
    throw new Error('Expected a value.')
  }

  private callFunction(name: string): unknown {
    const fn = SAFE_EXPRESSION_FUNCTIONS[name]
    if (!fn) throw new Error(`Function "${name}" is not allowed in workflow expressions.`)
    const args: unknown[] = []
    if (!this.matchPunct(')')) {
      do {
        args.push(this.parseOr())
      } while (this.matchPunct(','))
      this.expectPunct(')')
    }
    return fn(...args)
  }

  private compare(left: unknown, right: unknown): number {
    if (typeof left === 'number' || typeof right === 'number') {
      const leftNum = Number(left)
      const rightNum = Number(right)
      if (!Number.isFinite(leftNum) || !Number.isFinite(rightNum)) return Number.NaN
      if (leftNum === rightNum) return 0
      return leftNum > rightNum ? 1 : -1
    }
    const leftString = String(left ?? '')
    const rightString = String(right ?? '')
    return leftString.localeCompare(rightString)
  }

  private looseEqual(left: unknown, right: unknown): boolean {
    if ((left === null || left === undefined) && (right === null || right === undefined)) return true
    if (typeof left === 'number' || typeof right === 'number') {
      const leftNum = Number(left)
      const rightNum = Number(right)
      return Number.isFinite(leftNum) && Number.isFinite(rightNum) && leftNum === rightNum
    }
    return String(left) === String(right)
  }
}

function evalExpression(expression: string, scope: Record<string, unknown>): unknown {
  const resolved = resolveRefs(expression, scope)
  const expr = typeof resolved === 'string' ? resolved.trim() : String(resolved)
  if (expr.length === 0) return false
  if (expr.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`Expressions are limited to ${MAX_EXPRESSION_LENGTH} characters.`)
  }
  try {
    return new SafeExpressionParser(tokenizeExpression(expr), scope).parse()
  } catch (err) {
    throw new Error(`Expression evaluation failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ---- Graph traversal -------------------------------------------------------

function findStartNodes(workflow: Workflow, trigger: RunTrigger): WorkflowNode[] {
  let triggerKind: WorkflowNode['type'] = 'schedule_trigger'
  if (trigger === 'manual') triggerKind = 'manual_trigger'
  if (trigger === 'webhook') triggerKind = 'webhook_trigger'
  return workflow.nodes.filter(n => n.type === triggerKind)
}

function outgoingEdges(edges: WorkflowEdge[], nodeId: string, handle?: string): WorkflowEdge[] {
  return edges.filter(e => {
    if (e.source !== nodeId) return false
    if (handle === undefined) return true
    return (e.sourceHandle ?? null) === handle
  })
}

function nodeLabel(node: WorkflowNode): string {
  if (node.type === 'tool') {
    const tool = (node.data as { tool?: unknown }).tool
    return typeof tool === 'string' && tool.trim() ? tool.trim() : 'Tool'
  }
  const description = (node.data as { description?: unknown }).description
  if (typeof description === 'string' && description.trim()) return description.trim()
  return node.type
}

function traceStepId(nodeId: string, index: number): string {
  return `${nodeId}-${index + 1}`
}

function workflowActor(trigger: RunTrigger): string {
  if (trigger === 'schedule') return 'workflow_scheduler'
  if (trigger === 'webhook') return 'webhook'
  return 'workspace_user'
}

function workflowAuditPayload(
  workflow: Workflow,
  runId: string,
  trigger: RunTrigger,
  allowWorkspaceWrites: boolean,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    runId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    trigger,
    nodeCount: workflow.nodes.length,
    edgeCount: workflow.edges.length,
    allowWorkspaceWrites,
    ...extra,
  }
}

function workspaceWriteNodeLabels(workflow: Workflow): string[] {
  return workflow.nodes
    .filter(node => getWorkflowNodeRisk(node) === 'workspace_write')
    .map(node => node.type === 'tool' ? String((node.data as { tool?: unknown }).tool ?? node.id) : node.type)
}

function stringField(input: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function defaultRunIdempotencyScope(workflow: Workflow, trigger: RunTrigger, triggerData: Record<string, unknown>, runId: string): unknown {
  if (trigger === 'schedule') {
    return {
      trigger,
      dueAt: workflow.nextRunAt ?? stringField(triggerData, ['dueAt', 'scheduledAt', 'scheduled_at']) ?? runId,
    }
  }

  if (trigger === 'webhook') {
    return {
      trigger,
      eventId: stringField(triggerData, ['eventId', 'event_id', 'id', 'webhookEventId', 'webhook_event_id']) ?? hashWorkflowNodeInput(triggerData),
    }
  }

  return { trigger, runId }
}

function providedRunIdempotencyKey(workflow: Workflow, input: string | null | undefined): string | null {
  const value = input?.trim()
  if (!value) return null

  const prefix = `${WORKFLOW_IDEMPOTENCY_VERSION}:workspace:${workflow.client}:workflow:${workflow.id}:`
  return value.startsWith(prefix) ? value : null
}

function workflowRunIdempotencyKey(opts: ExecuteOptions, runId: string): string {
  const provided = providedRunIdempotencyKey(opts.workflow, opts.idempotencyKey)
  if (provided) return provided

  return createWorkflowRunIdempotencyKey({
    client: opts.workflow.client,
    workflowId: opts.workflow.id,
    trigger: opts.trigger,
    scope: defaultRunIdempotencyScope(opts.workflow, opts.trigger, opts.triggerData, runId),
  })
}

function assertRunOpen(signal: AbortSignal, deadlineAt: number, runTimeoutMs: number): void {
  throwIfWorkflowAborted(signal)
  if (Date.now() > deadlineAt) throw new WorkflowRunTimeoutError(runTimeoutMs)
}

function nodeTimeoutMs(node: WorkflowNode, fallbackMs: number): number {
  return clampWorkflowTimeout((node.data as { timeoutMs?: unknown }).timeoutMs, fallbackMs, MAX_WORKFLOW_NODE_TIMEOUT_MS)
}

function nodeRetryAttempts(node: WorkflowNode, risk: WorkflowNodeRisk): number {
  if (risk !== 'read') return 1
  return readNodeRetryAttempts((node.data as { retryAttempts?: unknown }).retryAttempts)
}

interface WorkflowNodeExecutionContext {
  runId: string
  workflowId: string
  runIdempotencyKey: string
  nodeIdempotencyKey: string
  signal: AbortSignal
  trigger: RunTrigger
  allowWorkspaceWrites: boolean
  allowExternalWrites: boolean
}

function isNodeResult(value: unknown): value is NodeResult {
  if (!value || typeof value !== 'object') return false
  const kind = (value as { kind?: unknown }).kind
  return kind === 'continue' || kind === 'stop' || kind === 'loop'
}

// ---- Main execution --------------------------------------------------------

export async function executeWorkflow(opts: ExecuteOptions): Promise<WorkflowRun> {
  const { workflow, trigger, triggerData } = opts
  const allowWorkspaceWrites = opts.allowWorkspaceWrites === true
  // Connector writes are permitted only on manual/scheduled triggers and only
  // when the routine-writes flag is on. Each external_write node must still
  // carry its own connector grant (enforced per-node in policy).
  const allowExternalWrites = (trigger === 'manual' || trigger === 'schedule') && isRoutineExternalWritesEnabled()
  const runId = randomUUID()
  const runIdempotencyKey = workflowRunIdempotencyKey(opts, runId)
  const run = await createRun({
    id: runId,
    client: workflow.client,
    workflowId: workflow.id,
    trigger,
    triggerData,
    idempotencyKey: runIdempotencyKey,
    policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
    policyFailures: [],
  })
  recordWorkflowRunStarted(trigger)
  const activeRun = registerActiveWorkflowRun(workflow.client, runId, opts.signal)
  const runTimeoutMs = clampWorkflowTimeout(opts.runTimeoutMs, DEFAULT_WORKFLOW_RUN_TIMEOUT_MS, MAX_WORKFLOW_RUN_TIMEOUT_MS)
  const defaultNodeTimeoutMs = clampWorkflowTimeout(opts.nodeTimeoutMs, DEFAULT_WORKFLOW_NODE_TIMEOUT_MS, MAX_WORKFLOW_NODE_TIMEOUT_MS)
  const deadlineAt = Date.now() + runTimeoutMs

  const nodeOutputs: Record<string, unknown> = {}
  const trace: WorkflowRunTraceStep[] = []
  const scope: Record<string, unknown> = { trigger: triggerData }
  let visited = 0
  let error: string | null = null
  let cancelled = false

  await updateRun(runId, { status: 'running' })

  const starts = findStartNodes(workflow, trigger)
  if (starts.length === 0) {
    recordWorkflowRunFinished('failed')
    await updateRun(runId, {
      status: 'failed',
      error: `No matching ${trigger} trigger node in workflow`,
      completed: true,
    })
    activeRun.release()
    return { ...run, status: 'failed', error: `No matching ${trigger} trigger node in workflow` }
  }

  const policyFailures = validateWorkflowRunPolicy(workflow, {
    trigger,
    allowWorkspaceWrites,
    allowExternalWrites,
  })
  await recordWorkflowPolicyValidation(workflow.client, workflow.id, {
    policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
    failures: policyFailures,
  }).catch(() => undefined)
  if (policyFailures.length > 0) {
    recordWorkflowRunBlocked(trigger)
    const policyError = `Workflow policy blocked this run:\n${policyFailures.join('\n')}`
    logAuditEventAsync({
      workspaceId: workflow.client,
      actor: workflowActor(trigger),
      action: 'workflow.run.blocked',
      target: `workflow:${workflow.id}`,
      payload: workflowAuditPayload(workflow, runId, trigger, opts.allowWorkspaceWrites === true, {
        policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
        failures: policyFailures,
      }),
    })
    await updateRun(runId, {
      status: 'failed',
      error: policyError,
      policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
      policyFailures,
      completed: true,
    })
    recordWorkflowRunFinished('failed')
    activeRun.release()
    return {
      ...run,
      status: 'failed',
      error: policyError,
      policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
      policyFailures,
      completedAt: new Date().toISOString(),
    }
  }

  const workspaceWriteNodes = workspaceWriteNodeLabels(workflow)
  const workspaceWriteConfirmed = trigger === 'manual' && opts.allowWorkspaceWrites === true && workspaceWriteNodes.length > 0
  if (workspaceWriteConfirmed) {
    recordWorkflowWorkspaceWriteConfirmed()
    logAuditEventAsync({
      workspaceId: workflow.client,
      actor: 'workspace_user',
      action: 'workflow.workspace_write.confirmed',
      target: `workflow:${workflow.id}`,
      payload: workflowAuditPayload(workflow, runId, trigger, true, {
        policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
        workspaceWriteNodes,
      }),
    })
  }
  logAuditEventAsync({
    workspaceId: workflow.client,
    actor: workflowActor(trigger),
    action: 'workflow.run.allowed',
    target: `workflow:${workflow.id}`,
    payload: workflowAuditPayload(workflow, runId, trigger, opts.allowWorkspaceWrites === true, {
      policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
      workspaceWriteConfirmed,
      workspaceWriteNodes,
    }),
  })

  type Frame = { nodeId: string; itemScope?: Record<string, unknown> }
  const queue: Frame[] = starts.map(s => ({ nodeId: s.id }))

  try {
    while (queue.length > 0) {
      assertRunOpen(activeRun.signal, deadlineAt, runTimeoutMs)
      if (visited++ >= MAX_NODES_PER_RUN) {
        throw new Error(`Workflow exceeded ${MAX_NODES_PER_RUN}-node execution cap`)
      }

      const frame = queue.shift()!
      const node = workflow.nodes.find(n => n.id === frame.nodeId)
      if (!node) continue

      const localScope: Record<string, unknown> = { ...scope, ...nodeOutputs }
      if (frame.itemScope) Object.assign(localScope, frame.itemScope)

      const startedAt = new Date()
      const step: WorkflowRunTraceStep = {
        id: traceStepId(node.id, trace.length),
        nodeId: node.id,
        nodeType: node.type,
        label: nodeLabel(node),
        status: 'running',
        startedAt: startedAt.toISOString(),
      }
      trace.push(step)

      let result: NodeResult
      const nodeIdempotencyKey = createWorkflowNodeIdempotencyKey({
        runIdempotencyKey,
        nodeId: node.id,
        stepId: step.id,
      })
      const toolName = node.type === 'tool' ? String((node.data as { tool?: unknown }).tool ?? '') : null
      const risk = getWorkflowNodeRisk(node)
      const inputHash = hashWorkflowNodeInput({
        nodeType: node.type,
        nodeData: resolveRefs(node.data, localScope),
        itemScope: frame.itemScope ?? null,
      })
      step.idempotencyKey = nodeIdempotencyKey
      let shouldCompleteAttempt = false
      try {
        const claim = await claimWorkflowNodeAttempt({
          client: workflow.client,
          workflowId: workflow.id,
          runId,
          nodeId: node.id,
          nodeType: node.type,
          idempotencyKey: nodeIdempotencyKey,
          inputHash,
          risk,
          toolName,
        })
        step.attemptCount = claim.record.attemptCount
        if (!claim.shouldExecute) {
          if (!isNodeResult(claim.record.output)) {
            throw new Error(`Workflow node ${node.id} is already running for idempotency key ${nodeIdempotencyKey}.`)
          }
          result = claim.record.output
          step.reusedIdempotencyResult = true
        } else {
          shouldCompleteAttempt = true
          result = await executeNodeWithDurability(
            node,
            localScope,
            workflow.client,
            {
              runId,
              workflowId: workflow.id,
              runIdempotencyKey,
              nodeIdempotencyKey,
              signal: activeRun.signal,
              trigger,
              allowWorkspaceWrites,
              allowExternalWrites,
            },
            {
              risk,
              defaultNodeTimeoutMs,
              deadlineAt,
              runTimeoutMs,
            },
          )
          await completeWorkflowNodeAttempt(nodeIdempotencyKey, { status: 'success', output: result })
        }
      } catch (err) {
        if (shouldCompleteAttempt) {
          await completeWorkflowNodeAttempt(nodeIdempotencyKey, {
            status: 'failed',
            output: null,
            error: err instanceof Error ? err.message : String(err),
          }).catch(() => undefined)
        }
        const completedAt = new Date()
        step.status = isWorkflowCancellation(err) ? 'cancelled' : 'failed'
        step.input = node.data
        step.error = err instanceof Error ? err.message : String(err)
        step.completedAt = completedAt.toISOString()
        step.durationMs = completedAt.getTime() - startedAt.getTime()
        throw err
      }

      const completedAt = new Date()
      step.status = result.kind === 'stop' ? 'stopped' : 'success'
      step.input = result.traceInput
      step.output = result.output
      // `handle` only exists on the `continue` variant of NodeResult.
      // Narrow the union before reading it so the other variants pass TS.
      step.handle = result.kind === 'continue' ? (result.handle ?? null) : null
      step.completedAt = completedAt.toISOString()
      step.durationMs = completedAt.getTime() - startedAt.getTime()

      // Branching: if executeNode returns a handle hint, only follow that edge.
      if (result.kind === 'continue') {
        if (result.output !== undefined) {
          nodeOutputs[node.id] = result.output
          scope[node.id] = result.output
        }
        const edges = outgoingEdges(workflow.edges, node.id, result.handle)
        step.nextNodeIds = edges.map(edge => edge.target)
        for (const edge of edges) queue.push({ nodeId: edge.target, itemScope: frame.itemScope })
      } else if (result.kind === 'stop') {
        // Filter said no — drop this branch
        if (result.output !== undefined) {
          nodeOutputs[node.id] = result.output
          scope[node.id] = result.output
        }
        step.nextNodeIds = []
      } else if (result.kind === 'loop') {
        nodeOutputs[node.id] = result.output ?? null
        scope[node.id] = result.output ?? null
        const edges = outgoingEdges(workflow.edges, node.id)
        step.nextNodeIds = edges.map(edge => edge.target)
        for (const item of result.items) {
          for (const edge of edges) {
            queue.push({
              nodeId: edge.target,
              itemScope: { ...(frame.itemScope ?? {}), item },
            })
          }
        }
      }
    }
  } catch (err) {
    cancelled = isWorkflowCancellation(err)
    error = err instanceof Error ? err.message : String(err)
  }

  let finalStatus: RunStatus = 'success'
  if (error) finalStatus = cancelled ? 'cancelled' : 'failed'
  recordWorkflowRunFinished(finalStatus)
  try {
    await updateRun(runId, {
      status: finalStatus,
      nodeOutputs,
      trace,
      error,
      policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
      policyFailures: [],
      completed: true,
    })
  } finally {
    activeRun.release()
  }

  return {
    ...run,
    status: finalStatus,
    nodeOutputs,
    trace,
    error,
    policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
    policyFailures: [],
    completedAt: new Date().toISOString(),
  }
}

type NodeResult =
  | { kind: 'continue'; output?: unknown; handle?: string; traceInput?: unknown }
  | { kind: 'stop'; output?: unknown; traceInput?: unknown }
  | { kind: 'loop'; output?: unknown; items: unknown[]; traceInput?: unknown }

async function executeNodeWithDurability(
  node: WorkflowNode,
  scope: Record<string, unknown>,
  client: string,
  executionContext: WorkflowNodeExecutionContext,
  opts: {
    risk: WorkflowNodeRisk
    defaultNodeTimeoutMs: number
    deadlineAt: number
    runTimeoutMs: number
  },
): Promise<NodeResult> {
  const attempts = nodeRetryAttempts(node, opts.risk)
  const timeoutMs = nodeTimeoutMs(node, opts.defaultNodeTimeoutMs)
  let lastError: unknown = null

  for (let attempt = 1; attempt <= attempts; attempt++) {
    assertRunOpen(executionContext.signal, opts.deadlineAt, opts.runTimeoutMs)
    try {
      const remainingRunMs = opts.deadlineAt - Date.now()
      if (remainingRunMs <= 0) throw new WorkflowRunTimeoutError(opts.runTimeoutMs)
      const boundedTimeoutMs = Math.min(timeoutMs, remainingRunMs)
      return await withWorkflowTimeout(
        () => executeNode(node, scope, client, executionContext),
        {
          timeoutMs: boundedTimeoutMs,
          signal: executionContext.signal,
          timeoutError: () => boundedTimeoutMs === remainingRunMs
            ? new WorkflowRunTimeoutError(opts.runTimeoutMs)
            : new WorkflowNodeTimeoutError(node.id, timeoutMs),
        },
      )
    } catch (err) {
      lastError = err
      if (attempt >= attempts || !isRetryableWorkflowError(err)) throw err
      await sleep(retryDelayMs(attempt), executionContext.signal)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function executeNode(
  node: WorkflowNode,
  scope: Record<string, unknown>,
  client: string,
  executionContext: WorkflowNodeExecutionContext,
): Promise<NodeResult> {
  switch (node.type) {
    case 'manual_trigger':
    case 'webhook_trigger':
    case 'schedule_trigger': {
      // Trigger nodes pass through with their trigger data as output
      return { kind: 'continue', traceInput: scope.trigger, output: scope.trigger }
    }

    case 'filter': {
      const expression = String((node.data as { expression?: string }).expression ?? 'true')
      const passed = Boolean(evalExpression(expression, scope))
      const traceInput = { expression }
      return passed
        ? { kind: 'continue', traceInput, output: { passed: true } }
        : { kind: 'stop', traceInput, output: { passed: false } }
    }

    case 'branch': {
      const expression = String((node.data as { expression?: string }).expression ?? 'true')
      const truthy = Boolean(evalExpression(expression, scope))
      return { kind: 'continue', traceInput: { expression }, output: { branch: truthy }, handle: truthy ? 'true' : 'false' }
    }

    case 'loop': {
      const data = node.data as { arrayRef?: string; maxIterations?: number }
      const ref = data.arrayRef ?? ''
      const resolved = resolveRefs(ref, scope)
      const items = Array.isArray(resolved) ? resolved : []
      const cap = Math.min(typeof data.maxIterations === 'number' ? data.maxIterations : DEFAULT_LOOP_CAP, DEFAULT_LOOP_CAP)
      return {
        kind: 'loop',
        traceInput: { arrayRef: ref, maxIterations: cap },
        items: items.slice(0, cap),
        output: { count: Math.min(items.length, cap) },
      }
    }

    case 'agent_call': {
      const data = node.data as {
        agentType?: string
        description?: string
        prompt?: string
        toolMode?: string
        connectors?: unknown
        budgetCeilingUsd?: unknown
      }
      const resolvedPrompt = String(resolveRefs(data.prompt ?? '', scope))
      const description = String(resolveRefs(data.description ?? 'workflow-agent', scope))
      const agentType = (data.agentType ?? 'general') as AgentType
      const rawToolMode = typeof data.toolMode === 'string' ? data.toolMode : 'read_only'
      // The agent always runs read-only or none at the base; any write capability
      // is added explicitly (and connector-scoped) via extraAllowedTools below.
      const agentToolMode = rawToolMode === 'none' ? 'none' : 'read_only'
      const budgetCeilingUsd = workflowAgentBudgetCeilingUsd(data.budgetCeilingUsd) ?? DEFAULT_WORKFLOW_AGENT_BUDGET_USD

      // Re-evaluate this node's policy under the run context to learn whether
      // writes are authorized, then scope the agent's tools to exactly the
      // connectors the routine granted. Destructive tools never appear here.
      let extraAllowedTools: string[] = []
      const nodePolicy = evaluateWorkflowNodePolicy(node, {
        trigger: executionContext.trigger,
        allowWorkspaceWrites: executionContext.allowWorkspaceWrites,
        allowExternalWrites: executionContext.allowExternalWrites,
      })
      if (nodePolicy.allowed && (nodePolicy.risk === 'external_write' || nodePolicy.risk === 'workspace_write')) {
        const connectors = agentNodeConnectors(node)
        const writeTools = writeToolsForConnectors(connectors)
        const scoped = nodePolicy.risk === 'workspace_write'
          ? writeTools.filter(tool => tool.risk === 'workspace_write')
          : writeTools
        extraAllowedTools = scoped.map(tool => tool.name)
        logAuditEventAsync({
          workspaceId: client,
          actor: workflowActor(executionContext.trigger),
          action: 'routine.write.allowed',
          target: `workflow:${executionContext.workflowId}`,
          payload: { runId: executionContext.runId, nodeId: node.id, risk: nodePolicy.risk, connectors, tools: extraAllowedTools },
        })
      }

      let costUsd = 0
      await assertWithinBudget(client)
      const handle = await getAnthropicForWorkflow()
      const outcome = await runAgent(handle.client, {
        client,
        provider: handle.provider,
        input: { agentType, description, prompt: resolvedPrompt },
        toolMode: agentToolMode,
        extraAllowedTools,
        onToolUse: extraAllowedTools.length > 0
          ? (toolName) => {
              if (!extraAllowedTools.includes(toolName)) return
              logAuditEventAsync({
                workspaceId: client,
                actor: workflowActor(executionContext.trigger),
                action: 'routine.write.executed',
                target: `workflow:${executionContext.workflowId}`,
                payload: { runId: executionContext.runId, nodeId: node.id, tool: toolName },
              })
            }
          : undefined,
        budgetCeilingUsd,
        onCost: async (turnCostUsd, model, usage) => {
          costUsd += turnCostUsd
          await recordWorkflowCostEntry({
            client,
            workflowId: executionContext.workflowId,
            runId: executionContext.runId,
            nodeId: node.id,
            model,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            costUsd: turnCostUsd,
          })
        },
      })
      // Workflow agent_call nodes treat needs_clarification as a hard failure.
      // A scheduled or webhook-triggered workflow has no user to ask, so the
      // run must fail fast (workflow policy + run trace will surface the
      // question for the operator to inspect).
      if (outcome.status === 'needs_clarification') {
        throw new Error(`agent_call needs clarification: ${outcome.question}`)
      }
      const text = outcome.text
      return {
        kind: 'continue',
        traceInput: { agentType, description, prompt: resolvedPrompt, toolMode: rawToolMode, connectors: agentNodeConnectors(node), budgetCeilingUsd },
        output: { text, costUsd, budgetCeilingUsd },
      }
    }

    case 'tool': {
      const data = node.data as { tool?: string; input?: Record<string, unknown> }
      const toolName = data.tool
      if (!toolName) throw new Error(`Tool node ${node.id} has no tool name`)
      const resolvedInput = (resolveRefs(data.input ?? {}, scope) as Record<string, unknown>) ?? {}
      const result = await toolRegistry.dispatch(toolName, resolvedInput, {
        client,
        idempotencyKey: executionContext.nodeIdempotencyKey,
        workflowRunIdempotencyKey: executionContext.runIdempotencyKey,
        workflowNodeIdempotencyKey: executionContext.nodeIdempotencyKey,
        workflowRunId: executionContext.runId,
        workflowNodeId: node.id,
        signal: executionContext.signal,
      })
      if (!result.ok) throw new Error(`Tool ${toolName} failed: ${result.content}`)
      return {
        kind: 'continue',
        traceInput: {
          tool: toolName,
          input: resolvedInput,
          idempotencyKey: executionContext.nodeIdempotencyKey,
        },
        output: { content: result.content, data: result.data },
      }
    }

    default: {
      throw new Error(`Unknown node type: ${(node as WorkflowNode).type}`)
    }
  }
}
