import type { SessionMeta } from '../../core/session/storage.js'

// ── Client → Daemon ────────────────────────────────────────────────────────

export type ClientMessage =
  | { type: 'ping' }
  | { type: 'chat'; client: string; sessionId?: string; message: string; coordinator?: boolean; model?: string }
  | { type: 'create_session'; client: string }
  | { type: 'list_sessions'; client: string }
  | { type: 'load_session'; client: string; sessionId: string }
  | { type: 'interrupt'; client: string; sessionId: string }

// ── Daemon → Client ────────────────────────────────────────────────────────

export type DaemonMessage =
  | { type: 'pong' }
  | { type: 'token'; text: string }
  | { type: 'tool_start'; name: string }
  | { type: 'tool_done'; name: string }
  | { type: 'agent_start'; description: string }
  | { type: 'agent_done'; description: string }
  | { type: 'done'; sessionId: string; fullText: string; costUsd?: number }
  | { type: 'error'; message: string }
  | { type: 'session_busy'; sessionId: string; message: string }
  | { type: 'session_created'; sessionId: string }
  | { type: 'sessions_list'; sessions: SessionMeta[] }
  | { type: 'session_history'; sessionId: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }
  | { type: 'team_task_status'; taskId: string; taskName: string; status: string; agentType: string; message?: string }
  | {
      type: 'crm_lead_created'
      lead: {
        id: number
        client: string
        source: string
        sourceId: string
        name?: string
        email?: string
        phone?: string
        company?: string
        landingPage?: string
        createdAt: string
      }
      message: string
    }

// ── Transport abstraction ──────────────────────────────────────────────────

export interface MessageSink {
  send(msg: DaemonMessage): void
  readonly destroyed: boolean
}

// ── Framing helpers ────────────────────────────────────────────────────────

export function encode(msg: ClientMessage | DaemonMessage): string {
  return JSON.stringify(msg) + '\n'
}

export function decode(line: string): ClientMessage | DaemonMessage | null {
  try {
    return JSON.parse(line.trim()) as ClientMessage | DaemonMessage
  } catch {
    return null
  }
}
