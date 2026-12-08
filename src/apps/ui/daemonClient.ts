import net from 'net'
import { EventEmitter } from 'events'
import { encode, decode } from '../daemon/protocol.js'
import { SOCKET_PATH } from '../daemon/server.js'
import type { ClientMessage, DaemonMessage } from '../daemon/protocol.js'

export interface DaemonClientEvents {
  token: (text: string) => void
  tool_start: (name: string) => void
  tool_done: (name: string) => void
  agent_start: (description: string) => void
  agent_done: (description: string) => void
  session_created: (sessionId: string) => void
  done: (sessionId: string, fullText: string, costUsd?: number) => void
  error: (message: string) => void
  disconnect: () => void
}

export class DaemonClient extends EventEmitter {
  private socket: net.Socket | null = null
  private buffer = ''

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(SOCKET_PATH)
      socket.setTimeout(5000)

      socket.once('connect', () => {
        socket.setTimeout(0)
        this.socket = socket
        this.buffer = ''
        socket.on('data', (chunk) => this.onData(chunk.toString()))
        socket.on('close', () => this.emit('disconnect'))
        socket.on('error', (err) => this.emit('error', err.message))
        resolve()
      })

      socket.once('timeout', () => { socket.destroy(); reject(new Error('Connection timed out')) })
      socket.once('error', reject)
    })
  }

  send(msg: ClientMessage): void {
    this.socket?.write(encode(msg))
  }

  disconnect(): void {
    this.socket?.destroy()
    this.socket = null
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''

    for (const line of lines) {
      if (!line.trim()) continue
      const msg = decode(line) as DaemonMessage | null
      if (!msg) continue
      this.dispatch(msg)
    }
  }

  private dispatch(msg: DaemonMessage): void {
    switch (msg.type) {
      case 'token':        this.emit('token', msg.text); break
      case 'tool_start':   this.emit('tool_start', msg.name); break
      case 'tool_done':    this.emit('tool_done', msg.name); break
      case 'agent_start':  this.emit('agent_start', msg.description); break
      case 'agent_done':   this.emit('agent_done', msg.description); break
      case 'session_created': this.emit('session_created', msg.sessionId); break
      case 'done':         this.emit('done', msg.sessionId, msg.fullText, msg.costUsd); break
      case 'error':        this.emit('error', msg.message); break
    }
  }
}
