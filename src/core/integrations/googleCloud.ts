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

const GOOGLE_OAUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'

const CLOUD_RESOURCE_MANAGER_API = 'https://cloudresourcemanager.googleapis.com/v1'
const CLOUD_DNS_API = 'https://dns.googleapis.com/dns/v1'
const CLOUD_SERVICE_USAGE_API = 'https://serviceusage.googleapis.com/v1'

const BASE_SCOPES: readonly string[] = [
  'openid',
  'email',
  'profile',
]

const CLOUD_SCOPES: readonly string[] = [
  ...BASE_SCOPES,
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/cloud-platform.read-only',
]
const GOOGLE_CLOUD_TOKEN_PLATFORM = 'google_cloud'

export interface GoogleCloudBootstrapRequest {
  projectId?: string
  projectName?: string
  folderId?: string
  billingAccount?: string
  region?: string
  dnsZoneName?: string
  dnsDomain?: string
  createDnsZone?: boolean
  dryRun?: boolean
}

export interface GoogleCloudBootstrapResult {
  projectId: string
  projectName: string
  folderId?: string
  dnsZoneName?: string
  dnsZoneDnsName?: string
  region?: string
  createdProject: boolean
  createdDnsZone: boolean
  warnings: string[]
  steps: string[]
}

export interface GoogleCloudConnectionStatus {
  connected: boolean
  email?: string
  scope?: string
  expiresAt?: string
  connectedAt?: string
  updatedAt?: string
  hasRefreshToken: boolean
  grantedScopes: string[]
  bootstrap?: {
    projectId?: string
    projectName?: string
    folderId?: string
    region?: string
    dnsZoneName?: string
    dnsZoneDnsName?: string
    billingAccount?: string
    lastProvisionedAt?: string
    lastProvisionedProject?: string
  }
}

interface GoogleCloudTokenRecord {
  refreshToken: string
  accessToken?: string
  expiresAt?: string
  scope?: string
  tokenType?: string
  idToken?: string
  email?: string
  requestedScopes?: string[]
  grantedScopes?: string[]
  connectedAt: string
  updatedAt: string
  bootstrap?: {
    projectId?: string
    projectName?: string
    folderId?: string
    region?: string
    dnsZoneName?: string
    dnsZoneDnsName?: string
    billingAccount?: string
    lastProvisionedAt?: string
    lastProvisionedProject?: string
    warnings?: string[]
    steps?: string[]
    status?: 'connected' | 'needs-provision'
  }
}

interface GoogleCloudConfig {
  clientId: string
  clientSecret: string
}

function getGoogleCloudConfig(): GoogleCloudConfig {
  const clientId = process.env.GOOGLE_CLOUD_CLIENT_ID
    ?? process.env.NXFLO_GOOGLE_CLOUD_CLIENT_ID
    ?? process.env.GOOGLE_CLIENT_ID
    ?? process.env.NXFLO_GOOGLE_CLIENT_ID
    ?? ''
  const clientSecret = process.env.GOOGLE_CLOUD_CLIENT_SECRET
    ?? process.env.NXFLO_GOOGLE_CLOUD_CLIENT_SECRET
    ?? process.env.GOOGLE_CLIENT_SECRET
    ?? process.env.NXFLO_GOOGLE_CLIENT_SECRET
    ?? ''

  if (!clientId || !clientSecret) {
    throw new Error('Google Cloud OAuth is not configured. Set GOOGLE_CLOUD_CLIENT_ID and GOOGLE_CLOUD_CLIENT_SECRET.')
  }

  return { clientId, clientSecret }
}

export function getGoogleCloudOAuthRedirectUri(publicUrl: string): string {
  const configured = process.env.GOOGLE_CLOUD_OAUTH_REDIRECT_URI ?? process.env.NXFLO_GOOGLE_CLOUD_OAUTH_REDIRECT_URI
  if (configured?.trim()) return configured.trim()
  return `${publicUrl.replace(/\/+$/, '')}/api/integrations/google/cloud/callback`
}

function getCloudIntegrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

