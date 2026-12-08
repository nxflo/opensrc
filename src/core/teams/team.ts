import type Anthropic from '@anthropic-ai/sdk'
import type AnthropicVertex from '@anthropic-ai/vertex-sdk'
import type { AgentPrincipal, ModelProvider } from '../agents/runner.js'
import type { AgentType } from '../agents/types.js'
import { DEFAULT_AGENT_HARNESS_BUDGET_USD, buildHarnessedAgentPrompt } from '../agents/harness.js'
import { runAgent } from '../agents/runner.js'
import { SharedMemory } from './sharedMemory.js'
import { MessageBus } from './messageBus.js'
import { TaskQueue, type TaskInput, type TaskStatus, type TeamTaskToolMode } from './taskQueue.js'
import { AgentPool } from './agentPool.js'
import { LIMITS } from '../../shared/config/constants.js'

const CHARS_PER_TOKEN = 4

export interface TeamConfig {
  name: string
  client: string
  // RBAC subject. Threaded into every dispatched runAgent so the pre-tool-call
  // gate in runner.ts enforces superuser/permission checks. MUST be set for any
  // user-originated team run; leave undefined only for principal-less contexts
  // (scheduled workflows / dream cycle) that intentionally bypass the gate.
  principal?: AgentPrincipal
  maxConcurrent?: number   // default 3
  maxDurationMs?: number   // default 300_000 (5 min)
  maxApiCalls?: number     // default 50
  defaultToolMode?: TeamTaskToolMode // default read_only; team sub-agents never get full definition tools
  defaultTaskBudgetCeilingUsd?: number // default 0.25 per task
  signal?: AbortSignal     // abort the entire team run
  provider?: ModelProvider
  fallbackAnthropic?: AnthropicVertex
  fallbackProvider?: ModelProvider
}

export type TeamProgressCallback = (
  taskId: string,
  taskName: string,
  status: TaskStatus,
  agentType: AgentType,
  message?: string,
) => void

export interface TeamResult {
  tasks: Map<string, { status: TaskStatus; result?: string; error?: string }>
  sharedMemory: SharedMemory
  aborted: boolean
  apiCallCount: number
  costUsd: number
}

export class Team {
  readonly config: TeamConfig
  readonly memory: SharedMemory
  readonly bus: MessageBus
  readonly queue: TaskQueue
  readonly pool: AgentPool

  private initialized = false
  private apiCallCount = 0
  private costUsd = 0
  private launching = false  // guard against concurrent launchReady() calls
  private aborted = false

  constructor(config: TeamConfig) {
    this.config = config
    this.memory = new SharedMemory()
    this.bus = new MessageBus()
    this.queue = new TaskQueue()
    this.pool = new AgentPool(config.maxConcurrent ?? 3)
  }

  /** Add tasks to the queue. Validates dependency graph (including cycles). */
  plan(tasks: TaskInput[]): void {
    for (const task of tasks) {
      this.queue.add(task)
    }
    const errors = this.queue.validate()
    if (errors.length > 0) {
      throw new Error(`Task plan validation failed:\n${errors.join('\n')}`)
    }
  }

  /** Execute all tasks respecting dependencies, concurrency, cost cap, and timeout. */
  async run(
    anthropic: Anthropic | AnthropicVertex,
    onProgress?: TeamProgressCallback,
  ): Promise<TeamResult> {
    // Pre-load client brand context — non-fatal if it fails
    if (!this.initialized) {
      try {
        const clientMemory = await SharedMemory.fromClient(this.config.client)
        for (const key of clientMemory.keys()) {
          this.memory.set(key, clientMemory.get(key))
        }
      } catch (err) {
        console.error('[team] Failed to load client memory, continuing without:', err)
      }
      this.initialized = true
    }

    // Wire abort signal
    if (this.config.signal) {
      this.config.signal.addEventListener('abort', () => this.abort(), { once: true })
    }

    // Hard timeout backstop
    const maxDuration = this.config.maxDurationMs ?? 300_000
    const timeoutTimer = setTimeout(() => this.abort(), maxDuration)

    // Wire bus → progress callback
    let unsubBus: (() => void) | undefined
    if (onProgress) {
      unsubBus = this.bus.onAll(msg => {
        if (msg.type === 'progress') {
          const task = this.queue.get(msg.from)
          if (task) {
            onProgress(task.id, task.name, task.status, task.agentType, String(msg.payload))
          }
        }
      })
    }

    try {
      await this.executeLoop(anthropic, onProgress)
    } finally {
      clearTimeout(timeoutTimer)
      unsubBus?.()
      this.bus.destroy()
    }

    // Collect results
    const tasks = new Map<string, { status: TaskStatus; result?: string; error?: string }>()
    for (const task of this.queue.getAll()) {
      tasks.set(task.id, { status: task.status, result: task.result, error: task.error })
    }

    return {
      tasks,
      sharedMemory: this.memory,
      aborted: this.aborted,
      apiCallCount: this.apiCallCount,
      costUsd: this.costUsd,
    }
  }

  /** Get live status */
  getStatus(): {
    tasks: Array<{ id: string; name: string; agentType: AgentType; status: TaskStatus }>
    activeAgents: number
    queuedAgents: number
    apiCallCount: number
  } {
    return {
      tasks: this.queue.getAll().map(t => ({
        id: t.id,
        name: t.name,
        agentType: t.agentType,
        status: t.status,
      })),
      activeAgents: this.pool.activeCount,
      queuedAgents: this.pool.queuedCount,
      apiCallCount: this.apiCallCount,
    }
  }

  // ── Internal ────────────────────────────────────────────────────────────

  private abort(): void {
    this.aborted = true
    this.pool.drain()
  }

