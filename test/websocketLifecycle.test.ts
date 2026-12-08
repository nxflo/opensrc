import { describe, expect, test } from 'bun:test'
import {
  createWebSocketLifecycle,
  type WebSocketLifecycleDeps,
  type WebSocketPeer,
  type WsState,
} from '../src/apps/daemon/websocketLifecycle.js'
import type { WorkspaceRecord } from '../src/core/auth/workspaces.js'
import type { ClientMessage, DaemonMessage, MessageSink } from '../src/apps/daemon/protocol.js'
import type { WorkspaceWsSessionContext } from '../src/core/auth/sessionTokens.js'

function workspace(client = 'client-a'): WorkspaceRecord {
  return {
    token: `token-${client}`,
    client,
    displayName: `Workspace ${client}`,
    createdAt: '2026-05-14T00:00:00.000Z',
    active: true,
  }
}

function wsState(client = 'client-a', sessionId = `session-${client}`): WsState {
  return {
    workspace: workspace(client),
    sessionId,
    workspaceSessionVersion: 1,
  }
}

type MockPeer = WebSocketPeer & {
  sent: DaemonMessage[]
  closed: Array<{ code?: number; reason?: string }>
}

function peer(state: WsState): MockPeer {
  return {
    data: state,
    sent: [],
    closed: [],
    send(data: string) {
      this.sent.push(JSON.parse(data) as DaemonMessage)
    },
    close(code?: number, reason?: string) {
      this.closed.push({ code, reason })
    },
  }
}

function validSession(state: WsState): WorkspaceWsSessionContext {
  return {
    workspace: state.workspace,
    sessionId: state.sessionId,
    client: state.workspace.client,
    workspaceSessionVersion: state.workspaceSessionVersion,
    effectiveRole: state.workspace.role ?? 'owner',
  }
}

function lifecycle(overrides: Partial<WebSocketLifecycleDeps> = {}) {
  const logEvents: string[] = []
  return {
    logEvents,
    lifecycle: createWebSocketLifecycle({
      logEvent: (_level, event) => logEvents.push(event),
      decodeMessage: line => JSON.parse(line) as ClientMessage,
      validateWorkspaceSessionId: async () => null,
      abortLiveSessionsForClient: () => 0,
      abortLiveSessionsForSocket: () => 0,
      ...overrides,
    }),
  }
}

