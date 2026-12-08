import { createHash, randomBytes } from 'crypto'
import { existsSync } from 'fs'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import {
  consumeWorkspaceInviteFromDb,
  isPostgresStorageEnabled,
  loadWorkspaceInviteFromDb,
  logAuditEventAsync,
  saveWorkspaceInviteInDb,
} from '../storage/postgresStorage.js'
import type { DbWorkspaceInviteRecord } from '../storage/postgresStorage.js'
import { validateToken } from './workspaces.js'
import type { WorkspaceRecord } from './workspaces.js'
import { recordInviteMetric } from '../observability/safetyMetrics.js'

const invitesDir = () => join(getNxfloHomeDir(), 'invites')
const DEFAULT_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000

export interface WorkspaceInviteIssue {
  inviteToken: string
  expiresAt: string
}

interface WorkspaceInviteRecord {
  tokenHash: string
  workspaceToken: string
  client: string
  createdAt: string
  expiresAt: string
  consumedAt?: string
}

type InviteConsumeStatus = 'consumed' | 'missing' | 'expired' | 'already_consumed' | 'invalid'

interface InviteConsumeOutcome {
  status: InviteConsumeStatus
  record?: WorkspaceInviteRecord
}

function invitePath(tokenHash: string): string {
  return join(invitesDir(), `${tokenHash}.json`)
}

function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function inviteTtlMs(): number {
  const raw = process.env.NXFLO_INVITE_TTL_MS?.trim()
  if (!raw) return DEFAULT_INVITE_TTL_MS
  const value = Number(raw)
  if (!Number.isFinite(value)) return DEFAULT_INVITE_TTL_MS
  return Math.max(60_000, Math.min(90 * 24 * 60 * 60 * 1000, Math.floor(value)))
}

function toDbInvite(record: WorkspaceInviteRecord): DbWorkspaceInviteRecord {
  return {
    tokenHash: record.tokenHash,
    workspaceToken: record.workspaceToken,
    client: record.client,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    consumedAt: record.consumedAt ?? null,
  }
}

function fromDbInvite(record: DbWorkspaceInviteRecord): WorkspaceInviteRecord {
  return {
    tokenHash: record.tokenHash,
    workspaceToken: record.workspaceToken,
    client: record.client,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    consumedAt: record.consumedAt ?? undefined,
  }
}

function inviteAuditTarget(tokenHash: string): string {
  return `invite:${tokenHash.slice(0, 12)}`
}

function inviteAuditPayload(record: WorkspaceInviteRecord | undefined, reason?: string): Record<string, unknown> {
  return {
    client: record?.client ?? null,
    expiresAt: record?.expiresAt ?? null,
    consumedAt: record?.consumedAt ?? null,
    reason: reason ?? null,
  }
}

function auditInviteEvent(
  action: 'invite.issued' | 'invite.consumed' | 'invite.expired' | 'invite.rejected',
  tokenHash: string,
  record: WorkspaceInviteRecord | undefined,
  reason?: string,
): void {
  logAuditEventAsync({
    workspaceId: record?.client ?? 'unknown',
    actor: action === 'invite.issued' ? 'system' : 'login_exchange',
    action,
    target: inviteAuditTarget(tokenHash),
    payload: inviteAuditPayload(record, reason),
  })
}

function classifyStoredInvite(record: WorkspaceInviteRecord): InviteConsumeOutcome {
  if (record.consumedAt) return { status: 'already_consumed', record }
  if (Date.parse(record.expiresAt) <= Date.now()) return { status: 'expired', record }
  return { status: 'invalid', record }
}

async function saveInvite(record: WorkspaceInviteRecord): Promise<void> {
  await mkdir(invitesDir(), { recursive: true })
  await writeFile(invitePath(record.tokenHash), JSON.stringify(record, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  })
  if (!isPostgresStorageEnabled()) return

  try {
    await saveWorkspaceInviteInDb(toDbInvite(record))
  } catch {
    // Filesystem remains the compatibility fallback.
  }
}

async function consumeInviteFromFs(tokenHash: string): Promise<InviteConsumeOutcome> {
  const path = invitePath(tokenHash)
  if (!existsSync(path)) return { status: 'missing' }
  try {
    const record = JSON.parse(await readFile(path, 'utf-8')) as WorkspaceInviteRecord
    if (record.consumedAt) return { status: 'already_consumed', record }
    if (Date.parse(record.expiresAt) <= Date.now()) return { status: 'expired', record }
    record.consumedAt = new Date().toISOString()
    await writeFile(path, JSON.stringify(record, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    })
    return { status: 'consumed', record }
  } catch {
    return { status: 'invalid' }
  }
}

async function consumeInvite(tokenHash: string): Promise<InviteConsumeOutcome> {
  if (!isPostgresStorageEnabled()) return consumeInviteFromFs(tokenHash)

  try {
    const db = await consumeWorkspaceInviteFromDb(tokenHash)
    if (!db) {
      const stored = await loadWorkspaceInviteFromDb(tokenHash)
      return stored ? classifyStoredInvite(fromDbInvite(stored)) : { status: 'missing' }
    }
    const record = fromDbInvite(db)
    await saveInvite(record).catch(() => undefined)
    return { status: 'consumed', record }
  } catch {
    return consumeInviteFromFs(tokenHash)
  }
}

export async function issueWorkspaceInvite(workspace: WorkspaceRecord): Promise<WorkspaceInviteIssue> {
  const inviteToken = randomBytes(32).toString('hex')
  const now = new Date()
  const record: WorkspaceInviteRecord = {
    tokenHash: hashInviteToken(inviteToken),
    workspaceToken: workspace.token,
    client: workspace.client,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + inviteTtlMs()).toISOString(),
  }
  await saveInvite(record)
  auditInviteEvent('invite.issued', record.tokenHash, record)
  recordInviteMetric('issued')
  return { inviteToken, expiresAt: record.expiresAt }
}

export async function consumeWorkspaceInvite(inviteToken: string): Promise<WorkspaceRecord | null> {
  const trimmed = inviteToken.trim()
  if (!trimmed || trimmed.length > 256) {
    auditInviteEvent('invite.rejected', 'invalid', undefined, 'invalid_format')
    recordInviteMetric('rejected')
    return null
  }

  const tokenHash = hashInviteToken(trimmed)
  const outcome = await consumeInvite(tokenHash)
  if (outcome.status !== 'consumed') {
    const action = outcome.status === 'expired' ? 'invite.expired' : 'invite.rejected'
    auditInviteEvent(action, tokenHash, outcome.record, outcome.status)
    recordInviteMetric(outcome.status === 'expired' ? 'expired' : 'rejected')
    return null
  }
  if (!outcome.record) {
    auditInviteEvent('invite.rejected', tokenHash, undefined, 'missing_consumed_record')
    recordInviteMetric('rejected')
    return null
  }

  const workspace = await validateToken(outcome.record.workspaceToken)
  if (!workspace) {
    auditInviteEvent('invite.rejected', tokenHash, outcome.record, 'workspace_inactive_or_missing')
    recordInviteMetric('inactiveWorkspace')
    return null
  }

  auditInviteEvent('invite.consumed', tokenHash, outcome.record)
  recordInviteMetric('consumed')
  return workspace
}
