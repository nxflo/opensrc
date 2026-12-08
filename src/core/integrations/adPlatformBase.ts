import { mkdir, readFile, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import {
  deleteTokenFromDb,
  isPostgresStorageEnabled,
  loadTokenFromDb,
  saveTokenInDb,
} from '../storage/postgresStorage.js'
import { withStorageFallback } from '../storage/storagePolicy.js'

// ── Token storage ───────────────────────────────────────────────────

export interface AdTokenRecord {
  accessToken: string
  refreshToken?: string
  userId?: string
  userName?: string
  email?: string
  expiresAt?: string
  connectedAt: string
  updatedAt: string
  extra?: Record<string, unknown>
}

export interface AdConnectionStatus {
  connected: boolean
  platform: string
  configured?: boolean
  setupState?: 'ready_to_connect' | 'credentials_missing'
  setupMessage?: string
  userId?: string
  userName?: string
  email?: string
  adAccounts?: Array<{ id: string; name: string; currency?: string; status?: string }>
  connectedAt?: string
  updatedAt?: string
}

export function getAdPlatformSetupStatus(checkConfig: () => unknown): Pick<AdConnectionStatus, 'configured' | 'setupState' | 'setupMessage'> {
  try {
    checkConfig()
    return { configured: true, setupState: 'ready_to_connect' }
  } catch (err) {
    return {
      configured: false,
      setupState: 'credentials_missing',
      setupMessage: err instanceof Error ? err.message : 'Ad platform OAuth credentials are not configured.',
    }
  }
}

function integrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

function tokenPath(client: string, platform: string): string {
  return join(integrationsDir(client), `${platform}_ads.json`)
}

async function loadTokenFromFilesystem(client: string, platform: string): Promise<AdTokenRecord | null> {
  const path = tokenPath(client, platform)
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as AdTokenRecord
  } catch (error) {
    const fsError = error as NodeJS.ErrnoException
    if (fsError?.code === 'ENOENT') return null
    return null
  }
}

async function saveTokenToFilesystem(client: string, platform: string, record: AdTokenRecord): Promise<void> {
  const dir = integrationsDir(client)
  await mkdir(dir, { recursive: true })
  await writeFile(tokenPath(client, platform), JSON.stringify(record, null, 2), { mode: 0o600 })
}

async function deleteTokenFromFilesystem(client: string, platform: string): Promise<boolean> {
  try {
    await unlink(tokenPath(client, platform))
    return true
  } catch (error) {
    const fsError = error as NodeJS.ErrnoException
    if (fsError?.code === 'ENOENT') return false
    throw error
  }
}

export async function loadToken(client: string, platform: string): Promise<AdTokenRecord | null> {
  if (isPostgresStorageEnabled()) {
    try {
      const outcome = await withStorageFallback<AdTokenRecord | null>({
        op: 'loadToken',
        opType: 'read',
        client,
        postgres: async () => {
          const record = await loadTokenFromDb(client, platform)
          return record ? record as AdTokenRecord : null
        },
      })
      if (outcome.ok && outcome.value) {
        return outcome.value
      }
    } catch {
      // Let filesystem fallback handle this case.
    }
  }

  const filesystemOutcome = await withStorageFallback<AdTokenRecord | null>({
    op: 'loadToken',
    opType: 'read',
    client,
    filesystem: async () => loadTokenFromFilesystem(client, platform),
  })
  if (filesystemOutcome.ok && filesystemOutcome.value) {
    return filesystemOutcome.value
  }
  return null
}

export async function saveToken(client: string, platform: string, record: AdTokenRecord): Promise<void> {
  const filesystemOutcome = await withStorageFallback<void>({
    op: 'saveToken',
    opType: 'write',
    client,
    filesystem: async () => {
      await saveTokenToFilesystem(client, platform, record)
      return
    },
  })

  if (!filesystemOutcome.ok && !isPostgresStorageEnabled()) {
    return
  }

  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'saveToken',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, platform, record)
        return
      },
    })
  }
}

export async function deleteToken(client: string, platform: string): Promise<boolean> {
  let deleted = false
  if (isPostgresStorageEnabled()) {
    const postgresOutcome = await withStorageFallback<boolean>({
      op: 'deleteToken',
      opType: 'delete',
      client,
      postgres: async () => {
        return deleteTokenFromDb(client, platform)
      },
    })
    if (postgresOutcome.ok && postgresOutcome.value) {
      deleted = true
    }
  }

  const filesystemOutcome = await withStorageFallback<boolean>({
    op: 'deleteToken',
    opType: 'delete',
    client,
    filesystem: async () => {
      return await deleteTokenFromFilesystem(client, platform)
    },
  })
  if (filesystemOutcome.ok && filesystemOutcome.value) {
    deleted = true
  }

  return deleted
}

// ── Token refresh ───────────────────────────────────────────────────

