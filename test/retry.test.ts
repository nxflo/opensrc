import { describe, expect, test } from 'bun:test'
import { withRetry } from '../src/shared/utils/retry.js'

describe('withRetry', () => {
  test('retries retryable errors and eventually succeeds', async () => {
    let attempts = 0
    const result = await withRetry(async () => {
      attempts += 1
      if (attempts < 3) {
        throw { status: 500, headers: { 'retry-after': '0' }, message: 'temporary' }
      }
      return 'ok'
    }, { maxRetries: 5 })

    expect(result).toBe('ok')
    expect(attempts).toBe(3)
  })

  test('does not retry non-retryable errors', async () => {
    let attempts = 0
    const run = withRetry(async () => {
      attempts += 1
      throw { status: 400, message: 'bad request' }
    }, { maxRetries: 5 })

    await expect(run).rejects.toEqual({ status: 400, message: 'bad request' })
    expect(attempts).toBe(1)
  })

  test('stops after maxRetries', async () => {
    let attempts = 0
    const run = withRetry(async () => {
      attempts += 1
      throw { status: 503, headers: { 'retry-after': '0' }, message: 'unavailable' }
    }, { maxRetries: 2 })

    await expect(run).rejects.toEqual({ status: 503, headers: { 'retry-after': '0' }, message: 'unavailable' })
    expect(attempts).toBe(3)
  })
})
