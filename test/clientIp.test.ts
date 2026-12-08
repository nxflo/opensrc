import { describe, expect, test } from 'bun:test'
import { clientIpFromForwardedFor } from '../src/shared/utils/clientIp.js'

// X-Forwarded-For derivation for per-IP rate limits + the widget deviation cooldown.
// Behind Cloud Run the socket peer is the shared proxy; without this the per-IP
// limiters key on one address for everyone. Left-most = original client.
describe('clientIpFromForwardedFor', () => {
  test('returns the left-most (original client) entry of a proxy chain', () => {
    expect(clientIpFromForwardedFor('203.0.113.7, 35.191.0.1, 130.211.0.1')).toBe('203.0.113.7')
  })

  test('trims surrounding whitespace', () => {
    expect(clientIpFromForwardedFor('  203.0.113.7  ')).toBe('203.0.113.7')
  })

  test('single entry passes through', () => {
    expect(clientIpFromForwardedFor('198.51.100.42')).toBe('198.51.100.42')
  })

  test('null / undefined / empty → null so the caller falls back to the socket', () => {
    expect(clientIpFromForwardedFor(null)).toBeNull()
    expect(clientIpFromForwardedFor(undefined)).toBeNull()
    expect(clientIpFromForwardedFor('')).toBeNull()
    expect(clientIpFromForwardedFor('   ')).toBeNull()
  })

  test('empty left-most entry → null (does not return an empty string key)', () => {
    expect(clientIpFromForwardedFor(', 35.191.0.1')).toBeNull()
  })
})
