import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  authenticateWorkspaceLogin,
  consumeWorkspaceSeatInvite,
  issueWorkspaceSeatInvite,
  listWorkspaceSeats,
  syncWorkspaceCredentialSeat,
  updateWorkspaceSeat,
} from '../src/core/auth/seats.js'
import {
  generateToken,
  hashPassword,
  saveWorkspace,
  type WorkspaceRecord,
} from '../src/core/auth/workspaces.js'
import {
  issueWorkspaceSession,
  validateWorkspaceSessionId,
} from '../src/core/auth/sessionTokens.js'
import { ensureClientExists } from '../src/core/memory/clientMemory.js'

process.env.NXFLO_OAUTH_STATE_SECRET ??= 'workspace-seats-test-secret-at-least-32-bytes'

let testRoot = ''

beforeAll(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'nxflo-workspace-seats-'))
  process.env.NXFLO_HOME = testRoot
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
})

afterAll(async () => {
  if (testRoot) await rm(testRoot, { recursive: true, force: true })
  delete process.env.NXFLO_HOME
  delete process.env.NXFLO_DISABLE_AUTOMIGRATE_FS
})

async function createWorkspace(role: WorkspaceRecord['role'] = 'owner'): Promise<WorkspaceRecord> {
  const client = `seat-test-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  await ensureClientExists(client)
  const workspace: WorkspaceRecord = {
    token: generateToken(),
    client,
    displayName: 'Seat Test Workspace',
    createdAt: new Date().toISOString(),
    active: true,
    sessionVersion: 0,
    email: `${client}@example.com`,
    passwordHash: await hashPassword('legacy-password-123'),
    role,
  }
  await saveWorkspace(workspace)
  return workspace
}

describe('workspace seats', () => {
  test('legacy workspace login seeds an owner seat and carries user context into sessions', async () => {
    const workspace = await createWorkspace('owner')
    const principal = await authenticateWorkspaceLogin(workspace.email!, 'legacy-password-123')

    expect(principal?.workspace.client).toBe(workspace.client)
    expect(principal?.user?.role).toBe('owner')

    const seats = await listWorkspaceSeats(workspace)
    expect(seats.map(seat => seat.email)).toContain(workspace.email!)

    const session = await issueWorkspaceSession(principal!.workspace, { user: principal!.user })
    const context = await validateWorkspaceSessionId(session.sessionId)
    expect(context?.user?.email).toBe(workspace.email)
    expect(context?.effectiveRole).toBe('owner')
  })

  test('seat invite is one-time and the accepted seat can log in with its own role', async () => {
    const workspace = await createWorkspace('owner')
    const invite = await issueWorkspaceSeatInvite(workspace, {
      email: 'operator@example.com',
      role: 'operator',
      displayName: 'Operator',
    })

    const accepted = await consumeWorkspaceSeatInvite(invite.inviteToken, 'operator-password-123')
    expect(accepted?.user?.role).toBe('operator')

    const reused = await consumeWorkspaceSeatInvite(invite.inviteToken, 'operator-password-123')
    expect(reused).toBeNull()

    const login = await authenticateWorkspaceLogin('operator@example.com', 'operator-password-123')
    expect(login?.workspace.client).toBe(workspace.client)
    expect(login?.user?.role).toBe('operator')
  })

  test('parallel seat invite consumption only activates one seat password', async () => {
    const workspace = await createWorkspace('owner')
    const invite = await issueWorkspaceSeatInvite(workspace, {
      email: 'operator-race@example.com',
      role: 'operator',
    })
    const attempts = await Promise.all(Array.from({ length: 10 }, async (_, index) => {
      const password = `operator-race-password-${index}`
      const result = await consumeWorkspaceSeatInvite(invite.inviteToken, password)
      return { index, password, result }
    }))
    const winners = attempts.filter(attempt => attempt.result)

    expect(winners).toHaveLength(1)
    expect(winners[0].result?.workspace.client).toBe(workspace.client)
    expect(winners[0].result?.user?.status).toBe('active')
    expect(await authenticateWorkspaceLogin('operator-race@example.com', winners[0].password)).not.toBeNull()
    expect(await consumeWorkspaceSeatInvite(invite.inviteToken, 'operator-race-password-retry')).toBeNull()
  })

  test('seat password mismatch still falls back to legacy workspace credentials', async () => {
    const legacyWorkspace = await createWorkspace('owner')
    const otherWorkspace = await createWorkspace('owner')
    const invite = await issueWorkspaceSeatInvite(otherWorkspace, {
      email: legacyWorkspace.email!,
      role: 'analyst',
    })

    await consumeWorkspaceSeatInvite(invite.inviteToken, 'seat-password-123')

    const principal = await authenticateWorkspaceLogin(legacyWorkspace.email!, 'legacy-password-123')
    expect(principal?.workspace.client).toBe(legacyWorkspace.client)
    expect(principal?.user?.workspaceToken).toBe(legacyWorkspace.token)
  })

  test('workspace credential updates sync the active seat login', async () => {
    const workspace = await createWorkspace('owner')
    const principal = await authenticateWorkspaceLogin(workspace.email!, 'legacy-password-123')
    const updatedWorkspace = {
      ...workspace,
      email: 'updated-owner@example.com',
      passwordHash: await hashPassword('updated-password-123'),
    }

    await saveWorkspace(updatedWorkspace)
    const synced = await syncWorkspaceCredentialSeat(updatedWorkspace, principal?.user)

    expect(synced?.id).toBe(principal?.user?.id)
    expect(await authenticateWorkspaceLogin(workspace.email!, 'legacy-password-123')).toBeNull()
    const nextLogin = await authenticateWorkspaceLogin('updated-owner@example.com', 'updated-password-123')
    expect(nextLogin?.workspace.client).toBe(workspace.client)
    expect(nextLogin?.user?.id).toBe(principal?.user?.id)
  })

  test('disabled seats no longer validate existing sessions', async () => {
    const workspace = await createWorkspace('owner')
    const invite = await issueWorkspaceSeatInvite(workspace, {
      email: 'analyst@example.com',
      role: 'analyst',
    })
    const accepted = await consumeWorkspaceSeatInvite(invite.inviteToken, 'analyst-password-123')
    const session = await issueWorkspaceSession(accepted!.workspace, { user: accepted!.user })

    expect((await validateWorkspaceSessionId(session.sessionId))?.effectiveRole).toBe('analyst')

    await updateWorkspaceSeat(accepted!.user!.id, { status: 'disabled' })

    expect(await validateWorkspaceSessionId(session.sessionId)).toBeNull()
    expect(await authenticateWorkspaceLogin('analyst@example.com', 'analyst-password-123')).toBeNull()
  })
})
