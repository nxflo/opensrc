import { createHash, randomBytes } from 'crypto'
import {
  consumeWorkspaceSeatInviteInDb,
  createWorkspaceSeatInviteInDb,
  findWorkspaceUserByIdInDb,
  findWorkspaceUsersByEmailInDb,
  isPostgresStorageEnabled,
  loadWorkspaceSeatInviteInDb,
  listWorkspaceUsersInDb,
  patchWorkspaceUserInDb,
  saveWorkspaceUserInDb,
} from '../storage/postgresStorage.js'
import type {
  DbWorkspaceSeatInviteRecord,
  DbWorkspaceSeatStatus,
  DbWorkspaceUserRecord,
} from '../storage/postgresStorage.js'
import {
  authenticateWithPassword as authenticateLegacyWorkspaceWithPassword,
  hashPassword,
  validateToken,
} from './workspaces.js'
import type { WorkspaceRecord } from './workspaces.js'
import {
  isWorkspaceRole,
  normalizeWorkspaceRole,
  type WorkspaceRole,
} from './rbac.js'

export type WorkspaceSeatStatus = DbWorkspaceSeatStatus

export interface WorkspaceUserRecord {
  id: string
  workspaceToken: string
  client: string
  email: string
  displayName?: string
  passwordHash?: string
  role: WorkspaceRole
  status: WorkspaceSeatStatus
  createdAt: string
  updatedAt: string
}

export interface WorkspaceLoginPrincipal {
  workspace: WorkspaceRecord
  user?: WorkspaceUserRecord
}

export interface WorkspaceSeatInviteIssue {
  inviteToken: string
  inviteUrlPath: string
  expiresAt: string
  user: WorkspaceUserRecord
}

export interface WorkspaceSeatInviteInput {
  email: string
  role: WorkspaceRole
  displayName?: string
}

const DEFAULT_SEAT_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000
const memoryUsers = new Map<string, WorkspaceUserRecord>()
const memorySeatInvites = new Map<string, DbWorkspaceSeatInviteRecord>()
const memorySeatInviteClaims = new Set<string>()

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function hashSeatInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function seatInviteTtlMs(): number {
  const raw = process.env.NXFLO_SEAT_INVITE_TTL_MS?.trim()
  if (!raw) return DEFAULT_SEAT_INVITE_TTL_MS
  const value = Number(raw)
  if (!Number.isFinite(value)) return DEFAULT_SEAT_INVITE_TTL_MS
  return Math.max(60_000, Math.min(90 * 24 * 60 * 60 * 1000, Math.floor(value)))
}

function newUserId(): string {
  return `usr_${randomBytes(16).toString('hex')}`
}

