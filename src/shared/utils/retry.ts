import chalk from 'chalk'
import { LIMITS } from '../config/constants.js'

interface RetryableError {
  status?: number
  message?: string
}

function isRetryable(err: RetryableError): boolean {
  if (err.status === 429) return true  // rate limit — always retry
  if (err.status === 529) return true  // overload — retry
  if (err.status === 500) return true  // internal server error
  if (err.status === 503) return true  // service unavailable
  // connection resets
  if (err.message?.includes('ECONNRESET')) return true
  if (err.message?.includes('EPIPE')) return true
  return false
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { maxRetries?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? LIMITS.retryMaxAttempts

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err: unknown) {
      const error = err as RetryableError & { headers?: Record<string, string> }

      if (opts.signal?.aborted) throw err
      if (attempt === maxRetries) throw err
      if (!isRetryable(error)) throw err

      // Respect Retry-After header if present (rate limit response)
      const retryAfter = error.headers?.['retry-after']
      let waitMs: number
      if (retryAfter) {
        waitMs = parseInt(retryAfter, 10) * 1000
      } else {
        const base = Math.min(LIMITS.retryBaseDelayMs * Math.pow(2, attempt), LIMITS.retryMaxDelayMs)
        waitMs = base + Math.random() * 0.25 * base  // ±25% jitter
      }

      console.error(
        chalk.dim(`  [retry ${attempt + 1}/${maxRetries}] ${error.status ?? 'err'} — waiting ${(waitMs / 1000).toFixed(1)}s`)
      )

      await delay(waitMs)
    }
  }

  throw new Error('Max retries exceeded')
}