function tokenPath(client: string): string {
  return join(getCloudIntegrationsDir(client), 'google_cloud.json')
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value)))
}

function splitScopes(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(/[\s,]+/).map(scope => scope.trim()).filter(Boolean)
}

function sanitizeRequestedScopes(requested: GoogleCloudBootstrapRequest | undefined): string[] {
  const request = requested?.projectId || requested?.dnsDomain || requested?.billingAccount || requested?.folderId || requested?.region || requested?.dnsZoneName || requested?.projectName
  if (!request && !requested?.createDnsZone) return [...CLOUD_SCOPES]
  return [...CLOUD_SCOPES]
}

function decodeJwtPayload(idToken: string): Record<string, unknown> | null {
  const parts = idToken.split('.')
  if (parts.length < 2) return null
  const payload = parts[1]
  if (!payload) return null
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function isoFromExpiresIn(seconds: number | undefined): string | undefined {
  if (!seconds || Number.isNaN(seconds)) return undefined
  return new Date(Date.now() + seconds * 1000).toISOString()
}

function parseIso(value: string | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

function normalizeProjectId(raw: string): string {
  const fallback = 'nxflo-workspace'
  const trimmed = raw.trim().toLowerCase()
  const base = trimmed
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!base || base.length < 4) return fallback
  return base.slice(0, 30)
}

function normalizeDnsLabel(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  return trimmed
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
}

function normalizeDnsDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '') + '.'
}

function buildDnsZoneName(client: string): string {
  const base = normalizeDnsLabel(`${client}-zone`)
  if (base.length >= 3) return base.slice(0, 63)
  return `nxflo-${base}`.slice(0, 63)
}

function getBootstrapSeedFromInputs(client: string, input: GoogleCloudBootstrapRequest): {
  projectId: string
  projectName: string
  dnsDomain: string
} {
  const projectId = normalizeProjectId(input.projectId || `${client}-${Date.now().toString(36).slice(-6)}`)
  const projectName = (input.projectName || `NXFLO workspace ${client}`).trim() || `NXFLO workspace ${client}`
  const dnsDomain = input.dnsDomain ? normalizeDnsDomain(input.dnsDomain) : ''
  return { projectId, projectName, dnsDomain }
}

function getIntegrationsDir(client: string): string {
  return getCloudIntegrationsDir(client)
}

async function loadTokenRecord(client: string): Promise<GoogleCloudTokenRecord | null> {
  if (isPostgresStorageEnabled()) {
    const dbOutcome = await withStorageFallback<GoogleCloudTokenRecord | null>({
      op: 'googleCloudTokenLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, GOOGLE_CLOUD_TOKEN_PLATFORM)
        return record ? record as GoogleCloudTokenRecord : null
      },
    })
    if (dbOutcome.ok && dbOutcome.value) {
      return dbOutcome.value
    }
  }

  const fsOutcome = await withStorageFallback<GoogleCloudTokenRecord | null>({
    op: 'googleCloudTokenLoad',
    opType: 'read',
    client,
    filesystem: async () => {
      try {
        const raw = await readFile(tokenPath(client), 'utf-8')
        return JSON.parse(raw) as GoogleCloudTokenRecord
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return null
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) {
    return fsOutcome.value
  }
  return null
}

async function saveTokenRecord(client: string, record: GoogleCloudTokenRecord): Promise<void> {
  const fsOutcome = await withStorageFallback<void>({
    op: 'googleCloudTokenSave',
    opType: 'write',
    client,
    filesystem: async () => {
      const dir = getIntegrationsDir(client)
      await mkdir(dir, { recursive: true })
      await writeFile(tokenPath(client), JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      return
    },
  })

  if (!fsOutcome.ok && !isPostgresStorageEnabled()) return

  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'googleCloudTokenSave',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, GOOGLE_CLOUD_TOKEN_PLATFORM, record)
        return
      },
    })
  }
}

async function tokenRequest(form: URLSearchParams): Promise<Record<string, unknown>> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })

  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { raw: text }
    }
  }

  if (!res.ok) {
    const err = typeof parsed.error_description === 'string'
      ? parsed.error_description
      : typeof parsed.error === 'string'
        ? parsed.error
        : `HTTP ${res.status}`
    throw new Error(`Google token request failed: ${err}`)
  }

  return parsed
}

