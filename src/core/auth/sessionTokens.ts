import { randomBytes } from 'crypto'
import { existsSync } from 'fs'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import { consumeOAuthState, issueOAuthState } from './oauthState.js'
import { getWorkspaceSessionVersion, validateToken } from './workspaces.js'
import type { WorkspaceRecord } from './workspaces.js'
import { findWorkspaceUserById } from './seats.js'
import type { WorkspaceUserRecord } from './seats.js'
import { normalizeWorkspaceRole, type WorkspaceRole } from './rbac.js'
import {
  isPostgresStorageEnabled,
  saveAuthSessionInDb,
  loadAuthSessionFromDb,
  listAuthSessionsByFamilyFromDb,
  listAuthSessionsByClientFromDb,
} from '../storage/postgresStorage.js'
import type { DbAuthSessionRecord } from '../storage/postgresStorage.js'

interface SessionClaims {
  flow?: unknown
  sid?: unknown
  client?: unknown
  version?: unknown
  rotation?: unknown
  wsn?: unknown
  fid?: unknown
  imp?: unknown
  originalClient?: unknown
  originalDisplayName?: unknown
}

export interface WorkspaceImpersonationClaims {
  originalClient: string
  originalDisplayName: string
}

interface WorkspaceSessionRecord {
  id: string
  familyId?: string
  client: string
  workspaceToken: string
  workspaceSessionVersion: number
  refreshRotation: number
  wsTicketIssuedCounter: number
  wsTicketConsumedCounter: number
  createdAt: string
  expiresAt: string
  revokedAt?: string
  revocationReason?: string
  lastRefreshAt?: string
  userId?: string
}

export interface WorkspaceSessionTokenPair {
  accessToken: string
  refreshToken: string
  accessTokenExpiresInMs: number
  refreshTokenExpiresInMs: number
  sessionId: string
}

export interface WorkspaceSessionUser {
  id: string
  email: string
  displayName?: string
  role: WorkspaceRole
  status: WorkspaceUserRecord['status']
}

export interface WorkspaceAccessSessionContext {
  workspace: WorkspaceRecord
  sessionId: string
  client: string
  workspaceSessionVersion: number
  user?: WorkspaceSessionUser
  effectiveRole: WorkspaceRole
  impersonation?: WorkspaceImpersonationClaims
}

export interface WorkspaceWsTicketResult {
  ticket: string
  expiresInMs: number
}

export interface WorkspaceWsSessionContext {
  workspace: WorkspaceRecord
  sessionId: string
  client: string
  workspaceSessionVersion: number
  user?: WorkspaceSessionUser
  effectiveRole: WorkspaceRole
}

export interface IssueWorkspaceSessionOptions {
  user?: WorkspaceUserRecord
}

function getSessionsDir(): string {
  return join(getNxfloHomeDir(), 'sessions')
}

function getSecurityDir(): string {
  return join(getNxfloHomeDir(), 'security')
}

function getAuthAnomalyLogPath(): string {
  return join(getSecurityDir(), 'auth_anomalies.jsonl')
}
const ACCESS_TOKEN_TTL_MS = parseTtl(process.env.NXFLO_ACCESS_TOKEN_TTL_MS, 30 * 60 * 1000, 60_000, 24 * 60 * 60 * 1000)
const REFRESH_TOKEN_TTL_MS = parseTtl(process.env.NXFLO_REFRESH_TOKEN_TTL_MS, 14 * 24 * 60 * 60 * 1000, 5 * 60 * 1000, 90 * 24 * 60 * 60 * 1000)
export const WORKSPACE_WS_TICKET_TTL_MS = parseTtl(process.env.NXFLO_WS_TICKET_TTL_MS, 2 * 60 * 1000, 10_000, 10 * 60 * 1000)
// Impersonation is time-boxed. No refresh token — the super-user re-impersonates
// if they need more time. Keeps the blast radius small and makes audit easier.
const IMPERSONATION_ACCESS_TOKEN_TTL_MS = parseTtl(
  process.env.NXFLO_IMPERSONATION_ACCESS_TOKEN_TTL_MS,
  30 * 60 * 1000,
  60_000,
  2 * 60 * 60 * 1000,
)

