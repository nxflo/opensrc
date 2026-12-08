import {
  consumeOAuthState as consumeSignedOAuthState,
  issueOAuthState,
} from '../../../core/auth/oauthState.js'
import {
  bumpWorkspaceSessionVersion,
  createWorkspace,
  findWorkspaceByEmail,
  generateToken,
  hashPassword,
  listWorkspaces,
  normalizeWorkspaceClientName,
} from '../../../core/auth/workspaces.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'
import type {
  IssueWorkspaceSessionOptions,
  WorkspaceSessionUser,
} from '../../../core/auth/sessionTokens.js'
import { ensureOwnerSeatForWorkspace } from '../../../core/auth/seats.js'
import type { WorkspaceLoginPrincipal } from '../../../core/auth/seats.js'
import {
  issueWorkspaceSession,
  revokeImpersonationSession,
  revokeWorkspaceSession,
  revokeWorkspaceSessionsByClient,
  rotateWorkspaceSession,
  validateWorkspaceAccessToken,
} from '../../../core/auth/sessionTokens.js'
import { recordAuthMetric } from '../../../core/observability/safetyMetrics.js'

type LogLevel = 'info' | 'warn' | 'error'
type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  source: WorkspaceAuthSource
  sessionId: string
  user?: WorkspaceSessionUser
  effectiveRole?: WorkspaceRecord['role']
}

interface WorkspaceSessionResponse {
  accessToken: string
  refreshToken: string
  accessTokenExpiresInMs: number
  refreshTokenExpiresInMs: number
  sessionId: string
}

interface RefreshTokenInput {
  token: string | null
  source: 'body' | 'cookie' | null
}

interface AuthRouteDeps {
  sendJson: JsonResponse
  corsJson: (req: Request, data: unknown, status?: number) => Response
  corsPreflight: (req: Request) => Response
  applyCors: (req: Request, res: Response) => Response
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  unauthorized: () => Response
  withHeaders: (res: Response) => Response
  serveHtml: (body: Buffer | Uint8Array | string) => Response
  requestIp: () => string
  isRateLimited: (key: string, maxReqs?: number) => boolean
  isLoginLimited: (key: string) => boolean
  wantsBearerAuthMode: (req: Request) => boolean
  validateCookieCsrf: (req: Request) => CsrfResult
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  getRefreshTokenFromRequest: (req: Request, bodyToken?: string) => RefreshTokenInput
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  getCookie: (req: Request, name: string) => string | null
  authenticateWithPassword: (email: string, password: string) => Promise<WorkspaceLoginPrincipal | null>
  consumeWorkspaceInvite: (inviteToken: string) => Promise<WorkspaceRecord | null>
  consumeSeatInvite: (seatInviteToken: string, password: string) => Promise<WorkspaceLoginPrincipal | null>
  issueWorkspaceSession: (workspace: WorkspaceRecord, options?: IssueWorkspaceSessionOptions) => Promise<WorkspaceSessionResponse>
  isLegacyWorkspaceTokenExchangeEnabled: () => boolean
  validateToken: (token: string) => Promise<WorkspaceRecord | null>
  impersonationCookieName: string
  clearSessionCookies: (res: Response) => void
  clearImpersonationCookie: (res: Response) => void
  appendSessionCookies: (res: Response, session: WorkspaceSessionResponse) => void
  buildSessionAuthHttpResponse: (
    req: Request,
    session: WorkspaceSessionResponse,
    workspace: WorkspaceRecord,
  ) => Response
  closeWebSocketsForSession: (sessionId: string, reason: string) => number
  closeWebSocketsForClient: (client: string, reason: string) => number
  publicUrl: string
}

const AUTH_ROUTES = new Set([
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/exchange',
  '/api/auth/refresh',
  '/api/auth/revoke',
  '/api/auth/revoke-all',
  '/api/auth/google',
  '/api/auth/google/callback',
])

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? ''
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? ''
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const ENABLE_PUBLIC_GOOGLE_LOGIN = process.env.NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN === '1'
// Google sign-ins from this email domain (e.g. example.com) get a workspace on first login.
// Unset = no auto-provisioning; only already-provisioned accounts can sign in.
const GOOGLE_AUTOPROVISION_DOMAIN = (process.env.NXFLO_GOOGLE_AUTOPROVISION_DOMAIN ?? '').trim().toLowerCase().replace(/^@/, '')

export function isAuthRoute(pathname: string): boolean {
  return AUTH_ROUTES.has(pathname)
}

export function logAuthRouteStartupWarnings(
  logEvent: AuthRouteDeps['logEvent'],
): void {
  if (ENABLE_PUBLIC_GOOGLE_LOGIN) return
  logEvent('warn', 'google_oauth_disabled', {
    message: 'Google OAuth endpoints are disabled by env.',
    endpoint: '/api/auth/google',
  })
}

