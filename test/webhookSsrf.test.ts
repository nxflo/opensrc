import { describe, expect, test } from 'bun:test'
import { assertPublicWebhookTarget, isPrivateIp } from '../src/core/integrations/webhooks.js'

describe('isPrivateIp', () => {
  test('blocks IPv4-mapped IPv6 routes to GCP metadata server', async () => {
    // Vuln 3 exploit: an attacker-controlled hostname (or raw bracketed URL)
    // resolving to ::ffff:169.254.169.254 used to bypass the IPv4-only checks
    // and reach the Cloud Run metadata endpoint, leaking the service-account
    // token in the webhook response body.
    expect(isPrivateIp('::ffff:169.254.169.254')).toBe(true)
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true)
    expect(isPrivateIp('::ffff:10.0.0.1')).toBe(true)
    expect(isPrivateIp('::ffff:172.16.0.1')).toBe(true)
    expect(isPrivateIp('::ffff:192.168.0.1')).toBe(true)
  })

  test('blocks IPv4-mapped IPv6 in hex-pair form (::ffff:a9fe:a9fe)', () => {
    // 169.254.169.254 == 0xa9fe:a9fe
    expect(isPrivateIp('::ffff:a9fe:a9fe')).toBe(true)
    expect(isPrivateIp('::ffff:7f00:0001')).toBe(true) // 127.0.0.1
  })

  test('blocks unspecified IPv6', () => {
    expect(isPrivateIp('::')).toBe(true)
    expect(isPrivateIp('::0')).toBe(true)
  })

  test('normalizes case so uppercase IPv6 cannot bypass prefix checks', () => {
    expect(isPrivateIp('FE80::1')).toBe(true)
    expect(isPrivateIp('FC00::1')).toBe(true)
    expect(isPrivateIp('::FFFF:169.254.169.254')).toBe(true)
  })

  test('keeps existing IPv4 + IPv6 private-range coverage', () => {
    expect(isPrivateIp('10.0.0.1')).toBe(true)
    expect(isPrivateIp('127.0.0.1')).toBe(true)
    expect(isPrivateIp('169.254.169.254')).toBe(true) // GCP metadata
    expect(isPrivateIp('172.16.0.1')).toBe(true)
    expect(isPrivateIp('172.31.255.255')).toBe(true)
    expect(isPrivateIp('192.168.1.1')).toBe(true)
    expect(isPrivateIp('::1')).toBe(true)
    expect(isPrivateIp('fe80::1')).toBe(true)
    expect(isPrivateIp('fc00::1')).toBe(true)
    expect(isPrivateIp('fd00::1')).toBe(true)
  })

  test('still allows public IPs', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false)
    expect(isPrivateIp('1.1.1.1')).toBe(false)
    expect(isPrivateIp('172.15.0.1')).toBe(false) // just outside RFC1918
    expect(isPrivateIp('172.32.0.1')).toBe(false) // just outside RFC1918
    expect(isPrivateIp('2606:4700::1')).toBe(false) // Cloudflare
  })
})

describe('assertPublicWebhookTarget', () => {
  test('rejects bracketed IPv4-mapped IPv6 URLs', async () => {
    await expect(
      assertPublicWebhookTarget('http://[::ffff:169.254.169.254]/computeMetadata/v1/instance/'),
    ).rejects.toThrow()
    await expect(
      assertPublicWebhookTarget('http://[::ffff:127.0.0.1]:8080/'),
    ).rejects.toThrow()
  })

  test('rejects unspecified IPv6', async () => {
    await expect(
      assertPublicWebhookTarget('http://[::]:8080/anything'),
    ).rejects.toThrow()
  })

  test('rejects uppercased IPv6 link-local', async () => {
    // URL parsing typically lowercases but defense-in-depth catches any path
    // where a hostname slips through uppercased.
    await expect(
      assertPublicWebhookTarget('http://[FE80::1]/'),
    ).rejects.toThrow()
  })

  test('rejects literal IPv4 metadata server', async () => {
    await expect(
      assertPublicWebhookTarget('http://169.254.169.254/'),
    ).rejects.toThrow()
  })
})