  private hasCapacity(): boolean {
    const maxCalls = this.config.maxApiCalls ?? 50
    return !this.aborted && this.apiCallCount < maxCalls
  }

  private toolModeFor(task: { toolMode?: TeamTaskToolMode }): TeamTaskToolMode {
    return task.toolMode ?? this.config.defaultToolMode ?? 'read_only'
  }

  private budgetFor(task: { budgetCeilingUsd?: number }): number {
    return task.budgetCeilingUsd ?? this.config.defaultTaskBudgetCeilingUsd ?? DEFAULT_AGENT_HARNESS_BUDGET_USD
  }

  // ── Core execution loop ─────────────────────────────────────────────────

  private async executeLoop(
    anthropic: Anthropic | AnthropicVertex,
    onProgress: TeamProgressCallback | undefined,
  ): Promise<void> {
    const inFlight = new Set<Promise<void>>()

    const launchReady = () => {
      // Guard: only one launchReady at a time (prevents duplicate launches)
      if (this.launching) return
      if (!this.hasCapacity()) return
      this.launching = true

      try {
        const ready = this.queue.getReady()
        for (const task of ready) {
          if (!this.hasCapacity()) break

          this.queue.start(task.id)
          onProgress?.(task.id, task.name, 'running', task.agentType)

          const p = this.pool.run(async () => {
            await this.executeTask(anthropic, task, onProgress)
          }).catch(() => {
            // Pool drained (abort) — task already failed in executeTask or stays 'running'
            // Mark as failed if still running (abort case)
            const current = this.queue.get(task.id)
            if (current && current.status === 'running') {
              this.queue.fail(task.id, 'Team aborted')
              onProgress?.(task.id, task.name, 'failed', task.agentType, 'Team aborted')
            }
          }).finally(() => {
            inFlight.delete(p)
            launchReady()
          })

          inFlight.add(p)
        }
      } finally {
        this.launching = false
      }
    }

    // Initial launch
    launchReady()

    // Wait until all done, stuck, or aborted
    while (!this.queue.isAllDone() && !this.queue.isStuck() && !this.aborted) {
      if (inFlight.size === 0) {
        // Double-check: launchReady might have new tasks queued via microtask
        launchReady()
        if (inFlight.size === 0) break
      }
      await Promise.race(inFlight)
    }

    // Wait for any still-running tasks to finish (don't abandon mid-API-call)
    if (inFlight.size > 0) {
      await Promise.allSettled(inFlight)
    }
  }

  private async executeTask(
    anthropic: Anthropic | AnthropicVertex,
    task: {
      id: string
      name: string
      agentType: AgentType
      prompt: string
      expectedOutput?: string
      toolMode?: TeamTaskToolMode
      budgetCeilingUsd?: number
    },
    onProgress: TeamProgressCallback | undefined,
  ): Promise<void> {
    try {
      const toolMode = this.toolModeFor(task)
      const budgetCeilingUsd = this.budgetFor(task)
      const fullPrompt = buildHarnessedAgentPrompt({
        taskId: task.id,
        taskName: task.name,
        prompt: task.prompt,
        expectedOutput: task.expectedOutput,
        sharedContext: this.memory.toContext(),
        toolMode,
      })

      // Validate prompt length before calling API
      const estimatedTokens = fullPrompt.length / CHARS_PER_TOKEN
      if (estimatedTokens > LIMITS.contextWindow * 0.9) {
        throw new Error(`Prompt too large (~${Math.round(estimatedTokens / 1000)}K tokens, limit ${LIMITS.contextWindow / 1000}K)`)
      }

      this.bus.send({
        from: task.id,
        to: 'coordinator',
        type: 'progress',
        payload: `Starting: ${task.name}`,
        timestamp: Date.now(),
      })

      // Track API call count
      this.apiCallCount++

      const outcome = await runAgent(anthropic, {
        client: this.config.client,
        principal: this.config.principal,
        input: {
          description: task.name,
          prompt: fullPrompt,
          agentType: task.agentType,
        },
        signal: this.config.signal,
        provider: this.config.provider,
        fallbackAnthropic: this.config.fallbackAnthropic,
        fallbackProvider: this.config.fallbackProvider,
        toolMode,
        budgetCeilingUsd,
        onCost: (costUsd) => {
          this.costUsd += costUsd
        },
      })

      // A team task that returns needs_clarification is a hard failure for the
      // team run — the orchestrator hadn't supplied enough context for the
      // task to complete. Bubble up so the team result captures the gap.
      if (outcome.status === 'needs_clarification') {
        const message = `Specialist needs clarification: ${outcome.question}${outcome.partial_findings ? `\n\nPartial findings:\n${outcome.partial_findings}` : ''}`
        this.queue.fail(task.id, message)
        onProgress?.(task.id, task.name, 'failed', task.agentType, message)
        this.bus.send({
          from: task.id,
          to: 'coordinator',
          type: 'error',
          payload: message,
          timestamp: Date.now(),
        })
        return
      }

      const result = outcome.text
      this.memory.set(`task:${task.id}`, result)
      this.queue.complete(task.id, result)
      onProgress?.(task.id, task.name, 'completed', task.agentType)

      this.bus.send({
        from: task.id,
        to: 'coordinator',
        type: 'result',
        payload: result,
        timestamp: Date.now(),
      })
    } catch (err) {
      const errorMsg = errorMessage(err)
      this.queue.fail(task.id, errorMsg)
      onProgress?.(task.id, task.name, 'failed', task.agentType, errorMsg)

      this.bus.send({
        from: task.id,
        to: 'coordinator',
        type: 'error',
        payload: errorMsg,
        timestamp: Date.now(),
      })
    }
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  return 'Unknown error'
}
