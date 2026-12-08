import net from 'net'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import { unlink, mkdir } from 'fs/promises'
import { existsSync } from 'fs'
import { decode, encode } from './protocol.js'
import { runAgentTurn } from './agentRunner.js'
import { listSessions, loadSessionMessages, sessionBelongsToClient } from '../../core/session/storage.js'
import { ensureClientExists } from '../../core/memory/clientMemory.js'
import { evictIdle, interruptSession } from './sessions.js'
import { getSignalBus, isCoordinationActive } from '../../core/coordination/signalBus.js'
import type { ClientMessage, DaemonMessage, MessageSink } from './protocol.js'

// Wraps a net.Socket as a MessageSink
class SocketSink implements MessageSink {
  constructor(private socket: net.Socket) {}
  send(msg: DaemonMessage): void {
    if (!this.socket.destroyed) this.socket.write(encode(msg))
  }
  get destroyed() { return this.socket.destroyed }
}

// Shared message handler — used by both Unix socket and WebSocket servers.
// `origin` gates client-facing LLM routing (OpenRouter vs direct Anthropic).
// WebSocket caller passes 'client'; Unix socket passes 'internal'.
export async function handleMessage(
  msg: ClientMessage,
  sink: MessageSink,
  origin: 'client' | 'internal' = 'internal',
  principal?: { role?: string | null; isSuperuser?: boolean },
): Promise<void> {
  switch (msg.type) {
    case 'ping':
      sink.send({ type: 'pong' })
      break

    case 'chat':
      await runAgentTurn({
        socket: sink,
        client: msg.client,
        sessionId: msg.sessionId,
        message: msg.message,
        coordinator: msg.coordinator ?? false,
        model: msg.model,
        origin,
        principal,
      })
      break

    case 'create_session':
      await ensureClientExists(msg.client)
      sink.send({ type: 'pong' })
      break

    case 'list_sessions': {
      const sessions = await listSessions(msg.client)
      sink.send({ type: 'sessions_list', sessions })
      break
    }

    case 'load_session': {
      if (!(await sessionBelongsToClient(msg.client, msg.sessionId))) {
        sink.send({ type: 'error', message: 'Session not found.' })
        break
      }
      const history = await loadSessionMessages(msg.sessionId)
      const extractText = (content: unknown): string => {
        if (typeof content === 'string') return content
        if (!Array.isArray(content)) return ''
        return content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map(b => b.text)
          .join('')
      }
      const simplified = history.map(m => ({
        role: m.role as 'user' | 'assistant',
        text: extractText(m.content),
      })).filter(m => m.text)
      sink.send({ type: 'session_history', sessionId: msg.sessionId, messages: simplified })
      break
    }

    case 'interrupt': {
      // Fast path: the session is streaming on THIS instance (the common case
      // under Cloud Run session affinity) — abort its controller directly.
      if (interruptSession(msg.sessionId, msg.client)) break
      // Cross-instance fallback: the stream is running on another instance.
      // Set the durable cancel flag (gated by tenancy); the owning instance
      // picks it up on its next heartbeat poll and aborts.
      if (isCoordinationActive() && (await sessionBelongsToClient(msg.client, msg.sessionId))) {
        await getSignalBus().requestCancel(msg.sessionId)
        break
      }
      sink.send({ type: 'error', message: 'No active session to interrupt.' })
      break
    }
  }
}

// Unix socket lives in /tmp — GCS FUSE mounts don't support special files
export const SOCKET_PATH = process.env.NXFLO_SOCKET_PATH ?? '/tmp/nxflo-daemon.sock'

// All open client sockets — used for graceful shutdown notifications
export const openSockets = new Set<net.Socket>()

// Module-level server reference for graceful shutdown
export let serverInstance: net.Server | null = null

export async function startServer(): Promise<net.Server> {
  await mkdir(getNxfloHomeDir(), { recursive: true })

  // Remove stale socket file
  if (existsSync(SOCKET_PATH)) {
    await unlink(SOCKET_PATH)
  }

  const server = net.createServer((socket) => {
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))

    let buffer = ''

    const sink = new SocketSink(socket)

    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.trim()) continue
        const msg = decode(line) as ClientMessage | null
        if (!msg) continue
        handleMessage(msg, sink).catch((err) => {
          console.error('[socket error]', err)
          sink.send({ type: 'error', message: 'An error occurred. Please try again.' })
        })
      }
    })

    socket.on('error', () => { /* client disconnected */ })
  })

  await new Promise<void>((resolve, reject) => {
    server.listen(SOCKET_PATH, resolve)
    server.once('error', reject)
  })

  serverInstance = server

  // Evict idle sessions every 30 minutes
  setInterval(() => evictIdle(), 30 * 60 * 1000)

  return server
}
