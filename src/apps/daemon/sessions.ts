import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import type { MessageSink } from './protocol.js'
import { fireSessionEnd, type SessionEndEvent } from '../../core/agents/hooks.js'

export interface LiveSession {
  id: string
  client: string
  messages: MessageParam[]
  createdAt: Date
  lastActiveAt: Date
  abortController: AbortController
  socket?: MessageSink
  /** Cumulative session cost across all model turns. Updated by runAgentTurn. */
  totalCostUsd: number
  /** Number of completed model turns. Updated by runAgentTurn. */
  turnCount: number
}

const sessions = new Map<string, LiveSession>()

export function getSession(sessionId: string, client?: string): LiveSession | undefined {
  const session = sessions.get(sessionId)
  if (!session) return undefined
  if (client && session.client !== client) return undefined
  return session
}

export function upsertSession(session: LiveSession): void {
  sessions.set(session.id, session)
}

export function touchSession(sessionId: string): void {
  const s = sessions.get(sessionId)
  if (s) s.lastActiveAt = new Date()
}

export function removeSession(sessionId: string): void {
  sessions.delete(sessionId)
}

/**
 * Bump the cost + turn-count on a live session. Called by runAgentTurn after
 * each completed model turn so the eventual onSessionEnd carries accurate
 * totals.
 */
export function recordSessionTurn(sessionId: string, costUsd: number): void {
  const s = sessions.get(sessionId)
  if (!s) return
  s.totalCostUsd += costUsd
  s.turnCount += 1
  s.lastActiveAt = new Date()
}

/**
 * Fire onSessionEnd hooks and remove the session. Best-effort — hook errors
 * are swallowed (see hooks.ts).
 */
export async function endSession(sessionId: string, reason: SessionEndEvent['reason']): Promise<void> {
  const s = sessions.get(sessionId)
  if (!s) return
  const endedAt = new Date()
  await fireSessionEnd({
    sessionId: s.id,
    client: s.client,
    totalCostUsd: s.totalCostUsd,
    durationMs: endedAt.getTime() - s.createdAt.getTime(),
    turnCount: s.turnCount,
    reason,
    endedAt,
  })
  sessions.delete(sessionId)
}

export function listLiveSessions(): LiveSession[] {
  return [...sessions.values()]
}

export function interruptSession(sessionId: string, client?: string): boolean {
  const session = getSession(sessionId, client)
  if (!session) return false
  session.abortController.abort()
  session.lastActiveAt = new Date()
  return true
}

export function abortLiveSessionsForClient(client: string, message?: string): number {
  let count = 0
  for (const session of sessions.values()) {
    if (session.client !== client) continue
    session.abortController.abort()
    session.lastActiveAt = new Date()
    if (message && session.socket && !session.socket.destroyed) {
      session.socket.send({ type: 'error', message })
    }
    count += 1
  }
  return count
}

export function abortLiveSessionsForSocket(socket: MessageSink | undefined, message?: string): number {
  if (!socket) return 0
  let count = 0
  for (const session of sessions.values()) {
    if (session.socket !== socket) continue
    session.abortController.abort()
    session.lastActiveAt = new Date()
    if (message && !socket.destroyed) {
      socket.send({ type: 'error', message })
    }
    count += 1
  }
  return count
}

/** Evict sessions idle for more than `maxIdleMs` (default 2 hours) */
export async function evictIdle(maxIdleMs = 2 * 60 * 60 * 1000): Promise<void> {
  const now = Date.now()
  const toEvict: string[] = []
  for (const [id, session] of sessions) {
    if (now - session.lastActiveAt.getTime() > maxIdleMs) {
      session.abortController.abort()
      if (session.socket && !session.socket.destroyed) {
        session.socket.send({ type: 'error', message: 'Session evicted due to inactivity' })
      }
      toEvict.push(id)
    }
  }
  for (const id of toEvict) {
    await endSession(id, 'idle')
  }
}
