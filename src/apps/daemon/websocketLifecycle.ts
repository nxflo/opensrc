import { validateWorkspaceSessionId } from '../../core/auth/sessionTokens.js'
import type { WorkspaceRecord } from '../../core/auth/workspaces.js'
import { LIMITS } from '../../shared/config/constants.js'
import { decode } from './protocol.js'
import type { ClientMessage, DaemonMessage, MessageSink } from './protocol.js'
import { handleMessage } from './server.js'
import {
  abortLiveSessionsForClient,
  abortLiveSessionsForSocket,
} from './sessions.js'

type LogEvent = (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void
type AgentPrincipal = { role?: string | null; isSuperuser?: boolean }
type MessageHandler = (msg: ClientMessage, sink: MessageSink, origin: 'client', principal?: AgentPrincipal) => Promise<void>
type MessageDecoder = (line: string) => ClientMessage | DaemonMessage | null

export interface WebSocketMetricSnapshot {
  totalConnections: number
  activeConnections: number
  totalMessages: number
  rateLimitedMessages: number
  errors: number
}

export interface WsState {
  sink?: MessageSink & { destroy(): void }
  workspace: WorkspaceRecord
  sessionId: string
  workspaceSessionVersion: number
}

export interface WebSocketPeer {
  data?: WsState
  send(data: string): void
  close?: (code?: number, reason?: string) => void
}

export interface WebSocketLifecycleDeps {
  logEvent: LogEvent
  validateWorkspaceSessionId?: typeof validateWorkspaceSessionId
  handleMessage?: MessageHandler
  decodeMessage?: MessageDecoder
  abortLiveSessionsForClient?: typeof abortLiveSessionsForClient
  abortLiveSessionsForSocket?: typeof abortLiveSessionsForSocket
  now?: () => number
  wsMaxMessageBytes?: number
  perConnectionRateLimitMax?: number
  perWorkspaceRateLimitMax?: number
  rateLimitWindowMs?: number
  workspaceRatePruneIntervalMs?: number
}

const DEFAULT_CONN_RATE_LIMIT_MAX = 30
const DEFAULT_WORKSPACE_RATE_LIMIT_MAX = 60
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000
const DEFAULT_WORKSPACE_RATE_PRUNE_INTERVAL_MS = 5 * 60_000

class WsSink implements MessageSink {
  private _destroyed = false

  constructor(private ws: { send(data: string): void }) {}

  send(msg: DaemonMessage): void {
    if (this._destroyed) return
    try {
      this.ws.send(JSON.stringify(msg))
    } catch {
      this._destroyed = true
    }
  }

  get destroyed() {
    return this._destroyed
  }

  destroy() {
    this._destroyed = true
  }
}

function workspaceScopedMessage(msg: ClientMessage, client: string): ClientMessage {
  if (
    msg.type === 'chat'
    || msg.type === 'create_session'
    || msg.type === 'list_sessions'
    || msg.type === 'load_session'
    || msg.type === 'interrupt'
  ) {
    return { ...msg, client }
  }
  return msg
}

export function createWebSocketLifecycle(deps: WebSocketLifecycleDeps) {
  const states = new Map<object, WsState>()
  const connCounts = new WeakMap<object, { count: number; resetAt: number }>()
  const workspaceCounts = new Map<string, { count: number; resetAt: number }>()
  const validateSession = deps.validateWorkspaceSessionId ?? validateWorkspaceSessionId
  const dispatchMessage = deps.handleMessage ?? handleMessage
  const decodeClientMessage = deps.decodeMessage ?? decode
  const abortClientSessions = deps.abortLiveSessionsForClient ?? abortLiveSessionsForClient
  const abortSocketSessions = deps.abortLiveSessionsForSocket ?? abortLiveSessionsForSocket
  const now = deps.now ?? Date.now
  const maxMessageBytes = deps.wsMaxMessageBytes ?? LIMITS.wsMaxMessageBytes
  const perConnectionMax = deps.perConnectionRateLimitMax ?? DEFAULT_CONN_RATE_LIMIT_MAX
  const perWorkspaceMax = deps.perWorkspaceRateLimitMax ?? DEFAULT_WORKSPACE_RATE_LIMIT_MAX
  const rateLimitWindowMs = deps.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS
  const pruneIntervalMs = deps.workspaceRatePruneIntervalMs ?? DEFAULT_WORKSPACE_RATE_PRUNE_INTERVAL_MS
  let workspaceLastPruneAt = 0

  const metrics: WebSocketMetricSnapshot = {
    totalConnections: 0,
    activeConnections: 0,
    totalMessages: 0,
    rateLimitedMessages: 0,
    errors: 0,
  }

  function pruneWorkspaceRateBuckets(currentTime: number): void {
    if (currentTime - workspaceLastPruneAt < pruneIntervalMs) return
    workspaceLastPruneAt = currentTime
    for (const [workspaceToken, entry] of workspaceCounts.entries()) {
      if (currentTime > entry.resetAt) workspaceCounts.delete(workspaceToken)
    }
  }

  function isRateLimited(ws: object, workspaceToken?: string): boolean {
    const currentTime = now()
    pruneWorkspaceRateBuckets(currentTime)

    const connEntry = connCounts.get(ws)
    if (!connEntry || currentTime > connEntry.resetAt) {
      connCounts.set(ws, { count: 1, resetAt: currentTime + rateLimitWindowMs })
    } else {
      connEntry.count += 1
      if (connEntry.count > perConnectionMax) return true
    }

    if (!workspaceToken) return false

    const workspaceEntry = workspaceCounts.get(workspaceToken)
    if (!workspaceEntry || currentTime > workspaceEntry.resetAt) {
      workspaceCounts.set(workspaceToken, { count: 1, resetAt: currentTime + rateLimitWindowMs })
      return false
    }

    workspaceEntry.count += 1
    return workspaceEntry.count > perWorkspaceMax
  }

  function closePeer(ws: object, code: number, reason: string): void {
    const closable = ws as { close?: (code?: number, reason?: string) => void }
    try {
      closable.close?.(code, reason)
    } catch {
      // Best effort close.
    }
  }

  function closeForAuthFailure(ws: object, state: WsState, reason: string): void {
    if (state.sink && !state.sink.destroyed) {
      state.sink.send({ type: 'error', message: reason })
    }
    abortSocketSessions(state.sink, reason)
    state.sink?.destroy()
    if (states.delete(ws) && metrics.activeConnections > 0) {
      metrics.activeConnections -= 1
    }
    closePeer(ws, 4401, reason)
  }

  async function refreshState(ws: object, state: WsState): Promise<boolean> {
    const context = await validateSession(state.sessionId)
    const expired = !context
      || context.client !== state.workspace.client
      || context.workspaceSessionVersion !== state.workspaceSessionVersion
    if (expired) {
      closeForAuthFailure(ws, state, 'Session expired. Please sign in again.')
      return false
    }
    state.workspace = context.workspace
    return true
  }

  function getMetricsSnapshot(): WebSocketMetricSnapshot {
    return { ...metrics }
  }

  function closeWebSocketsForClient(client: string, reason: string): number {
    let count = 0
    for (const [ws, state] of Array.from(states.entries())) {
      if (state.workspace.client !== client) continue
      closeForAuthFailure(ws, state, reason)
      count += 1
    }
    abortClientSessions(client, reason)
    return count
  }

  function closeWebSocketsForSession(sessionId: string, reason: string): number {
    let count = 0
    for (const [ws, state] of Array.from(states.entries())) {
      if (state.sessionId !== sessionId) continue
      closeForAuthFailure(ws, state, reason)
      count += 1
    }
    return count
  }

  function broadcastToClient(client: string, msg: DaemonMessage): number {
    let count = 0
    for (const [, state] of states.entries()) {
      if (state.workspace.client !== client) continue
      if (!state.sink || state.sink.destroyed) continue
      state.sink.send(msg)
      count += 1
    }
    return count
  }

  function open(ws: WebSocketPeer): void {
    const state = ws.data
    if (!state) return
    metrics.totalConnections += 1
    metrics.activeConnections += 1
    state.sink = new WsSink(ws)
    states.set(ws, state)
  }

  async function message(ws: WebSocketPeer, data: string | Buffer): Promise<void> {
    const state = states.get(ws)
    if (!state) return
    if (!(await refreshState(ws, state))) return
    if (isRateLimited(ws, state.workspace.token)) {
      metrics.rateLimitedMessages += 1
      state.sink?.send({ type: 'error', message: 'Rate limited. Slow down.' })
      return
    }

    const text = typeof data === 'string' ? data : data.toString()
    if (text.length > maxMessageBytes) {
      metrics.errors += 1
      state.sink?.send({ type: 'error', message: 'Message too large.' })
      return
    }

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      metrics.totalMessages += 1
      const msg = decodeClientMessage(line) as ClientMessage | null
      if (!msg) continue
      const sink = state.sink
      if (!sink) return
      const safeMsg = workspaceScopedMessage(msg, state.workspace.client)
      const principal: AgentPrincipal = {
        role: state.workspace.role ?? null,
        isSuperuser: state.workspace.isSuperuser === true,
      }
      dispatchMessage(safeMsg, sink, 'client', principal).catch((err) => {
        metrics.errors += 1
        deps.logEvent('error', 'websocket_message_error', {
          client: state.workspace.client,
          messageType: safeMsg.type,
          error: err instanceof Error ? err.message : 'Unknown error',
          stack: err instanceof Error ? err.stack : undefined,
        })
        sink.send({ type: 'error', message: 'An error occurred. Please try again.' })
      })
    }
  }

  function close(ws: WebSocketPeer): void {
    const state = states.get(ws)
    if (state && metrics.activeConnections > 0) metrics.activeConnections -= 1
    state?.sink?.destroy()
    abortSocketSessions(state?.sink)
    states.delete(ws)
  }

  return {
    getMetricsSnapshot,
    broadcastToClient,
    closeWebSocketsForClient,
    closeWebSocketsForSession,
    open,
    message,
    close,
  }
}
