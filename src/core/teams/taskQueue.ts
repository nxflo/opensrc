import type { AgentType } from '../agents/types.js'
import type { AgentHarnessToolMode } from '../agents/harness.js'

export type TaskStatus = 'pending' | 'blocked' | 'ready' | 'running' | 'completed' | 'failed'
export type TeamTaskToolMode = AgentHarnessToolMode

export interface Task {
  id: string
  name: string
  agentType: AgentType
  prompt: string
  expectedOutput?: string
  toolMode?: TeamTaskToolMode
  budgetCeilingUsd?: number
  dependsOn: string[]
  status: TaskStatus
  result?: string
  error?: string
}

export type TaskInput = Omit<Task, 'status' | 'result' | 'error'>

/**
 * Task queue with dependency graph.
 * Tasks auto-unblock when dependencies complete.
 * Failures cascade to all downstream dependents.
 */
export class TaskQueue {
  private tasks = new Map<string, Task>()

  /** Add a task. Throws on duplicate ID or missing dependency. */
  add(input: TaskInput): string {
    if (this.tasks.has(input.id)) {
      throw new Error(`Duplicate task ID: "${input.id}"`)
    }

    // Validate dependencies exist (or will be added — allow forward refs within a batch)
    // This check catches typos when all tasks are added before run()
    for (const depId of input.dependsOn) {
      if (depId === input.id) {
        throw new Error(`Task "${input.id}" cannot depend on itself`)
      }
    }

    const hasDeps = input.dependsOn.length > 0
    const allDepsComplete = input.dependsOn.every(depId => {
      const dep = this.tasks.get(depId)
      return dep?.status === 'completed'
    })
    const status: TaskStatus = hasDeps && !allDepsComplete ? 'blocked' : 'ready'

    this.tasks.set(input.id, {
      ...input,
      status,
    })
    return input.id
  }

  /** Validate dependency references and detect cycles. Call after adding all tasks. */
  validate(): string[] {
    const errors: string[] = []

    // Check for missing dependencies
    for (const task of this.tasks.values()) {
      for (const depId of task.dependsOn) {
        if (!this.tasks.has(depId)) {
          errors.push(`Task "${task.id}" depends on unknown task "${depId}"`)
        }
      }
    }

    // Detect cycles via topological sort (Kahn's algorithm)
    const inDegree = new Map<string, number>()
    for (const task of this.tasks.values()) {
      if (!inDegree.has(task.id)) inDegree.set(task.id, 0)
      for (const depId of task.dependsOn) {
        // depId → task.id edge (depId must complete before task.id)
        inDegree.set(task.id, (inDegree.get(task.id) ?? 0) + 1)
      }
    }
    const queue: string[] = []
    for (const [id, deg] of inDegree) {
      if (deg === 0) queue.push(id)
    }
    let visited = 0
    while (queue.length > 0) {
      const id = queue.shift()!
      visited++
      // Find tasks that depend on this one
      for (const task of this.tasks.values()) {
        if (!task.dependsOn.includes(id)) continue
        const newDeg = (inDegree.get(task.id) ?? 1) - 1
        inDegree.set(task.id, newDeg)
        if (newDeg === 0) queue.push(task.id)
      }
    }
    if (visited < this.tasks.size) {
      const cycleNodes = [...inDegree.entries()]
        .filter(([, deg]) => deg > 0)
        .map(([id]) => id)
      errors.push(`Dependency cycle detected involving: ${cycleNodes.join(', ')}`)
    }

    return errors
  }

  /** Get all tasks that are ready to run (no unmet dependencies) */
  getReady(): Task[] {
    return [...this.tasks.values()].filter(t => t.status === 'ready')
  }

  /** Mark a task as running */
  start(taskId: string): void {
    const task = this.tasks.get(taskId)
    if (task && task.status === 'ready') {
      task.status = 'running'
    }
  }

  /** Mark task complete — auto-unblocks dependents */
  complete(taskId: string, result: string): void {
    const task = this.tasks.get(taskId)
    if (!task) return
    task.status = 'completed'
    task.result = result
    this.unblockDependents(taskId)
  }

  /** Mark task failed — cascade failure to all dependents */
  fail(taskId: string, error: string): void {
    const task = this.tasks.get(taskId)
    if (!task) return
    task.status = 'failed'
    task.error = error
    this.cascadeFailure(taskId)
  }

  /** Get a specific task */
  get(taskId: string): Task | undefined {
    return this.tasks.get(taskId)
  }

  /** Get all tasks */
  getAll(): Task[] {
    return [...this.tasks.values()]
  }

  /** Get status map */
  getStatusMap(): Map<string, TaskStatus> {
    const map = new Map<string, TaskStatus>()
    for (const [id, task] of this.tasks) map.set(id, task.status)
    return map
  }

  /** Check if all tasks are terminal (completed or failed) */
  isAllDone(): boolean {
    for (const task of this.tasks.values()) {
      if (task.status !== 'completed' && task.status !== 'failed') return false
    }
    return this.tasks.size > 0
  }

  /** Check if queue is stuck (no ready/running tasks but not all done) */
  isStuck(): boolean {
    if (this.isAllDone()) return false
    const hasRunnable = [...this.tasks.values()].some(
      t => t.status === 'ready' || t.status === 'running'
    )
    return !hasRunnable
  }

  // ── Internal ────────────────────────────────────────────────────────────

  private unblockDependents(completedId: string): void {
    for (const task of this.tasks.values()) {
      if (task.status !== 'blocked') continue
      if (!task.dependsOn.includes(completedId)) continue

      const allDepsComplete = task.dependsOn.every(depId => {
        const dep = this.tasks.get(depId)
        return dep?.status === 'completed'
      })
      if (allDepsComplete) {
        task.status = 'ready'
      }
    }
  }

  private cascadeFailure(failedId: string): void {
    const visited = new Set<string>([failedId])
    const queue = [failedId]
    while (queue.length > 0) {
      const currentId = queue.shift()!
      for (const task of this.tasks.values()) {
        if (visited.has(task.id)) continue
        if (task.status === 'completed') continue
        if (!task.dependsOn.includes(currentId)) continue
        task.status = 'failed'
        task.error = `Dependency "${currentId}" failed`
        visited.add(task.id)
        queue.push(task.id)
      }
    }
  }
}