export async function getValidToken(
  client: string,
  platform: string,
  refreshFn?: (record: AdTokenRecord) => Promise<{ accessToken: string; expiresAt?: string; refreshToken?: string }>,
): Promise<string> {
  const record = await loadToken(client, platform)
  if (!record?.accessToken) {
    throw new Error(`${platform} is not connected for this workspace. Use + → Connect ${platform}.`)
  }

  // No expiry or no refresh function — return as-is
  if (!record.expiresAt || !refreshFn) return record.accessToken

  const now = Date.now()
  const expiry = Date.parse(record.expiresAt)
  if (expiry > now + 60_000) return record.accessToken

  // Token expired or expiring within 1 minute — refresh
  const refreshed = await refreshFn(record)
  const updated: AdTokenRecord = {
    ...record,
    accessToken: refreshed.accessToken,
    expiresAt: refreshed.expiresAt,
    refreshToken: refreshed.refreshToken ?? record.refreshToken,
    updatedAt: new Date().toISOString(),
  }
  await saveToken(client, platform, updated)
  return updated.accessToken
}

// ── OAuth helpers ───────────────────────────────────────────────────

export interface OAuthConfig {
  platform: string
  authUrl: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  scopes: string[]
  scopeSeparator?: string // default ','
  /** If true, token endpoint uses Basic auth header instead of body params */
  useBasicAuth?: boolean
  /** Extra params to add to the auth URL */
  extraAuthParams?: Record<string, string>
  /** Extra params to add to the token exchange request */
  extraTokenParams?: Record<string, string>
}

export function buildAuthUrl(config: OAuthConfig, redirectUri: string, state: string): string {
  const sep = config.scopeSeparator ?? ','
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    state,
    scope: config.scopes.join(sep),
    response_type: 'code',
    ...config.extraAuthParams,
  })
  return `${config.authUrl}?${params.toString()}`
}

export async function exchangeCode(
  config: OAuthConfig,
  code: string,
  redirectUri: string,
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; raw: Record<string, unknown> }> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    ...config.extraTokenParams,
  })

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  }

  if (config.useBasicAuth) {
    headers['Authorization'] = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`
  } else {
    body.set('client_id', config.clientId)
    body.set('client_secret', config.clientSecret)
  }

  const res = await fetch(config.tokenUrl, {
    method: 'POST',
    headers,
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  })

  const raw = await res.json() as Record<string, unknown>
  if (!res.ok) {
    const msg = (raw.error_description ?? raw.error ?? raw.message ?? `HTTP ${res.status}`) as string
    throw new Error(`${config.platform} token exchange failed: ${msg}`)
  }

  return {
    accessToken: (raw.access_token as string) ?? '',
    refreshToken: (raw.refresh_token as string) ?? undefined,
    expiresIn: typeof raw.expires_in === 'number' ? raw.expires_in : undefined,
    raw,
  }
}

export async function refreshAccessToken(
  config: OAuthConfig,
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  })

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  }

  if (config.useBasicAuth) {
    headers['Authorization'] = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`
  } else {
    body.set('client_id', config.clientId)
    body.set('client_secret', config.clientSecret)
  }

  const res = await fetch(config.tokenUrl, {
    method: 'POST',
    headers,
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  })

  const raw = await res.json() as Record<string, unknown>
  if (!res.ok) {
    const msg = (raw.error_description ?? raw.error ?? `HTTP ${res.status}`) as string
    throw new Error(`${config.platform} token refresh failed: ${msg}`)
  }

  return {
    accessToken: (raw.access_token as string) ?? '',
    refreshToken: (raw.refresh_token as string) ?? undefined,
    expiresIn: typeof raw.expires_in === 'number' ? raw.expires_in : undefined,
  }
}

// ── API request helper ──────────────────────────────────────────────

export async function apiGet(
  token: string,
  baseUrl: string,
  path: string,
  params?: Record<string, string>,
  options?: { authHeader?: string; extraHeaders?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const query = params ? `?${new URLSearchParams(params).toString()}` : ''
  const authHeader = options?.authHeader ?? `Bearer ${token}`

  const res = await fetch(`${baseUrl}${path}${query}`, {
    headers: {
      'Authorization': authHeader,
      ...options?.extraHeaders,
    },
    signal: AbortSignal.timeout(15_000),
  })

  const body = await res.json() as Record<string, unknown>
  if (!res.ok) {
    const error = body.error as { message?: string } | undefined
    const msg = typeof error === 'object' ? error?.message : (body.message as string)
    throw new Error(`API error: ${msg ?? `HTTP ${res.status}`}`)
  }
  return body
}

// ── Expiry helper ───────────────────────────────────────────────────

export function expiresAtFromSeconds(seconds: number | undefined): string | undefined {
  if (!seconds) return undefined
  return new Date(Date.now() + seconds * 1000).toISOString()
}
