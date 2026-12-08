import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { consumeOAuthState, issueOAuthState } from '../src/core/auth/oauthState.js'

describe('oauthState', () => {
  const originalSecret = process.env.NXFLO_OAUTH_STATE_SECRET

  beforeAll(() => {
    process.env.NXFLO_OAUTH_STATE_SECRET = 'test-oauth-state-secret'
  })

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.NXFLO_OAUTH_STATE_SECRET
    else process.env.NXFLO_OAUTH_STATE_SECRET = originalSecret
  })

  test('issues and consumes valid signed state', () => {
    const state = issueOAuthState({ flow: 'google_calendar', client: 'acme' }, 60_000)
    const claims = consumeOAuthState<{ client: string }>(state, 'google_calendar')
    expect(claims?.client).toBe('acme')
  })

  test('rejects state for wrong flow', () => {
    const state = issueOAuthState({ flow: 'google_calendar', client: 'acme' }, 60_000)
    const claims = consumeOAuthState<{ client: string }>(state, 'public_google_login')
    expect(claims).toBeNull()
  })

  test('rejects tampered state', () => {
    const state = issueOAuthState({ flow: 'google_calendar', client: 'acme' }, 60_000)
    const tampered = `${state.slice(0, -1)}x`
    const claims = consumeOAuthState<{ client: string }>(tampered, 'google_calendar')
    expect(claims).toBeNull()
  })

  test('rejects expired state', () => {
    const state = issueOAuthState({ flow: 'google_calendar', client: 'acme' }, -1)
    const claims = consumeOAuthState<{ client: string }>(state, 'google_calendar')
    expect(claims).toBeNull()
  })
})