export function parseTtl(raw: string | undefined, fallback: number, min: number, max: number): number {
  // Number(undefined) is NaN; Number('') is 0. Avoid the empty-string fallback
  // that used to silently bottom out every unset TTL at `min` in production —
  // i.e. a missing NXFLO_ACCESS_TOKEN_TTL_MS quietly capped sessions at 60s.
  if (raw === undefined || raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  const int = Math.floor(value)
  if (int < min) return min
  if (int > max) return max
  return int
}

function sessionPath(id: string): string {
  return join(getSessionsDir(), `${id}.json`)
}

function generateSessionId(): string {
  return randomBytes(16).toString('hex')
}

function generateFamilyId(): string {
  return randomBytes(16).toString('hex')
}

function normalizeCounter(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

function getSessionFamilyId(record: WorkspaceSessionRecord): string {
  if (typeof record.familyId === 'string' && record.familyId.trim()) return record.familyId
  return record.id
}

function normalizeSessionRecord(record: WorkspaceSessionRecord): WorkspaceSessionRecord {
  return {
    ...record,
    familyId: getSessionFamilyId(record),
    refreshRotation: normalizeCounter(record.refreshRotation),
    wsTicketIssuedCounter: normalizeCounter(record.wsTicketIssuedCounter),
    wsTicketConsumedCounter: normalizeCounter(record.wsTicketConsumedCounter),
  }
}

function toDbAuthSession(record: WorkspaceSessionRecord): DbAuthSessionRecord {
  return {
    id: record.id,
    familyId: getSessionFamilyId(record),
    client: record.client,
    workspaceToken: record.workspaceToken,
    workspaceSessionVersion: record.workspaceSessionVersion,
    refreshRotation: record.refreshRotation,
    wsTicketIssuedCounter: record.wsTicketIssuedCounter,
    wsTicketConsumedCounter: record.wsTicketConsumedCounter,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt ?? null,
    revocationReason: record.revocationReason ?? null,
    lastRefreshAt: record.lastRefreshAt ?? null,
    userId: record.userId ?? null,
  }
}

function fromDbAuthSession(db: DbAuthSessionRecord): WorkspaceSessionRecord {
  return normalizeSessionRecord({
    id: db.id,
    familyId: db.familyId,
    client: db.client,
    workspaceToken: db.workspaceToken,
    workspaceSessionVersion: db.workspaceSessionVersion,
    refreshRotation: db.refreshRotation,
    wsTicketIssuedCounter: db.wsTicketIssuedCounter,
    wsTicketConsumedCounter: db.wsTicketConsumedCounter,
    createdAt: db.createdAt,
    expiresAt: db.expiresAt,
    revokedAt: db.revokedAt ?? undefined,
    revocationReason: db.revocationReason ?? undefined,
    lastRefreshAt: db.lastRefreshAt ?? undefined,
    userId: db.userId ?? undefined,
  })
}

async function saveSession(record: WorkspaceSessionRecord): Promise<void> {
  const normalized = normalizeSessionRecord(record)
  // FS write first (source-of-truth fallback when PG is down)
  await mkdir(getSessionsDir(), { recursive: true })
  await writeFile(sessionPath(normalized.id), JSON.stringify(normalized, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  })
  // Mirror to PG for low-latency reads on Cloud Run (avoids GCS FUSE stall)
  if (isPostgresStorageEnabled()) {
    try {
      await saveAuthSessionInDb(toDbAuthSession(normalized))
    } catch {
      // Keep filesystem as source of truth if Postgres is unavailable.
    }
  }
}

async function loadSession(id: string): Promise<WorkspaceSessionRecord | null> {
  if (!id) return null
  // PG-first (low-latency) with filesystem fallback
  if (isPostgresStorageEnabled()) {
    try {
      const db = await loadAuthSessionFromDb(id)
      if (db) return fromDbAuthSession(db)
    } catch {
      // Fall through to FS.
    }
  }
  const path = sessionPath(id)
  if (!existsSync(path)) return null
  try {
    const raw = await readFile(path, 'utf-8')
    return normalizeSessionRecord(JSON.parse(raw) as WorkspaceSessionRecord)
  } catch {
    return null
  }
}

async function listSessionIds(): Promise<string[]> {
  const sessionsDir = getSessionsDir()
  if (!existsSync(sessionsDir)) return []
  const files = await readdir(sessionsDir)
  return files.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
}

function nowIso(): string {
  return new Date().toISOString()
}

function isExpired(iso: string): boolean {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return true
  return Date.now() > at
}

function toClaims(input: Record<string, unknown> | null): SessionClaims | null {
  if (!input) return null
  return input as SessionClaims
}

function extractString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function extractNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

async function appendAuthAnomaly(event: Record<string, unknown>): Promise<void> {
  await mkdir(getSecurityDir(), { recursive: true })
  await appendFile(getAuthAnomalyLogPath(), `${JSON.stringify(event)}\n`, { encoding: 'utf-8', mode: 0o600 })
}

async function revokeWorkspaceSessionsByFamily(familyId: string, reason = 'refresh_replay_detected'): Promise<number> {
  if (!familyId) return 0

  // Prefer PG lookup by family_id — avoids scanning the whole FS sessions dir.
  if (isPostgresStorageEnabled()) {
    try {
      const rows = await listAuthSessionsByFamilyFromDb(familyId)
      let count = 0
      for (const db of rows) {
        if (db.revokedAt) continue
        const record = fromDbAuthSession(db)
        record.revokedAt = nowIso()
        record.revocationReason = reason
        await saveSession(record)
        count += 1
      }
      return count
    } catch {
      // Fall through to FS scan.
    }
  }

  const ids = await listSessionIds()
  let count = 0
  await Promise.all(ids.map(async (id) => {
    const record = await loadSession(id)
    if (!record || record.revokedAt) return
    if (getSessionFamilyId(record) !== familyId) return
    record.revokedAt = nowIso()
    record.revocationReason = reason
    await saveSession(record)
    count += 1
  }))
  return count
}

function issuePair(record: WorkspaceSessionRecord): WorkspaceSessionTokenPair {
  const familyId = getSessionFamilyId(record)
  const accessToken = issueOAuthState({
    flow: 'workspace_access',
    sid: record.id,
    client: record.client,
    version: record.workspaceSessionVersion,
    fid: familyId,
  }, ACCESS_TOKEN_TTL_MS)

  const refreshToken = issueOAuthState({
    flow: 'workspace_refresh',
    sid: record.id,
    client: record.client,
    version: record.workspaceSessionVersion,
    rotation: record.refreshRotation,
    fid: familyId,
  }, REFRESH_TOKEN_TTL_MS)

  return {
    accessToken,
    refreshToken,
    accessTokenExpiresInMs: ACCESS_TOKEN_TTL_MS,
    refreshTokenExpiresInMs: REFRESH_TOKEN_TTL_MS,
    sessionId: record.id,
  }
}

async function resolveWorkspaceFromSession(record: WorkspaceSessionRecord): Promise<WorkspaceRecord | null> {
  const workspace = await validateToken(record.workspaceToken)
  if (!workspace) return null
  if (workspace.client !== record.client) return null
  if (getWorkspaceSessionVersion(workspace) !== record.workspaceSessionVersion) return null
  return workspace
}

function sessionUserFromRecord(user: WorkspaceUserRecord): WorkspaceSessionUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
  }
}

