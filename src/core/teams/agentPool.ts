/**
 * Semaphore-based agent pool. Limits concurrent agent execution
 * to prevent cost runaway and API rate limit hits.
 */
export class AgentPool {
  private running = 0
  private waiting: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
  private drained = false

  constructor(private maxConcurrent: number = 3) {}

  /** Run a function, waiting for a slot if the pool is full. Rejects if pool is drained. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }

  get activeCount(): number {
    return this.running
  }

  get queuedCount(): number {
    return this.waiting.length
  }

  /** Drain the pool — reject all queued waiters and prevent new acquisitions. */
  drain(): void {
    this.drained = true
    const err = new Error('AgentPool drained')
    for (const waiter of this.waiting) {
      waiter.reject(err)
    }
    this.waiting.length = 0
  }

  /** Reset pool to accept new work after drain */
  reset(): void {
    this.drained = false
  }

  // ── Internal ────────────────────────────────────────────────────────────

  private acquire(): Promise<void> {
    if (this.drained) {
      return Promise.reject(new Error('AgentPool drained'))
    }
    if (this.running < this.maxConcurrent) {
      this.running++
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      this.waiting.push({ resolve, reject })
    })
  }

  private release(): void {
    if (this.drained) {
      this.running--
      return
    }
    const next = this.waiting.shift()
    if (next) {
      // Hand the slot directly to the next waiter
      next.resolve()
    } else {
      this.running--
    }
  }
}
