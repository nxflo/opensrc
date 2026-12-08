import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { handleWebSocketUpgradeRoute, type WebSocketUpgradeData } from '../src/apps/daemon/routes/websocket.js'
import {
  consumeWorkspaceWsTicketContext,
  issueWorkspaceSession,
  issueWorkspaceWsTicket,
  revokeWorkspaceSession,
  revokeWorkspaceSessionsByClient,
  validateWorkspaceSessionId,
} from '../src/core/auth/sessionTokens.js'
import {
  bumpWorkspaceSessionVersion,
  deactivateWorkspace,
  generateToken,
  loadWorkspace,
  saveWorkspace,
  type WorkspaceRecord,
} from '../src/core/auth/workspaces.js'
import { ensureClientExists } from '../src/core/memory/clientMemory.js'
import {
  abortLiveSessionsForClient,
  abortLiveSessionsForSocket,
  removeSession,
  upsertSession,
} from '../src/apps/daemon/sessions.js'
import type { DaemonMessage, MessageSink } from '../src/apps/daemon/protocol.js'

process.env.NXFLO_OAUTH_STATE_SECRET ??= 'session-lifecycle-test-secret-at-least-32-bytes'

let testRoot = ''

beforeAll(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'nxflo-session-life-'))
  process.env.NXFLO_HOME = testRoot
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
})

afterAll(async () => {
  if (testRoot) await rm(testRoot, { recursive: true, force: true })
  delete process.env.NXFLO_HOME
  delete process.env.NXFLO_DISABLE_AUTOMIGRATE_FS
})

async function createWorkspace(): Promise<WorkspaceRecord> {
  const client = `session-life-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  await ensureClientExists(client)
  const workspace: WorkspaceRecord = {
    token: generateToken(),
    client,
    displayName: 'Session Lifecycle Test',
    createdAt: new Date().toISOString(),
    active: true,
    sessionVersion: 0,
    email: `${client}@example.com`,
  }
  await saveWorkspace(workspace)
  return workspace
}

function makeSink(messages: DaemonMessage[] = []): MessageSink {
  return {
    send(message) {
      messages.push(message)
    },
    get destroyed() {
      return false
    },
  }
}

describe('session and websocket lifecycle', () => {
  test('websocket tickets are one-time and expose session context to upgrades', async () => {
    const workspace = await createWorkspace()
    const session = await issueWorkspaceSession(workspace)
    const ticket = await issueWorkspaceWsTicket(session.accessToken)
    expect(ticket).not.toBeNull()

    let upgradeData: WebSocketUpgradeData | null = null
    const res = await handleWebSocketUpgradeRoute(
      '/ws',
      new URL(`http://nxflo.local/ws?ticket=${encodeURIComponent(ticket!.ticket)}`),
      {
        unauthorized: () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
        upgrade: data => {
          upgradeData = data
          return true
        },
      },
    )

    expect(res).toBeUndefined()
    expect(upgradeData?.workspace.client).toBe(workspace.client)
    expect(upgradeData?.sessionId).toBe(session.sessionId)
    expect(await consumeWorkspaceWsTicketContext(ticket!.ticket)).toBeNull()
  })

  test('revoking the refresh session invalidates the live session id', async () => {
    const workspace = await createWorkspace()
    const session = await issueWorkspaceSession(workspace)

    expect((await validateWorkspaceSessionId(session.sessionId))?.workspace.client).toBe(workspace.client)
    expect(await revokeWorkspaceSession(session.refreshToken, 'test_logout')).toBe(true)
    expect(await validateWorkspaceSessionId(session.sessionId)).toBeNull()
    expect(await issueWorkspaceWsTicket(session.accessToken)).toBeNull()
  })

  test('revoke-all by client invalidates every session for that workspace', async () => {
    const workspace = await createWorkspace()
    const first = await issueWorkspaceSession(workspace)
    const second = await issueWorkspaceSession(workspace)

    const revoked = await revokeWorkspaceSessionsByClient(workspace.client, 'test_revoke_all')

    expect(revoked).toBeGreaterThanOrEqual(2)
    expect(await validateWorkspaceSessionId(first.sessionId)).toBeNull()
    expect(await validateWorkspaceSessionId(second.sessionId)).toBeNull()
  })

  test('session version bumps and workspace deactivation invalidate existing sessions', async () => {
    const workspace = await createWorkspace()
    const first = await issueWorkspaceSession(workspace)

    await bumpWorkspaceSessionVersion(workspace.token)
    expect(await validateWorkspaceSessionId(first.sessionId)).toBeNull()

    const bumped = await loadWorkspace(workspace.token)
    expect(bumped).not.toBeNull()
    const second = await issueWorkspaceSession(bumped!)
    expect((await validateWorkspaceSessionId(second.sessionId))?.workspace.client).toBe(workspace.client)

    await deactivateWorkspace(workspace.token)
    expect(await validateWorkspaceSessionId(second.sessionId)).toBeNull()
  })

  test('live sessions can be aborted by client or socket when auth state is revoked', () => {
    const client = `live-session-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    const messages: DaemonMessage[] = []
    const sink = makeSink(messages)
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const now = new Date()

    upsertSession({
      id: `${client}-client`,
      client,
      messages: [],
      createdAt: now,
      lastActiveAt: now,
      abortController: firstAbort,
      socket: sink,
    })
    upsertSession({
      id: `${client}-socket`,
      client: `${client}-other`,
      messages: [],
      createdAt: now,
      lastActiveAt: now,
      abortController: secondAbort,
      socket: sink,
    })

    expect(abortLiveSessionsForClient(client, 'client revoked')).toBe(1)
    expect(firstAbort.signal.aborted).toBe(true)
    expect(secondAbort.signal.aborted).toBe(false)
    expect(abortLiveSessionsForSocket(sink, 'socket revoked')).toBe(2)
    expect(secondAbort.signal.aborted).toBe(true)
    expect(messages.some(message => message.type === 'error' && message.message === 'socket revoked')).toBe(true)

    removeSession(`${client}-client`)
    removeSession(`${client}-socket`)
  })
})