async function resolvePrincipalFromSession(record: WorkspaceSessionRecord): Promise<{
  workspace: WorkspaceRecord
  user?: WorkspaceSessionUser
  effectiveRole: WorkspaceRole
} | null> {
  const workspace = await resolveWorkspaceFromSession(record)
  if (!workspace) return null

  if (!record.userId) {
    return {
      workspace,
      effectiveRole: normalizeWorkspaceRole(workspace.role),
    }
  }

  const user = await findWorkspaceUserById(record.userId)
  if (!user || user.status !== 'active') return null
  if (user.workspaceToken !== workspace.token || user.client !== workspace.client) return null

  return {
    workspace: { ...workspace, role: user.role },
    user: sessionUserFromRecord(user),
    effectiveRole: user.role,
  }
}

async function validateAccessTokenAndLoadSession(accessToken: string): Promise<{
  record: WorkspaceSessionRecord
  workspace: WorkspaceRecord
  sid: string
  client: string
  version: number
  user?: WorkspaceSessionUser
  effectiveRole: WorkspaceRole
  impersonation?: WorkspaceImpersonationClaims
} | null> {
  const claims = toClaims(consumeOAuthState<Record<string, unknown>>(accessToken, 'workspace_access'))
  if (!claims) return null

  const sid = extractString(claims.sid)
  const client = extractString(claims.client)
  const version = extractNonNegativeInt(claims.version)
  const fid = extractString(claims.fid)
  if (!sid || !client || version === null) return null

  const record = await loadSession(sid)
  if (!record || record.revokedAt) return null
  if (record.client !== client) return null
  if (record.workspaceSessionVersion !== version) return null
  if (fid && fid !== getSessionFamilyId(record)) return null
  if (isExpired(record.expiresAt)) return null

  const principal = await resolvePrincipalFromSession(record)
  if (!principal) return null

  let impersonation: WorkspaceImpersonationClaims | undefined
  if (claims.imp === true) {
    const originalClient = extractString(claims.originalClient)
    const originalDisplayName = extractString(claims.originalDisplayName)
    if (originalClient && originalDisplayName) {
      impersonation = { originalClient, originalDisplayName }
    }
  }

  return {
    record,
    workspace: principal.workspace,
    sid,
    client,
    version,
    user: principal.user,
    effectiveRole: principal.effectiveRole,
    impersonation,
  }
}