export async function handleAuthRoute(
  pathname: string,
  req: Request,
  url: URL,
  deps: AuthRouteDeps,
): Promise<Response | null> {
  if (!isAuthRoute(pathname)) return null

  if (pathname === '/api/auth/signup') {
    return handleSignup(req, deps)
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    return handleLogin(req, deps)
  }

  if (pathname === '/api/auth/exchange' && req.method === 'POST') {
    return handleExchange(req, deps)
  }

  if (pathname === '/api/auth/refresh' && req.method === 'POST') {
    return handleRefresh(req, deps)
  }

  if (pathname === '/api/auth/revoke' && req.method === 'POST') {
    return handleRevoke(req, deps)
  }

  if (pathname === '/api/auth/revoke-all' && req.method === 'POST') {
    return handleRevokeAll(req, deps)
  }

  if (pathname === '/api/auth/google' && req.method === 'GET') {
    return handleGoogleLogin(deps)
  }

  if (pathname === '/api/auth/google/callback' && req.method === 'GET') {
    return handleGoogleCallback(url, deps)
  }

  return null
}

async function handleSignup(req: Request, deps: AuthRouteDeps): Promise<Response | null> {
  if (req.method === 'OPTIONS') return deps.corsPreflight(req)
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  const ip = deps.requestIp()
  if (deps.isRateLimited(`signup:${ip}`, 5)) {
    deps.logEvent('warn', 'auth_signup_rate_limited', { ip })
    return deps.corsJson(req, { error: 'Too many signup attempts. Try again in a minute.' }, 429)
  }

  let body: { email?: string; password?: string; displayName?: string }
  try {
    body = await req.json()
  } catch {
    return deps.corsJson(req, { error: 'Invalid JSON.' }, 400)
  }

  const email = body.email?.trim().toLowerCase() ?? ''
  const password = body.password ?? ''
  const displayName = body.displayName?.trim() ?? ''
  if (!isEmail(email)) return deps.corsJson(req, { error: 'Valid email required.' }, 400)
  if (password.length < 12) {
    return deps.corsJson(req, { error: 'Password must be at least 12 characters.' }, 400)
  }

  const existing = await findWorkspaceByEmail(email)
  if (existing) {
    return deps.corsJson(req, { error: 'An account with that email already exists. Try logging in.' }, 409)
  }

  const client = await createUniqueClientName(displayName || email.split('@')[0])
  const record: WorkspaceRecord = {
    token: generateToken(),
    client,
    displayName: displayName || email,
    createdAt: new Date().toISOString(),
    active: true,
    sessionVersion: 0,
    email,
    passwordHash: await hashPassword(password),
  }

  try {
    await createWorkspace(record)
  } catch (err) {
    deps.logEvent('error', 'auth_signup_failed', {
      email,
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.corsJson(req, { error: 'Could not create account. Please try again.' }, 500)
  }

  deps.logEvent('info', 'auth_signup_success', { email, client: record.client, ip })
  const user = await ensureOwnerSeatForWorkspace(record)
  const session = await issueWorkspaceSession(record, { user: user ?? undefined })
  const response = deps.buildSessionAuthHttpResponse(req, session, record)
  return deps.applyCors(req, response)
}

async function handleLogin(req: Request, deps: AuthRouteDeps): Promise<Response> {
  if (!deps.wantsBearerAuthMode(req)) {
    const csrf = deps.validateCookieCsrf(req)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  const ip = deps.requestIp()
  if (deps.isLoginLimited(ip)) {
    recordAuthMetric('loginFailure')
    deps.logEvent('warn', 'auth_login_limited', { ip, reason: 'ip_rate_limit' })
    return deps.sendJson({ error: 'Too many login attempts. Try again in a minute.' }, 429)
  }

  let body: { email?: string; password?: string }
  try {
    body = await req.json()
  } catch {
    recordAuthMetric('loginFailure')
    return deps.sendJson({ error: 'Invalid request' }, 400)
  }

  if (!body.email?.trim() || !body.password) {
    recordAuthMetric('loginFailure')
    return deps.sendJson({ error: 'Email and password required' }, 400)
  }

  const email = body.email.trim().toLowerCase()
  if (deps.isLoginLimited(`${email}:${ip}`)) {
    recordAuthMetric('loginFailure')
    deps.logEvent('warn', 'auth_login_limited', { ip, email, reason: 'email_ip_rate_limit' })
    return deps.sendJson({ error: 'Too many login attempts. Try again in a minute.' }, 429)
  }

  const principal = await deps.authenticateWithPassword(body.email, body.password)
  if (!principal) {
    recordAuthMetric('loginFailure')
    deps.logEvent('warn', 'auth_login_failed', { email, ip, reason: 'invalid_credentials' })
    return deps.sendJson({ error: 'Invalid email or password' }, 401)
  }

  const session = await deps.issueWorkspaceSession(principal.workspace, { user: principal.user })
  recordAuthMetric('loginSuccess')
  return deps.buildSessionAuthHttpResponse(req, session, principal.workspace)
}

async function handleExchange(req: Request, deps: AuthRouteDeps): Promise<Response> {
  if (!deps.wantsBearerAuthMode(req)) {
    const csrf = deps.validateCookieCsrf(req)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  let body: { workspaceToken?: string; inviteToken?: string; seatInviteToken?: string; password?: string }
  try {
    body = await req.json()
  } catch {
    recordAuthMetric('exchangeFailure')
    return deps.sendJson({ error: 'Invalid request' }, 400)
  }

  const inviteToken = body.inviteToken?.trim() ?? ''
  const seatInviteToken = body.seatInviteToken?.trim() ?? ''
  const workspaceToken = body.workspaceToken?.trim() ?? ''
  if (!inviteToken && !seatInviteToken && !workspaceToken) {
    recordAuthMetric('exchangeFailure')
    return deps.sendJson({ error: 'inviteToken, seatInviteToken, or workspaceToken required' }, 400)
  }

  let principal: WorkspaceLoginPrincipal | null = null
  if (seatInviteToken) {
    const password = body.password ?? ''
    if (password.length < 12) {
      recordAuthMetric('exchangeFailure')
      return deps.sendJson({ error: 'Password must be at least 12 characters.' }, 400)
    }
    principal = await deps.consumeSeatInvite(seatInviteToken, password)
  } else if (inviteToken) {
    const workspace = await deps.consumeWorkspaceInvite(inviteToken)
    principal = workspace ? { workspace } : null
  } else if (deps.isLegacyWorkspaceTokenExchangeEnabled()) {
    const workspace = await deps.validateToken(workspaceToken)
    principal = workspace ? { workspace } : null
  }

  if (!principal) {
    recordAuthMetric('exchangeFailure')
    return deps.unauthorized()
  }

  const session = await deps.issueWorkspaceSession(principal.workspace, { user: principal.user })
  recordAuthMetric('exchangeSuccess')
  return deps.buildSessionAuthHttpResponse(req, session, principal.workspace)
}

async function handleRefresh(req: Request, deps: AuthRouteDeps): Promise<Response> {
  let body: { refreshToken?: string }
  try {
    body = await req.json()
  } catch {
    recordAuthMetric('refreshFailure')
    return deps.sendJson({ error: 'Invalid request' }, 400)
  }

  const refreshInput = deps.getRefreshTokenFromRequest(req, body.refreshToken)
  if (!refreshInput.token) {
    recordAuthMetric('refreshFailure')
    return deps.sendJson({ error: 'refreshToken required' }, 400)
  }

  if (refreshInput.source === 'cookie' || !deps.wantsBearerAuthMode(req)) {
    const csrf = deps.validateCookieCsrf(req)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  const session = await rotateWorkspaceSession(refreshInput.token)
  if (!session) {
    recordAuthMetric('refreshFailure')
    const denied = deps.unauthorized()
    deps.clearSessionCookies(denied)
    return denied
  }

  const workspace = await validateWorkspaceAccessToken(session.accessToken)
  if (!workspace) {
    recordAuthMetric('refreshFailure')
    const denied = deps.unauthorized()
    deps.clearSessionCookies(denied)
    return denied
  }

  recordAuthMetric('refreshSuccess')
  return deps.buildSessionAuthHttpResponse(req, session, workspace)
}

async function handleRevoke(req: Request, deps: AuthRouteDeps): Promise<Response> {
  let body: { refreshToken?: string }
  try {
    body = await req.json()
  } catch {
    return deps.sendJson({ error: 'Invalid request' }, 400)
  }

  const refreshInput = deps.getRefreshTokenFromRequest(req, body.refreshToken)
  if (!refreshInput.token) return deps.sendJson({ error: 'refreshToken required' }, 400)

  if (refreshInput.source === 'cookie' || !deps.wantsBearerAuthMode(req)) {
    const csrf = deps.validateCookieCsrf(req)
    if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  }

  const auth = await deps.getWorkspaceAuthContext(req).catch(() => null)
  const ok = await revokeWorkspaceSession(refreshInput.token, 'user_logout')
  if (auth?.sessionId) deps.closeWebSocketsForSession(auth.sessionId, 'Session ended.')

  const impCookie = deps.getCookie(req, deps.impersonationCookieName)
  if (impCookie) {
    try {
      await revokeImpersonationSession(impCookie)
    } catch {
      // best effort
    }
  }

  const res = deps.sendJson({ ok })
  deps.clearSessionCookies(res)
  deps.clearImpersonationCookie(res)
  return res
}

async function handleRevokeAll(req: Request, deps: AuthRouteDeps): Promise<Response> {
  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const bumped = await bumpWorkspaceSessionVersion(auth.workspace.token)
  if (!bumped) return deps.sendJson({ error: 'Workspace not found' }, 404)

  const revoked = await revokeWorkspaceSessionsByClient(auth.workspace.client, 'workspace_revoke_all')
  deps.closeWebSocketsForClient(auth.workspace.client, 'Workspace sessions were revoked.')
  const res = deps.sendJson({ ok: true, revoked })
  deps.clearSessionCookies(res)
  return res
}

function handleGoogleLogin(deps: AuthRouteDeps): Response {
  if (!ENABLE_PUBLIC_GOOGLE_LOGIN) return deps.withHeaders(new Response('Not found', { status: 404 }))
  if (!GOOGLE_CLIENT_ID) return deps.sendJson({ error: 'Google OAuth not configured' }, 500)

  const state = issuePublicGoogleOAuthState()
  const redirectUri = `${deps.publicUrl}/api/auth/google/callback`
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'online',
    prompt: 'select_account',
  })
  return deps.withHeaders(Response.redirect(`${GOOGLE_AUTH_URL}?${params}`, 302))
}

async function handleGoogleCallback(url: URL, deps: AuthRouteDeps): Promise<Response> {
  if (!ENABLE_PUBLIC_GOOGLE_LOGIN) return deps.withHeaders(new Response('Not found', { status: 404 }))

  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (!code || !state || !consumePublicGoogleOAuthState(state)) {
    return oauthCallbackFallbackHtml(deps)
  }

  const token = await exchangeGoogleOAuthCode(code, deps.publicUrl)
  if (!token) return oauthCallbackFallbackHtml(deps)

  const user = await fetchGoogleUser(token)
  if (!user) return oauthCallbackFallbackHtml(deps)

  const email = user.email.toLowerCase().trim()
  let workspace = await findWorkspaceByEmail(email)
  if (!workspace && GOOGLE_AUTOPROVISION_DOMAIN && email.endsWith(`@${GOOGLE_AUTOPROVISION_DOMAIN}`)) {
    workspace = await autoProvisionGoogleWorkspace(email, user.name, deps)
  }

  if (!workspace) {
    return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><title>Access denied</title></head><body><h2>Access denied</h2><p>Your account is not provisioned for nxflo.</p></body></html>')
  }

  const session = await issueWorkspaceSession(workspace)
  const response = deps.withHeaders(Response.redirect(deps.publicUrl, 302))
  deps.appendSessionCookies(response, session)
  return response
}

async function exchangeGoogleOAuthCode(code: string, publicUrl: string): Promise<string | null> {
  const redirectUri = `${publicUrl}/api/auth/google/callback`
  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  })
  if (!tokenRes.ok) return null
  const tokens = await tokenRes.json() as { access_token?: string }
  return tokens.access_token ?? null
}

async function fetchGoogleUser(accessToken: string): Promise<{ email: string; name?: string } | null> {
  const userRes = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!userRes.ok) return null
  const user = await userRes.json() as { email?: string; name?: string }
  if (!user.email) return null
  return { email: user.email, name: user.name }
}