async function resolveEmailFromAccessToken(accessToken: string): Promise<string | undefined> {
  const res = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) return undefined
  const data = await res.json() as { email?: string }
  return typeof data.email === 'string' ? data.email : undefined
}

async function getValidAccessToken(client: string): Promise<{ token: string; record: GoogleCloudTokenRecord }> {
  const cfg = getGoogleCloudConfig()
  const record = await loadTokenRecord(client)
  if (!record || !record.refreshToken) {
    throw new Error('Google Cloud is not connected for this workspace.')
  }

  const now = Date.now()
  const expiry = parseIso(record.expiresAt)
  if (record.accessToken && expiry > now + 60_000) {
    return { token: record.accessToken, record }
  }

  const refreshed = await tokenRequest(new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  }))

  const accessToken = typeof refreshed.access_token === 'string' ? refreshed.access_token : ''
  if (!accessToken) throw new Error('Google Cloud refresh did not return an access token.')

  const idToken = typeof refreshed.id_token === 'string' ? refreshed.id_token : undefined
  const jwtPayload = idToken ? decodeJwtPayload(idToken) : null
  const jwtEmail = typeof jwtPayload?.email === 'string' ? jwtPayload.email : undefined
  const resolvedEmail = jwtEmail || (await resolveEmailFromAccessToken(accessToken)) || record.email

  const next: GoogleCloudTokenRecord = {
    ...record,
    accessToken,
    expiresAt: isoFromExpiresIn(Number(refreshed.expires_in ?? 0)),
    scope: typeof refreshed.scope === 'string' ? refreshed.scope : record.scope,
    tokenType: typeof refreshed.token_type === 'string' ? refreshed.token_type : record.tokenType,
    idToken: idToken ?? record.idToken,
    email: resolvedEmail,
    requestedScopes: sanitizeRequestedScopes(undefined),
    grantedScopes: splitScopes(typeof refreshed.scope === 'string' ? refreshed.scope : record.scope),
    updatedAt: new Date().toISOString(),
  }
  await saveTokenRecord(client, next)
  return { token: accessToken, record: next }
}