export async function issueWorkspaceSession(
  workspace: WorkspaceRecord,
  options: IssueWorkspaceSessionOptions = {},
): Promise<WorkspaceSessionTokenPair> {
  const record: WorkspaceSessionRecord = {
    id: generateSessionId(),
    familyId: generateFamilyId(),
    client: workspace.client,
    workspaceToken: workspace.token,
    workspaceSessionVersion: getWorkspaceSessionVersion(workspace),
    refreshRotation: 0,
    wsTicketIssuedCounter: 0,
    wsTicketConsumedCounter: 0,
    createdAt: nowIso(),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString(),
    userId: options.user?.id,
  }
  await saveSession(record)
  return issuePair(record)
}

export interface WorkspaceImpersonationSession {
  accessToken: string
  accessTokenExpiresInMs: number
  sessionId: string
}

// Mint an access-only session where the signed token carries the original
// super-user's identity in `originalClient` / `originalDisplayName`. No refresh
// token: impersonations expire hard and must be re-issued from /admin.
export async function issueImpersonationSession(
  target: WorkspaceRecord,
  impersonation: WorkspaceImpersonationClaims,
): Promise<WorkspaceImpersonationSession> {
  const record: WorkspaceSessionRecord = {
    id: generateSessionId(),
    familyId: generateFamilyId(),
    client: target.client,
    workspaceToken: target.token,
    workspaceSessionVersion: getWorkspaceSessionVersion(target),
    refreshRotation: 0,
    wsTicketIssuedCounter: 0,
    wsTicketConsumedCounter: 0,
    createdAt: nowIso(),
    expiresAt: new Date(Date.now() + IMPERSONATION_ACCESS_TOKEN_TTL_MS).toISOString(),
  }
  await saveSession(record)

  const accessToken = issueOAuthState({
    flow: 'workspace_access',
    sid: record.id,
    client: record.client,
    version: record.workspaceSessionVersion,
    fid: getSessionFamilyId(record),
    imp: true,
    originalClient: impersonation.originalClient,
    originalDisplayName: impersonation.originalDisplayName,
  }, IMPERSONATION_ACCESS_TOKEN_TTL_MS)

  return {
    accessToken,
    accessTokenExpiresInMs: IMPERSONATION_ACCESS_TOKEN_TTL_MS,
    sessionId: record.id,
  }
}

export async function revokeImpersonationSession(accessToken: string): Promise<boolean> {
  const claims = toClaims(consumeOAuthState<Record<string, unknown>>(accessToken, 'workspace_access'))
  if (!claims || claims.imp !== true) return false
  const sid = extractString(claims.sid)
  if (!sid) return false
  const record = await loadSession(sid)
  if (!record) return false
  if (record.revokedAt) return true
  record.revokedAt = nowIso()
  record.revocationReason = 'impersonation_exit'
  await saveSession(record)
  return true
}