function toDbUser(record: WorkspaceUserRecord): DbWorkspaceUserRecord {
  return {
    id: record.id,
    workspaceToken: record.workspaceToken,
    client: record.client,
    email: normalizeEmail(record.email),
    displayName: record.displayName ?? null,
    passwordHash: record.passwordHash ?? null,
    role: normalizeWorkspaceRole(record.role),
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function fromDbUser(record: DbWorkspaceUserRecord): WorkspaceUserRecord {
  return {
    id: record.id,
    workspaceToken: record.workspaceToken,
    client: record.client,
    email: normalizeEmail(record.email),
    displayName: record.displayName ?? undefined,
    passwordHash: record.passwordHash ?? undefined,
    role: normalizeWorkspaceRole(record.role),
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function workspaceForUser(workspace: WorkspaceRecord, user: WorkspaceUserRecord): WorkspaceRecord {
  return { ...workspace, role: user.role }
}

async function saveUser(record: WorkspaceUserRecord): Promise<void> {
  const normalized = {
    ...record,
    email: normalizeEmail(record.email),
    role: normalizeWorkspaceRole(record.role),
    updatedAt: record.updatedAt || nowIso(),
  }
  memoryUsers.set(normalized.id, normalized)
  if (!isPostgresStorageEnabled()) return

  try {
    await saveWorkspaceUserInDb(toDbUser(normalized))
  } catch {
    // Memory remains the local/test fallback when PG is unavailable.
  }
}

function syncedCredentialSeat(
  user: WorkspaceUserRecord,
  workspace: WorkspaceRecord,
  email: string,
): WorkspaceUserRecord {
  return {
    ...user,
    workspaceToken: workspace.token,
    client: workspace.client,
    email,
    displayName: user.displayName ?? workspace.displayName,
    passwordHash: workspace.passwordHash,
    status: user.status === 'disabled' ? 'disabled' : 'active',
    updatedAt: nowIso(),
  }
}

async function saveSyncedCredentialSeat(
  user: WorkspaceUserRecord,
  workspace: WorkspaceRecord,
  email: string,
): Promise<WorkspaceUserRecord> {
  const updated = syncedCredentialSeat(user, workspace, email)
  await saveUser(updated)
  return updated
}

async function findUsersByEmail(email: string): Promise<WorkspaceUserRecord[]> {
  const normalized = normalizeEmail(email)
  if (isPostgresStorageEnabled()) {
    try {
      const rows = await findWorkspaceUsersByEmailInDb(normalized)
      if (rows.length) return rows.map(fromDbUser)
    } catch {
      // Fall through to memory fallback.
    }
  }
  return [...memoryUsers.values()].filter(user => normalizeEmail(user.email) === normalized)
}

// Lookup an active seat on a specific workspace by email. Used by the
// workspace switcher to authorize cross-workspace switches at seat granularity
// (not just owner-email granularity) so analyst/billing-only seats can't ride
// the owner's email into a sibling workspace.
export async function findActiveWorkspaceSeatByEmail(
  workspace: WorkspaceRecord,
  email: string,
): Promise<WorkspaceUserRecord | null> {
  const normalized = normalizeEmail(email)
  if (!normalized) return null
  const candidates = await findUsersByEmail(normalized)
  return candidates.find(user =>
    user.workspaceToken === workspace.token
    && user.client === workspace.client
    && user.status === 'active',
  ) ?? null
}

export async function findWorkspaceUserById(id: string): Promise<WorkspaceUserRecord | null> {
  if (!id) return null
  if (isPostgresStorageEnabled()) {
    try {
      const row = await findWorkspaceUserByIdInDb(id)
      if (row) return fromDbUser(row)
    } catch {
      // Fall through to memory fallback.
    }
  }
  return memoryUsers.get(id) ?? null
}

export async function listWorkspaceSeats(workspace: WorkspaceRecord): Promise<WorkspaceUserRecord[]> {
  if (isPostgresStorageEnabled()) {
    try {
      const rows = await listWorkspaceUsersInDb(workspace.token)
      return rows.map(fromDbUser)
    } catch {
      // Fall through to memory fallback.
    }
  }
  return [...memoryUsers.values()]
    .filter(user => user.workspaceToken === workspace.token)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export async function ensureOwnerSeatForWorkspace(workspace: WorkspaceRecord): Promise<WorkspaceUserRecord | null> {
  const email = normalizeEmail(workspace.email ?? '')
  if (!email || !workspace.passwordHash) return null

  const existing = (await findUsersByEmail(email))
    .find(user => user.workspaceToken === workspace.token)
  if (existing) return saveSyncedCredentialSeat(existing, workspace, email)

  const now = workspace.createdAt || nowIso()
  const user: WorkspaceUserRecord = {
    id: newUserId(),
    workspaceToken: workspace.token,
    client: workspace.client,
    email,
    displayName: workspace.displayName,
    passwordHash: workspace.passwordHash,
    role: normalizeWorkspaceRole(workspace.role),
    status: 'active',
    createdAt: now,
    updatedAt: nowIso(),
  }
  await saveUser(user)
  return user
}

export async function syncWorkspaceCredentialSeat(
  workspace: WorkspaceRecord,
  currentUser?: Pick<WorkspaceUserRecord, 'id'>,
): Promise<WorkspaceUserRecord | null> {
  const email = normalizeEmail(workspace.email ?? '')
  if (!email || !workspace.passwordHash) return null

  if (currentUser?.id) {
    const existing = await findWorkspaceUserById(currentUser.id)
    if (existing?.workspaceToken === workspace.token) {
      return saveSyncedCredentialSeat(existing, workspace, email)
    }
  }

  return ensureOwnerSeatForWorkspace(workspace)
}

export async function authenticateWorkspaceLogin(
  email: string,
  password: string,
): Promise<WorkspaceLoginPrincipal | null> {
  const users = await findUsersByEmail(email)
  for (const user of users) {
    if (user.status !== 'active' || !user.passwordHash) continue
    const valid = await Bun.password.verify(password, user.passwordHash)
    if (!valid) continue
    const workspace = await validateToken(user.workspaceToken)
    if (!workspace) continue
    return { workspace: workspaceForUser(workspace, user), user }
  }

  const legacyWorkspace = await authenticateLegacyWorkspaceWithPassword(email, password)
  if (!legacyWorkspace) return null
  const user = await ensureOwnerSeatForWorkspace(legacyWorkspace)
  if (user?.status === 'disabled') return null
  return {
    workspace: user ? workspaceForUser(legacyWorkspace, user) : legacyWorkspace,
    user: user ?? undefined,
  }
}

export async function issueWorkspaceSeatInvite(
  workspace: WorkspaceRecord,
  input: WorkspaceSeatInviteInput,
): Promise<WorkspaceSeatInviteIssue> {
  const email = normalizeEmail(input.email)
  const role = normalizeWorkspaceRole(input.role)
  const now = nowIso()
  const user: WorkspaceUserRecord = {
    id: newUserId(),
    workspaceToken: workspace.token,
    client: workspace.client,
    email,
    displayName: input.displayName?.trim() || email,
    role,
    status: 'invited',
    createdAt: now,
    updatedAt: now,
  }

  const inviteToken = randomBytes(32).toString('hex')
  const invite: DbWorkspaceSeatInviteRecord = {
    tokenHash: hashSeatInviteToken(inviteToken),
    userId: user.id,
    workspaceToken: workspace.token,
    client: workspace.client,
    email,
    role,
    createdAt: now,
    expiresAt: new Date(Date.now() + seatInviteTtlMs()).toISOString(),
    consumedAt: null,
  }

  memoryUsers.set(user.id, user)
  memorySeatInvites.set(invite.tokenHash, invite)
  if (isPostgresStorageEnabled()) {
    try {
      await createWorkspaceSeatInviteInDb(toDbUser(user), invite)
    } catch {
      // Memory remains the local/test fallback when PG is unavailable.
    }
  }

  return {
    inviteToken,
    inviteUrlPath: `/login#seatInvite=${encodeURIComponent(inviteToken)}`,
    expiresAt: invite.expiresAt,
    user,
  }
}

function seatInviteUsable(invite: DbWorkspaceSeatInviteRecord | null | undefined): invite is DbWorkspaceSeatInviteRecord {
  if (!invite || invite.consumedAt) return false
  return Date.parse(invite.expiresAt) > Date.now()
}

function claimMemorySeatInvite(tokenHash: string): DbWorkspaceSeatInviteRecord | null {
  if (memorySeatInviteClaims.has(tokenHash)) return null
  const invite = memorySeatInvites.get(tokenHash)
  if (!seatInviteUsable(invite)) return null
  memorySeatInviteClaims.add(tokenHash)
  return invite
}

function releaseMemorySeatInviteClaim(tokenHash: string): void {
  memorySeatInviteClaims.delete(tokenHash)
}

function activateMemorySeatInvite(
  tokenHash: string,
  invite: DbWorkspaceSeatInviteRecord,
  passwordHash: string,
): WorkspaceUserRecord | null {
  const stored = memoryUsers.get(invite.userId)
  if (!stored) return null

  const user: WorkspaceUserRecord = {
    ...stored,
    passwordHash,
    role: normalizeWorkspaceRole(invite.role),
    status: 'active',
    updatedAt: nowIso(),
  }
  memoryUsers.set(user.id, user)
  memorySeatInvites.set(tokenHash, { ...invite, consumedAt: nowIso() })
  return user
}

async function loadUsableSeatInvite(tokenHash: string): Promise<DbWorkspaceSeatInviteRecord | null> {
  if (isPostgresStorageEnabled()) {
    try {
      const invite = await loadWorkspaceSeatInviteInDb(tokenHash)
      if (seatInviteUsable(invite)) return invite
    } catch {
      // Fall through to memory fallback.
    }
  }

  const invite = memorySeatInvites.get(tokenHash)
  return seatInviteUsable(invite) ? invite : null
}

export async function consumeWorkspaceSeatInvite(
  inviteToken: string,
  password: string,
): Promise<WorkspaceLoginPrincipal | null> {
  const trimmed = inviteToken.trim()
  if (!trimmed || trimmed.length > 256 || password.length < 12) return null

  const tokenHash = hashSeatInviteToken(trimmed)
  const invite = await loadUsableSeatInvite(tokenHash)
  if (!invite) return null

  const pgEnabled = isPostgresStorageEnabled()
  let pgConsumeFailed = false
  let memoryInvite = pgEnabled ? null : claimMemorySeatInvite(tokenHash)
  if (!pgEnabled && !memoryInvite) return null

  const passwordHash = await hashPassword(password)
  let user: WorkspaceUserRecord | null = null

  if (pgEnabled) {
    try {
      const consumed = await consumeWorkspaceSeatInviteInDb(tokenHash, passwordHash)
      if (consumed) user = fromDbUser(consumed.user)
    } catch {
      pgConsumeFailed = true
    }
  }

  if (!user) {
    if (pgEnabled && !pgConsumeFailed) return null
    memoryInvite ??= claimMemorySeatInvite(tokenHash)
    if (!memoryInvite) return null
    try {
      user = activateMemorySeatInvite(tokenHash, memoryInvite, passwordHash)
    } finally {
      releaseMemorySeatInviteClaim(tokenHash)
    }
  }
  if (!user) return null

  const workspace = await validateToken(user.workspaceToken)
  if (!workspace) return null
  return { workspace: workspaceForUser(workspace, user), user }
}

export async function updateWorkspaceSeat(
  id: string,
  patch: Partial<Pick<WorkspaceUserRecord, 'displayName' | 'role' | 'status'>>,
): Promise<WorkspaceUserRecord | null> {
  const role = patch.role === undefined ? undefined : normalizeWorkspaceRole(patch.role)
  const status = patch.status
  if (status !== undefined && status !== 'active' && status !== 'invited' && status !== 'disabled') return null
  const displayName = patch.displayName?.trim()

  if (isPostgresStorageEnabled()) {
    try {
      const row = await patchWorkspaceUserInDb(id, {
        displayName,
        role,
        status,
      })
      if (row) return fromDbUser(row)
    } catch {
      // Fall through to memory fallback.
    }
  }

  const existing = memoryUsers.get(id)
  if (!existing) return null
  const updated: WorkspaceUserRecord = {
    ...existing,
    ...(displayName !== undefined ? { displayName } : {}),
    ...(role ? { role } : {}),
    ...(status ? { status } : {}),
    updatedAt: nowIso(),
  }
  memoryUsers.set(id, updated)
  return updated
}

export function isSeatRole(value: unknown): value is WorkspaceRole {
  return isWorkspaceRole(value)
}
