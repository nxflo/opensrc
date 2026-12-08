import { useRef, useEffect, useCallback } from 'react'
import type { DaemonEvent } from './types.js'

type Handler = (event: DaemonEvent) => void
interface WsTicketResponse { ticket?: string }

const RECONNECT_DELAY_MS = 2_000
const MAX_RECONNECT_ATTEMPTS = 5
const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

export function useWs(onEvent: Handler, sessionKey: string) {
  const wsRef = useRef<WebSocket | null>(null)
  const onEventRef = useRef(onEvent)
  const reconnectAttempts = useRef(0)
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const destroyed = useRef(false)
  onEventRef.current = onEvent

  useEffect(() => {
    if (!sessionKey) return
    destroyed.current = false
    reconnectAttempts.current = 0

    function scheduleReconnect() {
      if (destroyed.current) return
      if (reconnectAttempts.current < MAX_RECONNECT_ATTEMPTS) {
        reconnectAttempts.current++
        reconnectTimer.current = setTimeout(() => { void connect() }, RECONNECT_DELAY_MS)
      } else {
        onEventRef.current({ type: 'error', message: 'Disconnected from server. Please refresh.' })
      }
    }

    async function fetchWsTicket(): Promise<string | null> {
      try {
        const res = await fetch('/api/workspace/ws-ticket', {
          headers: { [CSRF_HEADER]: CSRF_VALUE },
          credentials: 'same-origin',
          signal: AbortSignal.timeout(5_000),
        })
        if (!res.ok) return null
        const body = await res.json() as WsTicketResponse
        if (typeof body.ticket !== 'string' || !body.ticket.trim()) return null
        return body.ticket
      } catch {
        return null
      }
    }

    async function connect() {
      if (destroyed.current) return
      const ticket = await fetchWsTicket()
      if (destroyed.current) return
      if (!ticket) {
        scheduleReconnect()
        return
      }
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws?ticket=${encodeURIComponent(ticket)}`)
      wsRef.current = ws

      ws.onopen = () => {
        reconnectAttempts.current = 0
        // Mark transport connected immediately; app already treats `pong` as connected.
        onEventRef.current({ type: 'pong' })
      }

      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string) as DaemonEvent
          onEventRef.current(msg)
        } catch {
          // ignore malformed payloads
        }
      }

      ws.onclose = () => {
        scheduleReconnect()
      }

      ws.onerror = () => {
        ws.close()
      }
    }

    void connect()

    return () => {
      destroyed.current = true
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
      wsRef.current?.close()
    }
  }, [sessionKey])

  const send = useCallback((msg: object) => {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg) + '\n')
    }
  }, [])

  return { send }
}