export async function validateWorkspaceAccessToken(accessToken: string): Promise<WorkspaceRecord | null> {
  const validated = await validateAccessTokenAndLoadSession(accessToken)
  return validated?.workspace ?? null
}

export async function validateWorkspaceAccessTokenContext(accessToken: string): Promise<WorkspaceAccessSessionContext | null> {
  const validated = await validateAccessTokenAndLoadSession(accessToken)
  if (!validated) return null
  return {
    workspace: validated.workspace,
    sessionId: validated.sid,
    client: validated.client,
    workspaceSessionVersion: validated.version,
    user: validated.user,
    effectiveRole: validated.effectiveRole,
    impersonation: validated.impersonation,
  }
}

export async function validateWorkspaceSessionId(sessionId: string): Promise<WorkspaceWsSessionContext | null> {
  const record = await loadSession(sessionId)
  if (!record || record.revokedAt) return null
  if (isExpired(record.expiresAt)) return null
  const principal = await resolvePrincipalFromSession(record)
  if (!principal) return null
  return {
    workspace: principal.workspace,
    sessionId: record.id,
    client: record.client,
    workspaceSessionVersion: record.workspaceSessionVersion,
    user: principal.user,
    effectiveRole: principal.effectiveRole,
  }
}

export async function rotateWorkspaceSession(refreshToken: string): Promise<WorkspaceSessionTokenPair | null> {
  const claims = toClaims(consumeOAuthState<Record<string, unknown>>(refreshToken, 'workspace_refresh'))
  if (!claims) return null

  const sid = extractString(claims.sid)
  const client = extractString(claims.client)
  const version = extractNonNegativeInt(claims.version)
  const rotation = extractNonNegativeInt(claims.rotation)
  const fid = extractString(claims.fid)
  if (!sid || !client || version === null || rotation === null) return null

  const record = await loadSession(sid)
  if (!record) {
    await appendAuthAnomaly({
      type: 'refresh_unknown_session',
      at: nowIso(),
      sessionId: sid,
      client,
    })
    return null
  }
  if (record.revokedAt) {
    const familyId = getSessionFamilyId(record)
    await revokeWorkspaceSessionsByFamily(familyId, 'refresh_on_revoked_session')
    await appendAuthAnomaly({
      type: 'refresh_on_revoked_session',
      at: nowIso(),
      familyId,
      sessionId: record.id,
      client: record.client,
      revokedAt: record.revokedAt,
      revocationReason: record.revocationReason,
    })
    return null
  }
  if (record.client !== client) return null
  if (record.workspaceSessionVersion !== version) return null
  const familyId = getSessionFamilyId(record)
  if (fid && fid !== familyId) {
    await revokeWorkspaceSessionsByFamily(familyId, 'refresh_family_mismatch')
    await appendAuthAnomaly({
      type: 'refresh_family_mismatch',
      at: nowIso(),
      familyId,
      sessionId: record.id,
      client: record.client,
    })
    return null
  }
  if (record.refreshRotation !== rotation) {
    const reason = rotation < record.refreshRotation
      ? 'refresh_replay_detected'
      : 'refresh_rotation_mismatch'
    await revokeWorkspaceSessionsByFamily(familyId, reason)
    await appendAuthAnomaly({
      type: reason,
      at: nowIso(),
      familyId,
      sessionId: record.id,
      client: record.client,
      expectedRotation: record.refreshRotation,
      receivedRotation: rotation,
    })
    return null
  }
  if (isExpired(record.expiresAt)) {
    await revokeWorkspaceSessionsByFamily(familyId, 'refresh_after_expiry')
    await appendAuthAnomaly({
      type: 'refresh_after_expiry',
      at: nowIso(),
      familyId,
      sessionId: record.id,
      client: record.client,
      expiresAt: record.expiresAt,
    })
    return null
  }

  const principal = await resolvePrincipalFromSession(record)
  if (!principal) return null

  record.refreshRotation += 1
  record.lastRefreshAt = nowIso()
  await saveSession(record)
  return issuePair(record)
}

