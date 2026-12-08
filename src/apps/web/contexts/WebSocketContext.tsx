import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { DaemonEvent } from '../types.js'
import { useWs } from '../useWs.js'
import { useAuth } from './AuthContext.js'

export interface WebSocketContextValue {
  send: (msg: Record<string, unknown>) => void
  connected: boolean
  onEvent: (handler: (event: DaemonEvent) => void) => () => void
}

const WebSocketContext = createContext<WebSocketContextValue | null>(null)

export function WebSocketProvider({ children }: PropsWithChildren) {
  const { session } = useAuth()
  const sessionKey = session?.client ? session.client : ''
  const [connected, setConnected] = useState(false)

  const listeners = useRef(new Set<(event: DaemonEvent) => void>())

  const handleWsEvent = useCallback((event: DaemonEvent) => {
    if (event.type === 'pong') {
      setConnected(true)
    } else if (event.type === 'error' && event.message.includes('Disconnected from server.')) {
      setConnected(false)
    }
    listeners.current.forEach((listener) => {
      listener(event)
    })
  }, [])

  const { send } = useWs(handleWsEvent, sessionKey)

  useEffect(() => {
    setConnected(false)
  }, [session?.client])

  const onEvent = useCallback((handler: (event: DaemonEvent) => void) => {
    listeners.current.add(handler)
    return () => {
      listeners.current.delete(handler)
    }
  }, [])

  const value = useMemo<WebSocketContextValue>(() => ({
    send,
    connected,
    onEvent,
  }), [send, connected, onEvent])

  return <WebSocketContext.Provider value={value}>{children}</WebSocketContext.Provider>
}

export function useWebSocketContext() {
  const value = useContext(WebSocketContext)
  if (!value) {
    throw new Error('useWebSocketContext must be used inside a WebSocketProvider')
  }
  return value
}
