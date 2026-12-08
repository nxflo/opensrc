import React, { useEffect, useState } from 'react'

interface Props {
  onSession(): void
}

type WorkspaceExchangeInput =
  | { kind: 'invite'; token: string }
  | { kind: 'seatInvite'; token: string }
  | { kind: 'workspace'; token: string }

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

function exchangeInputFromHash(rawHash: string): { input: WorkspaceExchangeInput; nextHash: string } | null {
  const hash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash
  if (!hash) return null

  const params = new URLSearchParams(hash)
  const inviteToken = params.get('invite') ?? undefined
  const seatInviteToken = params.get('seatInvite') ?? params.get('seatInviteToken') ?? undefined
  const workspaceToken = params.get('token') ?? undefined
  let input: WorkspaceExchangeInput | null = null
  if (seatInviteToken) input = { kind: 'seatInvite', token: seatInviteToken }
  if (!input && inviteToken) input = { kind: 'invite', token: inviteToken }
  if (!input && workspaceToken) input = { kind: 'workspace', token: workspaceToken }
  if (!input) return null

  params.delete('seatInvite')
  params.delete('seatInviteToken')
  params.delete('invite')
  params.delete('token')
  return {
    input,
    nextHash: params.toString(),
  }
}

function workspaceExchangeBody(input: WorkspaceExchangeInput): Record<string, string> {
  if (input.kind === 'invite') return { inviteToken: input.token }
  if (input.kind === 'seatInvite') return { seatInviteToken: input.token }
  return { workspaceToken: input.token }
}

export function WorkspaceLogin({ onSession }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [seatInviteToken, setSeatInviteToken] = useState('')
  const [setupPassword, setSetupPassword] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)

  // Auto-consume #invite= links first; #token= remains legacy compatibility.
  useEffect(() => {
    function consumeHashInvite() {
      const parsed = exchangeInputFromHash(window.location.hash)
      if (!parsed) return
      const nextUrl = `${window.location.pathname}${window.location.search}${parsed.nextHash ? `#${parsed.nextHash}` : ''}`
      window.history.replaceState({}, '', nextUrl)
      if (parsed.input.kind === 'seatInvite') {
        setSeatInviteToken(parsed.input.token)
        return
      }
      setSeatInviteToken('')
      void exchangeWorkspaceToken(parsed.input)
    }

    consumeHashInvite()
    window.addEventListener('hashchange', consumeHashInvite)
    return () => window.removeEventListener('hashchange', consumeHashInvite)
  }, [])

  async function exchangeWorkspaceToken(input: WorkspaceExchangeInput, nextPassword?: string) {
    setChecking(true)
    setError('')
    try {
      const res = await fetch('/api/auth/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
        },
        body: JSON.stringify({
          ...workspaceExchangeBody(input),
          ...(nextPassword ? { password: nextPassword } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        setError('Invalid or expired invite link.')
        return
      }
      onSession()
    } catch {
      setError('Could not reach server. Try again.')
    } finally {
      setChecking(false)
    }
  }

  function handleSeatInviteSetup(e: React.FormEvent) {
    e.preventDefault()
    if (!seatInviteToken || setupPassword.length < 12) return
    void exchangeWorkspaceToken({ kind: 'seatInvite', token: seatInviteToken }, setupPassword)
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    const em = email.trim()
    const pw = password
    if (!em || !pw) return
    setChecking(true)
    setError('')
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
        },
        body: JSON.stringify({ email: em, password: pw }),
      })
      if (!res.ok) {
        const data = await res.json() as { error?: string }
        setError(data.error ?? 'Login failed.')
        return
      }
      onSession()
    } catch {
      setError('Could not reach server. Try again.')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo"><span className="brand-wordmark">nxflo</span></div>
        <p className="login-sub">
          {seatInviteToken ? 'Set your password to join this workspace.' : 'Sign in to your workspace.'}
        </p>
        {seatInviteToken ? (
          <form onSubmit={handleSeatInviteSetup} className="login-form">
            <input
              className="login-input"
              type="password"
              placeholder="Create password"
              value={setupPassword}
              onChange={e => setSetupPassword(e.target.value)}
              disabled={checking}
              autoFocus
              autoComplete="new-password"
            />
            <button className="login-btn" type="submit" disabled={checking || setupPassword.length < 12}>
              {checking ? 'Joining…' : 'Join workspace'}
            </button>
          </form>
        ) : (
        <form onSubmit={handleLogin} className="login-form">
          <input
            className="login-input"
            type="text"
            placeholder="Email or username"
            value={email}
            onChange={e => setEmail(e.target.value)}
            disabled={checking}
            autoFocus
            autoComplete="username"
          />
          <input
            className="login-input"
            type="password"
            placeholder="Password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            disabled={checking}
            autoComplete="current-password"
          />
          <button className="login-btn" type="submit" disabled={checking || !email.trim() || !password}>
            {checking ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        )}
        {!seatInviteToken && (
          <>
            <div className="login-divider"><span>or</span></div>
            <button
              className="login-btn google-btn"
              type="button"
              disabled={checking}
              onClick={() => { window.location.href = '/api/auth/google' }}
            >
              <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59A14.5 14.5 0 019.5 24c0-1.59.28-3.14.76-4.59l-7.98-6.19A23.99 23.99 0 000 24c0 3.77.9 7.35 2.56 10.52l7.97-5.93z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 5.93C6.51 42.62 14.62 48 24 48z"/></svg>
              Sign in with Google
            </button>
          </>
        )}
        {error && <p className="login-error">{error}</p>}
        <div
          style={{
            marginTop: '28px',
            textAlign: 'center',
            fontFamily: 'var(--font-label)',
            fontSize: '10px',
            letterSpacing: '0.18em',
            textTransform: 'uppercase',
            color: 'rgba(255,255,255,0.45)',
          }}
        >
          New here?{' '}
          <a
            href="/pricing"
            style={{
              color: 'rgba(255,255,255,0.75)',
              textDecoration: 'none',
              borderBottom: '1px solid currentColor',
              paddingBottom: '1px',
            }}
          >
            See plans →
          </a>
        </div>
      </div>
    </div>
  )
}
