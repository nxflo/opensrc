export const DEFAULT_WORKFLOW_RUN_TIMEOUT_MS = 5 * 60_000
export const DEFAULT_WORKFLOW_NODE_TIMEOUT_MS = 90_000
export const MAX_WORKFLOW_RUN_TIMEOUT_MS = 30 * 60_000
export const MAX_WORKFLOW_NODE_TIMEOUT_MS = 10 * 60_000
export const MAX_READ_NODE_RETRY_ATTEMPTS = 3

const activeRuns = new Map<string, AbortController>()

export class WorkflowRunCancelledError extends Error {
  constructor(message = 'Workflow run cancelled.') {
    super(message)
    this.name = 'WorkflowRunCancelledError'
  }
}

export class WorkflowRunTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Workflow run exceeded ${timeoutMs}ms timeout.`)
    this.name = 'WorkflowRunTimeoutError'
  }
}

export class WorkflowNodeTimeoutError extends Error {
  constructor(nodeId: string, timeoutMs: number) {
    super(`Workflow node ${nodeId} exceeded ${timeoutMs}ms timeout.`)
    this.name = 'WorkflowNodeTimeoutError'
  }
}

function activeRunKey(client: string, runId: string): string {
  return `${client}:${runId}`
}

export function registerActiveWorkflowRun(
  client: string,
  runId: string,
  upstreamSignal?: AbortSignal,
): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController()
  const key = activeRunKey(client, runId)
  activeRuns.set(key, controller)

  const onAbort = () => controller.abort()
  if (upstreamSignal) {
    if (upstreamSignal.aborted) controller.abort()
    else upstreamSignal.addEventListener('abort', onAbort, { once: true })
  }

  return {
    signal: controller.signal,
    release: () => {
      activeRuns.delete(key)
      upstreamSignal?.removeEventListener('abort', onAbort)
    },
  }
}

export function cancelActiveWorkflowRun(client: string, runId: string): boolean {
  const controller = activeRuns.get(activeRunKey(client, runId))
  if (!controller) return false
  controller.abort()
  return true
}

export function clampWorkflowTimeout(value: unknown, fallbackMs: number, maxMs: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallbackMs
  return Math.min(Math.floor(value), maxMs)
}

export function throwIfWorkflowAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new WorkflowRunCancelledError()
}

export function isWorkflowCancellation(err: unknown): boolean {
  return err instanceof WorkflowRunCancelledError
}

export function isWorkflowTimeout(err: unknown): boolean {
  return err instanceof WorkflowRunTimeoutError || err instanceof WorkflowNodeTimeoutError
}

export function isRetryableWorkflowError(err: unknown): boolean {
  if (isWorkflowCancellation(err) || isWorkflowTimeout(err)) return false
  const message = err instanceof Error ? err.message : String(err)
  return /\b(408|409|425|429|500|502|503|504)\b|ECONNRESET|ETIMEDOUT|temporar|timeout/i.test(message)
}

export function readNodeRetryAttempts(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(MAX_READ_NODE_RETRY_ATTEMPTS, Math.max(1, Math.floor(value)))
}

export function retryDelayMs(attempt: number): number {
  return Math.min(2_000, 250 * 2 ** Math.max(0, attempt - 1))
}

export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  throwIfWorkflowAborted(signal)
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      cleanup()
      reject(new WorkflowRunCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function withWorkflowTimeout<T>(
  work: () => Promise<T>,
  opts: { timeoutMs: number; signal: AbortSignal; timeoutError: () => Error },
): Promise<T> {
  throwIfWorkflowAborted(opts.signal)

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(opts.timeoutError()), opts.timeoutMs)
    const onAbort = () => reject(new WorkflowRunCancelledError())
    opts.signal.addEventListener('abort', onAbort, { once: true })

    work()
      .then(resolve, reject)
      .finally(() => {
        clearTimeout(timer)
        opts.signal.removeEventListener('abort', onAbort)
      })
  })
}
