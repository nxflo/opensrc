import { afterEach, describe, expect, mock, test } from 'bun:test'
import { sendWebhook } from '../src/core/integrations/webhooks.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('webhook SSRF guard', () => {
  test('rejects bracketed IPv6 loopback targets before fetch', async () => {
    const fetchSpy = mock(() => Promise.resolve(new Response('ok', { status: 200 })))
    globalThis.fetch = fetchSpy as typeof fetch

    await expect(sendWebhook('http://[::1]:3000', { ok: true })).rejects.toThrow(
      'Webhook URLs cannot target localhost or loopback addresses.',
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('rejects bracketed private IPv6 targets before fetch', async () => {
    const fetchSpy = mock(() => Promise.resolve(new Response('ok', { status: 200 })))
    globalThis.fetch = fetchSpy as typeof fetch

    await expect(sendWebhook('http://[fd00::1]:3000', { ok: true })).rejects.toThrow(
      'Webhook URLs cannot target private or internal IP addresses.',
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
