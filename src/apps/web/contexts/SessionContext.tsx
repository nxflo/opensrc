import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, DaemonEvent, SessionMeta } from '../types.js'
import { useAuth } from './AuthContext.js'
import { useWebSocketContext } from './WebSocketContext.js'

export type ActivityKind = 'tool' | 'agent'
export type ActivityStatus = 'start' | 'done'

export interface ActivityEvent {
  id: string
  kind: ActivityKind
  label: string
  status: ActivityStatus
  at: number
}

export interface SessionContextValue {
  sessions: SessionMeta[]
  activeSessionId: string | null
  messages: ChatMessage[]
  streamingText: string
  isStreaming: boolean
  isWaiting: boolean
  lastCost: number | null
  activity: ActivityEvent[]
  sendMessage: (text: string, displayText?: string) => void
  createSession: () => void
  loadSession: (id: string) => void
  deleteSession: (id: string) => Promise<boolean>
  interrupt: () => void
}

const SessionContext = createContext<SessionContextValue | null>(null)

function randomId() {
  return Math.random().toString(36).slice(2, 10)
}

function cleanDaemonText(value: string) {
  return value.replace(/^\uFEFF/, '')
}

export function SessionProvider({ children }: PropsWithChildren) {
  const { session: workspaceSession } = useAuth()
  const ws = useWebSocketContext()

  const [sessions, setSessions] = useState<SessionMeta[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [isWaiting, setIsWaiting] = useState(false)
  const [lastCost, setLastCost] = useState<number | null>(null)
  const [activity, setActivity] = useState<ActivityEvent[]>([])

  const activeSessionRef = useRef<string | null>(null)
  const workspaceClientRef = useRef<string | null>(null)
  const autoLoadedRef = useRef(false)
  const isStreamingRef = useRef(false)
  const activeStreamEpochRef = useRef(0)
  // streamingText shadow ref — read by handleEvent without making it
  // re-subscribe to the WebSocket on every token. Kept in sync with state
  // via a single write function below.
  const streamingTextRef = useRef('')

  // Wrapper that updates both the React state (so consumers re-render) and
  // the shadow ref (so handleEvent can read the current value without being
  // listed as a useEffect dep). All setStreamingText call sites use this.
  const updateStreamingText = useCallback((next: string | ((prev: string) => string)) => {
    setStreamingText(prev => {
      const value = typeof next === 'function' ? (next as (p: string) => string)(prev) : next
      streamingTextRef.current = value
      return value
    })
  }, [])

  const pushActivity = useCallback((kind: ActivityKind, label: string, status: ActivityStatus) => {
    setActivity(prev => [{ id: randomId(), kind, label, status, at: Date.now() }, ...prev].slice(0, 40))
  }, [])

  const requestSessions = useCallback(() => {
    if (!workspaceSession) return
    ws.send({ type: 'list_sessions', client: workspaceSession.client })
  }, [ws, workspaceSession])

  const clearConversation = useCallback(() => {
    isStreamingRef.current = false
    activeStreamEpochRef.current = 0
    setMessages([])
    updateStreamingText('')
    setLastCost(null)
    setIsStreaming(false)
    setIsWaiting(false)
    setActivity([])
  }, [updateStreamingText])

  const handleEvent = useCallback((event: DaemonEvent) => {
    if (!workspaceSession && event.type !== 'pong') return

    switch (event.type) {
      case 'token':
        if (!isStreamingRef.current || !activeStreamEpochRef.current) return
        setIsWaiting(false)
        updateStreamingText(prev => prev + cleanDaemonText(event.text))
        break
      case 'tool_start':
        pushActivity('tool', event.name, 'start')
        break
      case 'tool_done':
        pushActivity('tool', event.name, 'done')
        break
      case 'agent_start':
        pushActivity('agent', event.description, 'start')
        break
      case 'agent_done':
        pushActivity('agent', event.description, 'done')
        break
      case 'team_task_status':
        pushActivity('agent', `${event.taskName} (${event.agentType})`, event.status === 'running' ? 'start' : 'done')
        break
      case 'session_created':
        activeSessionRef.current = event.sessionId
        setActiveSessionId(event.sessionId)
        break
      case 'done':
        if (!isStreamingRef.current) return
        if (activeSessionRef.current && event.sessionId !== activeSessionRef.current) return
        activeSessionRef.current = event.sessionId
        setActiveSessionId(event.sessionId)
        setMessages(prev => [...prev, { id: randomId(), role: 'assistant', text: event.fullText }])
        updateStreamingText('')
        isStreamingRef.current = false
        activeStreamEpochRef.current = 0
        setIsStreaming(false)
        setIsWaiting(false)
        if (typeof event.costUsd === 'number') setLastCost(event.costUsd)
        requestSessions()
        break
      case 'error':
        if (!isStreamingRef.current) return
        setMessages(prev => {
          const next = [...prev]
          // Read from the ref — keeps handleEvent's useCallback identity
          // stable so we don't re-subscribe to WS on every streaming token.
          const live = streamingTextRef.current
          if (live.trim()) {
            next.push({ id: randomId(), role: 'assistant', text: live })
          }
          next.push({ id: randomId(), role: 'assistant', text: `[error] ${event.message}` })
          return next
        })
        updateStreamingText('')
        isStreamingRef.current = false
        activeStreamEpochRef.current = 0
        setIsStreaming(false)
        setIsWaiting(false)
        break
      case 'sessions_list':
        setSessions(event.sessions ?? [])

        // If the previously active session disappeared (workspace switch, session delete),
        // clear stale selection so auto-load can recover a valid active session.
        if (
          activeSessionRef.current &&
          !(event.sessions ?? []).some(session => session.id === activeSessionRef.current)
        ) {
          activeSessionRef.current = null
          setActiveSessionId(null)
          autoLoadedRef.current = false
          clearConversation()
        }

        if (!activeSessionRef.current && !autoLoadedRef.current && event.sessions.length > 0 && workspaceSession) {
          autoLoadedRef.current = true
          ws.send({ type: 'load_session', client: workspaceSession.client, sessionId: event.sessions[0].id })
        }
        break
      case 'session_history':
        setMessages(event.messages.map(message => ({ id: randomId(), role: message.role, text: message.text })))
        setActiveSessionId(event.sessionId)
        activeSessionRef.current = event.sessionId
        updateStreamingText('')
        setIsStreaming(false)
        setIsWaiting(false)
        break
    }
    // No `streamingText` dep — reads go through streamingTextRef. Without
    // this, handleEvent identity changes on every token and the useEffect
    // below re-subscribes ~30-60×/sec during chat streaming.
  }, [workspaceSession, ws, requestSessions, pushActivity, clearConversation, updateStreamingText])

  useEffect(() => {
    const unsubscribe = ws.onEvent(handleEvent)
    return () => {
      unsubscribe()
    }
  }, [handleEvent, ws])

  useEffect(() => {
    if (!workspaceSession) {
      workspaceClientRef.current = null
      isStreamingRef.current = false
      activeStreamEpochRef.current = 0
      autoLoadedRef.current = false
      setSessions([])
      setActiveSessionId(null)
      updateStreamingText('')
      setIsStreaming(false)
      setIsWaiting(false)
      setLastCost(null)
      activeSessionRef.current = null
      setActivity([])
      setMessages([])
      return
    }

    const isWorkspaceSwitch =
      workspaceClientRef.current !== null &&
      workspaceClientRef.current !== workspaceSession.client
    workspaceClientRef.current = workspaceSession.client

    if (isWorkspaceSwitch) {
      isStreamingRef.current = false
      activeStreamEpochRef.current = 0
      activeSessionRef.current = null
      setActiveSessionId(null)
      setSessions([])
      clearConversation()
    }

    autoLoadedRef.current = false
    requestSessions()
  }, [workspaceSession, requestSessions, clearConversation])

  // Each action wrapped in useCallback so the memoized provider `value`
  // below stays stable across renders that don't touch action deps.
  const sendMessage = useCallback((text: string, displayText?: string) => {
    const wireText = text.trim()
    const renderedText = (displayText ?? text).trim()
    if (!wireText || !renderedText || isStreamingRef.current) return
    if (!workspaceSession || !workspaceSession.client) return
    activeStreamEpochRef.current += 1
    isStreamingRef.current = true
    setMessages(prev => [...prev, { id: randomId(), role: 'user', text: renderedText }])
    updateStreamingText('')
    setIsStreaming(true)
    setIsWaiting(true)

    ws.send({
      type: 'chat',
      client: workspaceSession.client,
      sessionId: activeSessionRef.current ?? undefined,
      message: wireText,
      coordinator: true,
    })
  }, [workspaceSession, ws, updateStreamingText])

  const createSession = useCallback(() => {
    if (!workspaceSession) return
    if (isStreamingRef.current && activeSessionRef.current) {
      ws.send({
        type: 'interrupt',
        client: workspaceSession.client,
        sessionId: activeSessionRef.current,
      })
    }
    isStreamingRef.current = false
    activeStreamEpochRef.current = 0
    activeSessionRef.current = null
    setActiveSessionId(null)
    autoLoadedRef.current = true
    ws.send({ type: 'create_session', client: workspaceSession.client })
    clearConversation()
  }, [workspaceSession, ws, clearConversation])

  const loadSession = useCallback((id: string) => {
    if (!workspaceSession) return
    if (isStreamingRef.current && activeSessionRef.current) {
      ws.send({
        type: 'interrupt',
        client: workspaceSession.client,
        sessionId: activeSessionRef.current,
      })
    }
    isStreamingRef.current = false
    activeStreamEpochRef.current = 0
    autoLoadedRef.current = true
    activeSessionRef.current = id
    setActiveSessionId(id)
    clearConversation()
    ws.send({ type: 'load_session', client: workspaceSession.client, sessionId: id })
  }, [workspaceSession, ws, clearConversation])

  const interrupt = useCallback(() => {
    if (!workspaceSession || !activeSessionRef.current || !isStreaming) return
    ws.send({
      type: 'interrupt',
      client: workspaceSession.client,
      sessionId: activeSessionRef.current,
    })
    isStreamingRef.current = false
    activeStreamEpochRef.current = 0
    setIsStreaming(false)
    setIsWaiting(false)
  }, [workspaceSession, ws, isStreaming])

  // Hard delete a chat session — server removes PG rows + JSONL file. If the
  // session being deleted is currently active, the active state clears and
  // the conversation panel resets so it doesn't render stale messages.
  const deleteSession = useCallback(async (id: string): Promise<boolean> => {
    if (!workspaceSession) return false
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-NXFLO-CSRF': '1' },
      })
      if (!res.ok) return false
    } catch {
      return false
    }
    if (activeSessionRef.current === id) {
      activeSessionRef.current = null
      setActiveSessionId(null)
      clearConversation()
    }
    setSessions(prev => prev.filter(s => s.id !== id))
    // Best-effort refresh from server so any reordering is reflected.
    if (workspaceSession) {
      ws.send({ type: 'list_sessions', client: workspaceSession.client })
    }
    return true
  }, [workspaceSession, ws, clearConversation])

  // Memoized provider value — only allocates a new object when state or
  // an action callback actually changes. Pre-fix this was a fresh object
  // every render, which (combined with `streamingText` changing per token)
  // re-rendered every useSession() consumer ~30-60×/sec during chat.
  const value = useMemo<SessionContextValue>(() => ({
    sessions,
    activeSessionId,
    messages,
    streamingText,
    isStreaming,
    isWaiting,
    lastCost,
    activity,
    sendMessage,
    createSession,
    loadSession,
    deleteSession,
    interrupt,
  }), [
    sessions, activeSessionId, messages, streamingText, isStreaming, isWaiting,
    lastCost, activity, sendMessage, createSession, loadSession, deleteSession, interrupt,
  ])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) {
    throw new Error('useSession must be used inside a SessionProvider')
  }
  return value
}
