/**
 * In-memory pub/sub message bus for inter-agent communication within a team.
 * Agents send structured messages; the coordinator can waitFor specific results.
 */

export type AgentMessageType = 'result' | 'progress' | 'error' | 'request'

export interface AgentMessage {
  from: string        // agent/task ID
  to: string          // agent/task ID or 'coordinator'
  type: AgentMessageType
  payload: unknown
  timestamp: number
}

type MessageHandler = (msg: AgentMessage) => void

const MAX_HISTORY = 500

export class MessageBus {
  private listeners = new Map<string, MessageHandler[]>()
  private globalListeners: MessageHandler[] = []
  private history: AgentMessage[] = []

  /** Send a message — delivered to target subscribers and global listeners */
  send(msg: AgentMessage): void {
    this.history.push(msg)
    // Cap history to prevent unbounded growth
    if (this.history.length > MAX_HISTORY) {
      this.history = this.history.slice(-MAX_HISTORY)
    }

    const handlers = this.listeners.get(msg.to)
    if (handlers) {
      for (const handler of handlers) handler(msg)
    }

    for (const handler of this.globalListeners) handler(msg)
  }

  /** Subscribe to messages addressed to a specific agent/task ID */
  subscribe(agentId: string, handler: MessageHandler): () => void {
    const handlers = this.listeners.get(agentId) ?? []
    handlers.push(handler)
    this.listeners.set(agentId, handlers)
    return () => {
      const idx = handlers.indexOf(handler)
      if (idx >= 0) handlers.splice(idx, 1)
    }
  }

  /** Subscribe to ALL messages on the bus (for coordinator / UI) */
  onAll(handler: MessageHandler): () => void {
    this.globalListeners.push(handler)
    return () => {
      const idx = this.globalListeners.indexOf(handler)
      if (idx >= 0) this.globalListeners.splice(idx, 1)
    }
  }

  /** Get message history, optionally filtered by agent ID */
  getHistory(agentId?: string): AgentMessage[] {
    if (!agentId) return [...this.history]
    return this.history.filter(m => m.from === agentId || m.to === agentId)
  }

  /** Wait for a message matching a filter. Resolves on first match or rejects on timeout. */
  waitFor(
    filter: (msg: AgentMessage) => boolean,
    timeoutMs = 120_000,
  ): Promise<AgentMessage> {
    // Check history first
    const existing = this.history.find(filter)
    if (existing) return Promise.resolve(existing)

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('MessageBus.waitFor timed out'))
      }, timeoutMs)

      const handler: MessageHandler = (msg) => {
        if (filter(msg)) {
          cleanup()
          resolve(msg)
        }
      }

      const cleanup = () => {
        clearTimeout(timer)
        const idx = this.globalListeners.indexOf(handler)
        if (idx >= 0) this.globalListeners.splice(idx, 1)
      }

      this.globalListeners.push(handler)

      // Re-check history after subscribing to close the race window
      const missed = this.history.find(filter)
      if (missed) {
        cleanup()
        resolve(missed)
      }
    })
  }

  /** Remove all listeners and clear history */
  destroy(): void {
    this.listeners.clear()
    this.globalListeners.length = 0
    this.history.length = 0
  }
}