describe('websocket lifecycle', () => {
  test('overrides client-scoped messages with the authenticated workspace client', async () => {
    const state = wsState('real-client')
    const socket = peer(state)
    const handled: ClientMessage[] = []
    const { lifecycle: wsLifecycle } = lifecycle({
      validateWorkspaceSessionId: async () => validSession(state),
      handleMessage: async (msg, sink) => {
        handled.push(msg)
        sink.send({ type: 'pong' })
      },
    })

    wsLifecycle.open(socket)
    await wsLifecycle.message(socket, `${JSON.stringify({ type: 'chat', client: 'spoofed', message: 'hello' })}\n`)

    expect(handled).toEqual([{ type: 'chat', client: 'real-client', message: 'hello' }])
    expect(socket.sent).toEqual([{ type: 'pong' }])
    expect(wsLifecycle.getMetricsSnapshot().totalMessages).toBe(1)
  })

  test('rate limits messages before dispatching work', async () => {
    const state = wsState('rate-client')
    const socket = peer(state)
    const handled: ClientMessage[] = []
    const { lifecycle: wsLifecycle } = lifecycle({
      validateWorkspaceSessionId: async () => validSession(state),
      handleMessage: async (msg) => {
        handled.push(msg)
      },
      perConnectionRateLimitMax: 2,
      perWorkspaceRateLimitMax: 99,
      rateLimitWindowMs: 60_000,
      now: () => 1_800_000_000_000,
    })

    wsLifecycle.open(socket)
    await wsLifecycle.message(socket, `${JSON.stringify({ type: 'ping' })}\n`)
    await wsLifecycle.message(socket, `${JSON.stringify({ type: 'ping' })}\n`)
    await wsLifecycle.message(socket, `${JSON.stringify({ type: 'ping' })}\n`)

    expect(handled).toHaveLength(2)
    expect(socket.sent).toEqual([{ type: 'error', message: 'Rate limited. Slow down.' }])
    expect(wsLifecycle.getMetricsSnapshot().rateLimitedMessages).toBe(1)
  })

  test('closes sockets whose backing auth session is no longer valid', async () => {
    const state = wsState('expired-client')
    const socket = peer(state)
    const socketAborts: Array<{ sink: MessageSink | undefined; reason: string | undefined }> = []
    const { lifecycle: wsLifecycle } = lifecycle({
      validateWorkspaceSessionId: async () => null,
      abortLiveSessionsForSocket: (sink, reason) => {
        socketAborts.push({ sink, reason })
        return 1
      },
    })

    wsLifecycle.open(socket)
    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(1)
    await wsLifecycle.message(socket, `${JSON.stringify({ type: 'ping' })}\n`)

    expect(socket.sent).toEqual([{ type: 'error', message: 'Session expired. Please sign in again.' }])
    expect(socket.closed).toEqual([{ code: 4401, reason: 'Session expired. Please sign in again.' }])
    expect(socketAborts).toHaveLength(1)
    expect(socketAborts[0].reason).toBe('Session expired. Please sign in again.')
    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(0)

    wsLifecycle.close(socket)

    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(0)
  })

  test('close cleans up state and aborts live work for the socket', () => {
    const state = wsState('cleanup-client')
    const socket = peer(state)
    const socketAborts: MessageSink[] = []
    const { lifecycle: wsLifecycle } = lifecycle({
      abortLiveSessionsForSocket: (sink) => {
        if (sink) socketAborts.push(sink)
        return 1
      },
    })

    wsLifecycle.open(socket)
    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(1)

    wsLifecycle.close(socket)

    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(0)
    expect(socketAborts).toHaveLength(1)
  })

  test('closeWebSocketsForClient closes matching sockets and aborts client sessions', () => {
    const first = peer(wsState('client-a', 'session-a'))
    const second = peer(wsState('client-b', 'session-b'))
    const clientAborts: string[] = []
    const { lifecycle: wsLifecycle } = lifecycle({
      abortLiveSessionsForClient: (client, reason) => {
        clientAborts.push(`${client}:${reason}`)
        return 1
      },
    })

    wsLifecycle.open(first)
    wsLifecycle.open(second)

    const closed = wsLifecycle.closeWebSocketsForClient('client-a', 'revoked')

    expect(closed).toBe(1)
    expect(first.closed).toEqual([{ code: 4401, reason: 'revoked' }])
    expect(second.closed).toEqual([])
    expect(clientAborts).toEqual(['client-a:revoked'])
  })

  test('broadcastToClient pushes server events to matching active sockets only', () => {
    const first = peer(wsState('client-a', 'session-a'))
    const second = peer(wsState('client-b', 'session-b'))
    const { lifecycle: wsLifecycle } = lifecycle()

    wsLifecycle.open(first)
    wsLifecycle.open(second)

    const recipients = wsLifecycle.broadcastToClient('client-a', {
      type: 'crm_lead_created',
      lead: {
        id: 7,
        client: 'client-a',
        source: 'website_form',
        sourceId: 'nxflo_site:lead-7',
        name: 'Ada Lead',
        email: 'ada@example.com',
        createdAt: '2026-05-16T00:00:00.000Z',
      },
      message: 'Ada Lead',
    })

    expect(recipients).toBe(1)
    expect(first.sent).toEqual([
      {
        type: 'crm_lead_created',
        lead: {
          id: 7,
          client: 'client-a',
          source: 'website_form',
          sourceId: 'nxflo_site:lead-7',
          name: 'Ada Lead',
          email: 'ada@example.com',
          createdAt: '2026-05-16T00:00:00.000Z',
        },
        message: 'Ada Lead',
      },
    ])
    expect(second.sent).toEqual([])
  })

  test('closeWebSocketsForSession aborts active socket work and prevents late sends', async () => {
    const state = wsState('stream-client', 'stream-session')
    const socket = peer(state)
    const socketAborts: Array<{ reason: string | undefined }> = []
    let releaseHandler: (() => void) | null = null
    let markHandlerStarted: (() => void) | null = null
    const handlerStarted = new Promise<void>(resolve => {
      markHandlerStarted = resolve
    })
    const { lifecycle: wsLifecycle } = lifecycle({
      validateWorkspaceSessionId: async () => validSession(state),
      abortLiveSessionsForSocket: (_sink, reason) => {
        socketAborts.push({ reason })
        return 1
      },
      handleMessage: async (_msg, sink) => {
        markHandlerStarted?.()
        await new Promise<void>(release => {
          releaseHandler = release
        })
        sink.send({ type: 'done', sessionId: 'stream-session', fullText: 'late send' })
      },
    })

    wsLifecycle.open(socket)
    void wsLifecycle.message(socket, `${JSON.stringify({ type: 'chat', message: 'stream' })}\n`)
    await handlerStarted
    const closed = wsLifecycle.closeWebSocketsForSession('stream-session', 'Session revoked.')
    expect(closed).toBe(1)
    expect(socket.closed).toEqual([{ code: 4401, reason: 'Session revoked.' }])
    expect(socketAborts).toEqual([{ reason: 'Session revoked.' }])
    expect(wsLifecycle.getMetricsSnapshot().activeConnections).toBe(0)
    releaseHandler?.()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(socket.sent).toEqual([{ type: 'error', message: 'Session revoked.' }])
  })
})
