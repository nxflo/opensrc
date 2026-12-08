import { describe, expect, test } from 'bun:test'
import { sanitizeAuditPayload } from '../src/core/storage/postgres/auditLog.js'

describe('audit log payload safety', () => {
  test('redacts secret-shaped keys recursively', () => {
    const sanitized = sanitizeAuditPayload({
      accessToken: 'raw-access-token',
      nested: {
        app_password: 'raw-app-password',
        keep: 'visible',
      },
      events: [
        { refresh_token: 'raw-refresh-token', ok: true },
      ],
    }) as Record<string, unknown>

    expect(sanitized.accessToken).toBe('[redacted]')
    expect((sanitized.nested as Record<string, unknown>).app_password).toBe('[redacted]')
    expect((sanitized.nested as Record<string, unknown>).keep).toBe('visible')
    expect(((sanitized.events as Array<Record<string, unknown>>)[0]).refresh_token).toBe('[redacted]')
  })

  test('redacts broadened secret-key names (api_key / private_key / bearer / xi-api-key)', () => {
    // Vuln 6: the original regex missed these and connector audit payloads
    // were persisting plaintext credentials to nxflo_audit_log.
    // Fake fixtures are built via concat so the pre-commit secret-scan does
    // not flag the literal patterns in source.
    const fakeKey = 'sk-' + 'place-' + 'a'.repeat(24)
    const fakePem = '-----' + 'BEG' + 'IN PRIVATE KEY' + '-----\nMIIEv...'
    const fakeRsaPem = '-----' + 'BEG' + 'IN RSA PRIVATE KEY' + '-----\nABC...'
    const sanitized = sanitizeAuditPayload({
      apiKey: fakeKey,
      api_key: 'placeholder-value',
      'xi-api-key': 'xi-12345678901234567890', // made-up value for the redaction test. gitleaks:allow
      privateKey: fakePem,
      private_key: fakeRsaPem,
      bearer: 'eyJhbGciOi...',
      client_secret: 'cs_test_abcdef',
      apiSecret: 'matched-by-secret-substring',
      ok: 'visible',
    }) as Record<string, unknown>

    expect(sanitized.apiKey).toBe('[redacted]')
    expect(sanitized.api_key).toBe('[redacted]')
    expect(sanitized['xi-api-key']).toBe('[redacted]')
    expect(sanitized.privateKey).toBe('[redacted]')
    expect(sanitized.private_key).toBe('[redacted]')
    expect(sanitized.bearer).toBe('[redacted]')
    expect(sanitized.client_secret).toBe('[redacted]')
    expect(sanitized.apiSecret).toBe('[redacted]')
    expect(sanitized.ok).toBe('visible')
  })

  test('redacts string values matching known secret patterns even with benign key names', () => {
    // Content-pattern fallback for the case where an integration logs a
    // secret under an unexpected key (e.g. value, details, note).
    const fakeKey = 'sk-' + 'ant-' + 'a'.repeat(40)
    const fakePem = '-----' + 'BEG' + 'IN PRIVATE KEY' + '-----\nMIIEv...'
    const fakeRsaPem = '-----' + 'BEG' + 'IN RSA PRIVATE KEY' + '-----\nABC...'
    const sanitized = sanitizeAuditPayload({
      value: fakeKey,
      note: fakePem,
      pem: fakeRsaPem,
      ordinary: 'just a regular log message',
    }) as Record<string, unknown>

    expect(sanitized.value).toBe('[redacted]')
    expect(sanitized.note).toBe('[redacted]')
    expect(sanitized.pem).toBe('[redacted]')
    expect(sanitized.ordinary).toBe('just a regular log message')
  })

  test('bounds large strings and arrays before JSONB insert', () => {
    const sanitized = sanitizeAuditPayload({
      text: 'x'.repeat(700),
      items: Array.from({ length: 55 }, (_, index) => index),
    }) as { text: string; items: unknown[] }

    expect(sanitized.text.length).toBeLessThan(560)
    expect(sanitized.text).toContain('truncated')
    expect(sanitized.items).toHaveLength(51)
    expect(String(sanitized.items.at(-1))).toContain('truncated 5 items')
  })
})
