import { describe, expect, test } from 'bun:test'
import { consumeWorkspaceInvite, issueWorkspaceInvite } from '../src/core/auth/invites.js'
import { ensureClientExists } from '../src/core/memory/clientMemory.js'
import { generateToken, saveWorkspace, type WorkspaceRecord } from '../src/core/auth/workspaces.js'

async function createWorkspace(active = true): Promise<WorkspaceRecord> {
  const client = `invite-test-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  await ensureClientExists(client)
  const workspace: WorkspaceRecord = {
    token: generateToken(),
    client,
    displayName: 'Invite Test',
    createdAt: new Date().toISOString(),
    active,
    sessionVersion: 0,
    email: `${client}@example.com`,
  }
  await saveWorkspace(workspace)
  return workspace
}

describe('workspace invites', () => {
  test('one-time invite can be consumed once', async () => {
    const workspace = await createWorkspace()
    const invite = await issueWorkspaceInvite(workspace)

    const first = await consumeWorkspaceInvite(invite.inviteToken)
    expect(first?.client).toBe(workspace.client)

    const second = await consumeWorkspaceInvite(invite.inviteToken)
    expect(second).toBeNull()
  })

  test('invite for inactive workspace does not create a session target', async () => {
    const workspace = await createWorkspace()
    const invite = await issueWorkspaceInvite(workspace)
    await saveWorkspace({ ...workspace, active: false })

    const consumed = await consumeWorkspaceInvite(invite.inviteToken)
    expect(consumed).toBeNull()
  })
})