async function autoProvisionGoogleWorkspace(
  email: string,
  name: string | undefined,
  deps: AuthRouteDeps,
): Promise<WorkspaceRecord> {
  const clientName = normalizeWorkspaceClientName(email.split('@')[0])
  const workspace = {
    token: generateToken(),
    client: clientName,
    displayName: name || email.split('@')[0],
    createdAt: new Date().toISOString(),
    active: true,
    email,
  }
  await createWorkspace(workspace)
  deps.logEvent('info', 'workspace_auto_provisioned', {
    email,
    client: clientName,
    source: 'public_google_oauth',
  })
  return workspace
}

async function createUniqueClientName(seed: string): Promise<string> {
  const normalized = normalizeWorkspaceClientName(seed)
  const client = normalized || `user-${Date.now().toString(36)}`
  let attempt = 0
  let candidate = client
  while (attempt < 8) {
    const clash = (await listWorkspaces()).some(workspace => workspace.client === candidate)
    if (!clash) return candidate
    attempt += 1
    candidate = `${client}-${Math.random().toString(36).slice(2, 6)}`
  }
  return candidate
}

function issuePublicGoogleOAuthState(): string {
  return issueOAuthState({ flow: 'public_google_login' }, 5 * 60 * 1000)
}

function consumePublicGoogleOAuthState(state: string): boolean {
  return Boolean(consumeSignedOAuthState<Record<string, unknown>>(state, 'public_google_login'))
}

function oauthCallbackFallbackHtml(deps: AuthRouteDeps): Response {
  return deps.serveHtml('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/" /><title>Redirecting</title></head><body><p>Redirecting...</p><a href="/">Continue</a></body></html>')
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}