export async function issueWorkspaceWsTicket(accessToken: string): Promise<WorkspaceWsTicketResult | null> {
  const validated = await validateAccessTokenAndLoadSession(accessToken)
  if (!validated) return null

  const record: WorkspaceSessionRecord = {
    ...validated.record,
    wsTicketIssuedCounter: Math.max(0, Math.floor(validated.record.wsTicketIssuedCounter ?? 0)) + 1,
    wsTicketConsumedCounter: Math.max(0, Math.floor(validated.record.wsTicketConsumedCounter ?? 0)),
  }
  await saveSession(record)

  const ticket = issueOAuthState({
    flow: 'workspace_ws',
    sid: record.id,
    client: record.client,
    version: record.workspaceSessionVersion,
    wsn: record.wsTicketIssuedCounter,
    fid: getSessionFamilyId(record),
  }, WORKSPACE_WS_TICKET_TTL_MS)

  return {
    ticket,
    expiresInMs: WORKSPACE_WS_TICKET_TTL_MS,
  }
}

export async function consumeWorkspaceWsTicketContext(ticket: string): Promise<WorkspaceWsSessionContext | null> {
  const claims = toClaims(consumeOAuthState<Record<string, unknown>>(ticket, 'workspace_ws'))
  if (!claims) return null

  const sid = extractString(claims.sid)
  const client = extractString(claims.client)
  const version = extractNonNegativeInt(claims.version)
  const wsn = extractNonNegativeInt(claims.wsn)
  const fid = extractString(claims.fid)
  if (!sid || !client || version === null || wsn === null) return null

  const record = await loadSession(sid)
  if (!record || record.revokedAt) return null
  if (record.client !== client) return null
  if (record.workspaceSessionVersion !== version) return null
  if (fid && fid !== getSessionFamilyId(record)) return null
  if (isExpired(record.expiresAt)) return null

  const issued = Math.max(0, Math.floor(record.wsTicketIssuedCounter ?? 0))
  const consumed = Math.max(0, Math.floor(record.wsTicketConsumedCounter ?? 0))
  if (wsn > issued) return null
  if (wsn <= consumed) return null

  record.wsTicketConsumedCounter = wsn
  await saveSession(record)

  const principal = await resolvePrincipalFromSession(record)
  if (!principal) return null
  return {
    workspace: principal.workspace,
    sessionId: record.id,
    client: record.client,
    workspaceSessionVersion: record.workspaceSessionVersion,
    user: principal.user,
    effectiveRole: principal.effectiveRole,
  }
}

export async function consumeWorkspaceWsTicket(ticket: string): Promise<WorkspaceRecord | null> {
  const context = await consumeWorkspaceWsTicketContext(ticket)
  return context?.workspace ?? null
}

export async function revokeWorkspaceSession(refreshToken: string, reason = 'logout'): Promise<boolean> {
  const claims = toClaims(consumeOAuthState<Record<string, unknown>>(refreshToken, 'workspace_refresh'))
  if (!claims) return false

  const sid = extractString(claims.sid)
  if (!sid) return false

  const record = await loadSession(sid)
  if (!record) return false
  if (record.revokedAt) return true
  record.revokedAt = nowIso()
  record.revocationReason = reason
  await saveSession(record)
  return true
}

export async function revokeWorkspaceSessionsByClient(client: string, reason = 'revoke_all'): Promise<number> {
  if (!client) return 0

  if (isPostgresStorageEnabled()) {
    try {
      const rows = await listAuthSessionsByClientFromDb(client)
      let count = 0
      for (const db of rows) {
        if (db.revokedAt) continue
        const record = fromDbAuthSession(db)
        record.revokedAt = nowIso()
        record.revocationReason = reason
        await saveSession(record)
        count += 1
      }
      return count
    } catch {
      // Fall through to FS scan.
    }
  }

  const ids = await listSessionIds()
  let count = 0
  await Promise.all(ids.map(async (id) => {
    const record = await loadSession(id)
    if (!record || record.revokedAt) return
    if (record.client !== client) return
    record.revokedAt = nowIso()
    record.revocationReason = reason
    await saveSession(record)
    count += 1
  }))
  return count
}