async function cloudRequest(
  client: string,
  baseUrl: string,
  path: string,
  init: { method?: string; query?: Record<string, string | number | boolean | undefined | null>; body?: unknown } = {},
): Promise<Record<string, unknown> | string[]> {
  const { token } = await getValidAccessToken(client)
  const method = init.method ?? 'GET'

  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(init.query ?? {})) {
    if (value === undefined || value === null || value === '') continue
    query.set(key, String(value))
  }

  const url = query.toString() ? `${baseUrl}${path}?${query.toString()}` : `${baseUrl}${path}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })

  const text = await res.text()
  let parsed: Record<string, unknown> | string[] = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown> | string[]
    } catch {
      parsed = { raw: text }
    }
  }

  if (!res.ok) {
    const message =
      typeof (parsed as Record<string, unknown>).error === 'object'
        ? (typeof ((parsed as Record<string, unknown>).error as { message?: string })?.message === 'string'
          ? ((parsed as Record<string, unknown>).error as { message?: string }).message
          : undefined)
        : undefined
    throw new Error(`Google Cloud request failed: ${message ?? `HTTP ${res.status}`}`)
  }

  if (typeof parsed === 'string') return parsed
  return parsed
}

async function getOperationResult(client: string, operationName: string): Promise<void> {
  const maxChecks = 10
  for (let attempt = 0; attempt < maxChecks; attempt++) {
    const response = await cloudRequest(client, CLOUD_RESOURCE_MANAGER_API, `/${encodeURIComponent(operationName)}`, { method: 'GET' }) as Record<string, unknown>
    const done = Boolean(response.done)
    if (done) {
      const error = response.error
      if (error) {
        const msg = typeof error === 'object' && error !== null
          ? (typeof (error as { message?: string }).message === 'string'
            ? (error as { message?: string }).message
            : JSON.stringify(error))
          : 'Cloud operation failed.'
        throw new Error(typeof msg === 'string' ? msg : 'Cloud operation failed.')
      }
      return
    }
    await new Promise(resolve => setTimeout(resolve, 1200))
  }
  throw new Error('Google Cloud operation timed out. The project may still be provisioning.')
}

async function getDnsManagedZone(client: string, projectId: string, zoneName: string): Promise<boolean> {
  try {
    await cloudRequest(client, CLOUD_DNS_API, `/projects/${encodeURIComponent(projectId)}/managedZones/${encodeURIComponent(zoneName)}`)
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message.toLowerCase() : ''
    if (message.includes('404')) return false
    throw err
  }
}

function isTruthy(v: unknown): boolean {
  return v === true || v === '1' || v === 1 || v === 'true' || v === 'TRUE'
}

export function parseGoogleCloudBootstrapQuery(raw: string | null): GoogleCloudBootstrapRequest | undefined {
  if (!raw) return undefined
  const params = new URLSearchParams(raw)
  if ([...params.keys()].length === 0) return undefined

  const projectId = params.get('projectId')?.trim()
  const projectName = params.get('projectName')?.trim()
  const folderId = params.get('folderId')?.trim()
  const billingAccount = params.get('billingAccount')?.trim()
  const region = params.get('region')?.trim()
  const dnsZoneName = params.get('dnsZoneName')?.trim()
  const dnsDomain = params.get('dnsDomain')?.trim()
  const createDnsZone = isTruthy(params.get('createDnsZone'))
  const dryRun = isTruthy(params.get('dryRun'))

  return {
    projectId: projectId && projectId.length > 0 ? projectId : undefined,
    projectName: projectName && projectName.length > 0 ? projectName : undefined,
    folderId: folderId && folderId.length > 0 ? folderId : undefined,
    billingAccount: billingAccount && billingAccount.length > 0 ? billingAccount : undefined,
    region: region && region.length > 0 ? region : undefined,
    dnsZoneName: dnsZoneName && dnsZoneName.length > 0 ? dnsZoneName : undefined,
    dnsDomain: dnsDomain && dnsDomain.length > 0 ? dnsDomain : undefined,
    createDnsZone,
    dryRun,
  }
}

export function getGoogleCloudAuthUrl(state: string, redirectUri: string): string {
  const scopes = CLOUD_SCOPES
  const params = new URLSearchParams({
    client_id: getGoogleCloudConfig().clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    scope: scopes.join(' '),
    state,
  })
  return `${GOOGLE_OAUTH_URL}?${params.toString()}`
}

export async function exchangeGoogleCloudCode(
  client: string,
  code: string,
  redirectUri: string,
): Promise<GoogleCloudConnectionStatus> {
  const cfg = getGoogleCloudConfig()
  const existing = await loadTokenRecord(client)
  const token = await tokenRequest(new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
  }))

  const accessToken = typeof token.access_token === 'string' ? token.access_token : ''
  if (!accessToken) throw new Error('Google Cloud did not return an access token.')

  const refreshToken = typeof token.refresh_token === 'string'
    ? token.refresh_token
    : existing?.refreshToken
  if (!refreshToken) {
    throw new Error('Google Cloud did not return a refresh token. Revoke existing app access and reconnect.')
  }

  const idToken = typeof token.id_token === 'string' ? token.id_token : undefined
  const jwtPayload = idToken ? decodeJwtPayload(idToken) : null
  const jwtEmail = typeof jwtPayload?.email === 'string' ? jwtPayload.email : undefined
  const resolvedEmail = jwtEmail ?? await resolveEmailFromAccessToken(accessToken) ?? existing?.email
  const scope = typeof token.scope === 'string' ? token.scope : CLOUD_SCOPES.join(' ')
  const grantedScopes = splitScopes(scope)

  const now = new Date().toISOString()
  const record: GoogleCloudTokenRecord = {
    refreshToken,
    accessToken,
    expiresAt: isoFromExpiresIn(Number(token.expires_in ?? 0)),
    scope,
    tokenType: typeof token.token_type === 'string' ? token.token_type : 'Bearer',
    idToken,
    email: resolvedEmail,
    requestedScopes: [...CLOUD_SCOPES],
    grantedScopes,
    connectedAt: existing?.connectedAt ?? now,
    updatedAt: now,
    bootstrap: existing?.bootstrap ?? {
      status: 'needs-provision',
    },
  }

  await saveTokenRecord(client, record)

  return {
    connected: true,
    email: record.email,
    scope: record.scope,
    expiresAt: record.expiresAt,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
    hasRefreshToken: true,
    grantedScopes,
    bootstrap: record.bootstrap,
  }
}

export async function getGoogleCloudConnectionStatus(client: string): Promise<GoogleCloudConnectionStatus> {
  const record = await loadTokenRecord(client)
  if (!record || !record.refreshToken) {
    return {
      connected: false,
      hasRefreshToken: false,
      grantedScopes: [],
    }
  }

  let email = record.email
  let scope = record.scope

  try {
    const latestToken = await getValidAccessToken(client)
    email = latestToken.record.email ?? email
    scope = latestToken.record.scope
    return {
      connected: true,
      email,
      scope,
      expiresAt: latestToken.record.expiresAt,
      connectedAt: latestToken.record.connectedAt,
      updatedAt: latestToken.record.updatedAt,
      hasRefreshToken: true,
      grantedScopes: latestToken.record.grantedScopes ?? splitScopes(scope),
      bootstrap: latestToken.record.bootstrap,
    }
  } catch {
    return {
      connected: true,
      email,
      scope,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
      hasRefreshToken: true,
      grantedScopes: record.grantedScopes ?? splitScopes(record.scope),
      bootstrap: record.bootstrap,
    }
  }
}

export async function disconnectGoogleCloud(client: string): Promise<boolean> {
  let deleted = false
  const fsOutcome = await withStorageFallback<boolean>({
    op: 'googleCloudTokenDelete',
    opType: 'delete',
    client,
    filesystem: async () => {
      try {
        await unlink(tokenPath(client))
        return true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return false
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) {
    deleted = true
  }

  if (isPostgresStorageEnabled()) {
    const pgOutcome = await withStorageFallback<boolean>({
      op: 'googleCloudTokenDelete',
      opType: 'delete',
      client,
      postgres: async () => {
        return deleteTokenFromDb(client, GOOGLE_CLOUD_TOKEN_PLATFORM)
      },
    })
    if (pgOutcome.ok && pgOutcome.value) {
      deleted = true
    }
  }

  return deleted
}

async function ensureDnsZone(
  client: string,
  projectId: string,
  zoneName: string,
  dnsDomain: string,
  region: string,
): Promise<boolean> {
  const normalizedZone = normalizeDnsLabel(zoneName)
  if (!normalizedZone) {
    return false
  }
  const existing = await getDnsManagedZone(client, projectId, normalizedZone)
  if (existing) return false

  await cloudRequest(client, CLOUD_DNS_API, `/projects/${encodeURIComponent(projectId)}/managedZones`, {
    method: 'POST',
    body: {
      name: normalizedZone,
      dnsName: dnsDomain,
      description: `NXFLO workspace DNS zone for ${dnsDomain}`,
      visibility: 'public',
      descriptionText: undefined,
      ...(region ? { cloudLoggingConfig: { kind: 'dns#managedZoneCloudLoggingConfig', enableLogging: false } } : {}),
    },
  })
  return true
}

async function enableApi(client: string, projectId: string, apiName: string): Promise<void> {
  const body = {
    config: {
      name: `projects/${projectId}/services/${apiName}`,
    },
  }
  const response = await cloudRequest(client, CLOUD_SERVICE_USAGE_API,
    `/projects/${encodeURIComponent(projectId)}/services/${apiName}:enable`,
    { method: 'POST', body: body },
  ) as Record<string, unknown>

  const operationName = typeof response.name === 'string' ? response.name : ''
  if (operationName) {
    await getOperationResult(client, operationName)
  }
}

export async function bootstrapGoogleCloudSubaccount(
  client: string,
  request: GoogleCloudBootstrapRequest,
): Promise<GoogleCloudBootstrapResult> {
  const payload = getBootstrapSeedFromInputs(client, request)
  const projectId = payload.projectId
  const projectName = payload.projectName
  const zoneRequested = request.createDnsZone === true
  const dnsDomain = payload.dnsDomain
  const dnsZoneName = request.dnsZoneName ? normalizeDnsLabel(request.dnsZoneName) : buildDnsZoneName(client)
  const steps: string[] = []
  const warnings: string[] = []

  if (request.dryRun) {
    return {
      projectId,
      projectName,
      folderId: request.folderId,
      dnsZoneName,
      dnsZoneDnsName: dnsDomain || undefined,
      region: request.region,
      createdProject: false,
      createdDnsZone: false,
      warnings: ['Dry run: no resources were created.'],
      steps: ['Validated inputs', 'OAuth token was present', 'Dry run skipped actual API calls'],
    }
  }

  // create / validate project
  const seedRecord = await loadTokenRecord(client)
  if (!seedRecord?.refreshToken) {
    throw new Error('Google Cloud is not connected for this workspace.')
  }

  try {
    await getValidAccessToken(client)
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : 'Unable to refresh Google Cloud access token.')
  }

  let createdProject = false
  try {
    await cloudRequest(client, CLOUD_RESOURCE_MANAGER_API, `/projects/${encodeURIComponent(projectId)}`)
    steps.push(`Project ${projectId} already exists.`)
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    if (!message.includes('404')) {
      throw err
    }
    const body: { projectId: string; name: string; parent?: { type: string; id: string } } = {
      projectId,
      name: projectName,
    }
    if (request.folderId) {
      body.parent = {
        type: 'folder',
        id: request.folderId,
      }
    }

    const createResult = await cloudRequest(client, CLOUD_RESOURCE_MANAGER_API, '/projects', {
      method: 'POST',
      body,
    }) as Record<string, unknown>
    const op = typeof createResult.name === 'string' ? createResult.name : ''
    if (!op) {
      warnings.push('Project create returned without operation name. Please verify project exists in Cloud Console.')
    } else {
      await getOperationResult(client, op)
    }
    createdProject = true
    steps.push(`Project ${projectId} created.`)
  }

  // Keep dns API enabled even for non-dns flows for future operations.
  try {
    await enableApi(client, projectId, 'dns.googleapis.com')
    steps.push('DNS API enabled.')
  } catch (err) {
    warnings.push('DNS API could not be enabled automatically. You may need to enable it in Cloud Console.')
  }

  let createdDnsZone = false
  if (zoneRequested && dnsDomain) {
    try {
      createdDnsZone = await ensureDnsZone(client, projectId, dnsZoneName, dnsDomain, request.region ?? 'us')
      steps.push(createdDnsZone
        ? `Created managed zone ${dnsZoneName} for ${dnsDomain}`
        : `Using existing managed zone ${dnsZoneName}`)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'DNS zone creation failed.'
      warnings.push(message)
    }
  }

  const lastRecord = await loadTokenRecord(client)
  const nextRecord: GoogleCloudTokenRecord = {
    ...(lastRecord ?? {
      refreshToken: '',
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      hasRefreshToken: false,
    } as GoogleCloudTokenRecord),
    bootstrap: {
      projectId,
      projectName,
      folderId: request.folderId,
      region: request.region,
      dnsZoneName,
      dnsZoneDnsName: dnsDomain || undefined,
      billingAccount: request.billingAccount,
      lastProvisionedAt: new Date().toISOString(),
      lastProvisionedProject: projectId,
      warnings,
      steps,
      status: 'connected',
    },
  }
  await saveTokenRecord(client, nextRecord)

  return {
    projectId,
    projectName,
    folderId: request.folderId,
    region: request.region,
    dnsZoneName: dnsZoneName,
    dnsZoneDnsName: dnsDomain || undefined,
    createdProject,
    createdDnsZone,
    warnings,
    steps,
  }
}
