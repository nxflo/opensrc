/**
 * Token-level invariants for the impersonation feature shipped in PR #62.
 *
 * Full flow tests (issue session → set cookie → resolve via
 * getWorkspaceAuthContext) require a live workspace + Postgres session
 * row, covered by an integration smoke. These tests pin the *signing
 * surface* — that imp claims survive HMAC round-trip and tampering is
 * still rejected.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { consumeOAuthState, issueOAuthState } from '../src/core/auth/oauthState.js'

interface ImpClaims {
  client: string
  imp?: boolean
  originalClient?: string
  originalDisplayName?: string
}

describe('impersonation token claims', () => {
  const originalSecret = process.env.NXFLO_OAUTH_STATE_SECRET

  beforeAll(() => {
    process.env.NXFLO_OAUTH_STATE_SECRET = 'test-imp-secret'
  })

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.NXFLO_OAUTH_STATE_SECRET
    else process.env.NXFLO_OAUTH_STATE_SECRET = originalSecret
  })

  test('imp + originalClient + originalDisplayName round-trip via HMAC', () => {
    const token = issueOAuthState({
      flow: 'workspace_access',
      sid: 'sid_test_001',
      client: 'acme-plumbing',
      version: 0,
      fid: 'fam_test_001',
      imp: true,
      originalClient: 'nxflo',
      originalDisplayName: 'NXFLO',
    }, 60_000)

    const claims = consumeOAuthState<ImpClaims>(token, 'workspace_access')
    expect(claims?.client).toBe('acme-plumbing')
    expect(claims?.imp).toBe(true)
    expect(claims?.originalClient).toBe('nxflo')
    expect(claims?.originalDisplayName).toBe('NXFLO')
  })

  test('non-imp tokens omit imp fields', () => {
    const token = issueOAuthState({
      flow: 'workspace_access',
      sid: 'sid_test_002',
      client: 'nxflo',
      version: 0,
      fid: 'fam_test_002',
    }, 60_000)

    const claims = consumeOAuthState<ImpClaims>(token, 'workspace_access')
    expect(claims?.imp).toBeUndefined()
    expect(claims?.originalClient).toBeUndefined()
  })

  test('tampering with imp flag invalidates signature', () => {
    const token = issueOAuthState({
      flow: 'workspace_access',
      sid: 'sid_test_003',
      client: 'nxflo',
      version: 0,
      fid: 'fam_test_003',
      imp: false,
    }, 60_000)

    // Decode payload, flip imp, re-encode, keep signature → must reject.
    const [encoded, sig] = token.split('.')
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'))
    payload.imp = true
    payload.originalClient = 'evil-client'
    const forgedEncoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const forged = `${forgedEncoded}.${sig}`

    const claims = consumeOAuthState<ImpClaims>(forged, 'workspace_access')
    expect(claims).toBeNull()
  })

  test('imp token expires at exp claim', () => {
    const token = issueOAuthState({
      flow: 'workspace_access',
      sid: 'sid_test_004',
      client: 'acme-plumbing',
      version: 0,
      fid: 'fam_test_004',
      imp: true,
      originalClient: 'nxflo',
      originalDisplayName: 'NXFLO',
    }, -1) // negative TTL → already expired

    const claims = consumeOAuthState<ImpClaims>(token, 'workspace_access')
    expect(claims).toBeNull()
  })
})
