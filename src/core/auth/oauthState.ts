import { createHmac, timingSafeEqual } from 'crypto'

type OAuthStatePayload = Record<string, unknown>

function getStateSecret(): string {
  const secret = process.env.NXFLO_OAUTH_STATE_SECRET?.trim()
  if (secret) return secret

  // Only allow hardcoded fallback in local development
  if (process.env.NODE_ENV === 'development' && !process.env.PUBLIC_URL) {
    return 'nxflo-dev-oauth-state-secret'
  }

  throw new Error(
    'NXFLO_OAUTH_STATE_SECRET must be set. Only omittable in NODE_ENV=development without PUBLIC_URL.'
  )
}

function sign(data: string): string {
  return createHmac('sha256', getStateSecret()).update(data).digest('base64url')
}

function parsePayload(encoded: string): OAuthStatePayload | null {
  try {
    const raw = Buffer.from(encoded, 'base64url').toString('utf-8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as OAuthStatePayload
  } catch {
    return null
  }
}

function safeSigEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf-8')
  const right = Buffer.from(b, 'utf-8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export function issueOAuthState(payload: OAuthStatePayload, ttlMs: number): string {
  const now = Date.now()
  const claims = {
    ...payload,
    iat: now,
    exp: now + ttlMs,
  }
  const encoded = Buffer.from(JSON.stringify(claims), 'utf-8').toString('base64url')
  const sig = sign(encoded)
  return `${encoded}.${sig}`
}

export function consumeOAuthState<T extends OAuthStatePayload>(state: string, expectedFlow: string): T | null {
  const [encoded, providedSig, ...rest] = state.split('.')
  if (!encoded || !providedSig || rest.length > 0) return null

  const expectedSig = sign(encoded)
  if (!safeSigEqual(providedSig, expectedSig)) return null

  const claims = parsePayload(encoded)
  if (!claims) return null

  if (typeof claims.flow !== 'string' || claims.flow !== expectedFlow) return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return null
  if (Date.now() > claims.exp) return null

  return claims as T
}
